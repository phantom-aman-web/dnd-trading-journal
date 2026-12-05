import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import { invalidateCache, getCached, setCached, getUserMt5CacheVersion } from "@/lib/server-cache";
import {  } from "@/lib/financial-engine";
import { calculateTradeMetrics } from "@/lib/financial-engine";
import {
  toInstrumentEconomics,
  resolveQuoteToAccountConversion,
  shouldTrustEconomicsForFinalizedMetrics,
  buildTradeProvenanceRecord,
  buildInitialRiskSnapshot,
  derivePersistedTradeStatus,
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
import { audit } from "@/lib/audit";
import { persistAndQueueTradeTelegramPost, type TradeSaveTelegramResult } from "@/lib/telegram/delivery-engine";
import { triggerChallengeRuleAlertsForAccount } from "@/lib/prop-simulator-engine";
import {
  computePositionExposure,
  resolveTradeStatusAndOutcome,
  type OutcomeSelectionMetadata,
} from "@/lib/trade-outcome";
import { buildSignedUrl } from "@/lib/storage";
import { classifyTradingSession, isValidIanaTimezone, resolveAppTimezone } from "@/lib/trading-session";
import {
  computeTradePayloadHash,
  claimIdempotencyKey,
  finalizeIdempotencyKey,
  releaseIdempotencyKey,
  waitForInFlightTrade,
} from "@/lib/trade-idempotency";

const ExecutionSchema = z.object({
  kind: z.enum(["entry", "exit"]),
  price: z.string(),
  quantity: z.string(),
  timestamp: z.string().datetime().optional(),
  notes: z.string().optional(),
});

const PartialExitSchema = z.object({
  id: z.string().optional(),
  name: z.string().default("TP1"),
  price: z.string(),
  quantityPct: z.string().optional().nullable(),
});

const TradeCreateSchema = z.object({
  accountId: z.string(),
  instrumentId: z.string().optional().nullable(),
  instrumentSymbol: z.string(),
  market: z.string().optional().nullable(),
  direction: z.enum(["long", "short"]),
  session: z.string().optional().nullable(),
  newsEvent: z.string().optional().nullable(),
  strategyId: z.string().optional().nullable(),
  strategyVersionId: z.string().optional().nullable(),
  checklistVersionId: z.string().optional().nullable(),
  checklistAnswers: z.record(z.string(), z.any()).optional().nullable(),
  // setupGrade / setupScore are accepted but ALWAYS overridden by the server's
  // authoritative evaluation. The client cannot inject a higher grade.
  setupGrade: z.string().optional().nullable(),
  setupScore: z.string().optional().nullable(),
  tags: z.array(z.string()).default([]),
  plannedEntryPrice: z.string().optional().nullable(),
  plannedStopPrice: z.string().optional().nullable(),
  plannedTargetPrice: z.string().optional().nullable(),
  plannedRiskPct: z.string().optional().nullable(),
  plannedQuantity: z.string().optional().nullable(),
  initialStopPrice: z.string().optional().nullable(),
  actualStopPrice: z.string().optional().nullable(),
  trailingStopPrice: z.string().optional().nullable(),
  positionSize: z.string().optional().nullable(),
  executions: z.array(ExecutionSchema).default([]),
  feesCents: z.number().int().default(0),
  commissionCents: z.number().int().default(0),
  swapCents: z.number().int().default(0),
  slippageCents: z.number().int().default(0),
  conversionRate: z.number().positive().optional().nullable(),
  conversionDirection: z.enum(["IDENTITY", "MULTIPLY", "DIVIDE"]).optional().nullable(),
  entryTime: z.string().datetime().optional().nullable(),
  exitTime: z.string().datetime().optional().nullable(),
  stopPlacedAt: z.string().datetime().optional().nullable(),
  tradingTimezone: z.string().optional(),
  tradeIdeaId: z.string().optional().nullable(),
  setup: z.record(z.string(), z.any()).optional().nullable(),
  thesis: z.record(z.string(), z.any()).optional().nullable(),
  notes: z.string().optional().nullable(),
  lessons: z.string().optional().nullable(),
  planAdherence: z.record(z.string(), z.any()).optional().nullable(),
  psychBefore: z.record(z.string(), z.any()).optional().nullable(),
  psychAfter: z.record(z.string(), z.any()).optional().nullable(),
  ruleCompliance: z.record(z.string(), z.any()).optional().nullable(),
  behaviorFlags: z.array(z.string()).default([]),
  status: z.string().default("open"),
  outcome: z.enum(["pending", "win", "loss", "breakeven", "partial"]).optional().nullable(),
  resultMode: z.enum(["executions", "manual_pnl", "qualitative_only"]).optional().nullable(),
  manualNetPnlCents: z.number().int().optional().nullable(),
  manualGrossPnlCents: z.number().int().optional().nullable(),
  manualPnlCurrency: z.string().optional().nullable(),
  manualPnlKind: z.enum(["net", "gross"]).optional().nullable(),
  manualCostsIncluded: z.boolean().optional().nullable(),
  isDraft: z.boolean().default(false),
  partialExits: z.array(PartialExitSchema).default([]),
  mediaIds: z.array(z.string()).default([]),
});

const ListQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(200).default(10),
  cursor: z.string().optional(),
  search: z.string().optional(),
  accountId: z.string().optional(),
  instrumentId: z.string().optional(),
  strategyId: z.string().optional(),
  session: z.string().optional(),
  status: z.string().optional(),
  outcome: z.enum(["all", "win", "loss", "breakeven", "partial", "pending", "open"]).optional(),
  direction: z.enum(["long", "short"]).optional(),
  setupGrade: z.string().optional(),
  tag: z.string().optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  sortBy: z.string().default("entryTime"),
  sortDir: z.enum(["asc", "desc"]).default("desc"),
  includeArchived: z.coerce.boolean().default(false),
  ids: z.string().optional(),
  view: z.enum(["full", "summary"]).default("full"),
});

function buildSearchConditions(token: string): any[] {
  const s = token.trim();
  const conds: any[] = [
    { instrumentSymbol: { contains: s, mode: "insensitive" } },
    { notes: { contains: s, mode: "insensitive" } },
    { lessons: { contains: s, mode: "insensitive" } },
    { thesisJson: { contains: s, mode: "insensitive" } },
    { setupJson: { contains: s, mode: "insensitive" } },
    { tagsJson: { contains: s, mode: "insensitive" } },
    { behaviorFlagsJson: { contains: s, mode: "insensitive" } },
    { id: { equals: s } },
    { strategy: { name: { contains: s, mode: "insensitive" } } },
    { strategyVersion: { versionLabel: { contains: s, mode: "insensitive" } } },
    { account: { name: { contains: s, mode: "insensitive" } } },
    { instrument: { name: { contains: s, mode: "insensitive" } } },
    { executions: { some: { notes: { contains: s, mode: "insensitive" } } } },
  ];

  const sLower = s.toLowerCase();
  if (sLower === "long" || sLower === "short") {
    conds.push({ direction: sLower });
  }
  if (sLower === "win") {
    conds.push({ netPnlCents: { gt: 0 }, status: { notIn: ["open", "planned"] }, isDraft: false });
  }
  if (sLower === "loss") {
    conds.push({ netPnlCents: { lt: 0 }, status: { notIn: ["open", "planned"] }, isDraft: false });
  }
  if (sLower === "breakeven" || sLower === "be") {
    conds.push({ netPnlCents: 0, status: { notIn: ["open", "planned"] }, isDraft: false });
  }
  if (sLower === "draft") {
    conds.push({ isDraft: true });
  }
  if (sLower === "planned") {
    conds.push({ status: "planned" });
  }
  return conds;
}

export async function GET(req: NextRequest) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }

  const url = new URL(req.url);
  const mt5Ver = await getUserMt5CacheVersion(db, user.id);
  const cacheKey = `trades:${user.id}:${mt5Ver}:${url.searchParams.toString()}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return ok(cached);

  const params = Object.fromEntries(url.searchParams.entries());
  const parsed = ListQuerySchema.safeParse(params);
  if (!parsed.success) return bad("Invalid query", parsed.error.flatten());
  const q = parsed.data;

  // Authorization: enforce userId ownership on every query (spec section 100/101)
  const where: any = { userId: user.id };
  if (q.includeArchived === false) where.isArchived = false;
  if (q.ids) {
    const idList = q.ids.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
    if (idList.length > 0) where.id = { in: idList };
  }
  if (q.accountId) where.accountId = q.accountId;
  if (q.instrumentId) where.instrumentId = q.instrumentId;
  if (q.strategyId) {
    where.AND = [
      ...(where.AND || []),
      {
        OR: [
          { strategyId: q.strategyId },
          { strategyVersion: { strategyId: q.strategyId } },
        ],
      },
    ];
  }
  if (q.session) where.session = q.session;
  if (q.status) where.status = q.status;
  if (q.direction) where.direction = q.direction;
  if (q.setupGrade) where.setupGrade = q.setupGrade;
  if (q.tag) where.tagsJson = { contains: `"${q.tag}"` };

  // Outcome filtering (supports Level 4 Qualitative-Only + Pending across Open/Planned/Partially Closed)
  if (q.outcome && q.outcome !== "all") {
    if (q.outcome === "win" || q.outcome === "loss" || q.outcome === "breakeven") {
      where.status = { notIn: ["open", "planned", "partial", "partial_win", "partial_loss", "partial_breakeven", "cancelled"] };
      where.isDraft = false;
      const numericClause =
        q.outcome === "win"
          ? { netPnlCents: { gt: 0 } }
          : q.outcome === "loss"
            ? { netPnlCents: { lt: 0 } }
            : { netPnlCents: 0, NOT: { setupJson: { contains: '"qualitative_only"' } } };
      const qualitativeClause = {
        AND: [
          { setupJson: { contains: '"qualitative_only"' } },
          { setupJson: { contains: `"selectedOutcome":"${q.outcome}"` } },
        ],
      };
      where.AND = [...(where.AND || []), { OR: [numericClause, qualitativeClause] }];
    } else if (q.outcome === "partial") {
      where.status = { in: ["partial", "partial_win", "partial_loss", "partial_breakeven"] };
      where.isDraft = false;
    } else if (q.outcome === "open" || q.outcome === "pending") {
      where.OR = [
        ...(where.OR || []),
        { status: "open" },
        { status: "planned" },
        { status: { in: ["partial", "partial_win", "partial_loss", "partial_breakeven"] } },
        { isDraft: true },
      ];
    }
  }

  // Enhanced multi-field, multi-term & relational search
  if (q.search) {
    const s = q.search.trim();
    const tokens = s.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) {
      const searchConditions = buildSearchConditions(tokens[0]);
      if (where.OR && where.OR.length > 0) {
        where.AND = [...(where.AND || []), { OR: searchConditions }];
      } else {
        where.OR = searchConditions;
      }
    } else if (tokens.length > 1) {
      // Multi-term AND search: every token must match at least one attribute
      const tokenClauses = tokens.map((token) => ({
        OR: buildSearchConditions(token),
      }));
      where.AND = [...(where.AND || []), ...tokenClauses];
    }
  }

  if (q.fromDate || q.toDate) {
    where.entryTime = {};
    if (q.fromDate) where.entryTime.gte = new Date(q.fromDate);
    if (q.toDate) where.entryTime.lte = new Date(q.toDate);
  }

  const page = q.page ?? 1;
  const limit = q.limit ?? 25;
  const skip = (page - 1) * limit;

  const allowedSortCols: Record<string, string> = {
    entryTime: "entryTime",
    exitTime: "exitTime",
    netPnlCents: "netPnlCents",
    pnl: "netPnlCents",
    grossPnlCents: "grossPnlCents",
    instrumentSymbol: "instrumentSymbol",
    createdAt: "createdAt",
  };
  const sortCol = allowedSortCols[q.sortBy] || "entryTime";
  const orderBy = [
    { [sortCol]: q.sortDir },
    { id: "desc" as const },
  ];

  const [total, trades] = await Promise.all([
    db.trade.count({ where }),
    q.view === "summary"
      ? db.trade.findMany({
          where,
          orderBy,
          skip: q.cursor ? undefined : skip,
          take: q.cursor ? limit + 1 : limit,
          ...(q.cursor ? { skip: 1, cursor: { id: q.cursor } } : {}),
          select: {
            id: true,
            accountId: true,
            instrumentSymbol: true,
            direction: true,
            status: true,
            isDraft: true,
            setupGrade: true,
            setupJson: true,
            netPnlCents: true,
            actualR: true,
            plannedRR: true,
            entryTime: true,
            exitTime: true,
            behaviorFlagsJson: true,
            tagsJson: true,
            session: true,
            sourceType: true,
            strategy: { select: { id: true, name: true } },
            strategyVersion: { select: { id: true, versionLabel: true, strategyId: true } },
            account: { select: { id: true, name: true } },
          },
        })
      : db.trade.findMany({
          where,
          orderBy,
          skip: q.cursor ? undefined : skip,
          take: q.cursor ? limit + 1 : limit,
          ...(q.cursor ? { skip: 1, cursor: { id: q.cursor } } : {}),
          include: {
            executions: { orderBy: { seq: "asc" } },
            strategy: { select: { id: true, name: true } },
            strategyVersion: { select: { id: true, versionLabel: true, strategyId: true } },
            account: { select: { id: true, name: true } },
          },
        }),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / limit));
  const hasMore = q.cursor ? trades.length > limit : page < totalPages;
  const items = q.cursor && trades.length > limit ? trades.slice(0, limit) : trades;

  const result = {
    items,
    total,
    page,
    pageSize: limit,
    totalPages,
    nextCursor: hasMore ? items[items.length - 1]?.id ?? null : null,
  };

  setCached(cacheKey, result, 20_000);
  return ok(result);
}

export async function POST(req: NextRequest) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const body = await parseJson(req);
  if (!body) return bad("Invalid JSON body");
  const parsed = TradeCreateSchema.safeParse(body);
  if (!parsed.success) return bad("Invalid input", parsed.error.flatten());
  const data = parsed.data;

  // Normalize the instrument symbol: trim whitespace + uppercase.
  const normalizedSymbol = (data.instrumentSymbol || "").trim().toUpperCase();
  data.instrumentSymbol = normalizedSymbol;

  const idempotencyKey =
    req.headers.get("x-idempotency-key") ||
    (body as any)?._idempotencyKey ||
    (body as any)?.idempotencyKey ||
    null;

  // Authorization: verify account belongs to user (spec section 101)
  const account = await db.tradingAccount.findFirst({
    where: { id: data.accountId, userId: user.id },
  });
  if (!account) return bad("Account not found or not owned by user");

  // ── IDEMPOTENCY & OFFLINE RETRY DUPLICATE PREVENTION ────────────
  let claimedIdempotencyKey: string | null = null;
  if (idempotencyKey) {
    const payloadHash = computeTradePayloadHash(data);
    const claim = await claimIdempotencyKey(user.id, idempotencyKey, payloadHash);

    if (claim.status === "conflict") {
      return new Response(JSON.stringify({ error: claim.message }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (claim.status === "completed") {
      const existing = await db.trade.findFirst({
        where: { id: claim.tradeId, userId: user.id },
        include: {
          executions: { orderBy: { seq: "asc" } },
          targets: { orderBy: { createdAt: "asc" } },
          strategy: { select: { id: true, name: true } },
          account: { select: { id: true, name: true } },
        },
      });
      if (existing) return ok(existing);
    }

    if (claim.status === "in_flight") {
      const inFlightId = await waitForInFlightTrade(user.id, idempotencyKey);
      if (inFlightId) {
        const existing = await db.trade.findFirst({
          where: { id: inFlightId, userId: user.id },
          include: {
            executions: { orderBy: { seq: "asc" } },
            targets: { orderBy: { createdAt: "asc" } },
            strategy: { select: { id: true, name: true } },
            account: { select: { id: true, name: true } },
          },
        });
        if (existing) return ok(existing);
      }
      return new Response(
        JSON.stringify({ error: "Concurrent trade creation request already in progress." }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );
    }

    if (claim.status === "claimed") {
      claimedIdempotencyKey = idempotencyKey;
    }
  } else if (data.entryTime) {
    const recentDuplicate = await db.trade.findFirst({
      where: {
        userId: user.id,
        accountId: data.accountId,
        instrumentSymbol: normalizedSymbol,
        direction: data.direction,
        entryTime: new Date(data.entryTime),
        createdAt: { gte: new Date(Date.now() - 30_000) },
      },
      include: {
        executions: { orderBy: { seq: "asc" } },
        strategy: { select: { id: true, name: true } },
        account: { select: { id: true, name: true } },
      },
    });
    if (recentDuplicate && data.executions.length === recentDuplicate.executions.length) {
      return ok(recentDuplicate);
    }
  }

  // ── INSTRUMENT RESOLUTION (Fix #2) ──────────────────────────────
  // The server is the authoritative source for instrument metadata.
  // We resolve the instrument from the DB (user override) or the static
  // catalog — NEVER trusting client-provided financial metadata.
  const resolved = await resolveInstrumentForServer(normalizedSymbol, user.id);
  const instrument = resolved.def;
  // Use the resolved instrumentId if we found a DB row; otherwise leave it
  // null (the catalog doesn't have a DB id, but the symbol is sufficient).
  const instrumentId = resolved.instrumentId ?? null;

  if (data.strategyId) {
    const strat = await db.strategy.findFirst({
      where: { id: data.strategyId, userId: user.id },
    });
    if (!strat) return bad("Strategy not found or not owned by user");
  }

  // Validate fill quantity accounting cleanly
  const exposure = computePositionExposure(
    data.executions,
    data.plannedQuantity ?? data.positionSize ?? null,
  );
  if (exposure.hasExitExecutions && !exposure.hasEntryExecutions) {
    if (claimedIdempotencyKey) await releaseIdempotencyKey(user.id, claimedIdempotencyKey);
    return bad("Exit execution requires at least one entry execution.");
  }
  if (exposure.isOverClosed) {
    if (claimedIdempotencyKey) await releaseIdempotencyKey(user.id, claimedIdempotencyKey);
    return bad(
      `Total exit quantity (${exposure.closedQuantity}) exceeds entered position quantity (${exposure.initialQuantity}).`,
    );
  }

  // ── SERVER-SIDE FINANCIAL CALCULATION (Authoritative Engine) ───
  const accountCurrency = account.currency ?? "USD";
  const instrumentEconomics = toInstrumentEconomics(instrument, accountCurrency);
  const fxResolution = resolveQuoteToAccountConversion(
    instrumentEconomics.quoteCurrency,
    accountCurrency,
    data.conversionRate,
    data.conversionDirection,
  );
  const plannedQtyForCalc = data.plannedQuantity ?? data.positionSize ?? null;
  // Actual Initial Stop is strictly distinct from Planned Stop-Loss (never substituted).
  const explicitInitialStop =
    (data.initialStopPrice && data.initialStopPrice.trim()) ||
    (data.actualStopPrice && data.actualStopPrice.trim()) ||
    null;
  const engineResult = calculateTradeMetrics({
    instrument: instrumentEconomics,
    accountCurrency,
    direction: data.direction,
    plannedEntryPrice: data.plannedEntryPrice ?? null,
    plannedStopPrice: data.plannedStopPrice ?? null,
    plannedTargetPrice: data.plannedTargetPrice ?? null,
    plannedQuantity: plannedQtyForCalc,
    actualStopPrice: explicitInitialStop,
    requireActualStopForR: true,
    fills: data.executions.map((e) => ({
      kind: e.kind,
      price: e.price,
      quantity: e.quantity,
    })),
    feesCents: data.feesCents,
    commissionCents: data.commissionCents,
    swapCents: data.swapCents,
    slippageCents: data.slippageCents,
    conversionRate: fxResolution.conversionRate,
    conversionDirection: fxResolution.conversionDirection,
  });
  const hasExitFill = data.executions.some((e) => e.kind === "exit");
  if (hasExitFill && engineResult.pnlAvailability === "UNAVAILABLE") {
    if (claimedIdempotencyKey) await releaseIdempotencyKey(user.id, claimedIdempotencyKey);
    return bad(
      `Currency conversion rate required to convert ${instrumentEconomics.quoteCurrency} P&L into account currency ${accountCurrency}.`,
    );
  }

  // Level 3: User-Entered Realized Monetary P&L (for completed historical trades without full exit fills)
  const totalCostsCents =
    data.feesCents + data.commissionCents + data.swapCents + data.slippageCents;
  const hasManualPnl =
    !hasExitFill &&
    data.resultMode === "manual_pnl" &&
    (data.manualNetPnlCents != null || data.manualGrossPnlCents != null);

  let manualConvertedGrossCents = 0;
  let manualConvertedNetCents = 0;
  let manualFxResolution = fxResolution;
  let manualRawInputCents: number | null = null;
  let manualSourceCurr = accountCurrency;
  let manualKind: "net" | "gross" = "net";
  let manualCostsIncluded = true;

  if (hasManualPnl) {
    manualSourceCurr = (data.manualPnlCurrency || accountCurrency).trim().toUpperCase();
    manualKind = data.manualPnlKind ?? (data.manualNetPnlCents != null ? "net" : "gross");
    manualCostsIncluded =
      data.manualCostsIncluded !== undefined && data.manualCostsIncluded !== null
        ? data.manualCostsIncluded
        : manualKind === "net";
    manualRawInputCents =
      manualKind === "net"
        ? (data.manualNetPnlCents ?? data.manualGrossPnlCents ?? 0)
        : (data.manualGrossPnlCents ?? data.manualNetPnlCents ?? 0);

    manualFxResolution = resolveQuoteToAccountConversion(
      manualSourceCurr,
      accountCurrency,
      data.conversionRate,
      data.conversionDirection,
    );
    if (manualFxResolution.rateSource === "unavailable" || manualFxResolution.conversionRate == null) {
      if (claimedIdempotencyKey) await releaseIdempotencyKey(user.id, claimedIdempotencyKey);
      return bad(
        `Currency conversion rate required to convert manual P&L from ${manualSourceCurr} into account currency ${accountCurrency}.`,
      );
    }

    const rate = manualFxResolution.conversionRate;
    const rawInAccountCents =
      manualSourceCurr === accountCurrency
        ? manualRawInputCents
        : Math.round(manualRawInputCents * rate);

    if (manualCostsIncluded) {
      manualConvertedNetCents = rawInAccountCents;
      manualConvertedGrossCents = rawInAccountCents + totalCostsCents;
    } else {
      manualConvertedGrossCents = rawInAccountCents;
      manualConvertedNetCents = rawInAccountCents - totalCostsCents;
    }
  }

  const isQualitativeClosed =
    !data.isDraft &&
    data.status === "closed" &&
    !hasExitFill &&
    !hasManualPnl &&
    data.resultMode !== "executions";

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

  const isCancelled = data.status === "cancelled";
  // Actual Initial Risk strictly requires actual entry + qty + explicit initial stop (never Planned Risk).
  const initialRiskCentsForTrade = engineResult.convertedActualInitialRiskCents ?? null;
  const initialRiskSnapshot =
    !isCancelled &&
    !data.isDraft &&
    !isQualitativeClosed &&
    data.status !== "planned" &&
    exposure.hasEntryExecutions &&
    economicsTrusted &&
    fxResolution.rateSource !== "unavailable"
      ? buildInitialRiskSnapshot({
          initialStopPrice: explicitInitialStop,
          actualEntryPrice: engineResult.entryPriceAvg,
          actualQuantity: engineResult.entryQuantity,
          initialRiskNativeCents: engineResult.actualInitialRiskNativeCents,
          initialRiskAccountCents: engineResult.convertedActualInitialRiskCents,
          accountCurrency,
          fxResolution,
        })
      : null;

  let manualActualR: string | null = null;
  if (
    hasManualPnl &&
    economicsTrusted &&
    initialRiskCentsForTrade != null &&
    initialRiskCentsForTrade > 0
  ) {
    manualActualR = (manualConvertedNetCents / initialRiskCentsForTrade).toFixed(4).replace(/\.?0+$/, "");
  }

  const finalGrossCents = isCancelled
    ? 0
    : hasManualPnl
      ? manualConvertedGrossCents
      : economicsTrusted
        ? (engineResult.convertedGrossPnlCents ?? 0)
        : 0;
  const finalNetCents = isCancelled
    ? 0
    : hasManualPnl
      ? manualConvertedNetCents
      : economicsTrusted
        ? (engineResult.convertedNetPnlCents ?? 0)
        : 0;
  const finalActualR = isCancelled
    ? null
    : hasManualPnl
      ? manualActualR
      : economicsTrusted
        ? engineResult.actualR
        : null;

  const calc = {
    entryPriceAvg: engineResult.entryPriceAvg,
    exitPriceAvg: engineResult.exitPriceAvg,
    totalQuantity:
      engineResult.entryQuantity && engineResult.entryQuantity !== "0"
        ? engineResult.entryQuantity
        : (plannedQtyForCalc ?? null),
    grossPnlCents: finalGrossCents,
    netPnlCents: finalNetCents,
    actualR: finalActualR,
    plannedRR: engineResult.plannedRR,
    riskAmountCents: !isCancelled && economicsTrusted
      ? (engineResult.convertedRiskAmountCents ?? engineResult.plannedRiskAmountCents)
      : null,
    rewardAmountCents: !isCancelled && economicsTrusted ? engineResult.plannedRewardAmountCents : null,
    status: derivePersistedTradeStatus({
      requestedStatus: data.status,
      engineStatus: engineResult.status,
      engineOutcome: engineResult.outcome,
      economicsTrusted,
    }),
  };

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

  const outcomeResolution = resolveTradeStatusAndOutcome({
    requestedStatus: data.status,
    requestedOutcome: data.outcome ?? null,
    hasExitFill,
    hasManualPnl,
    resultMode: isQualitativeClosed
      ? "qualitative_only"
      : hasManualPnl
        ? "manual_pnl"
        : "executions",
    engineStatus: engineResult.status,
    engineOutcome: engineResult.outcome,
    netPnlCents: calc.netPnlCents,
    economicsTrusted,
    isEstimated: isEstimatedResult,
    provenanceLabel,
    currencyCode: accountCurrency,
    isDraft: data.isDraft,
  });
  if (!outcomeResolution.ok) {
    if (claimedIdempotencyKey) {
      await releaseIdempotencyKey(user.id, claimedIdempotencyKey);
    }
    return new Response(
      JSON.stringify({
        error: outcomeResolution.error ?? "Selected trade outcome conflicts with lifecycle or realized P&L.",
        discrepancy: outcomeResolution.discrepancy ?? null,
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }
  const outcomeSelectionMeta: OutcomeSelectionMetadata = {
    selectedOutcome: outcomeResolution.selectedOutcome,
    source: data.outcome ? "user" : "auto",
    recordedAt: new Date().toISOString(),
    resultMode: isQualitativeClosed
      ? "qualitative_only"
      : hasManualPnl
        ? "manual_pnl"
        : "executions",
    ...(outcomeResolution.isQualitativeOnly ? { isQualitativeOnly: true } : {}),
    ...(isEstimatedResult ? { isEstimatedResult: true } : {}),
  };

  // ── CHECKLIST ANTI-CHEAT (Fix #1) ────────────────────────────────
  // The SERVER is the authoritative source for checklist score/grade.
  // The client may send setupGrade/setupScore as a preview, but the server
  // ALWAYS recomputes them from the authoritative rule definition.
  //
  // Resolution path:
  //   - If a strategyVersionId is provided, load the StrategyVersion and
  //     extract items from its rulesJson (this is the normal path for
  //     user-created trades).
  //   - If a checklistVersionId is provided (ChecklistConfig path), load
  //     that ChecklistVersion and use its itemsJson.
  //   - In either case, the server evaluates the raw checklistAnswers
  //     against the authoritative items and overrides setupGrade/setupScore.
  let setupGrade: string | null = null;
  let setupScore: string | null = null;
  let pendingEvaluation: {
    checklistVersionId: string | null;
    strategyVersionId: string | null;
    rawAnswersJson: string;
    weightedScore: string;
    finalGrade: string;
  } | null = null;

  const hasChecklistAnswers =
    data.checklistAnswers &&
    typeof data.checklistAnswers === "object" &&
    Object.keys(data.checklistAnswers).length > 0;

  let activeSv: { id: string; versionLabel: string; rulesJson: string } | null = null;
  if (data.strategyVersionId) {
    activeSv = await db.strategyVersion.findFirst({
      where: { id: data.strategyVersionId, strategy: { userId: user.id } },
      select: { id: true, versionLabel: true, rulesJson: true },
    });
  } else if (data.strategyId) {
    activeSv = await db.strategyVersion.findFirst({
      where: { strategyId: data.strategyId, strategy: { userId: user.id } },
      orderBy: { effectiveDate: "desc" },
      select: { id: true, versionLabel: true, rulesJson: true },
    });
  }

  if (hasChecklistAnswers) {
    let items: ReturnType<typeof extractChecklist> = [];
    let thresholds: ReturnType<typeof parseGradingThresholds> = {
      ...({} as any),
    };
    let evalChecklistVersionId: string | null = null;
    let evalStrategyVersionId: string | null = null;

    // Path A: StrategyVersion.rulesJson (the normal path for form-driven trades).
    if (activeSv) {
      items = extractChecklist(activeSv.rulesJson);
      // If the strategy has an associated ChecklistConfig, link the
      // evaluation to its latest version too (for the snapshot FK).
      if (data.strategyId) {
        const strat = await db.strategy.findFirst({
          where: { id: data.strategyId, userId: user.id },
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
          // Use the ChecklistVersion's thresholds if available (authoritative).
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
      evalStrategyVersionId = activeSv.id;
    }

    // Path B: explicit checklistVersionId (ChecklistConfig path).
    if (items.length === 0 && data.checklistVersionId) {
      const cv = await db.checklistVersion.findFirst({
        where: { id: data.checklistVersionId, checklist: { userId: user.id } },
      });
      if (cv) {
        items = parseChecklistItems(cv.itemsJson);
        thresholds = parseGradingThresholds(cv.gradingThresholdsJson);
        evalChecklistVersionId = cv.id;
      }
    }

    // Evaluate authoritatively on the server.
    if (items.length > 0) {
      const answers = data.checklistAnswers as ChecklistAnswer;
      const result = evaluateChecklist(items, answers, thresholds);
      setupGrade = result.grade;
      setupScore = String(result.score);
      pendingEvaluation = {
        checklistVersionId: evalChecklistVersionId,
        strategyVersionId: evalStrategyVersionId,
        rawAnswersJson: serializeAnswers(answers, items),
        weightedScore: String(result.score),
        finalGrade: result.grade,
      };
    }
  }

  const userSettings = await db.userSettings.findUnique({
    where: { userId: user.id },
    select: { timezone: true, displayTimezone: true, tradingTimezone: true },
  });
  const appTimezone = resolveAppTimezone(userSettings);
  const resolvedTradingTimezone =
    data.tradingTimezone && isValidIanaTimezone(data.tradingTimezone)
      ? data.tradingTimezone.trim()
      : appTimezone;

  const resolvedEntryTime =
    data.entryTime
      ? new Date(data.entryTime)
      : (() => {
          const entryExec = data.executions.find((e) => e.kind === "entry");
          return entryExec?.timestamp ? new Date(entryExec.timestamp) : null;
        })();
  const resolvedExitTime =
    data.exitTime
      ? new Date(data.exitTime)
      : (() => {
          const exitExecs = data.executions.filter((e) => e.kind === "exit");
          const lastExit = exitExecs[exitExecs.length - 1];
          return lastExit?.timestamp ? new Date(lastExit.timestamp) : null;
        })();

  const setupObj = (data.setup && typeof data.setup === "object" ? data.setup : {}) as Record<string, unknown>;
  const sessionMode = setupObj._sessionMode === "manual" ? "manual" : setupObj._sessionMode === "auto" ? "auto" : null;
  const effectiveMarket = data.market ?? instrument.market ?? null;
  let effectiveSession = data.session ?? null;
  if (
    resolvedEntryTime &&
    !isNaN(resolvedEntryTime.getTime()) &&
    (sessionMode === "auto" || (data.session === undefined && sessionMode !== "manual"))
  ) {
    effectiveSession = classifyTradingSession(resolvedEntryTime, { market: effectiveMarket }).session;
  }

  let trade;
  try {
    trade = await db.trade.create({
      data: {
        userId: user.id,
        accountId: data.accountId,
        instrumentId,
        instrumentSymbol: data.instrumentSymbol,
        market: data.market ?? instrument.market ?? null,
        direction: data.direction,
        // Persist validated status & outcome combination (lifecycle vs outcome never fabricated)
        status: outcomeResolution.persistedStatus,
        session: effectiveSession,
        newsEvent: data.newsEvent ?? "none",
        strategyId: data.strategyId,
        strategyVersionId: data.strategyVersionId,
        checklistVersionId: pendingEvaluation?.checklistVersionId ?? null,
        setupGrade,
        setupScore,
        tagsJson: JSON.stringify(data.tags),
        plannedEntryPrice: data.plannedEntryPrice ?? null,
        plannedStopPrice: data.plannedStopPrice ?? null,
        plannedTargetPrice: data.plannedTargetPrice ?? null,
        plannedRiskPct: data.plannedRiskPct,
        // BUG-CALC-8 fix: persist the server-computed risk amount so the
        // CloseTradeModal can display it and compute estimated R live.
        plannedRiskAmountCents: calc.riskAmountCents,
        // BUG-CALC-3 fix: persist the planned R:R ratio (target/stop distance).
        plannedRR: calc.plannedRR,
        entryPriceAvg: calc.entryPriceAvg,
        exitPriceAvg: calc.exitPriceAvg,
        positionSize: calc.totalQuantity ?? null,
        feesCents: data.feesCents,
        commissionCents: data.commissionCents,
        swapCents: data.swapCents,
        slippageCents: data.slippageCents,
        grossPnlCents: calc.grossPnlCents,
        netPnlCents: calc.netPnlCents,
        actualR: calc.actualR,
        entryTime: resolvedEntryTime,
        exitTime: resolvedExitTime,
        stopPlacedAt: data.stopPlacedAt ? new Date(data.stopPlacedAt) : null,
        tradingTimezone: resolvedTradingTimezone,
        tradeIdeaId: data.tradeIdeaId?.trim() || null,
        setupJson: JSON.stringify({
          ...(data.setup || {}),
          ...(idempotencyKey ? { _idempotencyKey: idempotencyKey } : {}),
          _economicsProvenance: economicsProvenance,
          _outcomeSelection: outcomeSelectionMeta,
          ...(initialRiskSnapshot ? { _initialRiskSnapshot: initialRiskSnapshot } : {}),
          ...(data.plannedQuantity ? { plannedQuantity: data.plannedQuantity } : {}),
          ...(data.trailingStopPrice || data.actualStopPrice
            ? { activeStopPrice: data.trailingStopPrice || data.actualStopPrice }
            : {}),
          ...(activeSv ? {
            strategySnapshot: {
              versionId: activeSv.id,
              versionLabel: activeSv.versionLabel,
              rulesJson: activeSv.rulesJson,
              capturedAt: new Date().toISOString(),
            },
          } : {}),
        }),
        thesisJson: data.thesis ? JSON.stringify(data.thesis) : null,
        notes: data.notes,
        lessons: data.lessons,
        planAdherenceJson: data.planAdherence ? JSON.stringify(data.planAdherence) : (data.ruleCompliance ? JSON.stringify({ ruleCompliance: data.ruleCompliance }) : null),
        psychBeforeJson: data.psychBefore ? JSON.stringify(data.psychBefore) : null,
        psychAfterJson: data.psychAfter ? JSON.stringify(data.psychAfter) : null,
        behaviorFlagsJson: JSON.stringify(data.behaviorFlags),
        isDraft: data.isDraft,
        executions: {
          create: data.executions.map((e, idx) => ({
            kind: e.kind,
            seq: idx,
            price: e.price,
            quantity: e.quantity,
            timestamp: e.timestamp ? new Date(e.timestamp) : new Date(),
            notes: e.notes,
          })),
        },
        // ── PARTIAL EXITS PERSISTENCE (Fix #3) ─────────────────────
        // Persist planned TP levels to the TradeTarget table. Only valid
        // (non-empty price) entries are stored; ordering is preserved by
        // the array index. quantityPct defaults to "0" (not used for
        // display — these are PLANNED targets, not actual execution fills).
        targets: {
          create: data.partialExits
            .filter((tp) => tp.price && tp.price.trim() !== "")
            .map((tp, idx, arr) => ({
              label: tp.name || `TP${idx + 1}`,
              price: tp.price,
              quantityPct: tp.quantityPct ? String(tp.quantityPct) : (arr.length > 0 ? (100 / arr.length).toFixed(0) : "0"),
            })),
        },
      },
      include: {
        executions: { orderBy: { seq: "asc" } },
        targets: { orderBy: { createdAt: "asc" } },
      },
    });
  } catch (err: any) {
    if (claimedIdempotencyKey) {
      await releaseIdempotencyKey(user.id, claimedIdempotencyKey);
    }
    if (err?.code === "P2003") {
      return bad("Invalid reference: one of the provided IDs (strategy, instrument, etc.) does not exist.");
    }
    return bad("Failed to create trade.");
  }

  if (claimedIdempotencyKey) {
    await finalizeIdempotencyKey(user.id, claimedIdempotencyKey, trade.id);
  }

  await audit("trade.created", "trade", trade.id, { symbol: trade.instrumentSymbol });

  // Persist the TradeChecklistEvaluation snapshot (Fix #1 — historical
  // version safety). The snapshot is immutable — it preserves the exact
  // answers + computed score/grade at trade-creation time so later
  // strategy/checklist edits never silently change old trades.
  if (pendingEvaluation) {
    try {
      await db.tradeChecklistEvaluation.create({
        data: {
          tradeId: trade.id,
          checklistVersionId: pendingEvaluation.checklistVersionId,
          strategyVersionId: pendingEvaluation.strategyVersionId,
          rawAnswersJson: pendingEvaluation.rawAnswersJson,
          weightedScore: pendingEvaluation.weightedScore,
          finalGrade: pendingEvaluation.finalGrade,
        },
      });
    } catch {
      // Non-fatal: the trade itself was created. Log via audit and continue.
      await audit("trade.checklist_eval_failed", "trade", trade.id);
    }
  }

  invalidateCache(`dashboard:${user.id}`);
  invalidateCache(`analytics:${user.id}`);
  invalidateCache(`trades:${user.id}`);
  invalidateCache(`accounts:${user.id}`);
  invalidateCache(`strategies:${user.id}`);
  invalidateCache(`trade:${user.id}:`);

  // Attach all uploaded media directly to trade before Telegram queueing
  if (Array.isArray(body.mediaIds) && body.mediaIds.length > 0) {
    try {
      await db.tradeMedia.updateMany({
        where: { id: { in: body.mediaIds }, userId: user.id },
        data: { tradeId: trade.id },
      });
    } catch (mediaErr) {
      console.warn("Non-fatal: Failed to link mediaIds to trade:", mediaErr);
    }
  }

  // Telegram Save-Then-Publish Hook
  // Runs strictly after trade creation and media attachment.
  // Non-fatal: Telegram failure or missing channel never rolls back the saved trade.
  let telegramStatus: TradeSaveTelegramResult = {
    status: trade.isDraft ? "skipped_draft" : "skipped_disabled",
    queued: false,
    message: trade.isDraft
      ? "Trade saved as draft; Telegram publishing skipped."
      : "Telegram publishing toggle is off.",
  };
  const shouldAttemptTelegram =
    (body as any)?.publishToTelegram === true ||
    (trade.isDraft && Boolean((body as any)?.telegramPost));
  if (shouldAttemptTelegram) {
    telegramStatus = await persistAndQueueTradeTelegramPost({
      tradeId: trade.id,
      userId: user.id,
      isDraft: Boolean(trade.isDraft),
      publishToTelegram: (body as any)?.publishToTelegram === true,
      telegramPost: (body as any)?.telegramPost ?? null,
      telegramRequestId:
        typeof (body as any)?.telegramRequestId === "string"
          ? (body as any).telegramRequestId
          : null,
      sendImmediately: (body as any)?.telegramSendNow !== false,
    });
  }

  // Rule Alerts & Prop Challenge Reconciliation Hook (Feature 73 + Historical Reconciliation)
  if (trade.accountId) {
    await reconcilePropChallengesForAccount(user.id, trade.accountId).catch(() => {});
    triggerChallengeRuleAlertsForAccount(user.id, trade.accountId).catch(() => {});
  }

  // Return authoritative enriched trade record so client caches (Trades Log,
  // Trade Detail, Dashboard Recent Trades) render 100% completely immediately.
  const enrichedTrade = await db.trade.findFirst({
    where: { id: trade.id, userId: user.id },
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
    },
  });

  if (enrichedTrade) {
    const mediaWithUrls = await Promise.all(
      enrichedTrade.media.map(async (m) => ({ ...m, url: await buildSignedUrl(m.storedPath) })),
    );
    return ok({ ...enrichedTrade, media: mediaWithUrls, telegramStatus });
  }

  return ok({ ...trade, telegramStatus });
}
