/**
 * AlphaPips — Prop Rulebook Persistence, Versioning, Payout & Compliance Service
 */

import { db } from "@/lib/db";
import { parseInitialRiskSnapshot } from "@/lib/instrument-bridge";
import { evaluateMt5ConnectionCompleteness } from "@/lib/mt5/health";
import { parsePropLifecycleMetadata } from "@/lib/prop-lifecycle-engine";
import { evaluatePropRulebook, type TradeForRuleEval } from "./evaluator";
import { getBuiltInPropTemplates, instantiateRulebookFromTemplate } from "./templates";
import type {
  AccountSizeTierSpec,
  PropPayoutConfigSpec,
  PropRulebookAddonSpec,
  PropRulebookRuleSpec,
  PropRulebookTemplateData,
  RulebookEvaluationResult,
  RulebookPhaseSpec,
  UnresolvedRuleItem,
} from "./types";

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function serializeTemplateRow(row: any): PropRulebookTemplateData {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    propFirm: row.propFirm,
    accountModel: row.accountModel,
    description: row.description || "",
    sourceLabel: row.sourceLabel || "Custom Rulebook Template",
    sourceUrl: row.sourceUrl ?? null,
    effectiveDate: row.effectiveDate ? new Date(row.effectiveDate).toISOString() : null,
    lastReviewedAt: row.lastReviewedAt ? new Date(row.lastReviewedAt).toISOString() : null,
    isBuiltIn: Boolean(row.isBuiltIn),
    defaultCurrency: row.defaultCurrency || "USD",
    supportedTiers: safeParseJson<AccountSizeTierSpec[]>(row.supportedTiersJson, []),
    addons: safeParseJson<PropRulebookAddonSpec[]>(row.addonsJson, []),
    phases: safeParseJson<RulebookPhaseSpec[]>(row.phasesJson, []),
    rules: safeParseJson<PropRulebookRuleSpec[]>(row.rulesJson, []),
    payoutConfig: safeParseJson<PropPayoutConfigSpec>(row.payoutConfigJson, {
      standardSplitPct: 80,
      addonSplitPct: null,
      penaltySplitPct: null,
      payoutCycleLength: 14,
      payoutCycleUnit: "calendar",
      minWithdrawalCents: 0,
      minQualifyingDays: 0,
      minDailyProfitPct: null,
      minDailyProfitCents: null,
      firstPayoutCapPct: null,
      secondPayoutCapPct: null,
      subsequentPayoutCapPct: null,
      rolling30DayCapCents: null,
      lifetimeCapCents: null,
    }),
    unresolvedItems: safeParseJson<UnresolvedRuleItem[]>(row.unresolvedItemsJson, []),
    sourceText: row.sourceText ?? null,
  };
}

function hasDelegate(tx: any, model: string, method = "findMany"): boolean {
  return Boolean(tx && typeof tx[model]?.[method] === "function");
}

async function safeRulebookQuery<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    console.warn("[prop-rules/service] Fallback triggered on optional rulebook query:", err instanceof Error ? err.message : err);
    return fallback;
  }
}

export async function ensureUserRulebookTemplates(userId: string): Promise<PropRulebookTemplateData[]> {
  const builtIns = getBuiltInPropTemplates();
  if (!hasDelegate(db, "propRulebookTemplate", "findMany")) {
    return builtIns.map((tpl) => ({
      ...tpl,
      id: tpl.slug,
    }));
  }

  let existing: any[] = [];
  try {
    existing = await db.propRulebookTemplate.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });
  } catch (err) {
    console.warn("[prop-rules/service] propRulebookTemplate query failed, serving built-in defaults:", err instanceof Error ? err.message : err);
    return builtIns.map((tpl) => ({
      ...tpl,
      id: tpl.slug,
    }));
  }

  const existingSlugs = new Set(existing.map((e) => e.slug));

  for (const tpl of builtIns) {
    if (!existingSlugs.has(tpl.slug)) {
      await db.propRulebookTemplate.create({
        data: {
          userId,
          slug: tpl.slug,
          name: tpl.name,
          propFirm: tpl.propFirm,
          accountModel: tpl.accountModel,
          description: tpl.description,
          sourceLabel: tpl.sourceLabel,
          sourceUrl: tpl.sourceUrl ?? null,
          isBuiltIn: true,
          defaultCurrency: tpl.defaultCurrency,
          supportedTiersJson: JSON.stringify(tpl.supportedTiers),
          addonsJson: JSON.stringify(tpl.addons),
          phasesJson: JSON.stringify(tpl.phases),
          rulesJson: JSON.stringify(tpl.rules),
          payoutConfigJson: JSON.stringify(tpl.payoutConfig),
          unresolvedItemsJson: JSON.stringify(tpl.unresolvedItems),
          sourceText: tpl.sourceText ?? null,
        },
      });
    }
  }

  const allRows = await db.propRulebookTemplate.findMany({
    where: { userId },
    orderBy: [{ isBuiltIn: "desc" }, { createdAt: "asc" }],
  });
  return allRows.map(serializeTemplateRow);
}

/**
 * Synthesizes an explicit, structured fallback rulebook view for challenges created
 * prior to the Prop Rulebook Engine upgrade, preserving backwards compatibility.
 */
export function buildLegacyFallbackRulebook(challenge: {
  id: string;
  propFirm: string;
  programName?: string | null;
  accountModel?: string | null;
  currency?: string | null;
  stage: string;
  startingBalanceCents: number;
  profitTargetCents?: number | null;
  dailyLossLimitCents?: number | null;
  dailyLossLimitPct?: number | null;
  maxDrawdownCents?: number | null;
  maxDrawdownPct?: number | null;
  drawdownType: string;
  minTradingDays?: number | null;
  maxTradingDays?: number | null;
  resetTimezone: string;
  resetHour: number;
  notes?: string | null;
  account?: { consistencyRate?: number | null; currency?: string | null } | null;
}): {
  versionNumber: number;
  rulebookStatus: "active";
  selectedAddonKeys: string[];
  phases: RulebookPhaseSpec[];
  rules: PropRulebookRuleSpec[];
  payoutConfig: PropPayoutConfigSpec;
  unresolvedItems: UnresolvedRuleItem[];
  tierSupported: boolean;
  tierLabel: string | null;
  activePhaseId: string;
} {
  const legacyMeta = parsePropLifecycleMetadata(
    challenge.notes,
    challenge.account?.consistencyRate,
    {
      startingBalanceCents: challenge.startingBalanceCents,
      propFirm: challenge.propFirm,
      stage: challenge.stage,
      status: "active",
      profitTargetCents: challenge.profitTargetCents,
      dailyLossLimitCents: challenge.dailyLossLimitCents,
      dailyLossLimitPct: challenge.dailyLossLimitPct,
      maxDrawdownCents: challenge.maxDrawdownCents,
      maxDrawdownPct: challenge.maxDrawdownPct,
      drawdownType: challenge.drawdownType,
      minTradingDays: challenge.minTradingDays,
      maxTradingDays: challenge.maxTradingDays,
      startDate: new Date().toISOString(),
    },
  );

  const phases: RulebookPhaseSpec[] = legacyMeta.phases.map((p) => ({
    id: p.id,
    sequence: p.sequence,
    name: p.name,
    phaseType: p.phaseType,
    profitTargetPct:
      p.profitTargetCents && challenge.startingBalanceCents > 0
        ? Math.round((p.profitTargetCents / challenge.startingBalanceCents) * 10000) / 100
        : null,
    profitTargetCents: p.profitTargetCents,
    dailyLossLimitPct: p.dailyLossLimitPct ?? challenge.dailyLossLimitPct ?? null,
    dailyLossLimitCents: p.dailyLossLimitCents,
    maxDrawdownPct: p.maxDrawdownPct ?? challenge.maxDrawdownPct ?? null,
    maxDrawdownCents: p.maxDrawdownCents,
    drawdownType: p.drawdownType === "trailing" ? "trailing" : "static",
    drawdownEvalBasis: p.drawdownBasis === "equity" ? "equity" : "balance",
    minProfitableDays: p.minTradingDays,
    minDailyProfitPct: null,
    minDailyProfitCents: 0,
    timeLimitDays: p.maxTradingDays,
    timeLimitUnit: "calendar",
    combinedDeadlineGroup: null,
  }));

  const ddType: "static" | "trailing" = challenge.drawdownType === "trailing" ? "trailing" : "static";
  const rules: PropRulebookRuleSpec[] = [];

  if (challenge.profitTargetCents && challenge.profitTargetCents > 0) {
    rules.push({
      id: "legacy_profit_target",
      ruleKey: "profit_target",
      name: "Profit Target",
      description: "Target profit required for evaluation stage.",
      category: "financial_target",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["evaluation"] },
      requiredDataSources: ["verified_realized_pnl"],
      formulaSummary: "Eligible Realized Profit >= Configured Target",
      config: { targetCents: challenge.profitTargetCents },
    });
  }

  if (challenge.dailyLossLimitCents || challenge.dailyLossLimitPct) {
    rules.push({
      id: "legacy_daily_loss",
      ruleKey: "daily_loss",
      name: "Daily Loss Limit",
      description: "Maximum allowed loss per firm reset cycle.",
      category: "daily_loss",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["verified_realized_pnl"],
      formulaSummary: `Daily Loss <= Configured Limit (Reset ${challenge.resetHour}:00 ${challenge.resetTimezone})`,
      config: {
        dailyLossLimitCents: challenge.dailyLossLimitCents ?? null,
        dailyLossLimitPct: challenge.dailyLossLimitPct ?? null,
        dailyLossReferenceBasis: "start_of_day_balance",
        dailyLossEvalBasis: "balance",
        resetTimezone: challenge.resetTimezone,
        resetHour: challenge.resetHour,
      },
    });
  }

  if (challenge.maxDrawdownCents || challenge.maxDrawdownPct) {
    rules.push({
      id: "legacy_max_dd",
      ruleKey: "max_drawdown",
      name: `Maximum ${ddType === "trailing" ? "Trailing" : "Static"} Drawdown`,
      description: "Maximum overall drawdown limit.",
      category: "drawdown",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["verified_realized_pnl"],
      formulaSummary: ddType === "trailing" ? "HWM - Balance <= Max Drawdown" : "Initial Balance - Balance <= Max Drawdown",
      config: {
        drawdownType: ddType,
        maxDrawdownCents: challenge.maxDrawdownCents ?? null,
        maxDrawdownPct: challenge.maxDrawdownPct ?? null,
        drawdownEvalBasis: "balance",
      },
    });
  }

  if (challenge.minTradingDays && challenge.minTradingDays > 0) {
    rules.push({
      id: "legacy_min_days",
      ruleKey: "min_trading_days",
      name: "Minimum Trading Days",
      description: "Minimum active trading days required.",
      category: "trading_days",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["evaluation"] },
      requiredDataSources: ["verified_realized_pnl"],
      formulaSummary: "Trading Days >= Minimum",
      config: { minProfitableDays: challenge.minTradingDays, minDailyProfitCents: 0 },
    });
  }

  return {
    versionNumber: 1,
    rulebookStatus: "active",
    selectedAddonKeys: [],
    phases,
    rules,
    payoutConfig: {
      standardSplitPct: legacyMeta.payoutConfig?.profitSplitPct ?? 80,
      addonSplitPct: null,
      penaltySplitPct: null,
      payoutCycleLength: legacyMeta.payoutConfig?.waitingPeriodDays ?? 14,
      payoutCycleUnit: "calendar",
      minWithdrawalCents: legacyMeta.payoutConfig?.minPayoutCents ?? 10000,
      minQualifyingDays: legacyMeta.payoutConfig?.minProfitableDays ?? 0,
      minDailyProfitPct: null,
      minDailyProfitCents: 0,
      firstPayoutCapPct: null,
      secondPayoutCapPct: null,
      subsequentPayoutCapPct: null,
      rolling30DayCapCents: null,
      lifetimeCapCents: null,
    },
    unresolvedItems: [],
    tierSupported: true,
    tierLabel: null,
    activePhaseId: legacyMeta.currentPhaseId || "phase1",
  };
}

/**
 * Evaluates a challenge's active rulebook version (or legacy fallback) against
 * account history, economic calendar events, equity snapshots, payouts, and attestations,
 * and idempotently syncs rule events without duplicating or erasing permanent penalties.
 */
export async function evaluateAndSyncChallengeRulebook(
  tx: any,
  userId: string,
  challenge: any,
  eligibleTradesInWindow: TradeForRuleEval[],
  allAccountTrades: TradeForRuleEval[],
  opts?: { persistEvents?: boolean; currentPhaseId?: string },
): Promise<{
  evaluation: RulebookEvaluationResult;
  activeVersion: any | null;
  payoutHistory: any[];
  attestations: any[];
  ruleEvents: any[];
  equitySnapshotsCount: number;
}> {
  const activeVersion: any = hasDelegate(tx, "propChallengeRulebookVersion", "findFirst")
    ? await safeRulebookQuery<any>(
        () =>
          challenge.activeRulebookVersionId
            ? tx.propChallengeRulebookVersion.findFirst({
                where: { id: challenge.activeRulebookVersionId, challengeId: challenge.id, userId },
              })
            : tx.propChallengeRulebookVersion.findFirst({
                where: { challengeId: challenge.id, userId, isActive: true },
                orderBy: { versionNumber: "desc" },
              }),
        null,
      )
    : null;

  const fallback = buildLegacyFallbackRulebook(challenge);

  const parsedPhases: RulebookPhaseSpec[] = activeVersion
    ? safeParseJson<RulebookPhaseSpec[]>(activeVersion.phaseConfigsJson, fallback.phases)
    : fallback.phases;
  const phases: RulebookPhaseSpec[] = parsedPhases.length > 0 ? parsedPhases : fallback.phases;
  const rules: PropRulebookRuleSpec[] = activeVersion
    ? safeParseJson<PropRulebookRuleSpec[]>(activeVersion.rulesJson, fallback.rules)
    : fallback.rules;
  const payoutConfig: PropPayoutConfigSpec = activeVersion
    ? safeParseJson<PropPayoutConfigSpec>(activeVersion.payoutConfigJson, fallback.payoutConfig)
    : fallback.payoutConfig;
  const unresolvedItems: UnresolvedRuleItem[] = activeVersion
    ? safeParseJson<UnresolvedRuleItem[]>(activeVersion.unresolvedItemsJson, [])
    : fallback.unresolvedItems;
  const selectedAddonKeys: string[] = activeVersion
    ? safeParseJson<string[]>(activeVersion.selectedAddonsJson, [])
    : [];

  const targetPhaseId = opts?.currentPhaseId || fallback.activePhaseId || phases[0]?.id || "phase1";
  const activePhase =
    phases.find((p) => p.id === targetPhaseId) ||
    phases.find((p) => p.phaseType === (challenge.stage === "funded" ? "funded" : "evaluation")) ||
    phases[0] || {
      id: "phase1",
      sequence: 1,
      name: challenge.stage === "funded" ? "Funded" : "Phase 1",
      phaseType: challenge.stage === "funded" ? "funded" : "evaluation",
      profitTargetPct: null,
      profitTargetCents: challenge.profitTargetCents ?? null,
      dailyLossLimitPct: challenge.dailyLossLimitPct ?? null,
      dailyLossLimitCents: challenge.dailyLossLimitCents ?? null,
      maxDrawdownPct: challenge.maxDrawdownPct ?? null,
      maxDrawdownCents: challenge.maxDrawdownCents ?? null,
      drawdownType: challenge.drawdownType === "trailing" ? "trailing" : "static",
      drawdownEvalBasis: "balance",
      minProfitableDays: challenge.minTradingDays ?? null,
      minDailyProfitPct: null,
      minDailyProfitCents: 0,
      timeLimitDays: challenge.maxTradingDays ?? null,
      timeLimitUnit: "calendar",
      combinedDeadlineGroup: null,
    };

  const [equitySnapshots, newsEvents, payouts, attestations, existingEvents] = await Promise.all([
    hasDelegate(tx, "accountEquitySnapshot", "findMany")
      ? safeRulebookQuery<any[]>(
          () =>
            tx.accountEquitySnapshot.findMany({
              where: { userId, accountId: challenge.accountId },
              orderBy: { recordedAt: "asc" },
            }),
          [],
        )
      : Promise.resolve([] as any[]),
    hasDelegate(tx, "economicCalendarEvent", "findMany")
      ? safeRulebookQuery<any[]>(
          () =>
            tx.economicCalendarEvent.findMany({
              where: { userId, impact: { in: ["high", "medium"] } },
              select: {
                id: true,
                title: true,
                currency: true,
                impact: true,
                scheduledAtUtc: true,
                isConfirmed: true,
                isAllDay: true,
                isTentative: true,
              },
              orderBy: { scheduledAtUtc: "asc" },
            }),
          [],
        )
      : Promise.resolve([] as any[]),
    hasDelegate(tx, "propChallengePayout", "findMany")
      ? safeRulebookQuery<any[]>(
          () =>
            tx.propChallengePayout.findMany({
              where: { userId, challengeId: challenge.id },
              orderBy: { requestedAt: "asc" },
            }),
          [],
        )
      : Promise.resolve([] as any[]),
    hasDelegate(tx, "propComplianceAttestation", "findMany")
      ? safeRulebookQuery<any[]>(
          () =>
            tx.propComplianceAttestation.findMany({
              where: { userId, challengeId: challenge.id },
              orderBy: { attestedAt: "desc" },
            }),
          [],
        )
      : Promise.resolve([] as any[]),
    hasDelegate(tx, "propRuleEvent", "findMany")
      ? safeRulebookQuery<any[]>(
          () =>
            tx.propRuleEvent.findMany({
              where: { userId, challengeId: challenge.id },
              orderBy: { occurredAt: "asc" },
            }),
          [],
        )
      : Promise.resolve([] as any[]),
  ]);

  const unresolvedUnsupportedTier = unresolvedItems.some(
    (u) => u.id.startsWith("unsupported_tier_") && !u.resolved,
  );

  const openTrades = allAccountTrades.filter((t) => (t.status || "").toLowerCase() === "open" && !t.isDraft);

  // Pull optional MT5 telemetry for the challenge's linked TradingAccount cleanly
  let mt5Telemetry: RulebookEvaluationResult["mt5Telemetry"] = null;
  let mergedOpenTrades = [...openTrades];
  if (hasDelegate(tx, "mt5TerminalConnection", "findFirst") && challenge.accountId) {
    const mt5Conn = await safeRulebookQuery<any>(
      () =>
        tx.mt5TerminalConnection.findFirst({
          where: { userId, accountId: challenge.accountId, identityStatus: "confirmed" },
          include: {
            device: {
              select: { id: true, status: true, lastHeartbeatAt: true, connectorVersion: true },
            },
          },
          orderBy: { lastHeartbeatAt: "desc" },
        }),
      null,
    );

    if (mt5Conn) {
      const [mt5OpenPos, mt5PendingCount, mt5Specs, mt5Backfills] = await Promise.all([
        hasDelegate(tx, "mt5OpenPosition", "findMany")
          ? safeRulebookQuery<any[]>(
              () =>
                tx.mt5OpenPosition.findMany({
                  where: { userId, connectionId: mt5Conn.id, isOpen: true },
                }),
              [],
            )
          : Promise.resolve([] as any[]),
        hasDelegate(tx, "mt5OrderRecord", "count")
          ? safeRulebookQuery<number>(
              () =>
                tx.mt5OrderRecord.count({
                  where: { userId, connectionId: mt5Conn.id, isPending: true, state: { in: ["placed", "started", "partial"] } },
                }),
              0,
            )
          : Promise.resolve(0),
        hasDelegate(tx, "mt5SymbolSpec", "findMany")
          ? safeRulebookQuery<any[]>(
              () =>
                tx.mt5SymbolSpec.findMany({
                  where: { userId, connectionId: mt5Conn.id },
                  select: { mappingConfidence: true },
                }),
              [],
            )
          : Promise.resolve([] as any[]),
        hasDelegate(tx, "mt5BackfillRun", "findMany")
          ? safeRulebookQuery<any[]>(
              () =>
                tx.mt5BackfillRun.findMany({
                  where: { userId, connectionId: mt5Conn.id },
                  orderBy: { startedAt: "desc" },
                  take: 10,
                }),
              [],
            )
          : Promise.resolve([] as any[]),
      ]);

      // Merge any live MT5 open position not already in openTrades (for simultaneous volume & hedging evaluation)
      const openTradeIds = new Set(mergedOpenTrades.map((t) => t.id));
      for (const pos of mt5OpenPos) {
        if (pos.linkedTradeId && openTradeIds.has(pos.linkedTradeId)) continue;
        mergedOpenTrades.push({
          id: pos.linkedTradeId || `mt5pos:${pos.positionId}`,
          instrumentSymbol: pos.symbol,
          direction: pos.direction,
          entryPriceAvg: pos.openPrice,
          netPnlCents: pos.floatingPnlCents,
          entryTime: pos.openTimeUtc,
          exitTime: null,
          status: "open",
          isDraft: false,
          positionSize: pos.volumeCurrent,
          stopPlacedAt: pos.initialStopObservedAt ?? null,
        });
      }

      const incompleteWindows: Array<{ fromUtc: string; toUtc: string; reason: string }> = [];
      for (const bf of mt5Backfills) {
        const gaps = safeParseJson<Array<{ fromUtc: string; toUtc: string; reason: string }>>(bf.gapsJson, []);
        for (const g of gaps) {
          if (g?.fromUtc && g?.toUtc) incompleteWindows.push(g);
        }
        if ((bf.status === "interrupted" || bf.status === "failed") && gaps.length === 0) {
          incompleteWindows.push({
            fromUtc: (bf.cursorAtUtc || bf.fromDateUtc || bf.startedAt).toISOString?.() || new Date(bf.startedAt).toISOString(),
            toUtc: (bf.toDateUtc || bf.updatedAt).toISOString?.() || new Date(bf.updatedAt).toISOString(),
            reason: bf.errorSummary || `History backfill ${bf.status}`,
          });
        }
      }

      const missingRisk = allAccountTrades.filter(
        (t) => !t.isDraft && !parseInitialRiskSnapshot(t.setupJson),
      ).length;
      const unmappedSpecs = mt5Specs.filter((s) => s.mappingConfidence === "unmapped").length;
      const comp = evaluateMt5ConnectionCompleteness({
        connection: mt5Conn,
        device: mt5Conn.device,
        equitySnapshotCount: equitySnapshots.length,
        unmappedSpecsCount: unmappedSpecs,
        totalSpecsCount: mt5Specs.length,
        tradesMissingInitialRiskCount: missingRisk,
        totalSyncedTradesCount: allAccountTrades.length,
        openGapCount: incompleteWindows.length,
      });

      const ownershipObj = safeParseJson<Record<string, any>>(mt5Conn.ownershipPolicyJson, {});
      const syncMeta =
        ownershipObj && typeof ownershipObj._syncMeta === "object" && ownershipObj._syncMeta
          ? ownershipObj._syncMeta
          : {};
      const freshComp = evaluateMt5ConnectionCompleteness({
        connection: mt5Conn,
        device: mt5Conn.device,
        equitySnapshotCount: equitySnapshots.length,
        unmappedSpecsCount: unmappedSpecs,
        totalSpecsCount: mt5Specs.length,
        tradesMissingInitialRiskCount: missingRisk,
        totalSyncedTradesCount: allAccountTrades.length,
        openGapCount: incompleteWindows.length,
      });

      mt5Telemetry = {
        connected:
          freshComp.effectiveStatus === "up_to_date" ||
          freshComp.effectiveStatus === "connected" ||
          freshComp.effectiveStatus === "synchronizing" ||
          freshComp.effectiveStatus === "backfill_in_progress",
        connectionId: mt5Conn.id,
        effectiveStatus: freshComp.effectiveStatus,
        accountLogin: mt5Conn.accountLogin,
        brokerCompany: mt5Conn.brokerCompany,
        completenessPct: freshComp.scorePct,
        openPositionsCount: mt5OpenPos.length,
        pendingOrdersCount: mt5PendingCount,
        lastSyncAt: mt5Conn.lastSuccessfulUploadAt ? new Date(mt5Conn.lastSuccessfulUploadAt).toISOString() : null,
        lastHeartbeatAt: mt5Conn.lastHeartbeatAt ? new Date(mt5Conn.lastHeartbeatAt).toISOString() : null,
        lastTerminalPollAt: syncMeta.lastTerminalPollAt ?? null,
        lastAccountSyncAt: mt5Conn.lastAccountSyncAt ? new Date(mt5Conn.lastAccountSyncAt).toISOString() : null,
        lastPositionSyncAt: mt5Conn.lastPositionSyncAt ? new Date(mt5Conn.lastPositionSyncAt).toISOString() : null,
        lastDealSyncAt: mt5Conn.lastDealSyncAt ? new Date(mt5Conn.lastDealSyncAt).toISOString() : null,
        lastPropReconcileAt: syncMeta.lastPropReconcileAt ?? new Date().toISOString(),
        staleReasons: freshComp.staleReasons,
        incompleteWindows,
        missingCategories: freshComp.breakdown.filter((b) => b.status !== "complete").map((b) => b.label),
      };
    }
  }

  const evaluation = evaluatePropRulebook({
    challengeId: challenge.id,
    startingBalanceCents: challenge.startingBalanceCents,
    currency: activeVersion?.currency || challenge.currency || challenge.account?.currency || "USD",
    rulebookVersionNumber: activeVersion?.versionNumber ?? 1,
    rulebookStatus: (challenge.rulebookStatus as any) || "active",
    challengeStartDate: challenge.startDate,
    challengeEndDate: challenge.endDate,
    phase: activePhase,
    allPhases: phases,
    rules,
    payoutConfig,
    unresolvedItems,
    tierSupported: !unresolvedUnsupportedTier,
    tierLabel: null,
    trades: eligibleTradesInWindow,
    allAccountTrades,
    openTrades: mergedOpenTrades,
    equitySnapshots,
    newsEvents,
    payouts,
    attestations,
    existingPermanentEvents: existingEvents.filter((e: any) => e.isPermanent),
    selectedAddonKeys,
    resetTimezone: challenge.resetTimezone || "UTC",
    resetHour: challenge.resetHour ?? 0,
    mt5Telemetry,
  });

  if (opts?.persistEvents && hasDelegate(tx, "propRuleEvent", "upsert")) {
    for (const draft of evaluation.ruleEventsToSync) {
      await tx.propRuleEvent.upsert({
        where: {
          challengeId_dedupKey: {
            challengeId: challenge.id,
            dedupKey: draft.dedupKey,
          },
        },
        update: {
          // Preserve permanent historical triggers untouched once recorded
          ...(draft.isPermanent
            ? {}
            : {
                recordedValue: draft.recordedValue,
                thresholdValue: draft.thresholdValue,
                consequence: draft.consequence,
                profitAdjustmentCents: draft.profitAdjustmentCents,
                sourceTradeIdsJson: JSON.stringify(draft.sourceTradeIds),
                detailsJson: JSON.stringify(draft.details),
              }),
        },
        create: {
          userId,
          challengeId: challenge.id,
          rulebookVersionId: activeVersion?.id ?? null,
          ruleId: draft.ruleId,
          ruleKey: draft.ruleKey,
          ruleName: draft.ruleName,
          phaseId: draft.phaseId,
          eventType: draft.eventType,
          severity: draft.severity,
          dedupKey: draft.dedupKey,
          sourceTradeId: draft.sourceTradeId ?? null,
          sourceTradeIdsJson: JSON.stringify(draft.sourceTradeIds),
          recordedValue: draft.recordedValue,
          thresholdValue: draft.thresholdValue,
          consequence: draft.consequence,
          profitAdjustmentCents: draft.profitAdjustmentCents,
          isPermanent: draft.isPermanent,
          isReversible: draft.isReversible,
          isAutoDetected: draft.isAutoDetected,
          requiresConfirmation: draft.requiresConfirmation,
          detailsJson: JSON.stringify(draft.details),
          occurredAt: new Date(draft.occurredAt),
        },
      });
    }
  }

  const finalEvents =
    opts?.persistEvents && hasDelegate(tx, "propRuleEvent", "findMany")
      ? await safeRulebookQuery(
          () =>
            tx.propRuleEvent.findMany({
              where: { userId, challengeId: challenge.id },
              orderBy: { occurredAt: "desc" },
            }),
          existingEvents,
        )
      : existingEvents;

  return {
    evaluation,
    activeVersion,
    payoutHistory: payouts,
    attestations,
    ruleEvents: finalEvents,
    equitySnapshotsCount: equitySnapshots.length,
  };
}

export async function createRulebookVersionFromTemplate(
  tx: any,
  params: {
    userId: string;
    challengeId: string;
    templateSlug?: string | null;
    accountSizeCents: number;
    currency: string;
    selectedAddonKeys?: string[];
    customTierDailyLossPct?: number | null;
    customTierMaxDrawdownPct?: number | null;
    saverReferenceBasis?: PropRulebookRuleSpec["config"]["saverReferenceBasis"];
    saverRecoveryCondition?: PropRulebookRuleSpec["config"]["saverRecoveryCondition"];
    customPhases?: RulebookPhaseSpec[];
    customRules?: PropRulebookRuleSpec[];
    customPayoutConfig?: PropPayoutConfigSpec;
    sourceText?: string | null;
    changeReason?: string;
  },
) {
  await ensureUserRulebookTemplates(params.userId);
  const templates = (await tx.propRulebookTemplate.findMany({
    where: { userId: params.userId },
  })) as any[];
  const tplRow = params.templateSlug
    ? templates.find((t) => t.slug === params.templateSlug || t.id === params.templateSlug)
    : null;
  const tplData = tplRow ? serializeTemplateRow(tplRow) : null;

  let phases: RulebookPhaseSpec[] = params.customPhases || [];
  let rules: PropRulebookRuleSpec[] = params.customRules || [];
  let payoutConfig: PropPayoutConfigSpec | undefined = params.customPayoutConfig;
  let unresolvedItems: UnresolvedRuleItem[] = [];
  let propFirm = "Custom Prop Firm";
  let programName = "Custom Rulebook";
  let accountModel = "custom";

  if (tplData) {
    const inst = instantiateRulebookFromTemplate(tplData, {
      accountSizeCents: params.accountSizeCents,
      currency: params.currency,
      selectedAddonKeys: params.selectedAddonKeys,
      customTierDailyLossPct: params.customTierDailyLossPct,
      customTierMaxDrawdownPct: params.customTierMaxDrawdownPct,
      saverReferenceBasis: params.saverReferenceBasis,
      saverRecoveryCondition: params.saverRecoveryCondition,
    });
    phases = params.customPhases ?? inst.phases;
    rules = params.customRules ?? inst.rules;
    payoutConfig = params.customPayoutConfig ?? inst.payoutConfig;
    unresolvedItems = inst.unresolvedItems;
    propFirm = tplData.propFirm;
    programName = tplData.name;
    accountModel = tplData.accountModel;
  }

  const latestVersion = await tx.propChallengeRulebookVersion.findFirst({
    where: { challengeId: params.challengeId },
    orderBy: { versionNumber: "desc" },
  });
  const nextVersionNumber = (latestVersion?.versionNumber ?? 0) + 1;

  await tx.propChallengeRulebookVersion.updateMany({
    where: { challengeId: params.challengeId, isActive: true },
    data: { isActive: false },
  });

  const version = await tx.propChallengeRulebookVersion.create({
    data: {
      userId: params.userId,
      challengeId: params.challengeId,
      versionNumber: nextVersionNumber,
      templateId: tplRow?.id ?? null,
      templateSlug: tplData?.slug ?? params.templateSlug ?? null,
      propFirm,
      programName,
      accountSizeCents: params.accountSizeCents,
      currency: params.currency,
      accountModel,
      selectedAddonsJson: JSON.stringify(params.selectedAddonKeys || []),
      phaseConfigsJson: JSON.stringify(phases),
      rulesJson: JSON.stringify(rules),
      payoutConfigJson: JSON.stringify(payoutConfig || {}),
      unresolvedItemsJson: JSON.stringify(unresolvedItems),
      sourceLabel: tplData?.sourceLabel ?? "User Custom Rulebook",
      sourceText: params.sourceText ?? tplData?.sourceText ?? null,
      lastReviewedAt: new Date(),
      isActive: true,
      changeReason: params.changeReason ?? "Initial rulebook activation",
    },
  });

  const hasMaterialUnresolved = unresolvedItems.some((u) => u.severity === "material" && !u.resolved);
  await tx.propChallenge.update({
    where: { id: params.challengeId },
    data: {
      activeRulebookVersionId: version.id,
      rulebookStatus: hasMaterialUnresolved ? "needs_confirmation" : "active",
      programName,
      accountModel,
      currency: params.currency,
    },
  });

  return { version, phases, rules, payoutConfig, unresolvedItems };
}
