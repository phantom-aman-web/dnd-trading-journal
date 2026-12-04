import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import { ExecutionFill } from "@/lib/financial-engine";
import { calculateTradeMetrics } from "@/lib/financial-engine";
import {
  toInstrumentEconomics,
  resolveQuoteToAccountConversion,
  shouldTrustEconomicsForFinalizedMetrics,
  buildTradeProvenanceRecord,
  buildInitialRiskSnapshot,
  parseInitialRiskSnapshot,
} from "@/lib/instrument-bridge";
import { resolveInstrumentForServer } from "@/lib/instrument-resolver";
import { reconcilePropChallengesForAccount } from "@/lib/prop-reconciliation";
import {
  evaluateChecklist,
  parseChecklistItems,
  parseGradingThresholds,
  serializeAnswers,
  extractChecklist,
  type ChecklistAnswer,
} from "@/lib/checklist-evaluation";
import { buildSignedUrl } from "@/lib/storage";
import { audit } from "@/lib/audit";
import { invalidateCache, getCached, setCached, getUserMt5CacheVersion } from "@/lib/server-cache";
import {
  queueTradeClosure,
  persistAndQueueTradeTelegramPost,
  type TradeSaveTelegramResult,
} from "@/lib/telegram/delivery-engine";
import { triggerChallengeRuleAlertsForAccount } from "@/lib/prop-simulator-engine";
import { classifyTradingSession, isValidIanaTimezone } from "@/lib/trading-session";
import {
  computePositionExposure,
  resolveTradeStatusAndOutcome,
  parseStoredOutcomeMetadata,
  parseStoredOutcomeSelection,
  type OutcomeSelectionMetadata,
} from "@/lib/trade-outcome";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const { id } = await ctx.params;

  const mt5Ver = await getUserMt5CacheVersion(db, user.id);
  const cacheKey = `trade:${user.id}:${id}:${mt5Ver}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return ok(cached);

  const trade = await db.trade.findFirst({
    where: { id, userId: user.id },
    include: {
      executions: { orderBy: { seq: "asc" } },
      targets: { orderBy: { createdAt: "asc" } },
      account: true,
      instrument: true,
      strategy: { include: { versions: { orderBy: { effectiveDate: "desc" } } } },
      strategyVersion: true,
      checklistVersion: { include: { checklist: true } },
      checklistEvaluations: {
        include: {
          checklistVersion: { include: { checklist: true } },
          strategyVersion: true,
        },
        orderBy: { evaluatedAt: "desc" },
      },
      media: { include: { annotations: true }, orderBy: { createdAt: "asc" } },
      mt5BrokerLinks: {
        include: {
          connection: {
            select: {
              id: true,
              brokerCompany: true,
              serverName: true,
              accountLogin: true,
              marginMode: true,
            },
          },
        },
      },
    },
  });
  if (!trade) return notFound("Trade not found");
  // Inline a signed `url` into each media item so the client doesn't need
  // to make N follow-up GET /api/media/[id] requests just to render
  // evidence thumbnails (Fix 3 — media N+1 query).
  const isMt5Record = trade.sourceType === "mt5" || trade.sourceType === "mt5_sync";
  const mt5OpenPos = isMt5Record
    ? await db.mt5OpenPosition.findFirst({
        where: { userId: user.id, linkedTradeId: id },
        orderBy: { lastPollAt: "desc" },
        select: {
          stopLoss: true,
          takeProfit: true,
          initialStopLossObserved: true,
          isOpen: true,
          volumeInitial: true,
          volumeCurrent: true,
          floatingPnlCents: true,
          swapCents: true,
        },
      })
    : null;
  const tradeWithUrls = {
    ...trade,
    mt5LivePosition: mt5OpenPos,
    media: await Promise.all(trade.media.map(async (m) => ({ ...m, url: await buildSignedUrl(m.storedPath) }))),
  };
  setCached(cacheKey, tradeWithUrls, 30_000);
  return ok(tradeWithUrls);
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const { id } = await ctx.params;
  const trade = await db.trade.findFirst({ where: { id, userId: user.id } });
  if (!trade) return notFound("Trade not found");

  const body = await parseJson(req);
  if (!body) return bad("Invalid JSON body");

  const isMt5Source = trade.sourceType === "mt5" || trade.sourceType === "mt5_sync";
  const isProtectedMt5BrokerRecord =
    isMt5Source && body.allowBrokerFactOverride !== true;

  // Mass-assignment protection: explicit allowlist (spec section 102)
  const allowed: Record<string, unknown> = {};
  const protectedMt5FactFields = new Set([
    "instrumentSymbol",
    "market",
    "direction",
    "status",
    "feesCents",
    "commissionCents",
    "swapCents",
    "slippageCents",
    "entryTime",
    "exitTime",
    "positionSize",
  ]);
  const fields = [
    "instrumentSymbol", "market", "direction", "status", "session",
    "newsEvent",
    "strategyId", "strategyVersionId", "checklistVersionId",
    "setupGrade", "setupScore", "plannedEntryPrice", "plannedStopPrice", "plannedTargetPrice",
    "plannedRiskPct", "entryTime", "exitTime", "stopPlacedAt", "tradingTimezone", "tradeIdeaId",
    "feesCents", "commissionCents", "swapCents", "slippageCents",
    "notes", "lessons", "isDraft", "isArchived", "positionSize",
  ];
  for (const f of fields) {
    if (f in body) {
      if (isProtectedMt5BrokerRecord && protectedMt5FactFields.has(f)) {
        continue;
      }
      // Validate FK ownership for relational fields before passing through.
      if (f === "strategyId" && body[f]) {
        const strat = await db.strategy.findFirst({ where: { id: body[f], userId: user.id } });
        if (!strat) return bad("Strategy not found or not owned by user.");
      }
      if (f === "strategyVersionId" && body[f]) {
        const ver = await db.strategyVersion.findFirst({
          where: { id: body[f], strategy: { userId: user.id } },
        });
        if (!ver) return bad("Strategy version not found or not owned by user.");
      }
      if (f === "checklistVersionId" && body[f]) {
        const cv = await db.checklistVersion.findFirst({
          where: { id: body[f], checklist: { userId: user.id } },
        });
        if (!cv) return bad("Checklist version not found or not owned by user.");
      }
      allowed[f] = body[f];
    }
  }
  if ("tags" in body) allowed.tagsJson = JSON.stringify(body.tags ?? []);
  if ("setup" in body) {
    let existingSetupParsed: Record<string, any> = {};
    if (trade.setupJson) {
      try {
        existingSetupParsed = JSON.parse(trade.setupJson) || {};
      } catch {}
    }
    const mergedSetup = body.setup ? {
      ...existingSetupParsed,
      ...body.setup,
      ...(existingSetupParsed.strategySnapshot && !body.setup.strategySnapshot
        ? { strategySnapshot: existingSetupParsed.strategySnapshot }
        : {}),
      ...(isProtectedMt5BrokerRecord
        ? {
            ...(existingSetupParsed._economicsProvenance ? { _economicsProvenance: existingSetupParsed._economicsProvenance } : {}),
            ...(existingSetupParsed._brokerPnlProvenance ? { _brokerPnlProvenance: existingSetupParsed._brokerPnlProvenance } : {}),
            ...(existingSetupParsed._initialRiskSnapshot ? { _initialRiskSnapshot: existingSetupParsed._initialRiskSnapshot } : {}),
            ...(existingSetupParsed._mt5Meta ? { _mt5Meta: existingSetupParsed._mt5Meta } : {}),
            ...(existingSetupParsed._outcomeSelection ? { _outcomeSelection: existingSetupParsed._outcomeSelection } : {}),
          }
        : {}),
    } : null;
    allowed.setupJson = mergedSetup ? JSON.stringify(mergedSetup) : null;
  }
  if ("thesis" in body) allowed.thesisJson = body.thesis ? JSON.stringify(body.thesis) : null;
  if ("planAdherence" in body) allowed.planAdherenceJson = body.planAdherence ? JSON.stringify(body.planAdherence) : null;
  if ("psychBefore" in body) allowed.psychBeforeJson = body.psychBefore ? JSON.stringify(body.psychBefore) : null;
  if ("psychAfter" in body) allowed.psychAfterJson = body.psychAfter ? JSON.stringify(body.psychAfter) : null;
  if ("behaviorFlags" in body) allowed.behaviorFlagsJson = JSON.stringify(body.behaviorFlags ?? []);

  // ── INSTRUMENT RESOLUTION (Fix #2) ──────────────────────────────
  // If instrumentSymbol changed (or if this is the first save with a symbol),
  // re-resolve the authoritative instrument metadata so the server uses
  // the correct pointValueCents / contractSize for P&L.
  const effectiveSymbol = (body.instrumentSymbol ?? trade.instrumentSymbol ?? "").trim().toUpperCase();
  const resolved = await resolveInstrumentForServer(effectiveSymbol, user.id);
  const instrument = resolved.def;
  if (resolved.instrumentId) {
    allowed.instrumentId = resolved.instrumentId;
  }

  // Auto-derive execution session if in auto mode (or when transitioning planned -> open via ExecuteTradeModal)
  {
    let setupAfter: Record<string, any> = {};
    try {
      const rawSetup = typeof allowed.setupJson === "string" ? allowed.setupJson : trade.setupJson;
      if (rawSetup) setupAfter = JSON.parse(rawSetup) || {};
    } catch {}
    const sessionMode = setupAfter._sessionMode === "manual" ? "manual" : setupAfter._sessionMode === "auto" ? "auto" : null;
    const effectiveEntryTimeRaw = allowed.entryTime !== undefined ? allowed.entryTime : trade.entryTime;
    const effectiveEntryTime = effectiveEntryTimeRaw ? new Date(effectiveEntryTimeRaw as string | Date) : null;
    const effectiveMarket = (allowed.market as string | undefined) ?? trade.market ?? instrument.market ?? null;

    if (
      effectiveEntryTime &&
      !isNaN(effectiveEntryTime.getTime()) &&
      (sessionMode === "auto" || (body.entryTime !== undefined && body.session === undefined && sessionMode !== "manual"))
    ) {
      const classified = classifyTradingSession(effectiveEntryTime, { market: effectiveMarket });
      allowed.session = classified.session;
      setupAfter._actualExecutionSession = classified.session;
      if (!("setup" in body)) {
        allowed.setupJson = JSON.stringify(setupAfter);
      }
    }
    if (body.tradingTimezone && isValidIanaTimezone(String(body.tradingTimezone))) {
      allowed.tradingTimezone = String(body.tradingTimezone).trim();
    }
  }

  if (isMt5Source && body.allowBrokerFactOverride === true) {
    await audit("trade.mt5_broker_override", "trade", id, {
      reason: "explicit_user_broker_fact_override",
      fields: Object.keys(body),
    });
  }

  // If executions or financial/result fields changed, validate BEFORE writing executions ledger.
  const hasExecutions = Array.isArray(body.executions);
  const hasManualPnlBody =
    body.resultMode === "manual_pnl" ||
    body.manualNetPnlCents !== undefined ||
    body.manualGrossPnlCents !== undefined;
  const hasFinancialChange =
    hasExecutions ||
    hasManualPnlBody ||
    body.resultMode !== undefined ||
    body.plannedQuantity !== undefined ||
    body.initialStopPrice !== undefined ||
    body.actualStopPrice !== undefined ||
    body.trailingStopPrice !== undefined ||
    body.feesCents !== undefined ||
    body.commissionCents !== undefined ||
    body.swapCents !== undefined ||
    body.slippageCents !== undefined ||
    body.direction !== undefined ||
    body.outcome !== undefined ||
    body.status !== undefined;

  if (hasFinancialChange) {
    let fills: ExecutionFill[];
    if (hasExecutions && !isProtectedMt5BrokerRecord) {
      fills = body.executions.map((e: any): ExecutionFill => ({
        kind: e.kind,
        price: String(e.price),
        quantity: String(e.quantity),
      }));
    } else {
      const existingExecs = await db.tradeExecution.findMany({
        where: { tradeId: id },
        orderBy: { seq: "asc" },
      });
      fills = existingExecs.map((e): ExecutionFill => ({
        kind: e.kind as "entry" | "exit",
        price: e.price,
        quantity: e.quantity,
      }));
    }

    let patchSetupObj: Record<string, unknown> = {};
    try {
      const rawSetup = typeof allowed.setupJson === "string" ? allowed.setupJson : trade.setupJson;
      if (rawSetup) patchSetupObj = JSON.parse(rawSetup);
    } catch {}
    const storedPlannedQty =
      typeof patchSetupObj.plannedQuantity === "string" && patchSetupObj.plannedQuantity.trim() !== ""
        ? patchSetupObj.plannedQuantity
        : null;
    const plannedQtyForCalc =
      body.plannedQuantity ?? storedPlannedQty ?? body.positionSize ?? trade.positionSize ?? null;
    const exposure = computePositionExposure(fills, plannedQtyForCalc);
    if (exposure.hasExitExecutions && !exposure.hasEntryExecutions) {
      return bad("Exit execution requires at least one entry execution.");
    }
    if (exposure.isOverClosed) {
      return bad(
        `Total exit quantity (${exposure.closedQuantity}) exceeds entered position quantity (${exposure.initialQuantity}).`,
      );
    }

    // ── AUTHORITATIVE FINANCIAL ENGINE (spec §1) ──
    const account = await db.tradingAccount.findFirst({
      where: { id: trade.accountId, userId: user.id },
      select: { currency: true },
    });
    const accountCurrency = account?.currency ?? "USD";
    const instrumentEconomics = toInstrumentEconomics(instrument, accountCurrency);
    const fxResolution = resolveQuoteToAccountConversion(
      instrumentEconomics.quoteCurrency,
      accountCurrency,
      typeof body.conversionRate === "number" ? body.conversionRate : null,
      body.conversionDirection ?? null,
    );
    const feesCents = body.feesCents ?? trade.feesCents ?? 0;
    const commissionCents = body.commissionCents ?? trade.commissionCents ?? 0;
    const swapCents = body.swapCents ?? trade.swapCents ?? 0;
    const slippageCents = body.slippageCents ?? trade.slippageCents ?? 0;
    const totalCostsCents = feesCents + commissionCents + swapCents + slippageCents;

    const existingSnapshot = parseInitialRiskSnapshot(
      typeof allowed.setupJson === "string" ? allowed.setupJson : trade.setupJson,
    );
    const bodyInitialStop =
      (typeof body.initialStopPrice === "string" && body.initialStopPrice.trim()) ||
      (!existingSnapshot && typeof body.actualStopPrice === "string" && body.actualStopPrice.trim()) ||
      null;
    const effectiveInitialStopForCalc =
      existingSnapshot?.initialStopPrice ?? bodyInitialStop;

    const engineResult = calculateTradeMetrics({
      instrument: instrumentEconomics,
      accountCurrency,
      direction: (body.direction ?? trade.direction) as "long" | "short",
      plannedEntryPrice: body.plannedEntryPrice ?? trade.plannedEntryPrice,
      plannedStopPrice: body.plannedStopPrice ?? trade.plannedStopPrice,
      plannedTargetPrice: body.plannedTargetPrice ?? trade.plannedTargetPrice,
      plannedQuantity: plannedQtyForCalc,
      actualStopPrice: effectiveInitialStopForCalc,
      requireActualStopForR: true,
      fills,
      feesCents,
      commissionCents,
      swapCents,
      slippageCents,
      conversionRate: fxResolution.conversionRate,
      conversionDirection: fxResolution.conversionDirection,
    });
    const hasExitInFills = fills.some((f) => f.kind === "exit");
    if (hasExitInFills && engineResult.pnlAvailability === "UNAVAILABLE") {
      return bad(
        `Currency conversion rate required to convert ${instrumentEconomics.quoteCurrency} P&L into account currency ${accountCurrency}.`,
      );
    }

    const storedOutcomeMeta = parseStoredOutcomeMetadata(
      typeof allowed.setupJson === "string" ? allowed.setupJson : trade.setupJson,
    );
    const effectiveResultMode =
      body.resultMode ??
      (hasExitInFills ? "executions" : hasManualPnlBody ? "manual_pnl" : storedOutcomeMeta?.resultMode);

    const hasManualPnl =
      !hasExitInFills &&
      effectiveResultMode === "manual_pnl" &&
      (body.manualNetPnlCents != null || body.manualGrossPnlCents != null);

    let manualConvertedGrossCents = 0;
    let manualConvertedNetCents = 0;
    let manualFxResolution = fxResolution;
    let manualRawInputCents: number | null = null;
    let manualSourceCurr = accountCurrency;
    let manualKind: "net" | "gross" = "net";
    let manualCostsIncluded = true;

    if (hasManualPnl) {
      manualSourceCurr = (body.manualPnlCurrency || accountCurrency).trim().toUpperCase();
      manualKind = body.manualPnlKind ?? (body.manualNetPnlCents != null ? "net" : "gross");
      manualCostsIncluded =
        body.manualCostsIncluded !== undefined && body.manualCostsIncluded !== null
          ? Boolean(body.manualCostsIncluded)
          : manualKind === "net";
      manualRawInputCents =
        manualKind === "net"
          ? Number(body.manualNetPnlCents ?? body.manualGrossPnlCents ?? 0)
          : Number(body.manualGrossPnlCents ?? body.manualNetPnlCents ?? 0);
      manualFxResolution = resolveQuoteToAccountConversion(
        manualSourceCurr,
        accountCurrency,
        typeof body.conversionRate === "number" ? body.conversionRate : null,
        body.conversionDirection ?? null,
      );
      if (manualFxResolution.rateSource === "unavailable" || manualFxResolution.conversionRate == null) {
        return bad(
          `Currency conversion rate required to convert manual P&L from ${manualSourceCurr} into account currency ${accountCurrency}.`,
        );
      }
      const rawInAccountCents =
        manualSourceCurr === accountCurrency
          ? manualRawInputCents
          : Math.round(manualRawInputCents * manualFxResolution.conversionRate);
      if (manualCostsIncluded) {
        manualConvertedNetCents = rawInAccountCents;
        manualConvertedGrossCents = rawInAccountCents + totalCostsCents;
      } else {
        manualConvertedGrossCents = rawInAccountCents;
        manualConvertedNetCents = rawInAccountCents - totalCostsCents;
      }
    }

    const reqStatusAfter = body.status ?? trade.status;
    const isQualitativeClosed =
      !(body.isDraft ?? trade.isDraft) &&
      (reqStatusAfter === "closed" || reqStatusAfter === "win" || reqStatusAfter === "loss" || reqStatusAfter === "breakeven") &&
      !hasExitInFills &&
      !hasManualPnl &&
      effectiveResultMode !== "executions";

    const economicsTrusted = hasManualPnl
      ? manualFxResolution.rateSource !== "unavailable"
      : isQualitativeClosed
        ? false
        : shouldTrustEconomicsForFinalizedMetrics(resolved.economicsStatus);

    const effectiveFxForProvenance = hasManualPnl ? manualFxResolution : fxResolution;
    const economicsProvenance = buildTradeProvenanceRecord({
      economicsStatus: resolved.economicsStatus ?? "estimated_default",
      instrumentSource: resolved.source,
      quoteCurrency: instrumentEconomics.quoteCurrency,
      pointValueCents: instrumentEconomics.pointValueCents,
      fxResolution: effectiveFxForProvenance,
      hasUserEnteredPnl: hasManualPnl,
      isQualitativeOnly: isQualitativeClosed,
      manualPnlKind: manualKind,
      manualPnlIncludedCosts: manualCostsIncluded,
      manualPnlSourceCurrency: manualSourceCurr,
      manualRawProfitCents: manualRawInputCents,
    });

    const isCancelled = reqStatusAfter === "cancelled";
    // Preserve immutable initial risk snapshot once captured; only capture anew when none existed yet.
    const capturedSnapshot =
      !existingSnapshot &&
      !isCancelled &&
      !(body.isDraft ?? trade.isDraft) &&
      !isQualitativeClosed &&
      reqStatusAfter !== "planned" &&
      exposure.hasEntryExecutions &&
      economicsTrusted &&
      fxResolution.rateSource !== "unavailable"
        ? buildInitialRiskSnapshot({
            initialStopPrice: effectiveInitialStopForCalc,
            actualEntryPrice: engineResult.entryPriceAvg,
            actualQuantity: engineResult.entryQuantity,
            initialRiskNativeCents: engineResult.actualInitialRiskNativeCents,
            initialRiskAccountCents: engineResult.convertedActualInitialRiskCents,
            accountCurrency,
            fxResolution,
          })
        : null;
    const finalInitialRiskSnapshot = existingSnapshot ?? capturedSnapshot;
    // Actual R denominator MUST come strictly from immutable initial risk snapshot or verified initial stop (never Planned Risk).
    const initialRiskCentsForTrade =
      finalInitialRiskSnapshot?.initialRiskAccountCents ??
      engineResult.convertedActualInitialRiskCents ??
      null;

    let manualActualR: string | null = null;
    if (
      hasManualPnl &&
      economicsTrusted &&
      initialRiskCentsForTrade != null &&
      initialRiskCentsForTrade > 0
    ) {
      manualActualR = (manualConvertedNetCents / initialRiskCentsForTrade).toFixed(4).replace(/\.?0+$/, "");
    }

    const recomputedGrossPnlCents = isCancelled
      ? 0
      : hasManualPnl
        ? manualConvertedGrossCents
        : economicsTrusted
          ? (engineResult.convertedGrossPnlCents ?? 0)
          : 0;
    const recomputedNetPnlCents = isCancelled
      ? 0
      : hasManualPnl
        ? manualConvertedNetCents
        : economicsTrusted
          ? (engineResult.convertedNetPnlCents ?? 0)
          : 0;
    let lockedExecActualR: string | null = engineResult.actualR;
    if (
      finalInitialRiskSnapshot &&
      hasExitInFills &&
      engineResult.pnlAvailability === "AVAILABLE" &&
      finalInitialRiskSnapshot.initialRiskAccountCents > 0
    ) {
      lockedExecActualR = (recomputedNetPnlCents / finalInitialRiskSnapshot.initialRiskAccountCents)
        .toFixed(6)
        .replace(/\.?0+$/, "");
    }
    const recomputedActualR = isCancelled
      ? null
      : hasManualPnl
        ? manualActualR
        : economicsTrusted
          ? lockedExecActualR
          : null;

    // Validate outcome selection against lifecycle & authoritative realized P&L
    const existingOutcome = parseStoredOutcomeSelection(
      typeof allowed.setupJson === "string" ? allowed.setupJson : trade.setupJson,
    );
    const requestedOutcome =
      "outcome" in body
        ? body.outcome
        : hasExitInFills || hasManualPnl
          ? undefined
          : existingOutcome;
    const isEstimatedResult =
      !isQualitativeClosed &&
      (!economicsTrusted ||
        (effectiveFxForProvenance.rateSource === "benchmark" && !effectiveFxForProvenance.isLiveBrokerFeed) ||
        effectiveFxForProvenance.rateSource === "unavailable");

    const provenanceLabel =
      economicsProvenance.financialProvenanceLevel === "user_entered"
        ? "User-Entered Realized P&L"
        : economicsProvenance.financialProvenanceLevel === "calculated_verified"
          ? "Verified Execution Calculation"
          : economicsProvenance.financialProvenanceLevel === "qualitative_only"
            ? "Qualitative Only (P&L Unavailable)"
            : "Estimated Economics / Benchmark FX";

    const outcomeResolution = isProtectedMt5BrokerRecord
      ? {
          ok: true,
          persistedStatus: trade.status,
          selectedOutcome: existingOutcome ?? "pending",
          isQualitativeOnly: false,
          error: null,
          discrepancy: null,
        }
      : resolveTradeStatusAndOutcome({
          requestedStatus: reqStatusAfter,
          requestedOutcome,
          hasExitFill: hasExitInFills,
          hasManualPnl,
          resultMode: isQualitativeClosed
            ? "qualitative_only"
            : hasManualPnl
              ? "manual_pnl"
              : "executions",
          engineStatus: engineResult.status,
          engineOutcome: engineResult.outcome,
          netPnlCents: recomputedNetPnlCents,
          economicsTrusted,
          isEstimated: isEstimatedResult,
          provenanceLabel,
          currencyCode: accountCurrency,
          isDraft: body.isDraft ?? trade.isDraft,
        });
    if (!outcomeResolution.ok) {
      return new Response(
        JSON.stringify({
          error: outcomeResolution.error ?? "Selected trade outcome conflicts with lifecycle or realized P&L.",
          discrepancy: outcomeResolution.discrepancy ?? null,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    // All validation passed — persist executions ledger cleanly ONLY for non-MT5 or explicit override edits.
    if (hasExecutions && !isProtectedMt5BrokerRecord) {
      await db.tradeExecution.deleteMany({ where: { tradeId: id } });
      if (body.executions.length > 0) {
        await db.tradeExecution.createMany({
          data: body.executions.map((e: any, idx: number) => ({
            tradeId: id,
            kind: e.kind,
            seq: idx,
            price: String(e.price),
            quantity: String(e.quantity),
            timestamp: e.timestamp ? new Date(e.timestamp) : new Date(),
            notes: e.notes,
          })),
        });
      }
    }

    const outcomeSelectionMeta: OutcomeSelectionMetadata = {
      selectedOutcome: outcomeResolution.selectedOutcome,
      source: "outcome" in body ? "user" : "auto",
      recordedAt: new Date().toISOString(),
      resultMode: isQualitativeClosed
        ? "qualitative_only"
        : hasManualPnl
          ? "manual_pnl"
          : "executions",
      ...(outcomeResolution.isQualitativeOnly ? { isQualitativeOnly: true } : {}),
      ...(isEstimatedResult ? { isEstimatedResult: true } : {}),
    };

    let existingSetupObj: Record<string, unknown> = {};
    try {
      const rawSetup = typeof allowed.setupJson === "string" ? allowed.setupJson : trade.setupJson;
      if (rawSetup) existingSetupObj = JSON.parse(rawSetup);
    } catch {}

    if (isProtectedMt5BrokerRecord) {
      // Preserve MT5 broker execution facts, broker provenance, initial risk snapshot & P&L;
      // update only planned risk / planned R:R / user setup metadata cleanly.
      const preservedProv = existingSetupObj._economicsProvenance ?? {
        ...economicsProvenance,
        economicsStatus: "broker_imported",
        instrumentSource: "broker",
        financialProvenanceLevel: "broker_verified",
        isEstimatedOrUnresolved: false,
        hasBrokerReportedPnl: true,
        brokerPnlResolved: true,
      };
      allowed.setupJson = JSON.stringify({
        ...existingSetupObj,
        _economicsProvenance: preservedProv,
        ...(existingSetupObj._brokerPnlProvenance ? { _brokerPnlProvenance: existingSetupObj._brokerPnlProvenance } : {}),
        ...(existingSetupObj._mt5Meta ? { _mt5Meta: existingSetupObj._mt5Meta } : {}),
        ...(finalInitialRiskSnapshot ? { _initialRiskSnapshot: finalInitialRiskSnapshot } : {}),
        ...(typeof body.trailingStopPrice === "string" || typeof body.actualStopPrice === "string"
          ? { activeStopPrice: body.trailingStopPrice || body.actualStopPrice }
          : {}),
        ...(typeof body.plannedQuantity === "string" && body.plannedQuantity.trim() !== ""
          ? { plannedQuantity: body.plannedQuantity }
          : storedPlannedQty
            ? { plannedQuantity: storedPlannedQty }
            : {}),
      });
      if (
        !existingSnapshot &&
        finalInitialRiskSnapshot &&
        finalInitialRiskSnapshot.initialRiskAccountCents > 0 &&
        hasExitInFills &&
        trade.netPnlCents != null
      ) {
        allowed.actualR = (trade.netPnlCents / finalInitialRiskSnapshot.initialRiskAccountCents)
          .toFixed(6)
          .replace(/\.?0+$/, "");
      }
      allowed.plannedRiskAmountCents = engineResult.convertedRiskAmountCents ?? engineResult.plannedRiskAmountCents;
      allowed.plannedRR = engineResult.plannedRR;
    } else {
      allowed.setupJson = JSON.stringify({
        ...existingSetupObj,
        _economicsProvenance: economicsProvenance,
        _outcomeSelection: outcomeSelectionMeta,
        ...(typeof body.plannedQuantity === "string" && body.plannedQuantity.trim() !== ""
          ? { plannedQuantity: body.plannedQuantity }
          : storedPlannedQty
            ? { plannedQuantity: storedPlannedQty }
            : {}),
        ...(finalInitialRiskSnapshot ? { _initialRiskSnapshot: finalInitialRiskSnapshot } : {}),
        ...(typeof body.trailingStopPrice === "string" || typeof body.actualStopPrice === "string"
          ? { activeStopPrice: body.trailingStopPrice || body.actualStopPrice }
          : {}),
      });

      allowed.entryPriceAvg = engineResult.entryPriceAvg;
      allowed.exitPriceAvg = engineResult.exitPriceAvg;
      allowed.grossPnlCents = recomputedGrossPnlCents;
      allowed.netPnlCents = recomputedNetPnlCents;
      allowed.actualR = recomputedActualR;
      allowed.plannedRiskAmountCents = !isCancelled && economicsTrusted
        ? (engineResult.convertedRiskAmountCents ?? engineResult.plannedRiskAmountCents)
        : null;
      allowed.plannedRR = engineResult.plannedRR;
      if (engineResult.entryQuantity && engineResult.entryQuantity !== "0") {
        allowed.positionSize = engineResult.entryQuantity;
      }
      allowed.status = outcomeResolution.persistedStatus;
    }
  }

  // ── CHECKLIST ANTI-CHEAT (Fix #1) ────────────────────────────────
  // Server-authoritative evaluation. Same resolution path as POST.
  const hasChecklistAnswers =
    body.checklistAnswers &&
    typeof body.checklistAnswers === "object" &&
    Object.keys(body.checklistAnswers).length > 0;

  if (hasChecklistAnswers && (body.strategyVersionId || body.checklistVersionId || trade.strategyVersionId)) {
    let items: ReturnType<typeof extractChecklist> = [];
    let thresholds = parseGradingThresholds(null);
    let evalChecklistVersionId: string | null = null;
    let evalStrategyVersionId: string | null = null;

    const svId = body.strategyVersionId ?? trade.strategyVersionId;
    if (svId) {
      const sv = await db.strategyVersion.findFirst({
        where: { id: svId, strategy: { userId: user.id } },
      });
      if (sv) {
        items = extractChecklist(sv.rulesJson);
        // Check for an associated ChecklistConfig with its latest version.
        const stratId = body.strategyId ?? trade.strategyId;
        if (stratId) {
          const strat = await db.strategy.findFirst({
            where: { id: stratId, userId: user.id },
            include: {
              checklistConfig: {
                include: {
                  versions: { orderBy: { effectiveDate: "desc" }, take: 1 },
                },
              },
            },
          });
          if (strat?.checklistConfig?.versions?.[0]) {
            evalChecklistVersionId = strat.checklistConfig.versions[0].id;
            const cvItems = parseChecklistItems(
              strat.checklistConfig.versions[0].itemsJson,
            );
            if (cvItems.length > 0) {
              items = cvItems;
            }
            thresholds = parseGradingThresholds(
              strat.checklistConfig.versions[0].gradingThresholdsJson,
            );
          }
        }
        evalStrategyVersionId = sv.id;
      }
    }

    if (items.length === 0 && body.checklistVersionId) {
      const cv = await db.checklistVersion.findFirst({
        where: { id: body.checklistVersionId, checklist: { userId: user.id } },
      });
      if (cv) {
        items = parseChecklistItems(cv.itemsJson);
        thresholds = parseGradingThresholds(cv.gradingThresholdsJson);
        evalChecklistVersionId = cv.id;
      }
    }

    if (items.length > 0) {
      const answers = body.checklistAnswers as ChecklistAnswer;
      const result = evaluateChecklist(items, answers, thresholds);

      allowed.checklistVersionId = evalChecklistVersionId;
      allowed.setupGrade = result.grade;
      allowed.setupScore = String(result.score);

      // Upsert the TradeChecklistEvaluation snapshot.
      const existingEval = await db.tradeChecklistEvaluation.findFirst({
        where: {
          tradeId: id,
          ...(evalChecklistVersionId
            ? { checklistVersionId: evalChecklistVersionId }
            : { checklistVersionId: null }),
        },
      });
      try {
        if (existingEval) {
          await db.tradeChecklistEvaluation.update({
            where: { id: existingEval.id },
            data: {
              rawAnswersJson: serializeAnswers(answers, items),
              weightedScore: String(result.score),
              finalGrade: result.grade,
              evaluatedAt: new Date(),
              strategyVersionId: evalStrategyVersionId,
            },
          });
        } else {
          await db.tradeChecklistEvaluation.create({
            data: {
              tradeId: id,
              checklistVersionId: evalChecklistVersionId,
              strategyVersionId: evalStrategyVersionId,
              rawAnswersJson: serializeAnswers(answers, items),
              weightedScore: String(result.score),
              finalGrade: result.grade,
            },
          });
        }
      } catch {
        await audit("trade.checklist_eval_failed", "trade", id);
      }
    }
  }

  // ── PARTIAL EXITS PERSISTENCE (Fix #3) ───────────────────────────
  // If partialExits is provided, replace the existing TradeTarget rows.
  // Only valid (non-empty price) entries are stored; ordering is preserved.
  if (Array.isArray(body.partialExits)) {
    await db.tradeTarget.deleteMany({ where: { tradeId: id } });
    const validExits = body.partialExits.filter(
      (tp: any) => tp.price && String(tp.price).trim() !== "",
    );
    if (validExits.length > 0) {
      await db.tradeTarget.createMany({
        data: validExits.map((tp: any, idx: number, arr: any[]) => ({
          tradeId: id,
          label: tp.name || `TP${idx + 1}`,
          price: String(tp.price),
          quantityPct: tp.quantityPct ? String(tp.quantityPct) : (arr.length > 0 ? (100 / arr.length).toFixed(0) : "0"),
        })),
      });
    }
  }

  try {
    const updated = await db.trade.update({
      where: { id },
      data: allowed,
      include: {
        executions: { orderBy: { seq: "asc" } },
        targets: { orderBy: { createdAt: "asc" } },
        account: true,
        instrument: true,
        strategy: { include: { versions: { orderBy: { effectiveDate: "desc" } } } },
        strategyVersion: true,
        checklistVersion: { include: { checklist: true } },
        checklistEvaluations: {
          include: {
            checklistVersion: { include: { checklist: true } },
            strategyVersion: true,
          },
          orderBy: { evaluatedAt: "desc" },
        },
        media: { include: { annotations: true }, orderBy: { createdAt: "asc" } },
        mt5BrokerLinks: {
          include: {
            connection: {
              select: {
                id: true,
                brokerCompany: true,
                serverName: true,
                accountLogin: true,
                marginMode: true,
              },
            },
          },
        },
      },
    });
    const mt5LivePosition = isMt5Source
      ? await db.mt5OpenPosition.findFirst({
          where: { userId: user.id, linkedTradeId: id },
          orderBy: { lastPollAt: "desc" },
          select: {
            stopLoss: true,
            takeProfit: true,
            initialStopLossObserved: true,
            isOpen: true,
            volumeInitial: true,
            volumeCurrent: true,
            floatingPnlCents: true,
            swapCents: true,
          },
        })
      : null;
    const updatedWithUrls = {
      ...updated,
      mt5LivePosition,
      media: await Promise.all(
        updated.media.map(async (m) => ({ ...m, url: await buildSignedUrl(m.storedPath) })),
      ),
    };
    await audit("trade.updated", "trade", id);
    invalidateCache(`dashboard:${user.id}`);
    invalidateCache(`analytics:${user.id}`);
    invalidateCache(`trades:${user.id}`);
    invalidateCache(`accounts:${user.id}`);
    invalidateCache(`strategies:${user.id}`);
    invalidateCache(`trade:${user.id}:${id}`);

    // Attach any newly attached media before Telegram event hooks
    if (Array.isArray(body.mediaIds) && body.mediaIds.length > 0) {
      try {
        await db.tradeMedia.updateMany({
          where: { id: { in: body.mediaIds }, userId: user.id },
          data: { tradeId: id },
        });
      } catch (mediaErr) {
        console.warn("Non-fatal: Failed to link mediaIds to trade:", mediaErr);
      }
    }

    // Telegram Save-Then-Publish / Closure Hook
    // Non-fatal: failures never roll back or disrupt trade update.
    let telegramStatus: TradeSaveTelegramResult | undefined;
    if ((body as any)?.publishToTelegram === true || (updated.isDraft && Boolean((body as any)?.telegramPost))) {
      telegramStatus = await persistAndQueueTradeTelegramPost({
        tradeId: updated.id,
        userId: user.id,
        isDraft: Boolean(updated.isDraft),
        publishToTelegram: (body as any)?.publishToTelegram === true,
        telegramPost: (body as any)?.telegramPost ?? null,
        telegramRequestId:
          typeof (body as any)?.telegramRequestId === "string"
            ? (body as any).telegramRequestId
            : null,
        sendImmediately: (body as any)?.telegramSendNow !== false,
      });
    } else if (trade.status === "open" && updated.status !== "open" && (body as any)?.publishToTelegram !== false) {
      try {
        await queueTradeClosure({
          tradeId: updated.id,
          userId: user.id,
        });
      } catch (telegramErr) {
        console.warn("Non-fatal: Telegram trade closure queue failed:", telegramErr);
      }
    }

    // Prop Challenge Reconciliation + Rule Alerts Hook (Feature 73)
    const targetAccountId = updated.accountId || trade.accountId;
    if (trade.accountId && trade.accountId !== updated.accountId) {
      await reconcilePropChallengesForAccount(user.id, trade.accountId).catch(() => {});
    }
    if (targetAccountId) {
      await reconcilePropChallengesForAccount(user.id, targetAccountId).catch(() => {});
      triggerChallengeRuleAlertsForAccount(user.id, targetAccountId).catch(() => {});
    }

    return ok(telegramStatus ? { ...updatedWithUrls, telegramStatus } : updatedWithUrls);
  } catch (err: any) {
    if (err?.code === "P2003") {
      return bad("Invalid reference: one of the provided IDs (strategy, instrument, etc.) does not exist.");
    }
    return bad("Failed to update trade.");
  }
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const { id } = await ctx.params;
  const trade = await db.trade.findFirst({ where: { id, userId: user.id } });
  if (!trade) return notFound("Trade not found");
  await db.trade.delete({ where: { id } });
  await audit("trade.deleted", "trade", id);
  if (trade.accountId) {
    await reconcilePropChallengesForAccount(user.id, trade.accountId).catch(() => {});
  }
  invalidateCache(`dashboard:${user.id}`);
  invalidateCache(`analytics:${user.id}`);
  invalidateCache(`trades:${user.id}`);
  invalidateCache(`accounts:${user.id}`);
  invalidateCache(`trade:${user.id}:${id}`);
  return ok({ ok: true });
}

