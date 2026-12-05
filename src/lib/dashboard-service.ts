import { db } from "@/lib/db";
import { getCached, setCached, getUserMt5CacheVersion } from "@/lib/server-cache";
import {
  type TradeMetricRow,
  computeAggregateMetrics,
  buildEquityCurve,
  buildDailyPnl,
  buildRDistribution,
  groupBy,
  generateInsights,
  safeParsePsychTags,
  normalizeTradeOutcome,
} from "@/lib/financial-engine";
import { isSyntheticSampleTrade } from "@/lib/prop-firm-engine";
import { hasUnverifiedEconomics } from "@/lib/instrument-bridge";
import { getSessionLabel } from "@/lib/trading-session";

function safeParseArr(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function resolveDashboardRange(presetInput?: string | null, customFrom?: string | null, customTo?: string | null): {
  from?: Date;
  to?: Date;
  preset: string;
} {
  const preset = presetInput || "thisMonth";
  const now = new Date();
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  const to = new Date(now);
  to.setHours(23, 59, 59, 999);

  switch (preset) {
    case "today":
      break;
    case "thisWeek": {
      const day = (now.getDay() + 6) % 7;
      from.setDate(now.getDate() - day);
      break;
    }
    case "thisMonth":
      from.setDate(1);
      break;
    case "thisQuarter": {
      const q = Math.floor(now.getMonth() / 3);
      from.setMonth(q * 3, 1);
      break;
    }
    case "thisYear":
      from.setMonth(0, 1);
      break;
    case "custom":
      return {
        from: customFrom ? new Date(customFrom) : undefined,
        to: customTo ? new Date(customTo) : undefined,
        preset,
      };
    case "all":
    default:
      return { preset: "all" };
  }
  return { from, to, preset };
}

async function loadDashboardTrades(userId: string, from?: Date, to?: Date, accountId?: string): Promise<TradeMetricRow[]> {
  const where: any = { userId, isArchived: false };
  if (accountId) where.accountId = accountId;
  if (from || to) {
    where.exitTime = {};
    if (from) where.exitTime.gte = from;
    if (to) {
      const endExclusive = new Date(to);
      endExclusive.setDate(endExclusive.getDate() + 1);
      endExclusive.setHours(0, 0, 0, 0);
      where.exitTime.lt = endExclusive;
    }
  }

  // Narrow projection — skips heavy thesisJson, lessons, planAdherenceJson, draftJson
  const rawTrades = await db.trade.findMany({
    where,
    orderBy: { exitTime: "asc" },
    select: {
      id: true,
      netPnlCents: true,
      grossPnlCents: true,
      actualR: true,
      status: true,
      isDraft: true,
      direction: true,
      entryTime: true,
      exitTime: true,
      setupGrade: true,
      instrumentSymbol: true,
      session: true,
      strategyId: true,
      strategyVersionId: true,
      behaviorFlagsJson: true,
      psychBeforeJson: true,
      tagsJson: true,
      notes: true,
      setupJson: true,
    },
  });

  const rows: TradeMetricRow[] = [];
  for (const t of rawTrades) {
    if (isSyntheticSampleTrade(t) || hasUnverifiedEconomics(t)) continue;
    const norm = normalizeTradeOutcome({
      status: t.status,
      netPnlCents: t.netPnlCents,
      isDraft: t.isDraft,
    });
    if (norm.status !== "closed" && norm.status !== "partial") continue;
    const flags = safeParseArr(t.behaviorFlagsJson);
    rows.push({
      id: t.id,
      netPnlCents: t.netPnlCents,
      grossPnlCents: t.grossPnlCents,
      actualR: t.actualR,
      status: norm.status,
      outcome: norm.outcome as any,
      direction: t.direction,
      entryTime: t.entryTime ? t.entryTime.toISOString() : null,
      exitTime: t.exitTime ? t.exitTime.toISOString() : null,
      setupGrade: t.setupGrade,
      instrumentSymbol: t.instrumentSymbol,
      session: t.session,
      strategyId: t.strategyId,
      strategyVersionId: t.strategyVersionId,
      behaviorFlags: flags,
      psychTags: safeParsePsychTags(t.psychBeforeJson),
      ruleCompliant: flags.length === 0,
    });
  }
  return rows;
}

export async function buildDashboardForUser(options: {
  userId: string;
  preset: string;
  from?: Date;
  to?: Date;
  accountId?: string;
  mt5Ver?: string;
}) {
  const { userId, preset, from, to, accountId } = options;
  const mt5Ver = options.mt5Ver ?? (await getUserMt5CacheVersion(db, userId));
  const cacheKey = `dashboard:${userId}:${mt5Ver}:${preset}:${accountId ?? "all"}:${from?.toISOString() ?? ""}:${to?.toISOString() ?? ""}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return cached;

  const accountWhere: any = { userId, isArchived: false };
  if (accountId) accountWhere.id = accountId;

  const prevPromise =
    from && to
      ? (() => {
          const msDiff = to.getTime() - from.getTime();
          const prevTo = new Date(from.getTime() - 1);
          const prevFrom = new Date(prevTo.getTime() - msDiff);
          return loadDashboardTrades(userId, prevFrom, prevTo, accountId).catch(() => []);
        })()
      : Promise.resolve<TradeMetricRow[]>([]);

  const priorPromise = from
    ? db.trade.findMany({
        where: {
          userId,
          isArchived: false,
          isDraft: false,
          status: { notIn: ["open", "planned", "cancelled", "draft"] },
          exitTime: { lt: from },
          ...(accountId ? { accountId } : {}),
        },
        select: { netPnlCents: true, tagsJson: true, notes: true },
      })
    : Promise.resolve([]);

  const [trades, accounts, priorTrades, prevTrades, strats] = await Promise.all([
    loadDashboardTrades(userId, from, to, accountId),
    db.tradingAccount.findMany({
      where: accountWhere,
      select: { id: true, currency: true, startingBalanceCents: true },
    }),
    priorPromise,
    prevPromise,
    db.strategy.findMany({ where: { userId }, select: { id: true, name: true } }),
  ]);

  const priorRealizedPnlCents = priorTrades
    .filter((t) => !isSyntheticSampleTrade(t))
    .reduce((s, t) => s + (t.netPnlCents || 0), 0);

  const currencies = new Set(accounts.map((a) => a.currency || "USD"));
  const hasMixedCurrencies = !accountId && currencies.size > 1;
  const baseStartingBalance = hasMixedCurrencies
    ? null
    : accounts.reduce((s, a) => s + (a.startingBalanceCents || 0), 0);
  const effectiveStartingBalance =
    baseStartingBalance != null && baseStartingBalance > 0
      ? Math.max(0, baseStartingBalance + priorRealizedPnlCents)
      : null;

  const aggregate = computeAggregateMetrics(trades, effectiveStartingBalance);
  const equityCurve = buildEquityCurve(trades, effectiveStartingBalance ?? 0);
  const dailyPnl = buildDailyPnl(trades);
  const rDist = buildRDistribution(trades);

  const byInstrument = groupBy(trades, (t) => t.instrumentSymbol);
  const bySession = groupBy(trades, (t) => t.session, (k) => getSessionLabel(k, false));
  const byStrategy = groupBy(trades, (t) => t.strategyId);
  const strategyMap = new Map<string, string>();
  strats.forEach((s) => strategyMap.set(s.id, s.name));
  byStrategy.forEach((g) => (g.label = strategyMap.get(g.key) ?? "Unknown"));

  const longs = trades.filter((t) => t.direction === "long");
  const shorts = trades.filter((t) => t.direction === "short");
  const longMetrics = computeAggregateMetrics(longs, null);
  const shortMetrics = computeAggregateMetrics(shorts, null);

  let comparison: {
    prevNetPnlCents: number;
    pnlChangeCents: number;
    prevWinRate: string | null;
    winRateDelta: string | null;
    prevTrades: number;
    tradesDelta: number;
  } | null = null;

  if (from && to) {
    const prevAgg = computeAggregateMetrics(prevTrades, null);
    const curWin = aggregate.winRate ? parseFloat(aggregate.winRate) : null;
    const prevWin = prevAgg.winRate ? parseFloat(prevAgg.winRate) : null;
    comparison = {
      prevNetPnlCents: prevAgg.netPnlCents,
      pnlChangeCents: aggregate.netPnlCents - prevAgg.netPnlCents,
      prevWinRate: prevAgg.winRate ?? null,
      winRateDelta: curWin != null && prevWin != null ? (curWin - prevWin).toFixed(1) + "%" : null,
      prevTrades: prevAgg.totalTrades,
      tradesDelta: aggregate.totalTrades - prevAgg.totalTrades,
    };
  }

  const behaviorFlags = new Set<string>();
  trades.forEach((t) => t.behaviorFlags?.forEach((f) => behaviorFlags.add(f)));
  const byBehavior = [...behaviorFlags].map((flag) => {
    const withFlag = trades.filter((t) => t.behaviorFlags?.includes(flag));
    const m = computeAggregateMetrics(withFlag, null);
    return {
      key: flag,
      label: flag.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" "),
      trades: m.totalTrades,
      avgR: m.avgR,
      pnlCents: m.netPnlCents,
      winRate: m.winRate,
    };
  });

  const aplus = trades.filter((t) => t.setupGrade === "A+");
  const nonAplus = trades.filter((t) => t.setupGrade && t.setupGrade !== "A+" && t.setupGrade !== "Invalid");
  const aplusMetrics = computeAggregateMetrics(aplus, null);
  const nonAplusMetrics = computeAggregateMetrics(nonAplus, null);
  const insights = generateInsights(trades);

  const responsePayload = {
    preset,
    range: from && to ? { from: from.toISOString(), to: to.toISOString() } : null,
    aggregate,
    comparison,
    longVsShort: {
      long: {
        trades: longMetrics.totalTrades,
        closedTrades: longMetrics.closedTrades,
        wins: longMetrics.wins,
        losses: longMetrics.losses,
        winRate: longMetrics.winRate,
        avgR: longMetrics.avgR,
        profitFactor: longMetrics.profitFactor,
        expectancyR: longMetrics.expectancyR,
        pnlCents: longMetrics.netPnlCents,
      },
      short: {
        trades: shortMetrics.totalTrades,
        closedTrades: shortMetrics.closedTrades,
        wins: shortMetrics.wins,
        losses: shortMetrics.losses,
        winRate: shortMetrics.winRate,
        avgR: shortMetrics.avgR,
        profitFactor: shortMetrics.profitFactor,
        expectancyR: shortMetrics.expectancyR,
        pnlCents: shortMetrics.netPnlCents,
      },
    },
    startingBalanceCents: effectiveStartingBalance,
    equityCurve,
    dailyPnl,
    rDistribution: rDist,
    byInstrument,
    bySession,
    byStrategy,
    byBehavior,
    aplusVsNonAplus: {
      aplus: {
        trades: aplusMetrics.totalTrades,
        winRate: aplusMetrics.winRate,
        avgR: aplusMetrics.avgR,
        expectancyR: aplusMetrics.expectancyR,
        pnlCents: aplusMetrics.netPnlCents,
        maxDrawdownCents: aplusMetrics.maxDrawdownCents,
      },
      nonAplus: {
        trades: nonAplusMetrics.totalTrades,
        winRate: nonAplusMetrics.winRate,
        avgR: nonAplusMetrics.avgR,
        expectancyR: nonAplusMetrics.expectancyR,
        pnlCents: nonAplusMetrics.netPnlCents,
        maxDrawdownCents: nonAplusMetrics.maxDrawdownCents,
      },
    },
    insights,
    totalTrades: trades.length,
  };

  setCached(cacheKey, responsePayload, 30_000);
  return responsePayload;
}
