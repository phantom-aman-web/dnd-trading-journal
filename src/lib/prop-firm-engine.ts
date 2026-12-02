/**
 * DnD — Prop Firm Challenge & Funded Account Rule Engine
 * Evaluates prop firm rules (profit target, daily loss limit with timezone reset,
 * static/trailing drawdown, minimum trading days, consistency) using server-authoritative
 * trade execution data.
 */

import { hasUnverifiedEconomics } from "@/lib/instrument-bridge";

export interface PropChallengeConfig {
  id?: string;
  name?: string;
  propFirm?: string;
  stage?: string;
  status?: string;
  startingBalanceCents: number;
  profitTargetCents?: number | null;
  dailyLossLimitCents?: number | null;
  dailyLossLimitPct?: number | null;
  maxDrawdownCents?: number | null;
  maxDrawdownPct?: number | null;
  drawdownType?: string; // "static" | "trailing"
  trailingHighWaterMarkCents?: number | null;
  minTradingDays?: number | null;
  maxTradingDays?: number | null;
  consistencyRuleType?: "single_day_max" | "daily_pnl_consistency" | "none";
  consistencyThresholdPct?: number | null; // e.g. 50 (max 50% profit from single day)
  consistencyAction?: ConsistencyAction;
  resetTimezone?: string; // e.g. "America/New_York", "UTC", "Europe/London"
  resetHour?: number; // 0-23, e.g. 17 for 5:00 PM New York
  startDate: string | Date;
  endDate?: string | Date | null;
}

export type ConsistencyAction =
  | "warning"
  | "dilution_required"
  | "payout_restricted"
  | "hard_breach"
  | "soft_rule"; // backward compatible alias for dilution_required

export interface ChallengeMetadata {
  userNotes: string;
  consistencyRuleType: "single_day_max" | "daily_pnl_consistency" | "none";
  consistencyThresholdPct: number | null;
  consistencyAction: ConsistencyAction;
}

export function parseChallengeMetadata(
  rawNotes: string | null | undefined,
  accountConsistencyRate?: number | null,
): ChallengeMetadata {
  const normalizedRate = accountConsistencyRate != null
    ? (accountConsistencyRate > 1 ? Math.round(accountConsistencyRate) : Math.round(accountConsistencyRate * 100))
    : null;

  const fallback: ChallengeMetadata = {
    userNotes: "",
    consistencyRuleType: normalizedRate ? "single_day_max" : "none",
    consistencyThresholdPct: normalizedRate,
    consistencyAction: "soft_rule",
  };

  if (!rawNotes || typeof rawNotes !== "string") {
    return fallback;
  }

  const trimmed = rawNotes.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null) {
        let action: ConsistencyAction = "soft_rule";
        if (
          parsed.consistencyAction === "warning" ||
          parsed.consistencyAction === "dilution_required" ||
          parsed.consistencyAction === "payout_restricted" ||
          parsed.consistencyAction === "hard_breach" ||
          parsed.consistencyAction === "soft_rule"
        ) {
          action = parsed.consistencyAction;
        }

        return {
          userNotes: typeof parsed.userNotes === "string" ? parsed.userNotes : "",
          consistencyRuleType:
            parsed.consistencyRuleType === "single_day_max" ||
              parsed.consistencyRuleType === "daily_pnl_consistency" ||
              parsed.consistencyRuleType === "none"
              ? parsed.consistencyRuleType
              : fallback.consistencyRuleType,
          consistencyThresholdPct: (() => {
            const val =
              parsed.consistencyThresholdPct != null && !isNaN(Number(parsed.consistencyThresholdPct))
                ? Number(parsed.consistencyThresholdPct)
                : fallback.consistencyThresholdPct;
            if (val != null && val > 100) {
              return val <= 10000 ? Math.round(val / 100) : 50;
            }
            return val;
          })(),
          consistencyAction: action,
        };
      }
    } catch {
      return { ...fallback, userNotes: trimmed };
    }
  }

  return { ...fallback, userNotes: trimmed };
}

export function serializeChallengeMetadata(
  meta: Partial<ChallengeMetadata>,
  existingRaw?: string | null,
  accountConsistencyRate?: number | null,
): string {
  const current = parseChallengeMetadata(existingRaw, accountConsistencyRate);
  const updated: ChallengeMetadata = {
    userNotes: meta.userNotes !== undefined ? meta.userNotes : current.userNotes,
    consistencyRuleType: meta.consistencyRuleType !== undefined ? meta.consistencyRuleType : current.consistencyRuleType,
    consistencyThresholdPct: meta.consistencyThresholdPct !== undefined ? meta.consistencyThresholdPct : current.consistencyThresholdPct,
    consistencyAction: meta.consistencyAction !== undefined ? meta.consistencyAction : current.consistencyAction,
  };

  return JSON.stringify({
    __format: "alphapips_challenge_meta_v1",
    userNotes: updated.userNotes,
    consistencyRuleType: updated.consistencyRuleType,
    consistencyThresholdPct: updated.consistencyThresholdPct,
    consistencyAction: updated.consistencyAction,
  });
}

export interface TradeExecutionForChallenge {
  id?: string;
  kind: string; // "entry" | "exit"
  price: string | number;
  quantity: string | number;
  timestamp: string | Date;
}

export interface TradeForChallenge {
  id: string;
  netPnlCents: number;
  grossPnlCents?: number | null;
  direction?: string | null;
  entryPriceAvg?: string | null;
  entryTime: string | Date | null;
  exitTime: string | Date | null;
  status: string; // "open" | "closed" | "planned" | "draft"
  isDraft?: boolean;
  tagsJson?: string | null;
  notes?: string | null;
  setupJson?: string | null;
  executions?: TradeExecutionForChallenge[];
}

export interface ChronologicalRealizedEvent {
  tradeId: string;
  timestamp: Date;
  timestampMs: number;
  pnlCents: number;
  isFinalTradeEvent: boolean;
}

/**
 * Expands a realized/partially-closed trade into chronological realized P&L events.
 * When multi-leg exit executions exist, attributes each exit slice to its own exit
 * execution timestamp (never dumping multi-day partial exits onto a single entry/exit date),
 * while guaranteeing exact integer-cent conservation: sum(all slices) === trade.netPnlCents.
 */
export function expandTradeIntoRealizedEvents(
  trade: Pick<
    TradeForChallenge,
    "id" | "netPnlCents" | "grossPnlCents" | "direction" | "entryPriceAvg" | "entryTime" | "exitTime" | "executions"
  >,
  windowStartMs = 0,
  windowEndMs: number | null = null,
): ChronologicalRealizedEvent[] {
  const execs = Array.isArray(trade.executions) ? trade.executions : [];
  const exitExecs = execs
    .filter((e) => e.kind === "exit" && e.timestamp)
    .map((e) => ({
      ...e,
      ts: new Date(e.timestamp),
      qty: Number(e.quantity) || 0,
      px: Number(e.price) || 0,
    }))
    .filter((e) => !isNaN(e.ts.getTime()) && e.qty > 0)
    .sort((a, b) => a.ts.getTime() - b.ts.getTime());

  if (exitExecs.length === 0) {
    const fallbackRaw = trade.exitTime ?? trade.entryTime;
    if (!fallbackRaw) return [];
    const ts = new Date(fallbackRaw);
    const ms = ts.getTime();
    if (isNaN(ms) || ms < windowStartMs) return [];
    if (windowEndMs !== null && Number.isFinite(windowEndMs) && ms > windowEndMs) return [];
    return [
      {
        tradeId: trade.id,
        timestamp: ts,
        timestampMs: ms,
        pnlCents: trade.netPnlCents,
        isFinalTradeEvent: true,
      },
    ];
  }

  // Compute average entry price from entry fills or denormalized entryPriceAvg
  const entryExecs = execs.filter((e) => e.kind === "entry");
  let entryQtySum = 0;
  let entryWeightedSum = 0;
  for (const e of entryExecs) {
    const q = Number(e.quantity) || 0;
    const p = Number(e.price) || 0;
    if (q > 0 && p > 0) {
      entryQtySum += q;
      entryWeightedSum += q * p;
    }
  }
  const avgEntry =
    entryQtySum > 0
      ? entryWeightedSum / entryQtySum
      : trade.entryPriceAvg
        ? Number(trade.entryPriceAvg) || 0
        : 0;
  const dirSign = (trade.direction || "").toLowerCase() === "short" ? -1 : 1;

  const rawMoves = exitExecs.map((e) =>
    avgEntry > 0 && e.px > 0 ? (e.px - avgEntry) * dirSign * e.qty : 0,
  );
  const sumRawMove = rawMoves.reduce((a, b) => a + b, 0);
  const totalExitQty = exitExecs.reduce((a, b) => a + b.qty, 0);

  const grossCents =
    typeof trade.grossPnlCents === "number" && Number.isFinite(trade.grossPnlCents)
      ? trade.grossPnlCents
      : trade.netPnlCents;
  const totalCostsCents = grossCents - trade.netPnlCents;

  const allocatedSlices: number[] = [];
  if (Math.abs(sumRawMove) > 1e-9 && grossCents !== 0) {
    let grossAssigned = 0;
    let costAssigned = 0;
    for (let i = 0; i < exitExecs.length; i++) {
      const isLast = i === exitExecs.length - 1;
      const sliceGross = isLast
        ? grossCents - grossAssigned
        : Math.round(grossCents * (rawMoves[i] / sumRawMove));
      const sliceCost = isLast
        ? totalCostsCents - costAssigned
        : totalExitQty > 0
          ? Math.round(totalCostsCents * (exitExecs[i].qty / totalExitQty))
          : 0;
      grossAssigned += sliceGross;
      costAssigned += sliceCost;
      allocatedSlices.push(sliceGross - sliceCost);
    }
  } else {
    let assigned = 0;
    for (let i = 0; i < exitExecs.length; i++) {
      const isLast = i === exitExecs.length - 1;
      const sliceNet = isLast
        ? trade.netPnlCents - assigned
        : totalExitQty > 0
          ? Math.round(trade.netPnlCents * (exitExecs[i].qty / totalExitQty))
          : 0;
      assigned += sliceNet;
      allocatedSlices.push(sliceNet);
    }
  }

  const out: ChronologicalRealizedEvent[] = [];
  for (let i = 0; i < exitExecs.length; i++) {
    const ts = exitExecs[i].ts;
    const ms = ts.getTime();
    if (ms < windowStartMs) continue;
    if (windowEndMs !== null && Number.isFinite(windowEndMs) && ms > windowEndMs) continue;
    out.push({
      tradeId: trade.id,
      timestamp: ts,
      timestampMs: ms,
      pnlCents: allocatedSlices[i],
      isFinalTradeEvent: i === exitExecs.length - 1,
    });
  }
  return out;
}

export function isSyntheticSampleTrade(t: { tagsJson?: string | null; notes?: string | null }): boolean {
  if (t.tagsJson) {
    try {
      const tags = typeof t.tagsJson === "string" ? JSON.parse(t.tagsJson) : t.tagsJson;
      if (Array.isArray(tags)) {
        if (tags.includes("synthetic_sample") || tags.includes("apex_repair_isolation")) return true;
      }
    } catch {
      if (t.tagsJson.includes("synthetic_sample") || t.tagsJson.includes("apex_repair_isolation")) return true;
    }
  }
  if (t.notes && (t.notes.includes("SYNTHETIC_SAMPLE") || t.notes.includes("apex_repair_isolation"))) {
    return true;
  }
  return false;
}

export interface PropChallengeMetrics {
  startingBalanceCents: number;
  currentBalanceCents: number;
  netProfitCents: number;
  profitTargetCents: number | null;
  profitTargetProgressPct: number | null;
  profitTargetReached: boolean;
  remainingProfitTargetCents: number | null;

  // Execution & Performance Statistics
  tradeCount: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  winRate: number; // percentage (e.g. 72.7)
  profitFactor: number | string | null;

  // Daily Loss
  dailyLossLimitCents: number | null;
  todayPnlCents: number;
  todayLossCents: number;
  remainingDailyLossCents: number | null;
  dailyLossUsedPct: number | null;
  dailyLossBreached: boolean;
  cycleResetTime: string;

  // Max Drawdown
  maxDrawdownLimitCents: number | null;
  drawdownType: "static" | "trailing";
  highWaterMarkCents: number;
  currentDrawdownCents: number;
  remainingDrawdownCents: number | null;
  drawdownUsedPct: number | null;
  drawdownBreached: boolean;

  // Trading Days & Duration
  minTradingDays: number | null;
  maxTradingDays: number | null;
  tradingDaysCount: number;
  minDaysMet: boolean;
  daysRemaining: number | null;

  // Consistency (single day max profit rule or custom)
  consistencyRuleType: "single_day_max" | "daily_pnl_consistency" | "none";
  consistencyThresholdPct: number | null;
  consistencyAction: ConsistencyAction;
  bestDayProfitCents: number;
  bestDayPctOfTotal: number | null;
  consistencyBreached: boolean;
  consistencyStatus: "satisfied" | "at_risk" | "breached" | "unconfigured";

  // Aggregate Status
  status: "safe" | "approaching_limit" | "at_risk" | "breached" | "passed";
  statusReason: string;
}

/**
 * Returns a key representing the trading day cycle for a given date in the target timezone & reset hour.
 * A trading day starting at resetHour:00 on day D runs until resetHour:00 on day D+1.
 */
export function getTradingCycleKey(
  date: Date,
  timezone = "America/New_York",
  resetHour = 17
): string {
  // Format the date into year, month, day, hour in the given timezone
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  let year = "";
  let month = "";
  let day = "";
  let hour = 0;

  for (const part of parts) {
    if (part.type === "year") year = part.value;
    if (part.type === "month") month = part.value;
    if (part.type === "day") day = part.value;
    if (part.type === "hour") hour = parseInt(part.value, 10);
  }

  // If the local hour in the timezone is < resetHour, it belongs to the cycle that started yesterday
  const localDate = new Date(`${year}-${month}-${day}T12:00:00Z`);
  if (hour < resetHour) {
    localDate.setUTCDate(localDate.getUTCDate() - 1);
  }

  const cycleYear = localDate.getUTCFullYear();
  const cycleMonth = String(localDate.getUTCMonth() + 1).padStart(2, "0");
  const cycleDay = String(localDate.getUTCDate()).padStart(2, "0");

  return `${cycleYear}-${cycleMonth}-${cycleDay}`;
}

export function isRealizedChallengeTrade(t: {
  status?: string | null;
  isDraft?: boolean | null;
  tagsJson?: string | null;
  notes?: string | null;
  setupJson?: string | null;
}): boolean {
  if (t.isDraft) return false;
  const s = (t.status || "").toLowerCase();
  if (s === "planned" || s === "draft" || s === "open" || s === "cancelled") {
    return false;
  }
  if (isSyntheticSampleTrade(t) || hasUnverifiedEconomics(t)) return false;
  return true;
}

export function evaluatePropChallenge(
  config: PropChallengeConfig,
  trades: TradeForChallenge[],
  now = new Date()
): PropChallengeMetrics {
  const startMs = new Date(config.startDate).getTime();
  const endMs = config.endDate ? new Date(config.endDate).getTime() : null;
  const timezone = config.resetTimezone || "America/New_York";
  const resetHour = config.resetHour ?? 17;
  const drawdownType = (config.drawdownType === "trailing" ? "trailing" : "static") as "static" | "trailing";

  // Filter realized trades within the challenge window (excluding open, drafts, planned, cancelled, and synthetic sample records)
  const realizedTrades = trades.filter((t) => isRealizedChallengeTrade(t));

  // Expand into chronological exit events (supports multi-day partial exits cleanly)
  const allEvents: ChronologicalRealizedEvent[] = [];
  const validTradeIds = new Set<string>();
  for (const t of realizedTrades) {
    const events = expandTradeIntoRealizedEvents(t, startMs, endMs);
    if (events.length > 0) {
      validTradeIds.add(t.id);
      allEvents.push(...events);
    }
  }
  allEvents.sort((a, b) => a.timestampMs - b.timestampMs);

  const validTrades = realizedTrades.filter((t) => validTradeIds.has(t.id));

  // Calculate Starting & Current Balance chronologically
  const startingBalanceCents = config.startingBalanceCents;
  let currentBalanceCents = startingBalanceCents;
  let highWaterMarkCents = Math.max(
    startingBalanceCents,
    config.trailingHighWaterMarkCents ?? startingBalanceCents,
  );
  let lowestBalanceCents = startingBalanceCents;
  let maxObservedDrawdownCents = 0;

  // Track daily P&L by cycle
  const dailyPnlMap = new Map<string, number>();
  const tradingDayKeys = new Set<string>();

  for (const ev of allEvents) {
    const cycleKey = getTradingCycleKey(ev.timestamp, timezone, resetHour);
    tradingDayKeys.add(cycleKey);

    const prevDaily = dailyPnlMap.get(cycleKey) || 0;
    dailyPnlMap.set(cycleKey, prevDaily + ev.pnlCents);

    currentBalanceCents += ev.pnlCents;
    if (currentBalanceCents > highWaterMarkCents) {
      highWaterMarkCents = currentBalanceCents;
    }
    if (currentBalanceCents < lowestBalanceCents) {
      lowestBalanceCents = currentBalanceCents;
    }
    const stepDrawdown =
      drawdownType === "trailing"
        ? Math.max(0, highWaterMarkCents - currentBalanceCents)
        : Math.max(0, startingBalanceCents - currentBalanceCents);
    if (stepDrawdown > maxObservedDrawdownCents) {
      maxObservedDrawdownCents = stepDrawdown;
    }
  }

  const netProfitCents = currentBalanceCents - startingBalanceCents;

  // Effective Limits
  const profitTargetCents = config.profitTargetCents ?? null;

  let dailyLossLimitCents: number | null = null;
  if (config.dailyLossLimitCents) {
    dailyLossLimitCents = config.dailyLossLimitCents;
  } else if (config.dailyLossLimitPct && config.dailyLossLimitPct > 0) {
    dailyLossLimitCents = Math.round(startingBalanceCents * (config.dailyLossLimitPct / 100));
  }

  let maxDrawdownLimitCents: number | null = null;
  if (config.maxDrawdownCents) {
    maxDrawdownLimitCents = config.maxDrawdownCents;
  } else if (config.maxDrawdownPct && config.maxDrawdownPct > 0) {
    maxDrawdownLimitCents = Math.round(startingBalanceCents * (config.maxDrawdownPct / 100));
  }

  // Today's Trading Cycle Metrics + Historical Daily Loss Breach Detection
  const currentCycleKey = getTradingCycleKey(now, timezone, resetHour);
  const todayPnlCents = dailyPnlMap.get(currentCycleKey) || 0;
  const todayLossCents = todayPnlCents < 0 ? Math.abs(todayPnlCents) : 0;

  let worstDailyLossCents = todayLossCents;
  for (const dayPnl of dailyPnlMap.values()) {
    if (dayPnl < 0 && Math.abs(dayPnl) > worstDailyLossCents) {
      worstDailyLossCents = Math.abs(dayPnl);
    }
  }

  let dailyLossUsedPct: number | null = null;
  let dailyLossBreached = false;
  if (dailyLossLimitCents && dailyLossLimitCents > 0) {
    dailyLossUsedPct = Math.round((todayLossCents / dailyLossLimitCents) * 100);
    dailyLossBreached = worstDailyLossCents >= dailyLossLimitCents;
  }

  // Drawdown Calculation
  let currentDrawdownCents = 0;
  if (drawdownType === "trailing") {
    currentDrawdownCents = Math.max(0, highWaterMarkCents - currentBalanceCents);
  } else {
    currentDrawdownCents = Math.max(0, startingBalanceCents - currentBalanceCents);
  }

  let drawdownUsedPct: number | null = null;
  let drawdownBreached = false;
  if (maxDrawdownLimitCents && maxDrawdownLimitCents > 0) {
    drawdownUsedPct = Math.round((currentDrawdownCents / maxDrawdownLimitCents) * 100);
    drawdownBreached =
      currentDrawdownCents >= maxDrawdownLimitCents ||
      maxObservedDrawdownCents >= maxDrawdownLimitCents;
  }

  // Profit Target Progress
  let profitTargetProgressPct: number | null = null;
  let profitTargetReached = false;
  if (profitTargetCents && profitTargetCents > 0) {
    profitTargetProgressPct = Math.round((netProfitCents / profitTargetCents) * 100);
    profitTargetReached = netProfitCents >= profitTargetCents;
  }

  // Execution & Performance Statistics
  const tradeCount = validTrades.length;
  let winCount = 0;
  let lossCount = 0;
  let breakevenCount = 0;
  let grossWinCents = 0;
  let grossLossCents = 0;

  for (const t of validTrades) {
    if (t.netPnlCents > 0 || t.status === "win" || t.status === "partial_win") {
      winCount++;
      grossWinCents += Math.max(0, t.netPnlCents);
    } else if (t.netPnlCents < 0 || t.status === "loss" || t.status === "partial_loss") {
      lossCount++;
      grossLossCents += Math.abs(t.netPnlCents);
    } else {
      breakevenCount++;
    }
  }

  // Authoritative Win Rate: wins / (wins + losses), excluding breakeven trades from denominator (§22 / DEF-009)
  const decisiveCount = winCount + lossCount;
  const winRate = decisiveCount > 0 ? Math.round((winCount / decisiveCount) * 1000) / 10 : 0;
  const profitFactor = grossLossCents > 0
    ? Math.round((grossWinCents / grossLossCents) * 100) / 100
    : grossWinCents > 0
      ? "Infinity"
      : null;

  const remainingProfitTargetCents = profitTargetCents !== null
    ? Math.max(0, profitTargetCents - netProfitCents)
    : null;

  // Trading Days & Duration
  const tradingDaysCount = tradingDayKeys.size;
  const minTradingDays = config.minTradingDays ?? null;
  const minDaysMet = minTradingDays ? tradingDaysCount >= minTradingDays : true;
  const maxTradingDays = config.maxTradingDays ?? null;
  const daysRemaining = maxTradingDays !== null
    ? Math.max(0, maxTradingDays - tradingDaysCount)
    : null;

  // Consistency Metric (Single-day profit dominance or configured rule)
  const consistencyRuleType = config.consistencyRuleType ?? (config.consistencyThresholdPct ? "single_day_max" : "none");
  let rawConsistencyThreshold = config.consistencyThresholdPct ?? null;
  if (rawConsistencyThreshold != null && rawConsistencyThreshold > 100) {
    if (rawConsistencyThreshold <= 10000) {
      rawConsistencyThreshold = Math.round(rawConsistencyThreshold / 100);
    } else {
      rawConsistencyThreshold = 50;
    }
  }
  const consistencyThresholdPct = rawConsistencyThreshold;

  let bestDayProfitCents = 0;
  for (const dayPnl of dailyPnlMap.values()) {
    if (dayPnl > bestDayProfitCents) {
      bestDayProfitCents = dayPnl;
    }
  }

  let bestDayPctOfTotal: number | null = null;
  if (netProfitCents > 0 && bestDayProfitCents > 0) {
    bestDayPctOfTotal = Math.min(100, Math.max(0, Math.round((bestDayProfitCents / netProfitCents) * 100)));
  }

  let consistencyBreached = false;
  let consistencyStatus: "satisfied" | "at_risk" | "breached" | "unconfigured" = "unconfigured";

  if (consistencyRuleType !== "none" && consistencyThresholdPct != null && consistencyThresholdPct > 0) {
    if (bestDayPctOfTotal !== null) {
      if (bestDayPctOfTotal > consistencyThresholdPct) {
        consistencyBreached = true;
        consistencyStatus = "breached";
      } else if (bestDayPctOfTotal >= consistencyThresholdPct * 0.85) {
        consistencyStatus = "at_risk";
      } else {
        consistencyStatus = "satisfied";
      }
    } else {
      consistencyStatus = "satisfied";
    }
  }

  const consistencyAction = config.consistencyAction ?? "dilution_required";

  // Determine Overall Status
  let status: "safe" | "approaching_limit" | "at_risk" | "breached" | "passed" = "safe";
  let statusReason = "All challenge parameters within normal boundaries.";

  if (dailyLossBreached) {
    status = "breached";
    statusReason = `Daily loss limit of $${((dailyLossLimitCents || 0) / 100).toFixed(2)} was breached.`;
  } else if (drawdownBreached) {
    status = "breached";
    statusReason = `Maximum ${drawdownType} drawdown limit of $${((maxDrawdownLimitCents || 0) / 100).toFixed(2)} was breached.`;
  } else if (consistencyBreached && consistencyAction === "hard_breach") {
    status = "breached";
    statusReason = `Consistency rule hard breach: single-day profit made up ${bestDayPctOfTotal}% of total profit (exceeded ${consistencyThresholdPct}% limit). Challenge failed.`;
  } else if (profitTargetReached && minDaysMet) {
    if (consistencyBreached) {
      if (consistencyAction === "warning") {
        status = "passed";
        statusReason = `Target profit achieved, minimum trading days fulfilled. (Note: Single-day profit concentration was ${bestDayPctOfTotal}% vs ${consistencyThresholdPct}% informational limit).`;
      } else if (consistencyAction === "payout_restricted") {
        status = "at_risk";
        statusReason = `Profit target achieved, but passing and payout eligibility restricted due to profit concentration (${bestDayPctOfTotal}% vs ${consistencyThresholdPct}% limit).`;
      } else {
        // dilution_required / soft_rule
        status = "at_risk";
        statusReason = `Profit target achieved, but single-day profit (${bestDayPctOfTotal}%) exceeds consistency limit (${consistencyThresholdPct}%). Dilution required: continue trading on subsequent days to dilute and satisfy consistency.`;
      }
    } else {
      status = "passed";
      statusReason = "Target profit achieved, minimum trading days fulfilled, and rules respected.";
    }
  } else if (consistencyBreached) {
    if (consistencyAction === "warning") {
      status = "safe";
      statusReason = `Parameters within normal boundaries. Note: Single-day profit reached ${bestDayPctOfTotal}% of total (informational warning).`;
    } else {
      status = "at_risk";
      statusReason = `Single-day profit makes up ${bestDayPctOfTotal}% of total profit (exceeds ${consistencyThresholdPct}% consistency limit). Additional trading days required to dilute best day.`;
    }
  } else if (
    (dailyLossUsedPct !== null && dailyLossUsedPct >= 90) ||
    (drawdownUsedPct !== null && drawdownUsedPct >= 90) ||
    consistencyStatus === "at_risk"
  ) {
    status = "at_risk";
    statusReason = consistencyStatus === "at_risk"
      ? `Approaching consistency limit: single-day profit is ${bestDayPctOfTotal}% (threshold: ${consistencyThresholdPct}%).`
      : "Critical: Within 10% of maximum loss or drawdown boundary.";
  } else if (
    (dailyLossUsedPct !== null && dailyLossUsedPct >= 75) ||
    (drawdownUsedPct !== null && drawdownUsedPct >= 75)
  ) {
    status = "approaching_limit";
    statusReason = "Caution: More than 75% of allowable risk buffer consumed.";
  }

  const remainingDailyLossCents =
    dailyLossLimitCents !== null ? Math.max(0, dailyLossLimitCents - todayLossCents) : null;
  const remainingDrawdownCents =
    maxDrawdownLimitCents !== null ? Math.max(0, maxDrawdownLimitCents - currentDrawdownCents) : null;

  return {
    startingBalanceCents,
    currentBalanceCents,
    netProfitCents,
    profitTargetCents,
    profitTargetProgressPct,
    profitTargetReached,
    remainingProfitTargetCents,
    tradeCount,
    winCount,
    lossCount,
    breakevenCount,
    winRate,
    profitFactor,
    dailyLossLimitCents,
    todayPnlCents,
    todayLossCents,
    remainingDailyLossCents,
    dailyLossUsedPct,
    dailyLossBreached,
    cycleResetTime: `${String(resetHour).padStart(2, "0")}:00 ${timezone}`,
    maxDrawdownLimitCents,
    drawdownType,
    highWaterMarkCents,
    currentDrawdownCents,
    remainingDrawdownCents,
    drawdownUsedPct,
    drawdownBreached,
    minTradingDays,
    maxTradingDays,
    tradingDaysCount,
    minDaysMet,
    daysRemaining,
    consistencyRuleType,
    consistencyThresholdPct,
    consistencyAction,
    bestDayProfitCents,
    bestDayPctOfTotal,
    consistencyBreached,
    consistencyStatus,
    status,
    statusReason,
  };
}

