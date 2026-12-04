/**
 * AlphaPips — Prop Challenge Historical Trade Reconciliation Engine
 *
 * Reconciles existing account trades (including trades logged BEFORE a PropChallenge
 * tracker was created) deterministically inside atomic database transactions.
 *
 * Domain invariants:
 * 1. Never filter out historical trades by `Trade.createdAt`.
 * 2. Never silently mutate `challenge.startDate` backward to match an earlier trade.
 * 3. Filter strictly by `(userId, accountId)` and the challenge's configured window
 *    `[startDate, endDate]` using chronological realized exit execution timestamps.
 * 4. Attribute multi-leg partial exits to each exit execution's actual timestamp and cycle.
 * 5. Detect overlapping concurrent challenges on the same account and flag ambiguous
 *    trades rather than silently double-counting them into multiple trackers.
 * 6. Idempotent: recalculating twice produces the exact same balance, HWM, days,
 *    violations, and status without duplicating events or resetting starting balance.
 */

import { db } from "@/lib/db";
import { hasUnverifiedEconomics } from "@/lib/instrument-bridge";
import { getTradeDisplayLifecycleAndOutcome } from "@/lib/trade-outcome";
import { getZonedDateTimeParts, zonedDateTimeToUtc } from "@/lib/trading-session";
import {
  evaluatePropChallenge,
  expandTradeIntoRealizedEvents,
  isRealizedChallengeTrade,
  isSyntheticSampleTrade,
  type PropChallengeMetrics,
  type TradeForChallenge,
} from "@/lib/prop-firm-engine";
import {
  evaluatePropLifecycle,
  parsePropLifecycleMetadata,
  serializePropLifecycleMetadata,
  type PropLifecycleEvaluationResult,
  type PropLifecycleEvent,
  type PropLifecycleMetadata,
  type TradeForLifecycle,
} from "@/lib/prop-lifecycle-engine";
import { invalidateCache } from "@/lib/server-cache";
import { evaluateAndSyncChallengeRulebook } from "@/lib/prop-rules/service";
import type { RulebookEvaluationResult } from "@/lib/prop-rules/types";

export type TradeExclusionReasonCode =
  | "before_start"
  | "after_end"
  | "open_position"
  | "non_realized_status"
  | "synthetic_sample"
  | "unverified_pnl"
  | "overlapping_challenge";

export interface ReconciledEligibleTradeSummary {
  id: string;
  symbol: string;
  direction: string | null;
  status: string;
  netPnlCents: number;
  entryTime: string | null;
  exitTime: string | null;
  createdAt: string;
  exitEventCount: number;
  attributedPnlCents: number;
}

export interface ReconciledExcludedTradeSummary {
  id: string;
  symbol: string;
  direction: string | null;
  status: string;
  netPnlCents: number;
  entryTime: string | null;
  exitTime: string | null;
  reasonCode: TradeExclusionReasonCode;
  reasonLabel: string;
}

export interface OverlappingChallengeInfo {
  id: string;
  name: string;
  propFirm: string;
  status: string;
  startDate: string;
  endDate: string | null;
}

export interface PropReconciliationCounts {
  totalAccountTrades: number;
  eligibleCount: number;
  excludedBeforeStartCount: number;
  excludedAfterEndCount: number;
  excludedOpenCount: number;
  excludedDraftPlannedCancelledCount: number;
  excludedSyntheticCount: number;
  excludedUnverifiedCount: number;
  excludedAmbiguousOverlapCount: number;
  excludedCount: number;
}

export interface PropReconciliationResult {
  challengeId: string;
  accountId: string;
  accountName: string;
  challengeName: string;
  propFirm: string;
  windowStart: string;
  windowEnd: string | null;
  resetTimezone: string;
  resetHour: number;
  previousStatus: string;
  nextStatus: string;
  statusChanged: boolean;
  startingBalanceCents: number;
  reconciledBalanceCents: number;
  netPnlCents: number;
  highWaterMarkCents: number;
  tradingDaysCount: number;
  tradeCount: number;
  counts: PropReconciliationCounts;
  eligibleTrades: ReconciledEligibleTradeSummary[];
  excludedTrades: ReconciledExcludedTradeSummary[];
  overlappingChallenges: OverlappingChallengeInfo[];
  metrics: PropChallengeMetrics;
  lifecycle: PropLifecycleEvaluationResult;
  meta: PropLifecycleMetadata;
  reconciledAt: string;
  rulebookEvaluation?: RulebookEvaluationResult;
  payoutHistory?: any[];
  attestations?: any[];
  ruleEvents?: any[];
  equitySnapshotsCount?: number;
}

const BASE_TRADE_RECONCILE_SELECT = {
  id: true,
  instrumentSymbol: true,
  market: true,
  direction: true,
  entryPriceAvg: true,
  exitPriceAvg: true,
  grossPnlCents: true,
  netPnlCents: true,
  feesCents: true,
  commissionCents: true,
  swapCents: true,
  entryTime: true,
  exitTime: true,
  createdAt: true,
  status: true,
  isDraft: true,
  positionSize: true,
  plannedRiskAmountCents: true,
  plannedRiskPct: true,
  newsEvent: true,
  tagsJson: true,
  notes: true,
  setupGrade: true,
  setupJson: true,
  executions: {
    select: {
      id: true,
      kind: true,
      price: true,
      quantity: true,
      timestamp: true,
    },
    orderBy: { timestamp: "asc" as const },
  },
};

const TRADE_RECONCILE_SELECT = {
  ...BASE_TRADE_RECONCILE_SELECT,
  stopPlacedAt: true,
  tradeIdeaId: true,
};

export async function findAccountTradesForReconcile(
  client: any,
  userId: string,
  accountId: string,
) {
  const where = {
    userId,
    accountId,
    isArchived: false,
  };
  const orderBy = [{ exitTime: "asc" as const }, { entryTime: "asc" as const }, { createdAt: "asc" as const }];
  try {
    return await client.trade.findMany({
      where,
      select: TRADE_RECONCILE_SELECT,
      orderBy,
    });
  } catch (err) {
    console.warn(
      "[prop-reconciliation] Falling back to base trade select (likely stale hot-reload Prisma client):",
      err instanceof Error ? err.message : err,
    );
    return await client.trade.findMany({
      where,
      select: BASE_TRADE_RECONCILE_SELECT,
      orderBy,
    });
  }
}

type DbTradeForReconcile = {
  id: string;
  symbol?: string;
  instrumentSymbol: string | null;
  direction: string | null;
  entryPriceAvg: string | null;
  grossPnlCents: number | null;
  netPnlCents: number;
  feesCents: number | null;
  commissionCents: number | null;
  entryTime: Date | null;
  exitTime: Date | null;
  createdAt: Date;
  status: string;
  isDraft: boolean;
  positionSize: string | null;
  plannedRiskAmountCents: number | null;
  plannedRiskPct: string | null;
  newsEvent: string | null;
  tagsJson: string | null;
  notes: string | null;
  setupGrade: string | null;
  setupJson: string | null;
  executions: Array<{
    id: string;
    kind: string;
    price: string;
    quantity: string;
    timestamp: Date;
  }>;
};

type DbChallengeWithAccount = {
  id: string;
  userId: string;
  accountId: string;
  name: string;
  propFirm: string;
  stage: string;
  status: string;
  startingBalanceCents: number;
  profitTargetCents: number | null;
  dailyLossLimitCents: number | null;
  dailyLossLimitPct: number | null;
  maxDrawdownCents: number | null;
  maxDrawdownPct: number | null;
  drawdownType: string;
  trailingHighWaterMarkCents: number | null;
  minTradingDays: number | null;
  maxTradingDays: number | null;
  resetTimezone: string;
  resetHour: number;
  startDate: Date;
  endDate: Date | null;
  createdAt?: Date | string;
  notes: string | null;
  account: {
    id: string;
    name: string;
    currency: string;
    consistencyRate: number | null;
  };
};

type DbSiblingChallenge = {
  id: string;
  name: string;
  propFirm: string;
  status: string;
  startDate: Date;
  endDate: Date | null;
};

function mapLifecycleStatusToDbStatus(
  currentDbStatus: string,
  lifecycleStatus: PropLifecycleEvaluationResult["status"],
): string {
  if (currentDbStatus === "expired") {
    return "expired";
  }
  if (currentDbStatus === "funded" && lifecycleStatus !== "breached" && lifecycleStatus !== "failed") {
    return "funded";
  }
  if (lifecycleStatus === "passed") return "passed";
  if (lifecycleStatus === "breached" || lifecycleStatus === "failed") return "breached";
  if (lifecycleStatus === "funded") return "funded";
  return "active";
}

function getEffectiveRealizedTimestampMs(trade: DbTradeForReconcile): number | null {
  const exitExecs = Array.isArray(trade.executions)
    ? trade.executions.filter((e) => e.kind === "exit" && e.timestamp)
    : [];
  if (exitExecs.length > 0) {
    const times = exitExecs
      .map((e) => new Date(e.timestamp).getTime())
      .filter((t) => Number.isFinite(t));
    if (times.length > 0) {
      return Math.max(...times);
    }
  }
  const fallback = trade.exitTime ?? trade.entryTime;
  if (!fallback) return null;
  const ms = new Date(fallback).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function intervalsOverlap(
  startA: number,
  endA: number | null,
  startB: number,
  endB: number | null,
): boolean {
  const effEndA = endA ?? Number.POSITIVE_INFINITY;
  const effEndB = endB ?? Number.POSITIVE_INFINITY;
  return startA <= effEndB && startB <= effEndA;
}

function formatOverlappingWindowLabel(siblings: OverlappingChallengeInfo[]): string {
  if (siblings.length === 0) return "";
  const names = siblings.map((s) => `"${s.name}"`).join(", ");
  return `Overlaps concurrent challenge on same account (${names})`;
}

/**
 * Pure computation of Prop Challenge reconciliation given DB challenge, sibling challenges,
 * and all non-archived trades for that `(userId, accountId)`.
 * Guarantees zero side effects and identical determinism across preview & persistence.
 */
export function computePropChallengeReconciliation(
  challenge: DbChallengeWithAccount,
  accountTrades: DbTradeForReconcile[],
  siblingChallenges: DbSiblingChallenge[] = [],
  now = new Date(),
): PropReconciliationResult {
  const rawStartDate = new Date(challenge.startDate);
  const rawStartMs = rawStartDate.getTime();
  const createdMs = challenge.createdAt ? new Date(challenge.createdAt).getTime() : NaN;
  const resetTz = challenge.resetTimezone || "America/New_York";

  // Parse lifecycle metadata first to detect whether the challenge is still on its initial Phase 1
  const initialParsedMeta = parsePropLifecycleMetadata(
    challenge.notes,
    challenge.account?.consistencyRate,
    {
      startingBalanceCents: challenge.startingBalanceCents,
      propFirm: challenge.propFirm,
      stage: challenge.stage,
      status: challenge.status,
      profitTargetCents: challenge.profitTargetCents,
      dailyLossLimitCents: challenge.dailyLossLimitCents,
      dailyLossLimitPct: challenge.dailyLossLimitPct,
      maxDrawdownCents: challenge.maxDrawdownCents,
      maxDrawdownPct: challenge.maxDrawdownPct,
      drawdownType: challenge.drawdownType,
      minTradingDays: challenge.minTradingDays,
      maxTradingDays: challenge.maxTradingDays,
      startDate: challenge.startDate,
    },
  );

  const activePhaseIdx = initialParsedMeta.phases.findIndex(
    (p) => p.id === initialParsedMeta.currentPhaseId,
  );
  const isInitialPhase = initialParsedMeta.phases.length === 0 || activePhaseIdx <= 0;

  // Legacy challenges created via Prisma `@default(now())` stored a mid-day `startDate`
  // equal to `createdAt`, which silently cut off trades executed earlier on that same day.
  let normalizedChallengeStartDate = rawStartDate;
  if (
    isInitialPhase &&
    Number.isFinite(rawStartMs) &&
    Number.isFinite(createdMs) &&
    Math.abs(rawStartMs - createdMs) <= 120_000
  ) {
    const parts = getZonedDateTimeParts(rawStartDate, resetTz);
    const dateStr = parts?.dateStr || rawStartDate.toISOString().slice(0, 10);
    const tzMidnightMs =
      zonedDateTimeToUtc(dateStr, "00:00", resetTz).instant?.getTime() ?? Number.POSITIVE_INFINITY;
    const utcMidnightMs = Date.parse(`${dateStr}T00:00:00.000Z`);
    const flooredMs = Math.min(
      rawStartMs,
      tzMidnightMs,
      Number.isFinite(utcMidnightMs) ? utcMidnightMs : Number.POSITIVE_INFINITY,
    );
    if (Number.isFinite(flooredMs) && flooredMs < rawStartMs) {
      normalizedChallengeStartDate = new Date(flooredMs);
    }
  }

  const windowStartMs = normalizedChallengeStartDate.getTime();
  const windowEndMs = challenge.endDate ? new Date(challenge.endDate).getTime() : null;

  // Parse and normalize lifecycle metadata using the effective initial start date
  const parsedMeta = parsePropLifecycleMetadata(
    challenge.notes,
    challenge.account?.consistencyRate,
    {
      startingBalanceCents: challenge.startingBalanceCents,
      propFirm: challenge.propFirm,
      stage: challenge.stage,
      status: challenge.status,
      profitTargetCents: challenge.profitTargetCents,
      dailyLossLimitCents: challenge.dailyLossLimitCents,
      dailyLossLimitPct: challenge.dailyLossLimitPct,
      maxDrawdownCents: challenge.maxDrawdownCents,
      maxDrawdownPct: challenge.maxDrawdownPct,
      drawdownType: challenge.drawdownType,
      minTradingDays: challenge.minTradingDays,
      maxTradingDays: challenge.maxTradingDays,
      startDate: normalizedChallengeStartDate,
    },
  );

  // Ensure initial phase matches normalizedChallengeStartDate so same-day earlier trades reconcile
  const normalizedPhases = parsedMeta.phases.map((p, idx) => {
    if (idx === 0) {
      return {
        ...p,
        startDate: normalizedChallengeStartDate.toISOString(),
        startingBalanceCents: challenge.startingBalanceCents,
        profitTargetCents: challenge.profitTargetCents ?? p.profitTargetCents,
        dailyLossLimitCents: challenge.dailyLossLimitCents ?? p.dailyLossLimitCents,
        maxDrawdownCents: challenge.maxDrawdownCents ?? p.maxDrawdownCents,
        drawdownType: (challenge.drawdownType === "trailing" ? "trailing" : "static") as "static" | "trailing",
        minTradingDays: challenge.minTradingDays ?? p.minTradingDays,
        maxTradingDays: challenge.maxTradingDays ?? p.maxTradingDays,
      };
    }
    return p;
  });

  const activePhase =
    normalizedPhases.find((p) => p.id === parsedMeta.currentPhaseId) || normalizedPhases[0];
  const evalWindowStartMs = activePhase?.startDate
    ? new Date(activePhase.startDate).getTime()
    : windowStartMs;
  const evalWindowEndMs = activePhase?.endDate
    ? new Date(activePhase.endDate).getTime()
    : windowEndMs;

  // Detect concurrent challenges on the same account whose active window overlaps this challenge
  const overlappingSiblings: OverlappingChallengeInfo[] = siblingChallenges
    .filter((s) => {
      if (s.id === challenge.id) return false;
      if ((s.status || "").toLowerCase() === "expired") return false;
      const sStart = new Date(s.startDate).getTime();
      const sEnd = s.endDate ? new Date(s.endDate).getTime() : null;
      return intervalsOverlap(windowStartMs, windowEndMs, sStart, sEnd);
    })
    .map((s) => ({
      id: s.id,
      name: s.name,
      propFirm: s.propFirm,
      status: s.status,
      startDate: new Date(s.startDate).toISOString(),
      endDate: s.endDate ? new Date(s.endDate).toISOString() : null,
    }));

  const counts: PropReconciliationCounts = {
    totalAccountTrades: accountTrades.length,
    eligibleCount: 0,
    excludedBeforeStartCount: 0,
    excludedAfterEndCount: 0,
    excludedOpenCount: 0,
    excludedDraftPlannedCancelledCount: 0,
    excludedSyntheticCount: 0,
    excludedUnverifiedCount: 0,
    excludedAmbiguousOverlapCount: 0,
    excludedCount: 0,
  };

  const eligibleTradeObjects: DbTradeForReconcile[] = [];
  const eligibleTrades: ReconciledEligibleTradeSummary[] = [];
  const excludedTrades: ReconciledExcludedTradeSummary[] = [];

  for (const t of accountTrades) {
    const statusLower = (t.status || "").toLowerCase();
    const resolvedSymbol = t.instrumentSymbol || t.symbol || "Unknown";
    const baseExcluded = {
      id: t.id,
      symbol: resolvedSymbol,
      direction: t.direction,
      status: t.status,
      netPnlCents: t.netPnlCents,
      entryTime: t.entryTime ? new Date(t.entryTime).toISOString() : null,
      exitTime: t.exitTime ? new Date(t.exitTime).toISOString() : null,
    };

    if (t.isDraft || statusLower === "draft" || statusLower === "planned" || statusLower === "cancelled") {
      counts.excludedDraftPlannedCancelledCount++;
      counts.excludedCount++;
      excludedTrades.push({
        ...baseExcluded,
        reasonCode: "non_realized_status",
        reasonLabel: t.isDraft
          ? "Draft trade"
          : `${t.status.charAt(0).toUpperCase() + t.status.slice(1)} trade (not executed)`,
      });
      continue;
    }

    if (isSyntheticSampleTrade(t)) {
      counts.excludedSyntheticCount++;
      counts.excludedCount++;
      excludedTrades.push({
        ...baseExcluded,
        reasonCode: "synthetic_sample",
        reasonLabel: "Synthetic sample / isolation trade",
      });
      continue;
    }

    if (getTradeDisplayLifecycleAndOutcome(t as any).isQualitativeOnly) {
      counts.excludedUnverifiedCount++;
      counts.excludedCount++;
      excludedTrades.push({
        ...baseExcluded,
        reasonCode: "unverified_pnl",
        reasonLabel: "Qualitative-only historical outcome (no verified monetary P&L)",
      });
      continue;
    }

    if (hasUnverifiedEconomics(t)) {
      counts.excludedUnverifiedCount++;
      counts.excludedCount++;
      excludedTrades.push({
        ...baseExcluded,
        reasonCode: "unverified_pnl",
        reasonLabel: "Unverified instrument/FX conversion P&L",
      });
      continue;
    }

    if (statusLower === "open") {
      counts.excludedOpenCount++;
      counts.excludedCount++;
      excludedTrades.push({
        ...baseExcluded,
        reasonCode: "open_position",
        reasonLabel: "Open position (unrealized — included in floating checks only)",
      });
      continue;
    }

    if (!isRealizedChallengeTrade(t)) {
      counts.excludedDraftPlannedCancelledCount++;
      counts.excludedCount++;
      excludedTrades.push({
        ...baseExcluded,
        reasonCode: "non_realized_status",
        reasonLabel: `Non-realized status (${t.status})`,
      });
      continue;
    }

    // Check realized exit events against the active phase/challenge window
    const eventsInWindow = expandTradeIntoRealizedEvents(
      t as TradeForChallenge,
      evalWindowStartMs,
      evalWindowEndMs,
    );

    if (eventsInWindow.length === 0) {
      const effectiveMs = getEffectiveRealizedTimestampMs(t);
      if (effectiveMs !== null && evalWindowEndMs !== null && effectiveMs > evalWindowEndMs) {
        counts.excludedAfterEndCount++;
        counts.excludedCount++;
        excludedTrades.push({
          ...baseExcluded,
          reasonCode: "after_end",
          reasonLabel: "Closed after challenge window end date",
        });
      } else {
        counts.excludedBeforeStartCount++;
        counts.excludedCount++;
        excludedTrades.push({
          ...baseExcluded,
          reasonCode: "before_start",
          reasonLabel: "Closed before challenge start date",
        });
      }
      continue;
    }

    // Check overlapping concurrent challenge ambiguity on the same account
    const conflictingSiblings = overlappingSiblings.filter((sib) => {
      const sStart = new Date(sib.startDate).getTime();
      const sEnd = sib.endDate ? new Date(sib.endDate).getTime() : null;
      return eventsInWindow.some((ev) =>
        ev.timestampMs >= sStart && (sEnd === null || ev.timestampMs <= sEnd),
      );
    });

    if (conflictingSiblings.length > 0) {
      counts.excludedAmbiguousOverlapCount++;
      counts.excludedCount++;
      excludedTrades.push({
        ...baseExcluded,
        reasonCode: "overlapping_challenge",
        reasonLabel: formatOverlappingWindowLabel(conflictingSiblings),
      });
      continue;
    }

    const attributedPnlCents = eventsInWindow.reduce((sum, ev) => sum + ev.pnlCents, 0);
    counts.eligibleCount++;
    eligibleTradeObjects.push(t);
    eligibleTrades.push({
      id: t.id,
      symbol: resolvedSymbol,
      direction: t.direction,
      status: t.status,
      netPnlCents: t.netPnlCents,
      entryTime: t.entryTime ? new Date(t.entryTime).toISOString() : null,
      exitTime: t.exitTime ? new Date(t.exitTime).toISOString() : null,
      createdAt: new Date(t.createdAt).toISOString(),
      exitEventCount: eventsInWindow.length,
      attributedPnlCents,
    });
  }

  // Evaluate rules cleanly on unambiguous eligible realized trades (plus open trades if any)
  const openTradesForEval = accountTrades.filter((t) => {
    const s = (t.status || "").toLowerCase();
    return !t.isDraft && s === "open" && !isSyntheticSampleTrade(t) && !hasUnverifiedEconomics(t);
  });

  const metaForEval: PropLifecycleMetadata = {
    ...parsedMeta,
    phases: normalizedPhases,
  };

  const consistencyRule = activePhase?.rules.find((r) => r.ruleKey === "consistency");

  const metrics = evaluatePropChallenge(
    {
      id: challenge.id,
      name: challenge.name,
      propFirm: challenge.propFirm,
      stage: challenge.stage,
      status: challenge.status,
      startingBalanceCents: challenge.startingBalanceCents,
      profitTargetCents: challenge.profitTargetCents,
      dailyLossLimitCents: challenge.dailyLossLimitCents,
      dailyLossLimitPct: challenge.dailyLossLimitPct,
      maxDrawdownCents: challenge.maxDrawdownCents,
      maxDrawdownPct: challenge.maxDrawdownPct,
      drawdownType: challenge.drawdownType,
      // Always compute HWM fresh from chronological history (pass null so deleted/edited trades don't pin stale HWM)
      trailingHighWaterMarkCents: null,
      minTradingDays: challenge.minTradingDays,
      maxTradingDays: challenge.maxTradingDays,
      consistencyRuleType: consistencyRule ? "single_day_max" : "none",
      consistencyThresholdPct: consistencyRule?.config?.threshold
        ? Number(consistencyRule.config.threshold)
        : null,
      consistencyAction: consistencyRule?.config?.consistencyAction || "dilution_required",
      resetTimezone: challenge.resetTimezone,
      resetHour: challenge.resetHour,
      startDate: normalizedChallengeStartDate,
      endDate: challenge.endDate,
    },
    eligibleTradeObjects as unknown as TradeForChallenge[],
    now,
  );

  // Preserve manual firm dispute violations while letting evaluatePropLifecycle rebuild deterministic rule state cleanly
  const manualDisputeViolations = (metaForEval.violations || []).filter(
    (v) => v.severity === "dispute" || !v.id.startsWith("viol_auto_"),
  );
  const cleanMetaForEval: PropLifecycleMetadata = {
    ...metaForEval,
    violations: manualDisputeViolations,
  };

  const lifecycle = evaluatePropLifecycle(
    {
      id: challenge.id,
      propFirm: challenge.propFirm,
      resetTimezone: challenge.resetTimezone,
      resetHour: challenge.resetHour,
      startDate: normalizedChallengeStartDate,
      endDate: challenge.endDate,
    },
    cleanMetaForEval,
    [...eligibleTradeObjects, ...openTradesForEval] as unknown as TradeForLifecycle[],
    now,
  );

  const nextStatus = mapLifecycleStatusToDbStatus(challenge.status, lifecycle.status);
  const reconciledAt = now.toISOString();

  // Upsert deterministic reconciliation timeline event (idempotent across repeated runs)
  const reconcileEventId = `event_reconcile_summary_${challenge.id}`;
  const filteredEvents: PropLifecycleEvent[] = (lifecycle.events || []).filter(
    (ev) => ev.id !== reconcileEventId,
  );
  if (counts.eligibleCount > 0 || nextStatus !== challenge.status) {
    filteredEvents.push({
      id: reconcileEventId,
      timestamp: reconciledAt,
      type: "trade_milestone",
      title: "Historical Trade Reconciliation",
      description: `Reconciled ${counts.eligibleCount} eligible trade${counts.eligibleCount === 1 ? "" : "s"} (${counts.excludedCount} excluded) across ${metrics.tradingDaysCount} trading day${metrics.tradingDaysCount === 1 ? "" : "s"}. Balance: $${(metrics.currentBalanceCents / 100).toFixed(2)}.`,
      metadata: {
        eligibleCount: counts.eligibleCount,
        excludedCount: counts.excludedCount,
        reconciledBalanceCents: metrics.currentBalanceCents,
        status: nextStatus,
      },
    });
  }

  // Persist evaluated rule statuses back into activePhase.rules and deduplicated violations
  const updatedPhases = normalizedPhases.map((p) =>
    p.id === lifecycle.activePhase.id
      ? {
          ...lifecycle.activePhase,
          rules: lifecycle.rules,
        }
      : p,
  );

  const updatedMeta: PropLifecycleMetadata = {
    ...cleanMetaForEval,
    phases: updatedPhases,
    violations: lifecycle.violations,
    events: filteredEvents,
  };

  return {
    challengeId: challenge.id,
    accountId: challenge.accountId,
    accountName: challenge.account?.name || "Account",
    challengeName: challenge.name,
    propFirm: challenge.propFirm,
    windowStart: new Date(evalWindowStartMs).toISOString(),
    windowEnd: evalWindowEndMs !== null ? new Date(evalWindowEndMs).toISOString() : null,
    resetTimezone: challenge.resetTimezone || "America/New_York",
    resetHour: challenge.resetHour ?? 17,
    previousStatus: challenge.status,
    nextStatus,
    statusChanged: nextStatus !== challenge.status,
    startingBalanceCents: challenge.startingBalanceCents,
    reconciledBalanceCents: metrics.currentBalanceCents,
    netPnlCents: metrics.netProfitCents,
    highWaterMarkCents: metrics.highWaterMarkCents,
    tradingDaysCount: metrics.tradingDaysCount,
    tradeCount: counts.eligibleCount,
    counts,
    eligibleTrades,
    excludedTrades,
    overlappingChallenges: overlappingSiblings,
    metrics,
    lifecycle: {
      ...lifecycle,
      events: filteredEvents,
    },
    meta: updatedMeta,
    reconciledAt,
  };
}

/**
 * Preview reconciliation for a Prop Challenge without modifying the database.
 */
export async function previewPropChallengeReconciliation(
  userId: string,
  challengeId: string,
): Promise<PropReconciliationResult | null> {
  const challenge = await db.propChallenge.findFirst({
    where: { id: challengeId, userId },
    include: {
      account: {
        select: {
          id: true,
          name: true,
          currency: true,
          consistencyRate: true,
        },
      },
    },
  });

  if (!challenge) return null;

  const [accountTrades, siblings] = await Promise.all([
    findAccountTradesForReconcile(db, userId, challenge.accountId),
    db.propChallenge.findMany({
      where: {
        userId,
        accountId: challenge.accountId,
        id: { not: challenge.id },
        status: { not: "expired" },
      },
      select: {
        id: true,
        name: true,
        propFirm: true,
        status: true,
        startDate: true,
        endDate: true,
      },
    }),
  ]);

  const computed = computePropChallengeReconciliation(
    challenge as DbChallengeWithAccount,
    accountTrades as unknown as DbTradeForReconcile[],
    siblings,
  );

  const eligibleIdSet = new Set(computed.eligibleTrades.map((e) => e.id));
  const eligibleRawTrades = accountTrades.filter((t) => eligibleIdSet.has(t.id));
  const synced = await evaluateAndSyncChallengeRulebook(
    db,
    userId,
    challenge,
    eligibleRawTrades as any,
    accountTrades as any,
    { persistEvents: false, currentPhaseId: computed.meta.currentPhaseId },
  );

  if (challenge.activeRulebookVersionId) {
    computed.nextStatus =
      synced.evaluation.overallStatus === "in_progress"
        ? "active"
        : synced.evaluation.overallStatus === "pending_verification"
          ? challenge.status
          : synced.evaluation.overallStatus;
    computed.statusChanged = computed.nextStatus !== computed.previousStatus;
    computed.highWaterMarkCents = synced.evaluation.drawdownMonitor.highWaterMarkCents;
    computed.reconciledBalanceCents = synced.evaluation.drawdownMonitor.currentBalanceCents;
    computed.netPnlCents = synced.evaluation.targetMonitor.eligibleProfitCents;
    computed.tradingDaysCount = synced.evaluation.profitableDaysMonitor.completedQualifyingDays;
  }

  return {
    ...computed,
    rulebookEvaluation: synced.evaluation,
    payoutHistory: synced.payoutHistory,
    attestations: synced.attestations,
    ruleEvents: synced.ruleEvents,
    equitySnapshotsCount: synced.equitySnapshotsCount,
  };
}

/**
 * Atomically reconcile a single Prop Challenge from historical account trades inside `db.$transaction`.
 */
export async function reconcilePropChallengeFromHistory(
  userId: string,
  challengeId: string,
): Promise<PropReconciliationResult | null> {
  const result = await db.$transaction(async (tx) => {
    const challenge = await tx.propChallenge.findFirst({
      where: { id: challengeId, userId },
      include: {
        account: {
          select: {
            id: true,
            name: true,
            currency: true,
            consistencyRate: true,
          },
        },
      },
    });

    if (!challenge) return null;

    const [accountTrades, siblings] = await Promise.all([
      findAccountTradesForReconcile(tx, userId, challenge.accountId),
      tx.propChallenge.findMany({
        where: {
          userId,
          accountId: challenge.accountId,
          id: { not: challenge.id },
          status: { not: "expired" },
        },
        select: {
          id: true,
          name: true,
          propFirm: true,
          status: true,
          startDate: true,
          endDate: true,
        },
      }),
    ]);

    const computed = computePropChallengeReconciliation(
      challenge as DbChallengeWithAccount,
      accountTrades as unknown as DbTradeForReconcile[],
      siblings,
    );

    const eligibleIdSet = new Set(computed.eligibleTrades.map((e) => e.id));
    const eligibleRawTrades = accountTrades.filter((t) => eligibleIdSet.has(t.id));
    const synced = await evaluateAndSyncChallengeRulebook(
      tx,
      userId,
      challenge,
      eligibleRawTrades as any,
      accountTrades as any,
      { persistEvents: true, currentPhaseId: computed.meta.currentPhaseId },
    );

    if (challenge.activeRulebookVersionId) {
      computed.nextStatus =
        synced.evaluation.overallStatus === "in_progress"
          ? "active"
          : synced.evaluation.overallStatus === "pending_verification"
            ? challenge.status
            : synced.evaluation.overallStatus;
      computed.statusChanged = computed.nextStatus !== computed.previousStatus;
      computed.highWaterMarkCents = synced.evaluation.drawdownMonitor.highWaterMarkCents;
      computed.reconciledBalanceCents = synced.evaluation.drawdownMonitor.currentBalanceCents;
      computed.netPnlCents = synced.evaluation.targetMonitor.eligibleProfitCents;
      computed.tradingDaysCount = synced.evaluation.profitableDaysMonitor.completedQualifyingDays;
    }

    const serializedNotes = serializePropLifecycleMetadata(computed.meta);

    await tx.propChallenge.update({
      where: { id: challenge.id },
      data: {
        status: computed.nextStatus,
        trailingHighWaterMarkCents: computed.highWaterMarkCents,
        notes: serializedNotes,
      },
    });

    return {
      ...computed,
      rulebookEvaluation: synced.evaluation,
      payoutHistory: synced.payoutHistory,
      attestations: synced.attestations,
      ruleEvents: synced.ruleEvents,
      equitySnapshotsCount: synced.equitySnapshotsCount,
    };
  });

  if (result) {
    invalidateCache(`prop-challenges:${userId}`);
    invalidateCache(`dashboard:${userId}`);
    invalidateCache(`accounts:${userId}`);
    invalidateCache(`analytics:${userId}`);
  }

  return result;
}

/**
 * Reconcile all non-expired Prop Challenges linked to an account.
 * Safe to call after trade creation, execution edits, deletion, archival/restore, CSV imports, or broker sync.
 */
export async function reconcilePropChallengesForAccount(
  userId: string,
  accountId: string | null | undefined,
): Promise<PropReconciliationResult[]> {
  if (!accountId) return [];

  const challenges = await db.propChallenge.findMany({
    where: {
      userId,
      accountId,
      status: { not: "expired" },
    },
    select: { id: true },
  });

  if (challenges.length === 0) return [];

  const results: PropReconciliationResult[] = [];
  for (const ch of challenges) {
    const res = await reconcilePropChallengeFromHistory(userId, ch.id);
    if (res) results.push(res);
  }
  return results;
}
