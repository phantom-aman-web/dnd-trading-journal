/**
 * AlphaPips — Central Prop Firm Rulebook Compliance, Monitoring & Payout Evaluator
 *
 * Pure, deterministic evaluation engine. Never fabricates missing data:
 * distinguishes `satisfied`, `at_risk`, `breached`, `not_yet_satisfied`,
 * `pending_verification`, `unverifiable`, and `not_applicable` explicitly.
 */

import Decimal from "decimal.js";
import {
  expandTradeIntoRealizedEvents,
  getTradingCycleKey,
  isRealizedChallengeTrade,
  isSyntheticSampleTrade,
  type TradeExecutionForChallenge,
} from "../prop-firm-engine";
import { hasUnverifiedEconomics, parseInitialRiskSnapshot, resolveQuoteToAccountConversion, toInstrumentEconomics } from "../instrument-bridge";
import { resolveInstrument } from "../instrument-catalog";
import { getZonedDateTimeParts } from "../trading-session";
import {
  RULE_STATE_LABELS,
  type DayProfitabilityEntry,
  type EvaluatedPayoutDashboard,
  type EvaluatedRuleResult,
  type PropDailyLossRefBasis,
  type PropEvalBasis,
  type PropPayoutConfigSpec,
  type PropRulebookRuleSpec,
  type RulebookEvaluationResult,
  type RulebookPhaseSpec,
  type RuleEvaluationState,
  type RuleEventDraft,
  type UnresolvedRuleItem,
} from "./types";

export interface TradeForRuleEval {
  id: string;
  instrumentSymbol: string;
  market?: string | null;
  direction?: string | null;
  entryPriceAvg?: string | null;
  exitPriceAvg?: string | null;
  grossPnlCents?: number | null;
  netPnlCents: number;
  feesCents?: number | null;
  commissionCents?: number | null;
  swapCents?: number | null;
  entryTime: string | Date | null;
  exitTime: string | Date | null;
  stopPlacedAt?: string | Date | null;
  tradeIdeaId?: string | null;
  status: string;
  isDraft?: boolean;
  positionSize?: string | number | null;
  plannedRiskAmountCents?: number | null;
  newsEvent?: string | null;
  tagsJson?: string | null;
  notes?: string | null;
  setupJson?: string | null;
  executions?: Array<TradeExecutionForChallenge & { id?: string }>;
}

export interface EquitySnapshotInput {
  id?: string;
  recordedAt: string | Date;
  balanceCents: number;
  equityCents: number;
  floatingPnlCents?: number;
  openVolumeLots?: number | null;
  openPositionsCount?: number | null;
  source?: string;
  isVerified?: boolean;
}

export interface NewsEventInput {
  id: string;
  title: string;
  currency: string;
  impact: string; // high | medium | low | holiday | unknown
  scheduledAtUtc: string | Date | null;
  isConfirmed?: boolean;
  isAllDay?: boolean;
  isTentative?: boolean;
}

export interface PayoutInput {
  id: string;
  payoutNumber?: number;
  cycleNumber?: number;
  status: string; // eligible | requested | approved | rejected | paid
  grossEligibleProfitCents: number;
  requestedGrossCents: number;
  appliedSplitPct: number;
  firmShareCents: number;
  traderShareCents: number;
  requestedAt: string | Date;
  processedAt?: string | Date | null;
}

export interface AttestationInput {
  ruleId: string;
  ruleKey: string;
  status: string;
  notes?: string | null;
  attestedAt?: string | Date;
}

export interface PermanentRuleEventInput {
  id?: string;
  ruleKey: string;
  dedupKey: string;
  eventType: string;
  isPermanent: boolean;
  occurredAt: string | Date;
  recordedValue?: string | null;
  consequence?: string | null;
}

export interface EvaluatePropRulebookInput {
  challengeId: string;
  startingBalanceCents: number;
  currency: string;
  rulebookVersionNumber: number;
  rulebookStatus: "draft" | "active" | "needs_confirmation" | "pending_review";
  challengeStartDate: Date | string;
  challengeEndDate?: Date | string | null;
  phase: RulebookPhaseSpec;
  allPhases: RulebookPhaseSpec[];
  rules: PropRulebookRuleSpec[];
  payoutConfig: PropPayoutConfigSpec;
  unresolvedItems: UnresolvedRuleItem[];
  tierSupported: boolean;
  tierLabel: string | null;
  trades: TradeForRuleEval[];
  allAccountTrades?: TradeForRuleEval[];
  openTrades?: TradeForRuleEval[];
  equitySnapshots?: EquitySnapshotInput[];
  newsEvents?: NewsEventInput[];
  payouts?: PayoutInput[];
  attestations?: AttestationInput[];
  existingPermanentEvents?: PermanentRuleEventInput[];
  selectedAddonKeys?: string[];
  resetTimezone?: string;
  resetHour?: number;
  now?: Date;
  mt5Telemetry?: RulebookEvaluationResult["mt5Telemetry"];
}

// ---------------------------------------------------------------------------
// Date & Business-Day Utilities
// ---------------------------------------------------------------------------

export function addBusinessDays(start: Date, businessDays: number, timeZone = "UTC"): Date {
  const d = new Date(start.getTime());
  if (businessDays <= 0) return d;
  let added = 0;
  let guard = 0;
  while (added < businessDays && guard < 3650) {
    d.setUTCDate(d.getUTCDate() + 1);
    const parts = getZonedDateTimeParts(d, timeZone);
    const weekday = parts
      ? new Date(`${parts.dateStr}T12:00:00Z`).getUTCDay()
      : d.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      added++;
    }
    guard++;
  }
  return d;
}

export function businessDaysBetween(start: Date, end: Date, timeZone = "UTC"): number {
  if (end.getTime() <= start.getTime()) return 0;
  const startParts = getZonedDateTimeParts(start, timeZone);
  const endParts = getZonedDateTimeParts(end, timeZone);
  const cursor = new Date(`${startParts?.dateStr || start.toISOString().slice(0, 10)}T12:00:00Z`);
  const endMid = new Date(`${endParts?.dateStr || end.toISOString().slice(0, 10)}T12:00:00Z`);
  let count = 0;
  let guard = 0;
  while (cursor.getTime() < endMid.getTime() && guard < 3650) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) count++;
    guard++;
  }
  return count;
}

function addCalendarDays(start: Date, days: number): Date {
  return new Date(start.getTime() + days * 86_400_000);
}

// ---------------------------------------------------------------------------
// Instrument & Currency Mapping Helpers
// ---------------------------------------------------------------------------

const EXOTIC_CURRENCIES = new Set([
  "TRY", "ZAR", "MXN", "PLN", "HUF", "CZK", "NOK", "SEK", "DKK", "SGD", "HKD", "CNH", "CNY", "RUB", "BRL", "INR", "THB",
]);

const MAJOR_CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"]);

export type PropLeverageAssetClass =
  | "forex_major"
  | "forex_minor"
  | "forex_exotic"
  | "metals"
  | "indices"
  | "crypto"
  | "equities"
  | "futures"
  | "custom";

export function classifyInstrumentForLeverage(symbol: string): {
  assetClass: PropLeverageAssetClass;
  currencies: string[];
  baseCurrency: string;
  quoteCurrency: string;
} {
  const sym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const instr = resolveInstrument(sym);

  if (instr.market === "gold" || sym.startsWith("XAU") || sym.startsWith("XAG") || sym === "GC" || sym === "SI") {
    return {
      assetClass: "metals",
      currencies: sym.includes("USD") || sym === "GC" || sym === "SI" ? ["USD", sym.slice(0, 3)] : ["USD"],
      baseCurrency: sym.startsWith("XAG") ? "XAG" : "XAU",
      quoteCurrency: "USD",
    };
  }

  if (instr.market === "crypto" || /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE)/.test(sym)) {
    return { assetClass: "crypto", currencies: ["USD"], baseCurrency: sym.slice(0, 3), quoteCurrency: "USD" };
  }

  if (instr.market === "stocks") {
    return { assetClass: "equities", currencies: ["USD"], baseCurrency: sym, quoteCurrency: "USD" };
  }

  if (instr.market === "indices" || /^(US30|NAS100|NDX|NQ|MNQ|ES|MES|SPX|US500|YM|RTY)/.test(sym)) {
    const ccy = sym.startsWith("UK") || sym.startsWith("FTSE")
      ? "GBP"
      : sym.startsWith("GER") || sym.startsWith("DAX") || sym.startsWith("FRA") || sym.startsWith("EU")
        ? "EUR"
        : sym.startsWith("JPN") || sym.startsWith("JP225") || sym.startsWith("NI225")
          ? "JPY"
          : "USD";
    return { assetClass: "indices", currencies: [ccy], baseCurrency: sym, quoteCurrency: ccy };
  }

  if (instr.market === "forex" || (sym.length === 6 && /^[A-Z]{6}$/.test(sym))) {
    const base = sym.slice(0, 3);
    const quote = sym.slice(3, 6);
    const isExotic = EXOTIC_CURRENCIES.has(base) || EXOTIC_CURRENCIES.has(quote);
    const isMajor = (base === "USD" || quote === "USD") && MAJOR_CURRENCIES.has(base) && MAJOR_CURRENCIES.has(quote);
    const assetClass: PropLeverageAssetClass = isExotic
      ? "forex_exotic"
      : isMajor
        ? "forex_major"
        : "forex_minor";
    return { assetClass, currencies: [base, quote], baseCurrency: base, quoteCurrency: quote };
  }

  if (instr.market === "futures") {
    return { assetClass: "indices", currencies: ["USD"], baseCurrency: sym, quoteCurrency: "USD" };
  }

  return {
    assetClass: "custom",
    currencies: [instr.quoteCurrency || "USD"],
    baseCurrency: sym,
    quoteCurrency: instr.quoteCurrency || "USD",
  };
}

function ruleAppliesToPhase(rule: PropRulebookRuleSpec, phase: RulebookPhaseSpec): boolean {
  if (!rule.enabled) return false;
  const phases = rule.scope?.phases || ["all"];
  if (phases.includes("all")) return true;
  if (phases.includes(phase.id)) return true;
  if (phases.includes(phase.phaseType)) return true;
  if (phase.phaseType === "funded" && phases.includes("payout_cycle")) return true;
  return false;
}

function makeEvalResult(
  base: Omit<EvaluatedRuleResult, "stateLabel">,
): EvaluatedRuleResult {
  return {
    ...base,
    stateLabel: RULE_STATE_LABELS[base.state],
  };
}

function getTradeExecutionBoundaries(t: TradeForRuleEval): {
  firstEntryMs: number | null;
  finalExitMs: number | null;
} {
  const execs = Array.isArray(t.executions) ? t.executions : [];
  const entries = execs
    .filter((e) => e.kind === "entry" && e.timestamp)
    .map((e) => new Date(e.timestamp!).getTime())
    .filter(Number.isFinite);
  const exits = execs
    .filter((e) => e.kind === "exit" && e.timestamp)
    .map((e) => new Date(e.timestamp!).getTime())
    .filter(Number.isFinite);

  const firstEntryMs =
    entries.length > 0
      ? Math.min(...entries)
      : t.entryTime
        ? new Date(t.entryTime).getTime()
        : null;
  const finalExitMs =
    exits.length > 0
      ? Math.max(...exits)
      : t.exitTime
        ? new Date(t.exitTime).getTime()
        : null;

  return {
    firstEntryMs: firstEntryMs != null && Number.isFinite(firstEntryMs) ? firstEntryMs : null,
    finalExitMs: finalExitMs != null && Number.isFinite(finalExitMs) ? finalExitMs : null,
  };
}

// ---------------------------------------------------------------------------
// Main Rulebook Evaluator
// ---------------------------------------------------------------------------

export function evaluatePropRulebook(input: EvaluatePropRulebookInput): RulebookEvaluationResult {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const tz = input.resetTimezone || "UTC";
  const resetHour = input.resetHour ?? 0;
  const startingBalanceCents = input.startingBalanceCents;
  const phase = input.phase;

  // Filter verified realized trades vs open trades cleanly
  const validRealizedTrades = input.trades.filter(
    (t) =>
      !t.isDraft &&
      !isSyntheticSampleTrade(t) &&
      !hasUnverifiedEconomics(t) &&
      isRealizedChallengeTrade(t as any),
  );
  const openTrades = (input.openTrades ?? input.trades).filter(
    (t) =>
      !t.isDraft &&
      !isSyntheticSampleTrade(t) &&
      !hasUnverifiedEconomics(t) &&
      (t.status || "").toLowerCase() === "open",
  );
  const allRelevantTrades = [...validRealizedTrades, ...openTrades];

  const verifiedSnapshots = (input.equitySnapshots || [])
    .filter((s) => s.isVerified !== false)
    .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());

  // Build chronological realized events
  const realizedEvents = validRealizedTrades
    .flatMap((t) => expandTradeIntoRealizedEvents(t as any))
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  let rawRealizedNetPnlCents = 0;
  for (const ev of realizedEvents) {
    rawRealizedNetPnlCents += ev.pnlCents || 0;
  }
  const currentBalanceCents = startingBalanceCents + rawRealizedNetPnlCents;
  const openFloatingPnlCents = openTrades.reduce((s, t) => s + (t.netPnlCents || 0), 0);
  const latestSnapshot = verifiedSnapshots.length > 0 ? verifiedSnapshots[verifiedSnapshots.length - 1] : null;
  const hasVerifiedEquityHistory = verifiedSnapshots.length > 0;
  const currentEquityCents =
    latestSnapshot != null
      ? latestSnapshot.equityCents
      : openTrades.length > 0
        ? currentBalanceCents + openFloatingPnlCents
        : null;

  // =========================================================================
  // 1. Execution Rules (Min Holding Duration) & News Profit Attribution/Caps
  // =========================================================================
  const tradeAdjustments: RulebookEvaluationResult["tradeAdjustments"] = [];
  const disqualifiedTradeIdsSet = new Set<string>();
  const voidedTradeIdsSet = new Set<string>();
  let disqualifiedProfitCents = 0;
  let voidedTradesCount = 0;
  let excludedProfitTradesCount = 0;
  let minHoldingViolationsCount = 0;
  let newsProfitDeductedCents = 0;

  const minHoldRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "min_holding_time",
  );
  const minHoldViolatingTradeIds: string[] = [];

  if (minHoldRule && minHoldRule.config.minHoldingSeconds && minHoldRule.config.minHoldingSeconds > 0) {
    const thresholdSec = minHoldRule.config.minHoldingSeconds;
    const consequence = minHoldRule.config.fastCloseConsequence || "exclude_profitable_only";
    const profitableOnly = minHoldRule.config.fastCloseProfitableOnly ?? consequence === "exclude_profitable_only";

    for (const t of validRealizedTrades) {
      const { firstEntryMs, finalExitMs } = getTradeExecutionBoundaries(t);
      if (firstEntryMs == null || finalExitMs == null) continue;
      const durationSec = (finalExitMs - firstEntryMs) / 1000;
      if (durationSec < thresholdSec) {
        if (profitableOnly && t.netPnlCents <= 0) {
          continue; // Under Neo Nova, losing fast trades are NOT excluded from loss/drawdown
        }
        minHoldingViolationsCount++;
        minHoldViolatingTradeIds.push(t.id);

        if (consequence === "void_trade") {
          voidedTradesCount++;
          voidedTradeIdsSet.add(t.id);
          disqualifiedTradeIdsSet.add(t.id);
          const deduction = t.netPnlCents > 0 ? t.netPnlCents : 0;
          disqualifiedProfitCents += deduction;
          tradeAdjustments.push({
            tradeId: t.id,
            ruleKey: minHoldRule.ruleKey,
            ruleName: minHoldRule.name,
            consequence: "void_trade",
            rawPnlCents: t.netPnlCents,
            adjustedPnlCents: 0,
            deductedCents: deduction,
            reason: `Closed in ${Math.round(durationSec)}s (< ${thresholdSec}s minimum) -> trade voided.`,
          });
        } else if (consequence === "exclude_profitable_only") {
          excludedProfitTradesCount++;
          disqualifiedTradeIdsSet.add(t.id);
          disqualifiedProfitCents += t.netPnlCents;
          tradeAdjustments.push({
            tradeId: t.id,
            ruleKey: minHoldRule.ruleKey,
            ruleName: minHoldRule.name,
            consequence: "exclude_profitable_only",
            rawPnlCents: t.netPnlCents,
            adjustedPnlCents: 0,
            deductedCents: t.netPnlCents,
            reason: `Profitable trade closed in ${Math.round(durationSec)}s (< ${thresholdSec}s minimum) -> profit excluded.`,
          });
        } else if (consequence === "cap_profit") {
          const capCents = Math.round(startingBalanceCents * ((minHoldRule.config.fastCloseCapPct ?? 0.5) / 100));
          if (t.netPnlCents > capCents) {
            const deduction = t.netPnlCents - capCents;
            disqualifiedProfitCents += deduction;
            tradeAdjustments.push({
              tradeId: t.id,
              ruleKey: minHoldRule.ruleKey,
              ruleName: minHoldRule.name,
              consequence: "cap_profit",
              rawPnlCents: t.netPnlCents,
              adjustedPnlCents: capCents,
              deductedCents: deduction,
              reason: `Fast trade profit capped at $${(capCents / 100).toFixed(2)}.`,
            });
          }
        }
      }
    }
  }

  // News Rule Attribution (with single deterministic primary event per trade)
  const newsRule = input.rules.find(
    (r) =>
      ruleAppliesToPhase(r, phase) &&
      (r.ruleKey === "news_profit_cap" || r.ruleKey === "news_restriction_window" || r.ruleKey === "news_trading_eval"),
  );
  const newsViolations: Array<{ tradeId: string; eventId: string; title: string; timestamp: string; kind: string }> = [];
  const newsCapBreaches: Array<{ eventId: string; title: string; excessCents: number; capCents: number; tradeIds: string[] }> = [];
  let newsComplianceState: RuleEvaluationState = "not_applicable";
  let newsMissingHint: string | null = null;

  if (newsRule) {
    const mode = newsRule.config.newsMode || "allowed";
    if (mode === "allowed" || mode === "unrestricted") {
      newsComplianceState = "satisfied";
    } else {
      const relevantEvents = (input.newsEvents || []).filter((ev) => {
        if (!ev.scheduledAtUtc) return false;
        const imp = (ev.impact || "").toLowerCase();
        if (newsRule.config.newsImpactFilter === "high") return imp === "high";
        if (newsRule.config.newsImpactFilter === "medium_and_high") return imp === "high" || imp === "medium";
        return imp !== "holiday";
      });

      const hasUnconfirmedCalendarCoverage = relevantEvents.length === 0;
      const beforeMs = (newsRule.config.newsMinutesBefore ?? 5) * 60_000;
      const afterMs = (newsRule.config.newsMinutesAfter ?? 5) * 60_000;

      // Map each trade deterministically to AT MOST ONE primary matching event
      const eventAttributedTrades = new Map<string, { event: NewsEventInput; trades: Array<{ trade: TradeForRuleEval; matchKind: string }> }>();

      for (const t of allRelevantTrades) {
        const info = classifyInstrumentForLeverage(t.instrumentSymbol);
        const execTimestamps: Array<{ kind: "open" | "close"; ms: number }> = [];

        if (Array.isArray(t.executions) && t.executions.length > 0) {
          for (const ex of t.executions) {
            if (!ex.timestamp) continue;
            const ms = new Date(ex.timestamp).getTime();
            if (Number.isFinite(ms)) {
              execTimestamps.push({ kind: ex.kind === "exit" ? "close" : "open", ms });
            }
          }
        } else {
          if (t.entryTime) execTimestamps.push({ kind: "open", ms: new Date(t.entryTime).getTime() });
          if (t.exitTime) execTimestamps.push({ kind: "close", ms: new Date(t.exitTime).getTime() });
        }

        let bestMatch: { event: NewsEventInput; diffMs: number; matchKind: "open" | "close" } | null = null;

        for (const ev of relevantEvents) {
          if (ev.isTentative || ev.isAllDay || !ev.scheduledAtUtc) continue;
          const evCcy = (ev.currency || "").toUpperCase();
          if (evCcy !== "ALL" && !info.currencies.includes(evCcy)) continue;

          const evMs = new Date(ev.scheduledAtUtc).getTime();
          if (!Number.isFinite(evMs)) continue;

          for (const ts of execTimestamps) {
            const checkOpen = (newsRule.config.newsRestrictOpen ?? true) && ts.kind === "open";
            const checkClose = (newsRule.config.newsRestrictClose ?? true) && ts.kind === "close";
            if (mode === "profit_cap" || checkOpen || checkClose) {
              if (ts.ms >= evMs - beforeMs && ts.ms <= evMs + afterMs) {
                const diffMs = Math.abs(ts.ms - evMs);
                if (
                  !bestMatch ||
                  diffMs < bestMatch.diffMs ||
                  (diffMs === bestMatch.diffMs && ev.id < bestMatch.event.id)
                ) {
                  bestMatch = { event: ev, diffMs, matchKind: ts.kind };
                }
              }
            }
          }
        }

        if (bestMatch) {
          const bucket = eventAttributedTrades.get(bestMatch.event.id) ?? {
            event: bestMatch.event,
            trades: [],
          };
          bucket.trades.push({ trade: t, matchKind: bestMatch.matchKind });
          eventAttributedTrades.set(bestMatch.event.id, bucket);
        }
      }

      if (mode === "prohibited") {
        for (const [evId, bucket] of eventAttributedTrades.entries()) {
          for (const item of bucket.trades) {
            newsViolations.push({
              tradeId: item.trade.id,
              eventId: evId,
              title: bucket.event.title,
              timestamp: String(bucket.event.scheduledAtUtc),
              kind: item.matchKind,
            });
          }
        }
        if (newsViolations.length > 0) {
          newsComplianceState = "breached";
        } else if (hasUnconfirmedCalendarCoverage && allRelevantTrades.length > 0) {
          newsComplianceState = "pending_verification";
          newsMissingHint =
            "No confirmed Economic Calendar events exist covering these trade dates. Import/confirm Economic Calendar events to verify news compliance.";
        } else {
          newsComplianceState = "satisfied";
        }
      } else if (mode === "profit_cap") {
        const capCents =
          newsRule.config.newsProfitCapCents ??
          Math.round(startingBalanceCents * ((newsRule.config.newsProfitCapPct ?? 0.5) / 100));

        for (const [evId, bucket] of eventAttributedTrades.entries()) {
          const eligibleEventTrades = bucket.trades
            .map((x) => x.trade)
            .filter((t) => !disqualifiedTradeIdsSet.has(t.id) && isRealizedChallengeTrade(t as any) && t.netPnlCents > 0);
          const totalEventProfitCents = eligibleEventTrades.reduce((s, t) => s + t.netPnlCents, 0);
          if (totalEventProfitCents > capCents) {
            const excessCents = totalEventProfitCents - capCents;
            newsProfitDeductedCents += excessCents;
            disqualifiedProfitCents += excessCents;
            newsCapBreaches.push({
              eventId: evId,
              title: bucket.event.title,
              excessCents,
              capCents,
              tradeIds: eligibleEventTrades.map((t) => t.id),
            });
            for (const et of eligibleEventTrades) {
              tradeAdjustments.push({
                tradeId: et.id,
                ruleKey: newsRule.ruleKey,
                ruleName: newsRule.name,
                consequence: "deduct_excess",
                rawPnlCents: et.netPnlCents,
                adjustedPnlCents: Math.max(0, et.netPnlCents - excessCents),
                deductedCents: excessCents,
                reason: `Funded high-impact event "${bucket.event.title}" profit $${(totalEventProfitCents / 100).toFixed(2)} exceeded $${(capCents / 100).toFixed(2)} cap.`,
              });
            }
          }
        }
        if (newsCapBreaches.length > 0) {
          newsComplianceState = "breached";
        } else if (hasUnconfirmedCalendarCoverage && allRelevantTrades.length > 0) {
          newsComplianceState = "pending_verification";
          newsMissingHint =
            "No confirmed Economic Calendar events exist to check funded news profit caps. Import Economic Calendar events to verify.";
        } else {
          newsComplianceState = "satisfied";
        }
      }
    }
  }

  const eligibleProfitCents = rawRealizedNetPnlCents - disqualifiedProfitCents;

  // =========================================================================
  // 2. Daily Loss & Overall Drawdown Chronological Evaluation
  // =========================================================================
  const dailyLossRule = input.rules.find((r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "daily_loss");
  const drawdownRule = input.rules.find((r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "max_drawdown");

  const dailyLossRefBasis: PropDailyLossRefBasis =
    dailyLossRule?.config.dailyLossReferenceBasis || "initial_balance";
  const dailyLossEvalBasis: PropEvalBasis =
    dailyLossRule?.config.dailyLossEvalBasis || "balance";
  const dailyLossLimitCents =
    dailyLossRule?.config.dailyLossLimitCents ??
    phase.dailyLossLimitCents ??
    (phase.dailyLossLimitPct != null ? Math.round(startingBalanceCents * (phase.dailyLossLimitPct / 100)) : null);
  const dailyLossLimitPct = dailyLossRule?.config.dailyLossLimitPct ?? phase.dailyLossLimitPct ?? null;
  const dailyResetTz = dailyLossRule?.config.resetTimezone || tz || "UTC";
  const dailyResetHour = dailyLossRule?.config.resetHour ?? resetHour ?? 0;

  // Per-cycle realized trace + snapshot aggregation
  const cycleBuckets = new Map<
    string,
    {
      startBalanceCents: number;
      startEquityCents: number | null;
      endBalanceCents: number;
      realizedPnlCents: number;
      eligiblePnlCents: number;
      disqualifiedPnlCents: number;
      disqualifiedCount: number;
      minObservedEquityCents: number | null;
      minObservedBalanceCents: number;
      tradeIds: string[];
      tradeCount: number;
    }
  >();

  let runningBal = startingBalanceCents;
  for (const ev of realizedEvents) {
    const ck = getTradingCycleKey(new Date(ev.timestamp), dailyResetTz, dailyResetHour);
    let b = cycleBuckets.get(ck);
    if (!b) {
      b = {
        startBalanceCents: runningBal,
        startEquityCents: null,
        endBalanceCents: runningBal,
        realizedPnlCents: 0,
        eligiblePnlCents: 0,
        disqualifiedPnlCents: 0,
        disqualifiedCount: 0,
        minObservedEquityCents: null,
        minObservedBalanceCents: runningBal,
        tradeIds: [],
        tradeCount: 0,
      };
      cycleBuckets.set(ck, b);
    }
    const evPnl = ev.pnlCents || 0;
    runningBal += evPnl;
    b.realizedPnlCents += evPnl;
    if (!disqualifiedTradeIdsSet.has(ev.tradeId)) {
      b.eligiblePnlCents += evPnl;
    } else {
      b.disqualifiedPnlCents += evPnl;
      b.disqualifiedCount++;
    }
    b.endBalanceCents = runningBal;
    if (runningBal < b.minObservedBalanceCents) {
      b.minObservedBalanceCents = runningBal;
    }
    if (!b.tradeIds.includes(ev.tradeId)) {
      b.tradeIds.push(ev.tradeId);
      b.tradeCount++;
    }
  }

  for (const snap of verifiedSnapshots) {
    const ck = getTradingCycleKey(new Date(snap.recordedAt), dailyResetTz, dailyResetHour);
    let b = cycleBuckets.get(ck);
    if (!b) {
      b = {
        startBalanceCents: snap.balanceCents,
        startEquityCents: snap.equityCents,
        endBalanceCents: snap.balanceCents,
        realizedPnlCents: 0,
        eligiblePnlCents: 0,
        disqualifiedPnlCents: 0,
        disqualifiedCount: 0,
        minObservedEquityCents: snap.equityCents,
        minObservedBalanceCents: snap.balanceCents,
        tradeIds: [],
        tradeCount: 0,
      };
      cycleBuckets.set(ck, b);
    }
    if (b.startEquityCents == null) b.startEquityCents = snap.equityCents;
    if (b.minObservedEquityCents == null || snap.equityCents < b.minObservedEquityCents) {
      b.minObservedEquityCents = snap.equityCents;
    }
  }

  const currentCycleKey = getTradingCycleKey(now, dailyResetTz, dailyResetHour);
  let dailyLossBreached = false;
  let worstHistoricalDailyLossCents = 0;
  let worstHistoricalCycleKey = currentCycleKey;
  let worstDailyTradeIds: string[] = [];

  for (const [ck, b] of cycleBuckets.entries()) {
    const startBal = b.startBalanceCents;
    const startEq = b.startEquityCents ?? b.startBalanceCents;
    const cycleRef =
      dailyLossRefBasis === "initial_balance"
        ? startingBalanceCents
        : dailyLossRefBasis === "start_of_day_balance"
          ? startBal
          : dailyLossRefBasis === "start_of_day_equity"
            ? startEq
            : dailyLossRefBasis === "lower_of_balance_or_equity"
              ? Math.min(startBal, startEq)
              : Math.max(startBal, startEq);

    const worstRealizedDrop = Math.max(0, cycleRef - b.minObservedBalanceCents, b.realizedPnlCents < 0 ? Math.abs(b.realizedPnlCents) : 0);
    const worstEqDrop =
      b.minObservedEquityCents != null ? Math.max(0, cycleRef - b.minObservedEquityCents) : 0;
    const isToday = ck === currentCycleKey;
    const openFloatDrop =
      isToday && dailyLossEvalBasis !== "balance" && openFloatingPnlCents < 0
        ? Math.max(0, cycleRef - (currentBalanceCents + openFloatingPnlCents))
        : 0;

    const cycleLoss =
      dailyLossEvalBasis === "balance"
        ? worstRealizedDrop
        : Math.max(worstRealizedDrop, worstEqDrop, openFloatDrop);

    if (cycleLoss > worstHistoricalDailyLossCents) {
      worstHistoricalDailyLossCents = cycleLoss;
      worstHistoricalCycleKey = ck;
      worstDailyTradeIds = b.tradeIds;
    }
    if (dailyLossLimitCents != null && dailyLossLimitCents > 0 && cycleLoss >= dailyLossLimitCents) {
      dailyLossBreached = true;
    }
  }

  const todayBucket = cycleBuckets.get(currentCycleKey);
  const todayStartBalanceCents = todayBucket ? todayBucket.startBalanceCents : currentBalanceCents;
  const todayStartEquityCents = todayBucket?.startEquityCents ?? todayStartBalanceCents;
  const todayReferenceCents =
    dailyLossRefBasis === "initial_balance"
      ? startingBalanceCents
      : dailyLossRefBasis === "start_of_day_balance"
        ? todayStartBalanceCents
        : dailyLossRefBasis === "start_of_day_equity"
          ? todayStartEquityCents
          : dailyLossRefBasis === "lower_of_balance_or_equity"
            ? Math.min(todayStartBalanceCents, todayStartEquityCents)
            : Math.max(todayStartBalanceCents, todayStartEquityCents);

  const todayFloorCents =
    dailyLossLimitCents != null ? todayReferenceCents - dailyLossLimitCents : null;
  const todayEffectivePoint =
    dailyLossEvalBasis === "balance"
      ? currentBalanceCents
      : (currentEquityCents ?? currentBalanceCents);
  const currentDailyLossCents = Math.max(0, todayReferenceCents - todayEffectivePoint);
  const remainingDailyBufferCents =
    dailyLossLimitCents != null ? Math.max(0, dailyLossLimitCents - currentDailyLossCents) : null;

  const missingDataRequirementsSet = new Set<string>();
  let dailyLossState: RuleEvaluationState = "not_applicable";
  let dailyLossMissingDataReason: string | null = null;
  if (dailyLossRule && dailyLossLimitCents != null) {
    const needsEquity =
      dailyLossRefBasis === "start_of_day_equity" ||
      dailyLossRefBasis === "higher_of_balance_or_equity" ||
      dailyLossRefBasis === "lower_of_balance_or_equity" ||
      dailyLossEvalBasis === "equity" ||
      dailyLossEvalBasis === "higher_of_balance_or_equity";

    if (dailyLossBreached) {
      dailyLossState = "breached";
    } else if ((input.mt5Telemetry?.incompleteWindows?.length ?? 0) > 0 && needsEquity) {
      dailyLossState = "pending_verification";
      const firstGap = input.mt5Telemetry!.incompleteWindows[0];
      dailyLossMissingDataReason = `MT5 connector gap/offline interval detected (${firstGap.fromUtc.slice(0, 16)} -> ${firstGap.toUtc.slice(0, 16)}: ${firstGap.reason}). Cannot verify intraday equity lows across missing telemetry windows.`;
      missingDataRequirementsSet.add(dailyLossMissingDataReason);
    } else if (needsEquity && !hasVerifiedEquityHistory && validRealizedTrades.length > 0) {
      dailyLossState = "pending_verification";
      dailyLossMissingDataReason =
        "Closed-trade ledger shows no daily breach, but equity-based intraday peaks/troughs cannot be verified without verified Account Equity Snapshots or broker telemetry.";
    } else if (dailyLossLimitCents > 0 && currentDailyLossCents / dailyLossLimitCents >= 0.75) {
      dailyLossState = "at_risk";
    } else {
      dailyLossState = "satisfied";
    }
  }

  // =========================================================================
  // 3. Overall Drawdown & Trailing Lock-at-Initial-Balance Chronological Trace
  // =========================================================================
  const ddType: "static" | "trailing" = drawdownRule?.config.drawdownType ?? phase.drawdownType ?? "static";
  const ddEvalBasis: PropEvalBasis = drawdownRule?.config.drawdownEvalBasis ?? phase.drawdownEvalBasis ?? "balance";
  const ddLimitCents =
    drawdownRule?.config.maxDrawdownCents ??
    phase.maxDrawdownCents ??
    (phase.maxDrawdownPct != null ? Math.round(startingBalanceCents * (phase.maxDrawdownPct / 100)) : null);
  const ddLimitPct = drawdownRule?.config.maxDrawdownPct ?? phase.maxDrawdownPct ?? null;
  const lockAtInitialBalance = Boolean(drawdownRule?.config.lockAtInitialBalance);
  const lockThresholdProfitCents = lockAtInitialBalance
    ? (drawdownRule?.config.lockTriggerProfitCents ??
        (drawdownRule?.config.lockTriggerProfitPct != null
          ? Math.round(startingBalanceCents * (drawdownRule.config.lockTriggerProfitPct / 100))
          : ddLimitCents))
    : null;

  type ChronPoint = { ts: number; valueCents: number; source: "realized" | "equity_snapshot" | "open_live" };
  const timelinePoints: ChronPoint[] = [];

  let traceBal = startingBalanceCents;
  for (const ev of realizedEvents) {
    traceBal += ev.pnlCents || 0;
    timelinePoints.push({
      ts: new Date(ev.timestamp).getTime(),
      valueCents: traceBal,
      source: "realized",
    });
  }
  if (ddEvalBasis !== "balance") {
    for (const snap of verifiedSnapshots) {
      const val =
        ddEvalBasis === "higher_of_balance_or_equity"
          ? Math.max(snap.balanceCents, snap.equityCents)
          : snap.equityCents;
      timelinePoints.push({
        ts: new Date(snap.recordedAt).getTime(),
        valueCents: val,
        source: "equity_snapshot",
      });
    }
    if (openTrades.length > 0 && latestSnapshot == null) {
      timelinePoints.push({
        ts: now.getTime(),
        valueCents: currentBalanceCents + openFloatingPnlCents,
        source: "open_live",
      });
    }
  }
  timelinePoints.sort((a, b) => a.ts - b.ts);

  let hwmCents = startingBalanceCents;
  let floorLockedAtInitial = false;
  let maxObservedDrawdownCents = 0;
  let ddBreached = false;

  const evalCurrentFloor = (hwm: number, locked: boolean): number | null => {
    if (ddLimitCents == null) return null;
    if (ddType === "static") return startingBalanceCents - ddLimitCents;
    if (locked) return startingBalanceCents;
    return hwm - ddLimitCents;
  };

  for (const pt of timelinePoints) {
    if (pt.valueCents > hwmCents) {
      hwmCents = pt.valueCents;
      if (
        ddType === "trailing" &&
        lockAtInitialBalance &&
        !floorLockedAtInitial &&
        lockThresholdProfitCents != null &&
        hwmCents - startingBalanceCents >= lockThresholdProfitCents
      ) {
        floorLockedAtInitial = true;
      }
    }

    const ptFloor = evalCurrentFloor(hwmCents, floorLockedAtInitial);
    const ptDrawdown =
      ddType === "trailing"
        ? Math.max(0, hwmCents - pt.valueCents)
        : Math.max(0, startingBalanceCents - pt.valueCents);
    if (ptDrawdown > maxObservedDrawdownCents) maxObservedDrawdownCents = ptDrawdown;

    if (ptFloor != null) {
      if (floorLockedAtInitial) {
        if (pt.valueCents <= startingBalanceCents) ddBreached = true;
      } else if (pt.valueCents <= ptFloor) {
        ddBreached = true;
      }
    }
  }

  const effectiveDdFloorCents = evalCurrentFloor(hwmCents, floorLockedAtInitial);
  const currentRefForDd =
    ddEvalBasis === "balance"
      ? currentBalanceCents
      : (currentEquityCents ?? currentBalanceCents);
  const currentDrawdownCents =
    ddType === "trailing"
      ? Math.max(0, hwmCents - currentRefForDd)
      : Math.max(0, startingBalanceCents - currentRefForDd);
  const remainingDdBufferCents =
    effectiveDdFloorCents != null ? Math.max(0, currentRefForDd - effectiveDdFloorCents) : null;

  let ddState: RuleEvaluationState = "not_applicable";
  let ddMissingDataReason: string | null = null;
  if (drawdownRule && ddLimitCents != null) {
    const needsEquityForDd = ddEvalBasis === "equity" || ddEvalBasis === "higher_of_balance_or_equity";
    if (ddBreached) {
      ddState = "breached";
    } else if ((input.mt5Telemetry?.incompleteWindows?.length ?? 0) > 0 && needsEquityForDd) {
      ddState = "unverifiable";
      const firstGap = input.mt5Telemetry!.incompleteWindows[0];
      ddMissingDataReason = `MT5 equity telemetry incomplete across window ${firstGap.fromUtc.slice(0, 16)} -> ${firstGap.toUtc.slice(0, 16)} (${firstGap.reason}). Trailing/equity HWM cannot be verified without complete snapshot coverage.`;
      missingDataRequirementsSet.add(ddMissingDataReason);
    } else if (needsEquityForDd && !hasVerifiedEquityHistory && validRealizedTrades.length > 0) {
      ddState = "unverifiable";
      ddMissingDataReason =
        "Equity-based trailing/overall drawdown requires verified Account Equity Snapshots (including floating P&L highs/lows). Closed trades alone cannot prove equity never breached or lock HWM.";
    } else if (remainingDdBufferCents != null && ddLimitCents > 0 && remainingDdBufferCents <= ddLimitCents * 0.25) {
      ddState = "at_risk";
    } else {
      ddState = "satisfied";
    }
  }

  // =========================================================================
  // 4. Account Saver Conditional Penalty Engine (Maven M2 Account Saver)
  // =========================================================================
  const saverRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "m2_account_saver",
  );
  const historicalSaverEvents = (input.existingPermanentEvents || [])
    .filter((ev) => ev.ruleKey === "m2_account_saver" && ev.isPermanent)
    .sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime());

  let saverNeedsConfirmation = false;
  let saverTriggerCount = historicalSaverEvents.length;
  let saverPermanentSplitActive = saverTriggerCount >= 1;
  let saverBreached = saverTriggerCount >= 2;
  const saverEventsSummary = historicalSaverEvents.map((ev, idx) => ({
    triggerNumber: idx + 1,
    occurredAt: new Date(ev.occurredAt).toISOString(),
    recordedValue: ev.recordedValue || "2% trigger reached",
    consequence: ev.consequence || (idx === 0 ? "50% funded split penalty" : "Permanent account breach"),
  }));

  if (saverRule) {
    const refBasis = saverRule.config.saverReferenceBasis || "unset";
    const recCond = saverRule.config.saverRecoveryCondition || "unset";
    if (refBasis === "unset" || recCond === "unset") {
      saverNeedsConfirmation = true;
    } else {
      const triggerCents =
        saverRule.config.saverTriggerCents ??
        Math.round(startingBalanceCents * ((saverRule.config.saverTriggerPct ?? 2) / 100));
      const maxTriggers = saverRule.config.saverMaxTriggersBeforeBreach ?? 2;

      // Chronologically count distinct trigger crossings in this ledger if not already recorded
      if (triggerCents > 0) {
        let baseline = startingBalanceCents;
        let running = startingBalanceCents;
        let detected = 0;

        for (const ev of realizedEvents) {
          running += ev.pnlCents || 0;
          if (refBasis === "high_water_mark" && running > baseline) {
            baseline = running;
          }
          const lossFromRef = baseline - running;
          if (lossFromRef >= triggerCents) {
            detected++;
            if (detected > saverTriggerCount && detected <= maxTriggers) {
              const splitPct = saverRule.config.saverFirstTriggerSplitPct ?? 50;
              saverEventsSummary.push({
                triggerNumber: detected,
                occurredAt: new Date(ev.timestamp).toISOString(),
                recordedValue: `Drawdown $${(lossFromRef / 100).toFixed(2)} >= $${(triggerCents / 100).toFixed(2)}`,
                consequence:
                  detected === 1
                    ? `Permanent profit split reduction to ${splitPct}% + firm auto-close policy (requires broker confirmation)`
                    : "Second Account Saver trigger -> permanent breach",
              });
            }
            if (recCond === "per_trigger_event_reset_to_new_baseline") {
              baseline = running;
            }
          }
        }
        saverTriggerCount = Math.max(saverTriggerCount, Math.min(detected, maxTriggers));
        if (saverTriggerCount >= 1) saverPermanentSplitActive = true;
        if (saverTriggerCount >= maxTriggers) saverBreached = true;
      }
    }
  }

  // =========================================================================
  // 5. Profitable Trading Days Monitor
  // =========================================================================
  const profDaysRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && (r.ruleKey === "profitable_days" || r.ruleKey === "min_trading_days"),
  );
  const minDailyProfitCents =
    profDaysRule?.config.minDailyProfitCents ??
    phase.minDailyProfitCents ??
    (profDaysRule?.config.minDailyProfitPct != null
      ? Math.round(startingBalanceCents * (profDaysRule.config.minDailyProfitPct / 100))
      : phase.minDailyProfitPct != null
        ? Math.round(startingBalanceCents * (phase.minDailyProfitPct / 100))
        : 0);
  const requiredDays = profDaysRule?.config.minProfitableDays ?? phase.minProfitableDays ?? 0;
  const profDayTz = profDaysRule?.config.resetTimezone || dailyResetTz;

  const dayHistory: DayProfitabilityEntry[] = Array.from(cycleBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ck, b]) => {
      const qualifies =
        b.tradeCount > 0 &&
        (minDailyProfitCents > 0 ? b.eligiblePnlCents >= minDailyProfitCents : b.eligiblePnlCents > 0);
      return {
        cycleKey: ck,
        grossRealizedCents: b.realizedPnlCents,
        disqualifiedPnlCents: b.disqualifiedPnlCents,
        eligibleRealizedCents: b.eligiblePnlCents,
        qualifies,
        thresholdCents: minDailyProfitCents,
        tradeCount: b.tradeCount,
        disqualifiedCount: b.disqualifiedCount,
        tradeIds: b.tradeIds,
      };
    });

  const completedQualifyingDays = dayHistory.filter((d) => d.qualifies).length;
  const profitableDaysSatisfied = requiredDays <= 0 || completedQualifyingDays >= requiredDays;

  // =========================================================================
  // 6. Time Limits & Combined Evaluation Deadlines & Inactivity
  // =========================================================================
  const timeRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "eval_time_limit",
  );
  const combinedGroup = phase.combinedDeadlineGroup ?? null;
  const combinedGroupStartDate = combinedGroup
    ? input.allPhases
        .filter((p) => p.combinedDeadlineGroup === combinedGroup)
        .map(() => new Date(input.challengeStartDate))
        .sort((a, b) => a.getTime() - b.getTime())[0] ?? new Date(input.challengeStartDate)
    : new Date(input.challengeStartDate);

  const timeLimitDays = timeRule?.config.timeLimitDays ?? phase.timeLimitDays ?? null;
  const timeLimitUnit: "calendar" | "business" = timeRule?.config.timeLimitUnit ?? phase.timeLimitUnit ?? "calendar";
  const hasTimeLimit = timeLimitDays != null && timeLimitDays > 0;
  const deadlineDate = hasTimeLimit
    ? timeLimitUnit === "business"
      ? addBusinessDays(combinedGroupStartDate, timeLimitDays!, tz)
      : addCalendarDays(combinedGroupStartDate, timeLimitDays!)
    : null;
  const elapsedDays = hasTimeLimit
    ? timeLimitUnit === "business"
      ? businessDaysBetween(combinedGroupStartDate, now, tz)
      : Math.floor((now.getTime() - combinedGroupStartDate.getTime()) / 86_400_000)
    : 0;
  const remainingTimeDays = hasTimeLimit ? Math.max(0, timeLimitDays! - elapsedDays) : null;
  const timeExpired = hasTimeLimit && elapsedDays > timeLimitDays!;

  // Inactivity
  const inactivityRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "inactivity_limit",
  );
  const allTimes = allRelevantTrades
    .map((t) => t.exitTime || t.entryTime)
    .filter(Boolean)
    .map((x) => new Date(x!).getTime())
    .filter(Number.isFinite);
  const lastTradeMs = allTimes.length > 0 ? Math.max(...allTimes) : null;
  const inactivityAnchorMs = lastTradeMs ?? new Date(input.challengeStartDate).getTime();
  const inactivityDaysElapsed = Math.max(0, Math.floor((now.getTime() - inactivityAnchorMs) / 86_400_000));
  const maxInactivityDays = inactivityRule?.config.maxInactivityDays ?? null;
  const inactivityBreached = maxInactivityDays != null && inactivityDaysElapsed > maxInactivityDays;

  // =========================================================================
  // 7. Position Sizing (Risk per Idea), SL Deadline, Open Volume & Leverage
  // =========================================================================
  const ideaRiskRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "max_risk_per_idea",
  );
  let riskPerIdeaViolations = 0;
  const ideaViolationTradeIds: string[] = [];
  let ideaRiskState: RuleEvaluationState = "not_applicable";
  let ideaRiskMissingHint: string | null = null;

  if (ideaRiskRule && ideaRiskRule.config.maxRiskPerIdeaPct != null) {
    const capRiskCents = Math.round(startingBalanceCents * (ideaRiskRule.config.maxRiskPerIdeaPct / 100));
    const ideaMap = new Map<string, { totalRiskCents: number; missingCount: number; tradeIds: string[] }>();

    for (const t of allRelevantTrades) {
      const ideaKey = (t.tradeIdeaId && t.tradeIdeaId.trim()) || t.id;
      const snap = parseInitialRiskSnapshot(t.setupJson);
      const entry = ideaMap.get(ideaKey) ?? { totalRiskCents: 0, missingCount: 0, tradeIds: [] };
      entry.tradeIds.push(t.id);
      if (snap && snap.initialRiskAccountCents > 0) {
        entry.totalRiskCents += snap.initialRiskAccountCents;
      } else {
        entry.missingCount++;
      }
      ideaMap.set(ideaKey, entry);
    }

    let missingAny = false;
    for (const group of ideaMap.values()) {
      if (group.missingCount > 0) missingAny = true;
      if (group.totalRiskCents > capRiskCents) {
        riskPerIdeaViolations++;
        ideaViolationTradeIds.push(...group.tradeIds);
      }
    }

    if (riskPerIdeaViolations > 0) {
      ideaRiskState = "breached";
    } else if (allRelevantTrades.length === 0) {
      ideaRiskState = "satisfied";
    } else if (missingAny) {
      ideaRiskState = "unverifiable";
      ideaRiskMissingHint = "One or more trades lack an Initial Risk Snapshot; confirm actual initial stop to verify risk per idea.";
    } else {
      ideaRiskState = "satisfied";
    }
  }

  // SL Deadline (within N seconds)
  const slRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && (r.ruleKey === "stop_loss_deadline" || r.ruleKey === "stop_loss_policy"),
  );
  let slComplianceState: RuleEvaluationState = "not_applicable";
  let slMissingHint: string | null = null;
  const slViolationTradeIds: string[] = [];
  let slMissingTimestampCount = 0;

  if (slRule) {
    const deadlineSec = slRule.config.stopLossDeadlineSeconds ?? null;
    for (const t of allRelevantTrades) {
      if (deadlineSec != null) {
        if (!t.stopPlacedAt) {
          slMissingTimestampCount++;
        } else {
          const { firstEntryMs } = getTradeExecutionBoundaries(t);
          if (firstEntryMs != null) {
            const delaySec = (new Date(t.stopPlacedAt).getTime() - firstEntryMs) / 1000;
            if (delaySec > deadlineSec) {
              slViolationTradeIds.push(t.id);
            }
          }
        }
      } else {
        const snap = parseInitialRiskSnapshot(t.setupJson);
        if (!snap) slMissingTimestampCount++;
      }
    }
    if (slViolationTradeIds.length > 0) {
      slComplianceState = "breached";
    } else if (allRelevantTrades.length === 0) {
      slComplianceState = "satisfied";
    } else if (slMissingTimestampCount > 0) {
      slComplianceState = "unverifiable";
      slMissingHint =
        deadlineSec != null
          ? `${slMissingTimestampCount} trade(s) lack timestamped stop-loss placement history (stopPlacedAt) to prove placement within ${deadlineSec}s.`
          : `${slMissingTimestampCount} trade(s) lack an Initial Protective Stop snapshot; manual confirmation or stop record required.`;
    } else {
      slComplianceState = "satisfied";
    }
  }

  // Max Aggregate Open Volume
  const openVolRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "max_open_volume",
  );
  const currentOpenVolumeLots = openTrades.reduce((s, t) => s + (Number(t.positionSize) || 0), 0);
  const snapshotVolumes = verifiedSnapshots
    .map((s) => s.openVolumeLots)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const maxSnapshotOpenVol = snapshotVolumes.length > 0 ? Math.max(...snapshotVolumes) : 0;
  const openVolumeObserved = Math.max(currentOpenVolumeLots, maxSnapshotOpenVol);
  const openVolumeHasTelemetry = openTrades.length > 0 || snapshotVolumes.length > 0;
  const maxOpenVolumeLots = openVolRule?.config.maxAggregateLots ?? null;

  let openVolState: RuleEvaluationState = "not_applicable";
  if (openVolRule && maxOpenVolumeLots != null) {
    if (openVolumeObserved > maxOpenVolumeLots) {
      openVolState = "breached";
    } else if (!openVolumeHasTelemetry && validRealizedTrades.length > 0) {
      openVolState = "unverifiable";
    } else if (openVolumeObserved >= maxOpenVolumeLots * 0.85) {
      openVolState = "at_risk";
    } else {
      openVolState = "satisfied";
    }
  }

  // Tiered Asset-Class Leverage
  const leverageRule = input.rules.find(
    (r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "instrument_leverage",
  );
  let leverageState: RuleEvaluationState = "not_applicable";
  let leverageMissingHint: string | null = null;
  const leverageViolations: Array<{ tradeId: string; symbol: string; actual: number; maxAllowed: number }> = [];

  if (leverageRule && leverageRule.config.maxLeverageByAssetClass) {
    const caps = leverageRule.config.maxLeverageByAssetClass;
    let unverifiedLevTrades = 0;

    for (const t of allRelevantTrades) {
      if (leverageRule.scope?.instruments && leverageRule.scope.instruments.length > 0) {
        if (!leverageRule.scope.instruments.includes(t.instrumentSymbol.toUpperCase())) continue;
      }
      const info = classifyInstrumentForLeverage(t.instrumentSymbol);
      const maxLev = caps[info.assetClass];
      if (!maxLev) continue;

      const qty = Number(t.positionSize || 0);
      const entry = Number(t.entryPriceAvg || 0);
      if (hasUnverifiedEconomics(t) || !(qty > 0) || !(entry > 0)) {
        unverifiedLevTrades++;
        continue;
      }

      const instr = resolveInstrument(t.instrumentSymbol);
      const econ = toInstrumentEconomics(instr, input.currency);
      const fx = resolveQuoteToAccountConversion(econ.quoteCurrency, input.currency);
      if (fx.conversionRate == null) {
        unverifiedLevTrades++;
        continue;
      }

      // Compute notional value accurately in account currency
      let notionalAccountCents: number;
      if (info.assetClass.startsWith("forex") && info.baseCurrency === input.currency.toUpperCase()) {
        // Base currency already equals account currency (e.g., USDJPY on USD account -> 1 lot = 100,000 USD)
        notionalAccountCents = new Decimal(qty).mul(instr.contractSize).mul(100).round().toNumber();
      } else {
        const rawPointVal = new Decimal(econ.pointValueCents);
        const rawNotionalQuoteCents = new Decimal(entry).mul(qty).mul(rawPointVal);
        const rate = new Decimal(fx.conversionRate);
        const accountNotional =
          fx.conversionDirection === "MULTIPLY"
            ? rawNotionalQuoteCents.mul(rate)
            : rawNotionalQuoteCents.div(rate);
        notionalAccountCents = accountNotional.round().toNumber();
      }

      const equityForLev = currentBalanceCents > 0 ? currentBalanceCents : startingBalanceCents;
      const usedLev = notionalAccountCents / equityForLev;
      if (usedLev > maxLev) {
        leverageViolations.push({
          tradeId: t.id,
          symbol: t.instrumentSymbol,
          actual: Math.round(usedLev * 10) / 10,
          maxAllowed: maxLev,
        });
      }
    }

    if (leverageViolations.length > 0) {
      leverageState = "breached";
    } else if (unverifiedLevTrades > 0) {
      leverageState = "unverifiable";
      leverageMissingHint = `${unverifiedLevTrades} trade(s) lack verified instrument pricing/economics/FX to prove leverage compliance.`;
    } else {
      leverageState = "satisfied";
    }
  }

  // =========================================================================
  // 8. Payout Calculator & Rolling 30-Day Tracker
  // =========================================================================
  const isFunded = phase.phaseType === "funded";
  const allPayouts = (input.payouts || []).slice().sort(
    (a, b) => new Date(a.requestedAt).getTime() - new Date(b.requestedAt).getTime(),
  );
  const nonRejectedPayouts = allPayouts.filter((p) => p.status !== "rejected");
  const paidAndApprovedPayouts = allPayouts.filter((p) => p.status === "paid" || p.status === "approved");
  const payoutNumber = nonRejectedPayouts.length + 1;
  const cycleNumber = nonRejectedPayouts.length + 1;

  const pc = input.payoutConfig;
  const addonSplitApplied =
    pc.addonSplitPct != null &&
    (input.selectedAddonKeys || []).some((k) => k === "split_90pct") &&
    pc.standardSplitPct === pc.addonSplitPct;
  const effectiveSplitPct = saverPermanentSplitActive && pc.penaltySplitPct != null
    ? pc.penaltySplitPct
    : pc.standardSplitPct;

  const cycleStartMs =
    nonRejectedPayouts.length > 0
      ? new Date(nonRejectedPayouts[nonRejectedPayouts.length - 1].requestedAt).getTime()
      : new Date(input.challengeStartDate).getTime();
  const cycleStartDateObj = new Date(cycleStartMs);
  const nextEligibleDateObj =
    pc.payoutCycleUnit === "business"
      ? addBusinessDays(cycleStartDateObj, pc.payoutCycleLength, dailyResetTz)
      : addCalendarDays(cycleStartDateObj, pc.payoutCycleLength);
  const cycleWindowElapsed = now.getTime() >= nextEligibleDateObj.getTime();

  const rollingCutoffMs = now.getTime() - 30 * 86_400_000;
  const rolling30DayPaidAndApprovedCents = paidAndApprovedPayouts
    .filter((p) => new Date(p.processedAt ?? p.requestedAt).getTime() >= rollingCutoffMs)
    .reduce((s, p) => s + (p.traderShareCents || 0), 0);
  const lifetimePaidCents = paidAndApprovedPayouts.reduce((s, p) => s + (p.traderShareCents || 0), 0);
  const remainingRolling30DayCapCents =
    pc.rolling30DayCapCents != null
      ? Math.max(0, pc.rolling30DayCapCents - rolling30DayPaidAndApprovedCents)
      : null;

  const applicablePayoutCapPct =
    payoutNumber === 1
      ? pc.firstPayoutCapPct
      : payoutNumber === 2
        ? pc.secondPayoutCapPct
        : pc.subsequentPayoutCapPct;
  const applicablePayoutCapCents =
    applicablePayoutCapPct != null ? Math.round(startingBalanceCents * (applicablePayoutCapPct / 100)) : null;

  const alreadyRequestedGrossCents = paidAndApprovedPayouts.reduce(
    (s, p) => s + (p.requestedGrossCents || 0),
    0,
  );
  const grossEligibleProfitCents = Math.max(0, eligibleProfitCents - alreadyRequestedGrossCents);
  const minWithdrawalMet = grossEligibleProfitCents >= pc.minWithdrawalCents;
  const minPayoutDayThresholdCents =
    pc.minDailyProfitCents ??
    (pc.minDailyProfitPct != null ? Math.round(startingBalanceCents * (pc.minDailyProfitPct / 100)) : 0);
  const payoutQualifyingDaysCompleted = dayHistory.filter(
    (d) =>
      d.tradeCount > 0 &&
      new Date(`${d.cycleKey}T23:59:59.999Z`).getTime() >= cycleStartMs &&
      (minPayoutDayThresholdCents > 0
        ? d.eligibleRealizedCents >= minPayoutDayThresholdCents
        : d.eligibleRealizedCents > 0),
  ).length;
  const payoutQualifyingDaysMet = payoutQualifyingDaysCompleted >= pc.minQualifyingDays;

  let maxGrossByPhaseCap = applicablePayoutCapCents != null
    ? Math.min(grossEligibleProfitCents, applicablePayoutCapCents)
    : grossEligibleProfitCents;
  let estTraderShare = Math.round(maxGrossByPhaseCap * (effectiveSplitPct / 100));
  if (remainingRolling30DayCapCents != null && estTraderShare > remainingRolling30DayCapCents) {
    estTraderShare = remainingRolling30DayCapCents;
    maxGrossByPhaseCap = Math.round(estTraderShare / (effectiveSplitPct / 100));
  }
  const estFirmShare = Math.max(0, maxGrossByPhaseCap - estTraderShare);

  const anyHardBreachSoFar =
    dailyLossBreached ||
    ddBreached ||
    saverBreached ||
    timeExpired ||
    inactivityBreached ||
    riskPerIdeaViolations > 0 ||
    slViolationTradeIds.length > 0 ||
    openVolState === "breached" ||
    leverageViolations.length > 0 ||
    (newsRule?.enforcementType === "hard_breach" && newsViolations.length > 0);

  let payoutEligible = false;
  let payoutReason = "Only funded accounts are eligible for profit split payouts.";
  if (isFunded) {
    if (anyHardBreachSoFar) {
      payoutEligible = false;
      payoutReason = "Active breach detected; payouts suspended.";
    } else if (!cycleWindowElapsed) {
      payoutEligible = false;
      payoutReason = `Waiting for payout cycle completion (${pc.payoutCycleLength} ${pc.payoutCycleUnit} days — next eligible ${nextEligibleDateObj.toISOString().slice(0, 10)}).`;
    } else if (!minWithdrawalMet) {
      payoutEligible = false;
      payoutReason = `Gross eligible profit ($${(grossEligibleProfitCents / 100).toFixed(2)}) is below minimum withdrawal ($${(pc.minWithdrawalCents / 100).toFixed(2)}).`;
    } else if (!payoutQualifyingDaysMet) {
      payoutEligible = false;
      payoutReason = `Completed ${payoutQualifyingDaysCompleted}/${pc.minQualifyingDays} qualifying profitable days required this cycle.`;
    } else if (remainingRolling30DayCapCents != null && remainingRolling30DayCapCents <= 0) {
      payoutEligible = false;
      payoutReason = `Rolling 30-day payout cap ($${((pc.rolling30DayCapCents || 0) / 100).toFixed(2)}) has been reached.`;
    } else {
      payoutEligible = true;
      payoutReason = `Eligible for Payout #${payoutNumber}: est. trader share $${(estTraderShare / 100).toFixed(2)} (${effectiveSplitPct}% split).`;
    }
  }

  // =========================================================================
  // 9. Build Per-Rule Evaluation Rows & Events
  // =========================================================================
  const attestationMap = new Map<string, AttestationInput>();
  for (const a of input.attestations || []) {
    attestationMap.set(a.ruleId, a);
    attestationMap.set(a.ruleKey, a);
  }

  const targetRule = input.rules.find((r) => ruleAppliesToPhase(r, phase) && r.ruleKey === "profit_target");
  const targetCents =
    targetRule?.config.targetCents ??
    phase.profitTargetCents ??
    (targetRule?.config.targetPct != null ? Math.round(startingBalanceCents * (targetRule.config.targetPct / 100)) : null);
  const targetPct = targetRule?.config.targetPct ?? phase.profitTargetPct ?? null;
  const targetReached = targetCents != null && targetCents > 0 ? eligibleProfitCents >= targetCents : true;
  const remainingTargetCents =
    targetCents != null && targetCents > 0 ? Math.max(0, targetCents - eligibleProfitCents) : null;
  const targetProgressPct =
    targetCents != null && targetCents > 0 ? Math.round((eligibleProfitCents / targetCents) * 100) : null;

  const evaluatedRules: EvaluatedRuleResult[] = [];
  const ruleEventsToSync: RuleEventDraft[] = [];

  for (const rule of input.rules) {
    if (!ruleAppliesToPhase(rule, phase)) {
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: rule.scope.phases.join(", "),
          state: "not_applicable",
          configuredThreshold: "—",
          measuredValue: "—",
          remainingAllowance: "—",
          consequence: rule.enforcementType.replace(/_/g, " "),
          explanation: `Applies to [${rule.scope.phases.join(", ")}] — inactive during ${phase.name}.`,
          formula: rule.formulaSummary,
          inputsSummary: "Current phase excluded",
          dataSources: rule.requiredDataSources,
          verificationStatus: "not_applicable",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
        }),
      );
      continue;
    }

    if (rule.ruleKey === "profit_target") {
      const state: RuleEvaluationState =
        targetCents == null || targetCents <= 0
          ? "not_applicable"
          : targetReached
            ? "satisfied"
            : "not_yet_satisfied";
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state,
          configuredThreshold: targetCents != null ? `+$${(targetCents / 100).toFixed(2)} (${targetPct}%)` : "None",
          measuredValue: `${eligibleProfitCents >= 0 ? "+" : "-"}$${(Math.abs(eligibleProfitCents) / 100).toFixed(2)}`,
          remainingAllowance:
            remainingTargetCents != null ? `$${(remainingTargetCents / 100).toFixed(2)} remaining` : "—",
          consequence: "Required to advance phase (subject to firm approval)",
          explanation:
            disqualifiedProfitCents !== 0
              ? `Raw realized P&L $${(rawRealizedNetPnlCents / 100).toFixed(2)} adjusted by -$${(disqualifiedProfitCents / 100).toFixed(2)} disqualified profit -> $${(eligibleProfitCents / 100).toFixed(2)} eligible.`
              : `Eligible realized profit: $${(eligibleProfitCents / 100).toFixed(2)}.`,
          formula: rule.formulaSummary,
          inputsSummary: `${validRealizedTrades.length} realized trade(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: "verified",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: Array.from(disqualifiedTradeIdsSet),
        }),
      );
      if (targetReached && targetCents != null && targetCents > 0) {
        ruleEventsToSync.push({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          ruleName: rule.name,
          phaseId: phase.id,
          eventType: "target_achieved",
          severity: "info",
          dedupKey: `target_achieved_${phase.id}`,
          sourceTradeIds: validRealizedTrades.map((t) => t.id),
          recordedValue: `$${(eligibleProfitCents / 100).toFixed(2)}`,
          thresholdValue: `$${(targetCents / 100).toFixed(2)}`,
          consequence: "Eligible for target review",
          profitAdjustmentCents: 0,
          isPermanent: false,
          isReversible: true,
          isAutoDetected: true,
          requiresConfirmation: false,
          occurredAt: nowIso,
          details: { targetCents, eligibleProfitCents },
        });
      }
    } else if (rule.ruleKey === "daily_loss") {
      if (dailyLossMissingDataReason) missingDataRequirementsSet.add(dailyLossMissingDataReason);
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: dailyLossState,
          configuredThreshold:
            dailyLossLimitCents != null
              ? `-$${(dailyLossLimitCents / 100).toFixed(2)} (${dailyLossLimitPct}%) · Reset ${String(dailyResetHour).padStart(2, "0")}:00 ${dailyResetTz}`
              : "Unconfigured",
          measuredValue: `Today -$${(currentDailyLossCents / 100).toFixed(2)} (Worst cycle: -$${(worstHistoricalDailyLossCents / 100).toFixed(2)})`,
          remainingAllowance:
            remainingDailyBufferCents != null ? `$${(remainingDailyBufferCents / 100).toFixed(2)} remaining` : "—",
          consequence: "Hard Breach",
          explanation: `Reference basis: ${dailyLossRefBasis}; Evaluation basis: ${dailyLossEvalBasis}; Daily floor: $${((todayFloorCents ?? 0) / 100).toFixed(2)}.`,
          formula: rule.formulaSummary,
          inputsSummary: `${cycleBuckets.size} cycle(s), ${verifiedSnapshots.length} equity snapshot(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: dailyLossState === "pending_verification" ? "provisional" : "verified",
          missingDataHint: dailyLossMissingDataReason,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: worstDailyTradeIds,
        }),
      );
      if (dailyLossBreached) {
        ruleEventsToSync.push({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          ruleName: rule.name,
          phaseId: phase.id,
          eventType: "breach",
          severity: "hard_breach",
          dedupKey: `daily_loss_breach_${phase.id}_${worstHistoricalCycleKey}`,
          sourceTradeIds: worstDailyTradeIds,
          recordedValue: `-$${(worstHistoricalDailyLossCents / 100).toFixed(2)}`,
          thresholdValue: `-$${((dailyLossLimitCents ?? 0) / 100).toFixed(2)}`,
          consequence: "Hard Account Breach",
          profitAdjustmentCents: 0,
          isPermanent: false,
          isReversible: true,
          isAutoDetected: true,
          requiresConfirmation: false,
          occurredAt: `${worstHistoricalCycleKey}T23:59:59.000Z`,
          details: { cycleKey: worstHistoricalCycleKey },
        });
      }
    } else if (rule.ruleKey === "max_drawdown") {
      if (ddMissingDataReason) missingDataRequirementsSet.add(ddMissingDataReason);
      const floorDesc = floorLockedAtInitial
        ? `Locked at Initial Balance ($${(startingBalanceCents / 100).toFixed(2)})`
        : ddType === "trailing"
          ? `Trailing Floor ($${((effectiveDdFloorCents ?? 0) / 100).toFixed(2)})`
          : `Static Floor ($${((effectiveDdFloorCents ?? 0) / 100).toFixed(2)})`;
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: ddState,
          configuredThreshold:
            ddLimitCents != null
              ? `${ddType.toUpperCase()} $${(ddLimitCents / 100).toFixed(2)} (${ddLimitPct}%)`
              : "Unconfigured",
          measuredValue: `DD $${(currentDrawdownCents / 100).toFixed(2)} (Max observed: $${(maxObservedDrawdownCents / 100).toFixed(2)})`,
          remainingAllowance:
            remainingDdBufferCents != null ? `$${(remainingDdBufferCents / 100).toFixed(2)} (${floorDesc})` : "—",
          consequence: "Hard Breach",
          explanation: `HWM $${(hwmCents / 100).toFixed(2)} · Floor State: ${floorLockedAtInitial ? "Locked at Initial Balance" : ddType}.`,
          formula: rule.formulaSummary,
          inputsSummary: `${timelinePoints.length} chronological balance/equity checkpoints`,
          dataSources: rule.requiredDataSources,
          verificationStatus: ddState === "unverifiable" ? "unverifiable" : "verified",
          missingDataHint: ddMissingDataReason,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
        }),
      );
      if (ddBreached) {
        ruleEventsToSync.push({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          ruleName: rule.name,
          phaseId: phase.id,
          eventType: "breach",
          severity: "hard_breach",
          dedupKey: `max_drawdown_breach_${phase.id}`,
          sourceTradeIds: validRealizedTrades.slice(-5).map((t) => t.id),
          recordedValue: `$${(maxObservedDrawdownCents / 100).toFixed(2)}`,
          thresholdValue: `$${((ddLimitCents ?? 0) / 100).toFixed(2)}`,
          consequence: "Hard Account Breach",
          profitAdjustmentCents: 0,
          isPermanent: false,
          isReversible: true,
          isAutoDetected: true,
          requiresConfirmation: false,
          occurredAt: nowIso,
          details: { floorLockedAtInitial, hwmCents },
        });
      }
    } else if (rule.ruleKey === "profitable_days" || rule.ruleKey === "min_trading_days") {
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: profitableDaysSatisfied ? "satisfied" : "not_yet_satisfied",
          configuredThreshold: `${requiredDays} day(s) >= $${(minDailyProfitCents / 100).toFixed(2)} (${profDayTz})`,
          measuredValue: `${completedQualifyingDays} / ${requiredDays} qualifying days`,
          remainingAllowance: `${Math.max(0, requiredDays - completedQualifyingDays)} day(s) needed`,
          consequence: "Eligibility requirement before pass / payout",
          explanation: `Counted ${completedQualifyingDays} day(s) meeting >= $${(minDailyProfitCents / 100).toFixed(2)} eligible profit.`,
          formula: rule.formulaSummary,
          inputsSummary: `${dayHistory.length} active day(s) checked`,
          dataSources: rule.requiredDataSources,
          verificationStatus: "verified",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
        }),
      );
    } else if (rule.ruleKey === "eval_time_limit") {
      const state: RuleEvaluationState = !hasTimeLimit
        ? "not_applicable"
        : timeExpired
          ? "breached"
          : remainingTimeDays != null && remainingTimeDays <= 7
            ? "at_risk"
            : "satisfied";
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state,
          configuredThreshold: `${timeLimitDays} ${timeLimitUnit} days${combinedGroup ? " (Combined Eval)" : ""}`,
          measuredValue: `${elapsedDays} ${timeLimitUnit} days elapsed`,
          remainingAllowance: `${remainingTimeDays ?? 0} days remaining (Deadline ${deadlineDate?.toISOString().slice(0, 10) || "—"})`,
          consequence: "Evaluation expires on deadline",
          explanation: combinedGroup
            ? `Shared across combined group "${combinedGroup}" starting ${combinedGroupStartDate.toISOString().slice(0, 10)} (does not reset in Phase 2).`
            : `Phase deadline from ${combinedGroupStartDate.toISOString().slice(0, 10)}.`,
          formula: rule.formulaSummary,
          inputsSummary: `Start ${combinedGroupStartDate.toISOString().slice(0, 10)}`,
          dataSources: rule.requiredDataSources,
          verificationStatus: "verified",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
        }),
      );
    } else if (rule.ruleKey === "m2_account_saver") {
      const state: RuleEvaluationState = saverNeedsConfirmation
        ? "pending_verification"
        : saverBreached
          ? "breached"
          : saverPermanentSplitActive
            ? "at_risk"
            : hasVerifiedEquityHistory || validRealizedTrades.length === 0
              ? "satisfied"
              : "pending_verification";
      if (saverNeedsConfirmation) {
        missingDataRequirementsSet.add(
          "M2 Account Saver requires confirmation of exact 2% trigger reference & recovery policy before automated trigger enforcement.",
        );
      }
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state,
          configuredThreshold: `2% trigger (Ref: ${rule.config.saverReferenceBasis || "unset"}, Recovery: ${rule.config.saverRecoveryCondition || "unset"})`,
          measuredValue: `${saverTriggerCount} / ${rule.config.saverMaxTriggersBeforeBreach ?? 2} trigger(s)`,
          remainingAllowance:
            saverBreached
              ? "Second trigger reached — Breached"
              : saverPermanentSplitActive
                ? `Split permanently reduced to ${rule.config.saverFirstTriggerSplitPct ?? 50}% (1 trigger remaining)`
                : "0 triggers recorded",
          consequence: "Trigger 1: 50% split + policy close (needs broker confirmation); Trigger 2: Permanent breach",
          explanation: saverNeedsConfirmation
            ? "Ambiguous Account Saver trigger reference or recovery rule requires explicit user configuration."
            : saverPermanentSplitActive
              ? "Trigger #1 active: future funded profit split locked to 50%; AlphaPips cannot auto-close broker orders (requires broker confirmation)."
              : "No Account Saver trigger detected.",
          formula: rule.formulaSummary,
          inputsSummary: `${saverEventsSummary.length} trigger event(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: saverNeedsConfirmation ? "unverifiable" : "provisional",
          missingDataHint: saverNeedsConfirmation
            ? "Select trigger reference basis & recovery condition in Rulebook Settings."
            : "AlphaPips tracks triggers in ledger only; broker position auto-close requires broker confirmation.",
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
          unresolved: saverNeedsConfirmation,
        }),
      );
      for (const sEv of saverEventsSummary) {
        ruleEventsToSync.push({
          ruleId: rule.id,
          ruleKey: "m2_account_saver",
          ruleName: rule.name,
          phaseId: phase.id,
          eventType: "account_saver_trigger",
          severity: sEv.triggerNumber >= 2 ? "hard_breach" : "conditional_penalty",
          dedupKey: `account_saver_trigger_${sEv.triggerNumber}`,
          sourceTradeIds: [],
          recordedValue: sEv.recordedValue,
          thresholdValue: `2% Account Saver Trigger #${sEv.triggerNumber}`,
          consequence: sEv.consequence,
          profitAdjustmentCents: 0,
          isPermanent: true,
          isReversible: false,
          isAutoDetected: true,
          requiresConfirmation: true,
          occurredAt: sEv.occurredAt,
          details: { triggerNumber: sEv.triggerNumber },
        });
      }
    } else if (rule.ruleKey === "min_holding_time") {
      const consequence = rule.config.fastCloseConsequence || "exclude_profitable_only";
      const state: RuleEvaluationState = minHoldingViolationsCount > 0 ? "breached" : "satisfied";
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state,
          configuredThreshold: `>= ${rule.config.minHoldingSeconds}s (${consequence.replace(/_/g, " ")})`,
          measuredValue: `${minHoldingViolationsCount} violation(s)`,
          remainingAllowance:
            consequence === "void_trade"
              ? `${voidedTradesCount} voided (-$${(disqualifiedProfitCents / 100).toFixed(2)})`
              : `${excludedProfitTradesCount} excluded`,
          consequence: consequence === "void_trade" ? "Void entire fast trade" : "Exclude fast-trade profit only",
          explanation:
            minHoldingViolationsCount > 0
              ? `${minHoldingViolationsCount} trade(s) closed under ${rule.config.minHoldingSeconds}s received ${consequence} treatment.`
              : `All closed trades held at least ${rule.config.minHoldingSeconds}s.`,
          formula: rule.formulaSummary,
          inputsSummary: `${validRealizedTrades.length} closed trade(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: "verified",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: minHoldViolatingTradeIds,
        }),
      );
      for (const tid of minHoldViolatingTradeIds) {
        ruleEventsToSync.push({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          ruleName: rule.name,
          phaseId: phase.id,
          eventType: "warning",
          severity: "profit_adjustment",
          dedupKey: `min_hold_${tid}`,
          sourceTradeId: tid,
          sourceTradeIds: [tid],
          recordedValue: `< ${rule.config.minHoldingSeconds}s`,
          thresholdValue: `>= ${rule.config.minHoldingSeconds}s`,
          consequence: consequence,
          profitAdjustmentCents: tradeAdjustments.find((a) => a.tradeId === tid)?.deductedCents ?? 0,
          isPermanent: false,
          isReversible: true,
          isAutoDetected: true,
          requiresConfirmation: false,
          occurredAt: nowIso,
          details: { consequence },
        });
      }
    } else if (rule.ruleKey === "news_profit_cap" || rule.ruleKey === "news_restriction_window" || rule.ruleKey === "news_trading_eval") {
      if (newsMissingHint) missingDataRequirementsSet.add(newsMissingHint);
      const isCap = rule.config.newsMode === "profit_cap";
      const isProhibited = rule.config.newsMode === "prohibited";
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: newsComplianceState,
          configuredThreshold: isCap
            ? `<= ${rule.config.newsProfitCapPct}% per event (±${rule.config.newsMinutesBefore ?? 5}m)`
            : isProhibited
              ? `No open/close within ±${rule.config.newsMinutesBefore ?? 5}m of high-impact news`
              : "Allowed without restrictions",
          measuredValue: isCap
            ? `$${(newsProfitDeductedCents / 100).toFixed(2)} excess deducted`
            : isProhibited
              ? `${newsViolations.length} news window fill(s)`
              : "Permitted",
          remainingAllowance: isCap
            ? `${newsCapBreaches.length} event(s) capped`
            : isProhibited
              ? `${newsViolations.length} breach(es)`
              : "Unlimited",
          consequence: isCap ? "Deduct excess event profit" : isProhibited ? "Hard Breach" : "Informational",
          explanation:
            newsMissingHint ||
            (newsCapBreaches.length > 0
              ? `Deducted $${(newsProfitDeductedCents / 100).toFixed(2)} excess profit across ${newsCapBreaches.length} news event(s).`
              : newsViolations.length > 0
                ? `${newsViolations.length} open/close fill(s) occurred inside prohibited ±5m high-impact window.`
                : "No news rule violations detected."),
          formula: rule.formulaSummary,
          inputsSummary: `${(input.newsEvents || []).length} calendar event(s) checked`,
          dataSources: rule.requiredDataSources,
          verificationStatus: newsComplianceState === "pending_verification" ? "provisional" : "verified",
          missingDataHint: newsMissingHint,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [
            ...newsViolations.map((v) => v.tradeId),
            ...newsCapBreaches.flatMap((c) => c.tradeIds),
          ],
        }),
      );
      for (const nv of newsViolations) {
        ruleEventsToSync.push({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          ruleName: rule.name,
          phaseId: phase.id,
          eventType: "breach",
          severity: "hard_breach",
          dedupKey: `news_prohibited_${nv.tradeId}_${nv.eventId}`,
          sourceTradeId: nv.tradeId,
          sourceTradeIds: [nv.tradeId],
          recordedValue: `${nv.kind} near "${nv.title}"`,
          thresholdValue: `Outside ±${rule.config.newsMinutesBefore ?? 5}m`,
          consequence: "Hard Breach",
          profitAdjustmentCents: 0,
          isPermanent: false,
          isReversible: true,
          isAutoDetected: true,
          requiresConfirmation: false,
          occurredAt: nv.timestamp,
          details: nv,
        });
      }
      for (const nb of newsCapBreaches) {
        ruleEventsToSync.push({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          ruleName: rule.name,
          phaseId: phase.id,
          eventType: "warning",
          severity: "profit_adjustment",
          dedupKey: `news_cap_${phase.id}_${nb.eventId}`,
          sourceTradeIds: nb.tradeIds,
          recordedValue: `+$${(nb.excessCents / 100).toFixed(2)} excess`,
          thresholdValue: `$${(nb.capCents / 100).toFixed(2)}`,
          consequence: "Excess news profit deducted",
          profitAdjustmentCents: nb.excessCents,
          isPermanent: false,
          isReversible: true,
          isAutoDetected: true,
          requiresConfirmation: false,
          occurredAt: nowIso,
          details: nb,
        });
      }
    } else if (rule.ruleKey === "max_risk_per_idea") {
      if (ideaRiskMissingHint) missingDataRequirementsSet.add(ideaRiskMissingHint);
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: ideaRiskState,
          configuredThreshold: `<= ${rule.config.maxRiskPerIdeaPct}% per idea ($${((startingBalanceCents * ((rule.config.maxRiskPerIdeaPct ?? 3) / 100)) / 100).toFixed(2)})`,
          measuredValue: `${riskPerIdeaViolations} idea(s) over cap`,
          remainingAllowance: riskPerIdeaViolations === 0 ? "Within limit" : "Exceeded",
          consequence: "Hard Breach",
          explanation: ideaRiskMissingHint || (riskPerIdeaViolations > 0 ? `${riskPerIdeaViolations} trade idea(s) exceeded 3% initial risk.` : "All grouped trade ideas within risk cap."),
          formula: rule.formulaSummary,
          inputsSummary: `${allRelevantTrades.length} trade(s) grouped by tradeIdeaId`,
          dataSources: rule.requiredDataSources,
          verificationStatus: ideaRiskState === "unverifiable" ? "unverifiable" : "verified",
          missingDataHint: ideaRiskMissingHint,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: ideaViolationTradeIds,
        }),
      );
    } else if (rule.ruleKey === "stop_loss_deadline" || rule.ruleKey === "stop_loss_policy") {
      if (slMissingHint) missingDataRequirementsSet.add(slMissingHint);
      const att = attestationMap.get(rule.id) ?? attestationMap.get(rule.ruleKey);
      const finalSlState: RuleEvaluationState =
        slComplianceState === "unverifiable" && att?.status === "compliant_user_confirmed"
          ? "satisfied"
          : slComplianceState;
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: finalSlState,
          configuredThreshold: rule.config.stopLossDeadlineSeconds != null ? `<= ${rule.config.stopLossDeadlineSeconds}s after entry` : "Initial SL required",
          measuredValue: `${slViolationTradeIds.length} late/missing violation(s)`,
          remainingAllowance: slMissingTimestampCount > 0 ? `${slMissingTimestampCount} missing SL timestamp` : "All verified",
          consequence: rule.enforcementType.replace(/_/g, " "),
          explanation: slMissingHint || (slViolationTradeIds.length > 0 ? `${slViolationTradeIds.length} trade(s) exceeded stop-loss deadline.` : "Stop-loss requirement met."),
          formula: rule.formulaSummary,
          inputsSummary: `${allRelevantTrades.length} trade(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: att?.status === "compliant_user_confirmed" ? "manual" : slComplianceState === "unverifiable" ? "unverifiable" : "verified",
          missingDataHint: att?.status === "compliant_user_confirmed" ? null : slMissingHint,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: slViolationTradeIds,
        }),
      );
    } else if (rule.ruleKey === "max_open_volume") {
      const hint = !openVolumeHasTelemetry && validRealizedTrades.length > 0
        ? "Simultaneous historical open-position volume cannot be verified from closed trades without AccountEquitySnapshot.openVolumeLots or open-position broker telemetry."
        : null;
      if (hint) missingDataRequirementsSet.add(hint);
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: openVolState,
          configuredThreshold: `<= ${maxOpenVolumeLots} lots open simultaneously`,
          measuredValue: openVolumeHasTelemetry ? `${openVolumeObserved} lots max observed` : "No telemetry",
          remainingAllowance: maxOpenVolumeLots != null && openVolumeHasTelemetry ? `${Math.max(0, maxOpenVolumeLots - openVolumeObserved).toFixed(2)} lots free` : "Pending telemetry",
          consequence: "Hard Breach",
          explanation: hint || `Peak observed simultaneous open volume: ${openVolumeObserved} lots vs ${maxOpenVolumeLots} lots limit.`,
          formula: rule.formulaSummary,
          inputsSummary: `${openTrades.length} open position(s), ${snapshotVolumes.length} snapshot(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: openVolState === "unverifiable" ? "unverifiable" : "verified",
          missingDataHint: hint,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: openTrades.map((t) => t.id),
        }),
      );
    } else if (rule.ruleKey === "instrument_leverage") {
      if (leverageMissingHint) missingDataRequirementsSet.add(leverageMissingHint);
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: leverageState,
          configuredThreshold: Object.entries(rule.config.maxLeverageByAssetClass || {}).map(([k, v]) => `${k}: 1:${v}`).join(" · "),
          measuredValue: leverageViolations.length > 0 ? `${leverageViolations[0].actual}:1 (${leverageViolations[0].symbol})` : `${leverageViolations.length} violation(s)`,
          remainingAllowance: leverageViolations.length > 0 ? `${leverageViolations.length} exceeded` : "Compliant",
          consequence: rule.enforcementType.replace(/_/g, " "),
          explanation: leverageMissingHint || (leverageViolations.length > 0 ? `${leverageViolations[0].symbol} reached ${leverageViolations[0].actual}:1 > ${leverageViolations[0].maxAllowed}:1 limit.` : "All verified positions within asset-class leverage limits."),
          formula: rule.formulaSummary,
          inputsSummary: `${allRelevantTrades.length} trade(s) checked against verified contract specs`,
          dataSources: rule.requiredDataSources,
          verificationStatus: leverageState === "unverifiable" ? "unverifiable" : "verified",
          missingDataHint: leverageMissingHint,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: leverageViolations.map((v) => v.tradeId),
        }),
      );
    } else if (rule.ruleKey === "inactivity_limit") {
      const state: RuleEvaluationState = inactivityBreached
        ? "breached"
        : maxInactivityDays != null && inactivityDaysElapsed >= maxInactivityDays - 5
          ? "at_risk"
          : "satisfied";
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state,
          configuredThreshold: `1+ trade every ${maxInactivityDays} days`,
          measuredValue: `${inactivityDaysElapsed} day(s) since last trade`,
          remainingAllowance: maxInactivityDays != null ? `${Math.max(0, maxInactivityDays - inactivityDaysElapsed)} days before expiry` : "—",
          consequence: "Inactivity closure",
          explanation: `Last qualifying trade: ${lastTradeMs ? new Date(lastTradeMs).toISOString().slice(0, 10) : "None yet"}.`,
          formula: rule.formulaSummary,
          inputsSummary: `${allRelevantTrades.length} trade(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: "verified",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
        }),
      );
    } else if (rule.ruleKey === "overnight_weekend_holding") {
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: "satisfied",
          configuredThreshold: `Overnight: ${rule.config.overnightAllowed ? "Allowed" : "No"} · Weekend: ${rule.config.weekendAllowed ? "Allowed" : "No"}`,
          measuredValue: "Permitted",
          remainingAllowance: "—",
          consequence: "Informational",
          explanation: "Both overnight and weekend holding are allowed under this template.",
          formula: rule.formulaSummary,
          inputsSummary: `${allRelevantTrades.length} trade(s)`,
          dataSources: rule.requiredDataSources,
          verificationStatus: "verified",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
        }),
      );
    } else if (rule.ruleKey === "payout_rules") {
      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state: payoutEligible ? "satisfied" : "not_yet_satisfied",
          configuredThreshold: `${effectiveSplitPct}% split · ${pc.payoutCycleLength} ${pc.payoutCycleUnit} days · Min $${(pc.minWithdrawalCents / 100).toFixed(2)}`,
          measuredValue: `Eligible: $${(estTraderShare / 100).toFixed(2)} (Payout #${payoutNumber})`,
          remainingAllowance: remainingRolling30DayCapCents != null ? `Rolling 30d left: $${(remainingRolling30DayCapCents / 100).toFixed(2)}` : "Uncapped",
          consequence: "Controls funded withdrawal eligibility & split",
          explanation: payoutReason,
          formula: rule.formulaSummary,
          inputsSummary: `${nonRejectedPayouts.length} prior payout(s), ${payoutQualifyingDaysCompleted}/${pc.minQualifyingDays} days`,
          dataSources: rule.requiredDataSources,
          verificationStatus: "verified",
          missingDataHint: null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: [],
        }),
      );
    } else {
      // Prohibited practices / hybrid / manual / custom
      const att = attestationMap.get(rule.id) ?? attestationMap.get(rule.ruleKey);
      let state: RuleEvaluationState = "pending_verification";
      let explanation = "Requires manual compliance confirmation or external provider attestation; AlphaPips cannot verify off-platform conduct automatically.";

      // Optional observable same-account overlapping opposite positions check for hedging
      let hedgeTradeIds: string[] = [];
      if (rule.ruleKey === "hedging_martingale_grid" && openTrades.length > 1) {
        const bySym = new Map<string, Set<string>>();
        for (const ot of openTrades) {
          const set = bySym.get(ot.instrumentSymbol) ?? new Set<string>();
          if (ot.direction) set.add(ot.direction);
          bySym.set(ot.instrumentSymbol, set);
        }
        for (const [sym, dirs] of bySym.entries()) {
          if (dirs.has("long") && dirs.has("short")) {
            hedgeTradeIds = openTrades.filter((ot) => ot.instrumentSymbol === sym).map((ot) => ot.id);
          }
        }
      }

      if (hedgeTradeIds.length > 0 || att?.status === "violation_confirmed") {
        state = "breached";
        explanation =
          hedgeTradeIds.length > 0
            ? "Opposite Long & Short open positions detected simultaneously on the same instrument."
            : `Confirmed violation recorded in compliance log${att?.notes ? `: ${att.notes}` : "."}`;
      } else if (att?.status === "potential_violation") {
        state = "at_risk";
        explanation = `Flagged in compliance log${att.notes ? `: ${att.notes}` : "."}`;
      } else if (att?.status === "compliant_user_confirmed") {
        state = "satisfied";
        explanation = `User-confirmed compliant${att.notes ? `: ${att.notes}` : "."}`;
      } else if (att?.status === "unverifiable") {
        state = "unverifiable";
      } else if (rule.evaluationMode === "manual") {
        state = "pending_verification";
        missingDataRequirementsSet.add(`Manual compliance attestation pending for "${rule.name}".`);
      }

      evaluatedRules.push(
        makeEvalResult({
          ruleId: rule.id,
          ruleKey: rule.ruleKey,
          name: rule.name,
          category: rule.category,
          enforcementType: rule.enforcementType,
          applicablePhase: phase.name,
          state,
          configuredThreshold: "Manual / Prohibited Policy",
          measuredValue: att ? att.status.replace(/_/g, " ") : "Awaiting user confirmation",
          remainingAllowance: state === "satisfied" ? "Confirmed" : "Review needed",
          consequence: rule.enforcementType.replace(/_/g, " "),
          explanation,
          formula: rule.formulaSummary,
          inputsSummary: att ? `Attested ${att.attestedAt ? new Date(att.attestedAt).toISOString().slice(0, 10) : ""}` : "No attestation logged",
          dataSources: rule.requiredDataSources,
          verificationStatus: att ? "manual" : "unverifiable",
          missingDataHint: state === "pending_verification" || state === "unverifiable" ? explanation : null,
          ruleVersionNumber: input.rulebookVersionNumber,
          evaluatedAt: nowIso,
          affectedTradeIds: hedgeTradeIds,
        }),
      );
    }
  }

  // Overall compliance & challenge pass eligibility (must satisfy target AND qualifying days AND no hard breach!)
  const eligibleForPhasePass =
    phase.phaseType === "evaluation" &&
    input.tierSupported &&
    !anyHardBreachSoFar &&
    targetReached &&
    profitableDaysSatisfied;

  let overallStatus: RulebookEvaluationResult["overallStatus"] = "in_progress";
  let statusReason = `Phase in progress (${validRealizedTrades.length} realized trades, $${(eligibleProfitCents / 100).toFixed(2)} eligible P&L).`;

  if (!input.tierSupported || input.unresolvedItems.some((u) => u.severity === "material" && !u.resolved)) {
    overallStatus = "pending_verification";
    statusReason = "Unresolved rulebook configuration parameters or unsupported account tier require confirmation.";
  } else if (timeExpired || inactivityBreached) {
    overallStatus = "expired";
    statusReason = timeExpired
      ? `Evaluation time limit (${timeLimitDays} ${timeLimitUnit} days) expired.`
      : `Inactivity limit (${maxInactivityDays} days) exceeded.`;
  } else if (anyHardBreachSoFar) {
    overallStatus = "breached";
    statusReason = "Hard rule violation detected against challenge terms.";
  } else if (isFunded) {
    overallStatus = "funded";
    statusReason = payoutEligible
      ? `Funded account in good standing — Payout #${payoutNumber} eligible ($${(estTraderShare / 100).toFixed(2)}).`
      : "Funded account in good standing.";
  } else if (eligibleForPhasePass) {
    overallStatus = "passed";
    statusReason = `Evaluation criteria met ($${(eligibleProfitCents / 100).toFixed(2)} eligible profit, ${completedQualifyingDays}/${requiredDays} qualifying days). Subject to provider review.`;
  }

  const activeEvaluated = evaluatedRules.filter((r) => r.state !== "not_applicable");
  const verifiedOrKnownCount = activeEvaluated.filter(
    (r) => r.verificationStatus === "verified" || r.verificationStatus === "manual",
  ).length;
  const dataCompletenessPct =
    activeEvaluated.length > 0 ? Math.round((verifiedOrKnownCount / activeEvaluated.length) * 100) : 100;

  const overallComplianceState: RuleEvaluationState =
    anyHardBreachSoFar
      ? "breached"
      : activeEvaluated.some((r) => r.state === "at_risk")
        ? "at_risk"
        : activeEvaluated.some((r) => r.state === "unverifiable")
          ? "unverifiable"
          : activeEvaluated.some((r) => r.state === "pending_verification")
            ? "pending_verification"
            : activeEvaluated.some((r) => r.state === "not_yet_satisfied")
              ? "not_yet_satisfied"
              : "satisfied";

  return {
    rulebookVersionNumber: input.rulebookVersionNumber,
    rulebookStatus: input.rulebookStatus,
    phaseId: phase.id,
    phaseName: phase.name,
    phaseType: phase.phaseType,
    accountSizeCents: startingBalanceCents,
    currency: input.currency,
    tierLabel: input.tierLabel,
    tierSupported: input.tierSupported,
    overallComplianceState,
    overallStatus,
    statusReason,
    eligibleForPhasePass,
    dataCompletenessPct,
    missingDataRequirements: Array.from(missingDataRequirementsSet),
    unresolvedItems: input.unresolvedItems,
    targetMonitor: {
      hasTarget: targetCents != null && targetCents > 0,
      targetCents,
      targetPct,
      rawNetProfitCents: rawRealizedNetPnlCents,
      eligibleProfitCents,
      disqualifiedProfitCents,
      progressPct: targetProgressPct,
      remainingCents: remainingTargetCents,
      eligibleForReview: eligibleForPhasePass,
      requiresFirmApproval: targetRule?.config.requiresFirmApprovalAfterPass ?? true,
    },
    dailyLossMonitor: {
      limitCents: dailyLossLimitCents,
      limitPct: dailyLossLimitPct,
      referenceBasis: dailyLossRefBasis,
      evalBasis: dailyLossEvalBasis,
      todayReferenceCents,
      todayFloorCents,
      currentDailyLossCents,
      worstHistoricalDailyLossCents,
      worstHistoricalCycleKey,
      remainingBufferCents: remainingDailyBufferCents,
      resetTimezone: dailyResetTz,
      resetHour: dailyResetHour,
      resetLabel: `${String(dailyResetHour).padStart(2, "0")}:00 ${dailyResetTz}`,
      breached: dailyLossBreached,
      state: dailyLossState,
      missingDataReason: dailyLossMissingDataReason,
    },
    drawdownMonitor: {
      drawdownType: ddType,
      evalBasis: ddEvalBasis,
      initialBalanceCents: startingBalanceCents,
      currentBalanceCents,
      currentEquityCents,
      hasVerifiedEquityHistory,
      highWaterMarkCents: hwmCents,
      drawdownLimitCents: ddLimitCents,
      drawdownLimitPct: ddLimitPct,
      drawdownFloorCents: effectiveDdFloorCents,
      floorState: floorLockedAtInitial ? "locked_at_initial" : ddType,
      lockThresholdProfitCents,
      floorLockedAtInitial,
      currentDrawdownCents,
      maxObservedDrawdownCents,
      remainingBufferCents: remainingDdBufferCents,
      breached: ddBreached,
      state: ddState,
      missingDataReason: ddMissingDataReason,
    },
    profitableDaysMonitor: {
      requiredDays,
      completedQualifyingDays,
      remainingDaysNeeded: Math.max(0, requiredDays - completedQualifyingDays),
      minDailyProfitCents,
      minDailyProfitPct: profDaysRule?.config.minDailyProfitPct ?? phase.minDailyProfitPct ?? null,
      timezone: profDayTz,
      satisfied: profitableDaysSatisfied,
      dayHistory,
    },
    timeLimitMonitor: {
      hasLimit: hasTimeLimit,
      limitDays: timeLimitDays,
      limitUnit: timeLimitUnit,
      combinedGroup,
      startDate: combinedGroupStartDate.toISOString(),
      deadlineDate: deadlineDate ? deadlineDate.toISOString() : null,
      elapsedDays,
      remainingDays: remainingTimeDays,
      expired: timeExpired,
    },
    executionMonitor: {
      riskPerIdeaViolations,
      openVolumeLotsObserved: openVolumeObserved,
      maxOpenVolumeLots,
      openVolumeVerified: openVolumeHasTelemetry,
      minHoldingViolationsCount,
      voidedTradesCount,
      excludedProfitTradesCount,
      slDeadlineComplianceState: slComplianceState,
      newsComplianceState,
      newsProfitDeductedCents,
      leverageState,
      lastTradeAt: lastTradeMs ? new Date(lastTradeMs).toISOString() : null,
      inactivityDaysElapsed,
      maxInactivityDays,
    },
    accountSaverMonitor: {
      configured: !saverNeedsConfirmation && saverRule != null,
      needsConfirmation: saverNeedsConfirmation,
      triggerCount: saverTriggerCount,
      maxTriggers: saverRule?.config.saverMaxTriggersBeforeBreach ?? 2,
      permanentPenaltyActive: saverPermanentSplitActive,
      activeSplitPct: saverPermanentSplitActive
        ? (saverRule?.config.saverFirstTriggerSplitPct ?? 50)
        : null,
      requiresBrokerConfirmationNote:
        "AlphaPips does not close live broker positions without an authorized execution integration; triggers require broker confirmation.",
      eventsSummary: saverEventsSummary,
    },
    payoutDashboard: {
      isFunded,
      baseSplitPct: pc.standardSplitPct,
      addonSplitApplied,
      penaltySplitActive: saverPermanentSplitActive,
      effectiveSplitPct,
      payoutNumber,
      cycleNumber,
      cycleLength: pc.payoutCycleLength,
      cycleUnit: pc.payoutCycleUnit,
      cycleStartDate: cycleStartDateObj.toISOString(),
      nextEligiblePayoutDate: nextEligibleDateObj.toISOString(),
      cycleWindowElapsed,
      grossEligibleProfitCents,
      minWithdrawalCents: pc.minWithdrawalCents,
      minWithdrawalMet,
      qualifyingDaysCompleted: payoutQualifyingDaysCompleted,
      qualifyingDaysRequired: pc.minQualifyingDays,
      qualifyingDaysMet: payoutQualifyingDaysMet,
      applicablePayoutCapPct,
      applicablePayoutCapCents,
      rolling30DayPaidAndApprovedCents,
      rolling30DayCapCents: pc.rolling30DayCapCents,
      remainingRolling30DayCapCents,
      lifetimePaidCents,
      lifetimeCapCents: pc.lifetimeCapCents,
      cappedMaxGrossRequestCents: maxGrossByPhaseCap,
      estimatedGrossEligibleCents: grossEligibleProfitCents,
      estimatedTraderShareCents: estTraderShare,
      estimatedFirmShareCents: estFirmShare,
      eligible: payoutEligible,
      eligibilityReason: payoutReason,
    },
    disqualifiedTradeIds: Array.from(disqualifiedTradeIdsSet),
    disqualifiedProfitCents,
    tradeAdjustments,
    evaluatedRules,
    ruleEventsToSync,
    evaluatedAt: nowIso,
    mt5Telemetry: input.mt5Telemetry ?? null,
  };
}
