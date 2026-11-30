import { describe, test, expect } from "bun:test";
import { Decimal } from "decimal.js";
import {
  calculateTradeMetrics,
  calculatePositionSize,
  computeAggregateMetrics,
  groupBy,
  normalizeTradeOutcome,
  type FinancialCalcInput,
  type ExecutionFill,
  type TradeMetricRow,
} from "./financial-engine";
import {
  INSTRUMENT_CATALOG,
  BENCHMARK_FX_METADATA,
  BENCHMARK_FX_RATES,
  resolveInstrument,
  getInstrumentQuoteCurrency,
  convertCurrency,
  getInstrumentSizingRules,
  makeCustomInstrument,
} from "./instrument-catalog";
import {
  toInstrumentEconomics,
  resolveQuoteToAccountConversion,
  buildCustomFxRates,
  estimateCloseExitPreview,
  assessInstrumentEconomics,
  shouldTrustEconomicsForFinalizedMetrics,
  buildTradeProvenanceRecord,
  hasUnverifiedEconomics,
  derivePersistedTradeStatus,
  resolveBrokerReportedPnl,
  parseTradeProvenance,
} from "./instrument-bridge";
import { evaluatePropChallenge, isRealizedChallengeTrade } from "./prop-firm-engine";
import { evaluatePropLifecycle, parsePropLifecycleMetadata } from "./prop-lifecycle-engine";
import { computePointValueFromDb } from "./instrument-resolver";
import { METRIC_DEFINITIONS } from "./metric-definitions";
import { toCents, formatSignedCents, formatWinRate, formatProfitFactor } from "./money";
import { getCached, invalidateCache, setCached } from "./server-cache";
import { parseCsvMoneyCents } from "./broker-csv-presets";
import { aggregateAccountsByCurrency } from "./accounts-currency";
import { computeDrawdownAnalytics } from "./drawdown-analytics-engine";
import { evaluatePropChallenge, getTradingCycleKey } from "./prop-firm-engine";
import { evaluatePropLifecycle, generateDefaultPhasesForModel, parsePropLifecycleMetadata } from "./prop-lifecycle-engine";
import { simulateChallengeScenario, createDefaultPropMetrics } from "./prop-simulator-engine";
import { extractChecklist } from "./checklist-evaluation";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_EVEN });

/* ============================================================================
 * INDEPENDENT GROUND-TRUTH FINANCIAL ORACLE (No shared internal math helpers)
 * ============================================================================
 */
function oracleRoundHalfEven(val: Decimal): number {
  return val.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber();
}

function oracleComputeTrade(input: {
  direction: "long" | "short";
  pointValueCents: number;
  quoteCurrency: string;
  accountCurrency: string;
  fills: ExecutionFill[];
  plannedEntryPrice?: string | null;
  plannedStopPrice?: string | null;
  plannedTargetPrice?: string | null;
  plannedRiskAmountCents?: number | null;
  feesCents?: number;
  commissionCents?: number;
  swapCents?: number;
  slippageCents?: number;
  conversionRate?: number | null;
  conversionDirection?: "IDENTITY" | "MULTIPLY" | "DIVIDE" | null;
}) {
  const entries = input.fills.filter((f) => f.kind === "entry");
  const exits = input.fills.filter((f) => f.kind === "exit");

  const entryQty = entries.reduce((acc, f) => acc.plus(f.quantity), new Decimal(0));
  const exitQty = exits.reduce((acc, f) => acc.plus(f.quantity), new Decimal(0));

  const entryVwap = entryQty.gt(0)
    ? entries.reduce((acc, f) => acc.plus(new Decimal(f.price).times(f.quantity)), new Decimal(0)).div(entryQty)
    : new Decimal(0);

  const sideSign = input.direction === "long" ? 1 : -1;
  let grossNativeCents = 0;

  if (entryQty.gt(0) && exitQty.gt(0)) {
    for (const ex of exits) {
      const move = new Decimal(ex.price).minus(entryVwap).times(sideSign);
      const legCents = oracleRoundHalfEven(move.times(ex.quantity).times(input.pointValueCents));
      grossNativeCents += legCents;
    }
  }

  const totalCostsCents =
    (input.feesCents ?? 0) +
    (input.commissionCents ?? 0) +
    (input.swapCents ?? 0) +
    (input.slippageCents ?? 0);

  const netNativeCents = grossNativeCents - totalCostsCents;

  let plannedRiskCents: number | null = input.plannedRiskAmountCents ?? null;
  if (plannedRiskCents == null && input.plannedEntryPrice && input.plannedStopPrice && entryQty.gt(0)) {
    const dist = new Decimal(input.plannedEntryPrice).minus(input.plannedStopPrice).abs();
    if (dist.gt(0)) {
      plannedRiskCents = oracleRoundHalfEven(dist.times(entryQty).times(input.pointValueCents));
    }
  }

  let plannedRR: string | null = null;
  if (input.plannedEntryPrice && input.plannedStopPrice && input.plannedTargetPrice) {
    const stopDist = new Decimal(input.plannedEntryPrice).minus(input.plannedStopPrice).abs();
    const tgtDist = new Decimal(input.plannedEntryPrice).minus(input.plannedTargetPrice).abs();
    if (stopDist.gt(0)) {
      plannedRR = tgtDist.div(stopDist).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toFixed();
    }
  }

  const needsFx = input.quoteCurrency !== input.accountCurrency;
  let convertedNetCents: number | null = null;
  let convertedGrossCents: number | null = null;
  let convertedRiskCents: number | null = null;

  if (!needsFx) {
    convertedNetCents = netNativeCents;
    convertedGrossCents = grossNativeCents;
    convertedRiskCents = plannedRiskCents;
  } else if (input.conversionRate != null && input.conversionDirection != null) {
    const applyFx = (c: number) => {
      if (input.conversionDirection === "IDENTITY") return c;
      const d = new Decimal(c);
      return input.conversionDirection === "MULTIPLY"
        ? oracleRoundHalfEven(d.times(input.conversionRate!))
        : oracleRoundHalfEven(d.div(input.conversionRate!));
    };
    convertedGrossCents = applyFx(grossNativeCents);
    convertedNetCents = applyFx(netNativeCents);
    convertedRiskCents = plannedRiskCents != null ? applyFx(plannedRiskCents) : null;
  }

  let actualR: number | null = null;
  if (convertedNetCents != null && convertedRiskCents != null && convertedRiskCents > 0) {
    actualR = convertedNetCents / convertedRiskCents;
  }

  return {
    grossNativeCents,
    netNativeCents,
    convertedGrossCents,
    convertedNetCents,
    plannedRiskCents,
    convertedRiskCents,
    actualR,
    plannedRR,
    entryVwap,
    entryQty,
    exitQty,
  };
}

function oracleComputeAggregate(rows: TradeMetricRow[]) {
  const closed = rows.filter((r) => ["win", "loss", "breakeven", "partial_win", "partial_loss", "partial_breakeven"].includes(r.outcome));
  let wins = 0;
  let losses = 0;
  let breakevens = 0;
  let partialWins = 0;
  let partialLosses = 0;
  let partialBes = 0;
  let grossWinCents = 0;
  let grossLossCents = 0;
  let netPnlCents = 0;
  let rSum = 0;
  let rCount = 0;

  for (const r of closed) {
    netPnlCents += r.netPnlCents;
    if (r.outcome === "win") {
      wins++;
      grossWinCents += r.netPnlCents;
    } else if (r.outcome === "loss") {
      losses++;
      grossLossCents += Math.abs(r.netPnlCents);
    } else if (r.outcome === "breakeven") {
      breakevens++;
    } else if (r.outcome === "partial_win") {
      partialWins++;
      grossWinCents += r.netPnlCents;
    } else if (r.outcome === "partial_loss") {
      partialLosses++;
      grossLossCents += Math.abs(r.netPnlCents);
    } else {
      partialBes++;
    }
    if ((r.outcome === "win" || r.outcome === "loss" || r.outcome === "breakeven") && r.actualR != null && Number.isFinite(Number(r.actualR))) {
      rSum += Number(r.actualR);
      rCount++;
    }
  }

  const closedOnlyCount = wins + losses + breakevens;
  const decisive = wins + losses;
  const winRate = decisive > 0 ? wins / decisive : null;
  const profitFactor =
    grossLossCents > 0 ? grossWinCents / grossLossCents : grossWinCents > 0 ? "Infinity" : null;
  const avgWinCents = wins > 0 ? Math.round(grossWinCents / wins) : null;
  const avgLossCents = losses > 0 ? Math.round(grossLossCents / losses) : null;
  const expectancyCents =
    winRate != null && (avgWinCents != null || avgLossCents != null)
      ? Math.round((avgWinCents ?? 0) * winRate - (avgLossCents ?? 0) * (1 - winRate))
      : null;

  return {
    totalTrades: closedOnlyCount,
    partialTrades: partialWins + partialLosses + partialBes,
    wins,
    losses,
    breakevens,
    grossProfitCents: grossWinCents,
    grossLossCents,
    netPnlCents,
    winRate,
    profitFactor,
    avgWinCents,
    avgLossCents,
    expectancyCents,
    totalR: rCount > 0 ? rSum : null,
    avgR: rCount > 0 ? rSum / rCount : null,
  };
}

describe("Independent Ground-Truth Financial Oracle Suite", () => {
  test("ORACLE-FX-METALS-INDICES-FUTURES-CRYPTO: Golden fixture validation across all asset classes", () => {
    const fixtures: Array<{
      symbol: string;
      accountCurrency: string;
      direction: "long" | "short";
      fills: ExecutionFill[];
      stop: string;
      target: string;
      feesCents?: number;
      commissionCents?: number;
      swapCents?: number;
      slippageCents?: number;
      conversionRate?: number | null;
      conversionDirection?: "IDENTITY" | "MULTIPLY" | "DIVIDE" | null;
    }> = [
      // 1. Forex Major (EURUSD) long +50 pips, 1.50 lots
      {
        symbol: "EURUSD",
        accountCurrency: "USD",
        direction: "long",
        fills: [
          { kind: "entry", price: "1.08000", quantity: "1.50" },
          { kind: "exit", price: "1.08500", quantity: "1.50" },
        ],
        stop: "1.07750",
        target: "1.08750",
        commissionCents: 1050,
      },
      // 2. Forex JPY (USDJPY) short +60 pips with DIVIDE conversion (150 JPY/USD)
      {
        symbol: "USDJPY",
        accountCurrency: "USD",
        direction: "short",
        fills: [
          { kind: "entry", price: "155.000", quantity: "1.00" },
          { kind: "exit", price: "154.400", quantity: "1.00" },
        ],
        stop: "155.300",
        target: "154.100",
        conversionRate: 150,
        conversionDirection: "DIVIDE",
      },
      // 3. Forex Cross (EURGBP) long on USD account (quote GBP -> MULTIPLY GBPUSD = 1.27)
      {
        symbol: "EURGBP",
        accountCurrency: "USD",
        direction: "long",
        fills: [
          { kind: "entry", price: "0.85000", quantity: "1.00" },
          { kind: "exit", price: "0.85400", quantity: "1.00" },
        ],
        stop: "0.84800",
        target: "0.85600",
        conversionRate: 1.27,
        conversionDirection: "MULTIPLY",
      },
      // 4. Forex CHF Cross (USDCHF) short on USD account (quote CHF -> DIVIDE 0.88)
      {
        symbol: "USDCHF",
        accountCurrency: "USD",
        direction: "short",
        fills: [
          { kind: "entry", price: "0.89000", quantity: "0.50" },
          { kind: "exit", price: "0.88500", quantity: "0.50" },
        ],
        stop: "0.89250",
        target: "0.88250",
        conversionRate: 0.88,
        conversionDirection: "DIVIDE",
      },
      // 5. Gold CFD (XAUUSD) scaled-in & partial exits
      {
        symbol: "XAUUSD",
        accountCurrency: "USD",
        direction: "long",
        fills: [
          { kind: "entry", price: "2650.00", quantity: "0.40" },
          { kind: "entry", price: "2655.00", quantity: "0.60" }, // VWAP = 2653.00
          { kind: "exit", price: "2663.00", quantity: "0.50" },  // +10 * 0.5 * $100 = +$500
          { kind: "exit", price: "2673.00", quantity: "0.50" },  // +20 * 0.5 * $100 = +$1000
        ],
        stop: "2643.00",
        target: "2673.00",
        feesCents: 400,
        swapCents: -200, // positive swap credit (-200 cost => +$2.00)
        slippageCents: 100,
      },
      // 6. Silver CFD (XAGUSD)
      {
        symbol: "XAGUSD",
        accountCurrency: "USD",
        direction: "short",
        fills: [
          { kind: "entry", price: "31.500", quantity: "0.20" },
          { kind: "exit", price: "31.000", quantity: "0.20" },
        ],
        stop: "31.750",
        target: "30.750",
      },
      // 7. Indices (NAS100 & GER40 in EUR on USD account)
      {
        symbol: "NAS100",
        accountCurrency: "USD",
        direction: "long",
        fills: [
          { kind: "entry", price: "21000.0", quantity: "2" },
          { kind: "exit", price: "21125.5", quantity: "2" },
        ],
        stop: "20950.0",
        target: "21150.0",
      },
      {
        symbol: "GER40",
        accountCurrency: "USD",
        direction: "long",
        fills: [
          { kind: "entry", price: "19200.0", quantity: "1" },
          { kind: "exit", price: "19250.0", quantity: "1" },
        ],
        stop: "19175.0",
        target: "19275.0",
        conversionRate: 1.08,
        conversionDirection: "MULTIPLY",
      },
      // 8. Futures (NQ, ES, CL)
      {
        symbol: "NQ",
        accountCurrency: "USD",
        direction: "long",
        fills: [
          { kind: "entry", price: "21050.00", quantity: "2" },
          { kind: "exit", price: "21085.25", quantity: "2" },
        ],
        stop: "21030.00",
        target: "21110.00",
        commissionCents: 840,
      },
      {
        symbol: "CL",
        accountCurrency: "USD",
        direction: "short",
        fills: [
          { kind: "entry", price: "71.50", quantity: "1" },
          { kind: "exit", price: "70.85", quantity: "1" },
        ],
        stop: "71.85",
        target: "70.45",
      },
      // 9. Crypto (BTCUSD)
      {
        symbol: "BTCUSD",
        accountCurrency: "USD",
        direction: "long",
        fills: [
          { kind: "entry", price: "95000.00", quantity: "0.25" },
          { kind: "exit", price: "97400.00", quantity: "0.25" },
        ],
        stop: "93800.00",
        target: "98600.00",
        feesCents: 2500,
      },
    ];

    for (const fx of fixtures) {
      const def = resolveInstrument(fx.symbol);
      const instr = toInstrumentEconomics(def, fx.accountCurrency);
      const firstEntry = fx.fills.find((f) => f.kind === "entry")!;

      const engineRes = calculateTradeMetrics({
        instrument: instr,
        accountCurrency: fx.accountCurrency,
        direction: fx.direction,
        fills: fx.fills,
        plannedEntryPrice: firstEntry.price,
        plannedStopPrice: fx.stop,
        plannedTargetPrice: fx.target,
        feesCents: fx.feesCents ?? 0,
        commissionCents: fx.commissionCents ?? 0,
        swapCents: fx.swapCents ?? 0,
        slippageCents: fx.slippageCents ?? 0,
        conversionRate: fx.conversionRate,
        conversionDirection: fx.conversionDirection,
      });

      const oracleRes = oracleComputeTrade({
        direction: fx.direction,
        pointValueCents: instr.pointValueCents,
        quoteCurrency: instr.quoteCurrency,
        accountCurrency: fx.accountCurrency,
        fills: fx.fills,
        plannedEntryPrice: firstEntry.price,
        plannedStopPrice: fx.stop,
        plannedTargetPrice: fx.target,
        feesCents: fx.feesCents,
        commissionCents: fx.commissionCents,
        swapCents: fx.swapCents,
        slippageCents: fx.slippageCents,
        conversionRate: fx.conversionRate,
        conversionDirection: fx.conversionDirection,
      });

      expect(engineRes.grossPnlNativeCents).toBe(oracleRes.grossNativeCents);
      expect(engineRes.netPnlNativeCents).toBe(oracleRes.netNativeCents);
      expect(engineRes.convertedGrossPnlCents).toBe(oracleRes.convertedGrossCents);
      expect(engineRes.convertedNetPnlCents).toBe(oracleRes.convertedNetCents);
      expect(engineRes.plannedRiskAmountCents).toBe(oracleRes.plannedRiskCents);
      if (oracleRes.actualR != null && engineRes.actualR != null) {
        expect(Number(engineRes.actualR)).toBeCloseTo(oracleRes.actualR, 5);
      }
      if (oracleRes.plannedRR != null && engineRes.plannedRR != null) {
        expect(Number(engineRes.plannedRR)).toBeCloseTo(Number(oracleRes.plannedRR), 5);
      }
    }
  });

  test("PROPERTY-INVARIANTS: Scaling, Long/Short symmetry, Zero move, Cost monotonicity, Partial exit additivity", () => {
    const instr = toInstrumentEconomics(resolveInstrument("XAUUSD"), "USD");

    // 1. Quantity linearity
    const base = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2490.00",
      plannedTargetPrice: "2520.00",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "2500.00", quantity: "0.25" },
        { kind: "exit", price: "2512.34", quantity: "0.25" },
      ],
    });
    const scaled = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2490.00",
      plannedTargetPrice: "2520.00",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "2500.00", quantity: "1.00" }, // 4x
        { kind: "exit", price: "2512.34", quantity: "1.00" },
      ],
    });
    expect(scaled.grossPnlNativeCents).toBe(base.grossPnlNativeCents * 4);

    // 2. Long / Short anti-symmetry
    const shortMirror = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "short",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2510.00",
      plannedTargetPrice: "2480.00",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "2500.00", quantity: "0.25" },
        { kind: "exit", price: "2512.34", quantity: "0.25" },
      ],
    });
    expect(shortMirror.grossPnlNativeCents).toBe(-base.grossPnlNativeCents);

    // 3. Zero price movement => gross === 0, net === -costs
    const zeroMove = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2490.00",
      plannedTargetPrice: "2520.00",
      fills: [
        { kind: "entry", price: "2500.00", quantity: "1.00" },
        { kind: "exit", price: "2500.00", quantity: "1.00" },
      ],
      feesCents: 350,
      commissionCents: 450,
      swapCents: 0,
      slippageCents: 100,
    });
    expect(zeroMove.grossPnlNativeCents).toBe(0);
    expect(zeroMove.netPnlNativeCents).toBe(-900);
    expect(zeroMove.outcome).toBe("loss");

    // 4. Cost monotonicity
    const lowCost = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2490.00",
      plannedTargetPrice: "2520.00",
      fills: [
        { kind: "entry", price: "2500.00", quantity: "1.00" },
        { kind: "exit", price: "2510.00", quantity: "1.00" },
      ],
      feesCents: 0,
      commissionCents: 500,
      swapCents: 0,
      slippageCents: 0,
    });
    const highCost = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2490.00",
      plannedTargetPrice: "2520.00",
      fills: [
        { kind: "entry", price: "2500.00", quantity: "1.00" },
        { kind: "exit", price: "2510.00", quantity: "1.00" },
      ],
      feesCents: 0,
      commissionCents: 1200,
      swapCents: 0,
      slippageCents: 0,
    });
    expect(lowCost.grossPnlNativeCents).toBe(highCost.grossPnlNativeCents);
    expect(highCost.netPnlNativeCents).toBe(lowCost.netPnlNativeCents - 700);

    // 5. Partial exit additivity at uniform price
    const singleExit = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2490.00",
      plannedTargetPrice: "2520.00",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "2500.00", quantity: "1.00" },
        { kind: "exit", price: "2515.00", quantity: "1.00" },
      ],
    });
    const multiExit = calculateTradeMetrics({
      instrument: instr,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "2500.00",
      plannedStopPrice: "2490.00",
      plannedTargetPrice: "2520.00",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "2500.00", quantity: "1.00" },
        { kind: "exit", price: "2515.00", quantity: "0.30" },
        { kind: "exit", price: "2515.00", quantity: "0.45" },
        { kind: "exit", price: "2515.00", quantity: "0.25" },
      ],
    });
    expect(multiExit.grossPnlNativeCents).toBe(singleExit.grossPnlNativeCents);
  });

  test("ORACLE-AGGREGATION-AND-PARTITIONS: Independent verification of computeAggregateMetrics + subset partition invariant", () => {
    const rawRows: Array<{ id: string; netPnlCents: number; status: string; actualR: string | null; isDraft: boolean; symbol: string; exitTime: string | null }> = [
      { id: "t1", netPnlCents: 45_000, status: "closed", actualR: "2.25", isDraft: false, symbol: "EURUSD", exitTime: "2026-10-01T12:00:00Z" },
      { id: "t2", netPnlCents: -20_000, status: "closed", actualR: "-1.0", isDraft: false, symbol: "EURUSD", exitTime: "2026-10-02T12:00:00Z" },
      { id: "t3", netPnlCents: 0, status: "closed", actualR: "0", isDraft: false, symbol: "XAUUSD", exitTime: "2026-10-03T12:00:00Z" },
      { id: "t4", netPnlCents: 30_000, status: "partial_win", actualR: "1.5", isDraft: false, symbol: "XAUUSD", exitTime: "2026-10-04T12:00:00Z" },
      { id: "t5", netPnlCents: -10_000, status: "partial_loss", actualR: "-0.5", isDraft: false, symbol: "NQ", exitTime: "2026-10-05T12:00:00Z" },
      // Must be excluded from realized statistics:
      { id: "t6", netPnlCents: 99_999, status: "open", actualR: null, isDraft: false, symbol: "NQ", exitTime: null },
      { id: "t7", netPnlCents: 88_888, status: "planned", actualR: null, isDraft: false, symbol: "NQ", exitTime: null },
      { id: "t8", netPnlCents: 77_777, status: "closed", actualR: "5", isDraft: true, symbol: "NQ", exitTime: null },
    ];
    const rows: TradeMetricRow[] = rawRows.map((r) => {
      const norm = normalizeTradeOutcome({ status: r.status, netPnlCents: r.netPnlCents, isDraft: r.isDraft });
      return {
        id: r.id,
        netPnlCents: r.netPnlCents,
        actualR: r.actualR,
        status: norm.status as any,
        outcome: norm.outcome as any,
        symbol: r.symbol,
        exitTime: r.exitTime,
      };
    });

    const engineAgg = computeAggregateMetrics(rows, 1_000_000);
    const oracleAgg = oracleComputeAggregate(rows);

    expect(engineAgg.closedTrades).toBe(oracleAgg.totalTrades); // 3 closed (t1, t2, t3)
    expect(engineAgg.partialTrades).toBe(oracleAgg.partialTrades); // 2 partials (t4, t5)
    expect(engineAgg.openTrades).toBe(3); // open, planned, draft excluded from winRate & PnL
    expect(engineAgg.wins).toBe(oracleAgg.wins);
    expect(engineAgg.losses).toBe(oracleAgg.losses);
    expect(engineAgg.breakevens).toBe(oracleAgg.breakevens);
    expect(engineAgg.grossProfitCents).toBe(oracleAgg.grossProfitCents);
    expect(Math.abs(engineAgg.grossLossCents)).toBe(oracleAgg.grossLossCents);
    expect(engineAgg.netPnlCents).toBe(oracleAgg.netPnlCents);
    expect(Number(engineAgg.winRate)).toBeCloseTo(oracleAgg.winRate!, 5);
    expect(Number(engineAgg.profitFactor)).toBeCloseTo(Number(oracleAgg.profitFactor), 5);
    expect(Number(engineAgg.totalR)).toBeCloseTo(oracleAgg.totalR!, 5);
    expect(Number(engineAgg.avgR)).toBeCloseTo(oracleAgg.avgR!, 5);

    // Partition invariant across symbols (closed + partial realized trades sum identically)
    const groups = groupBy(rows, (r) => r.symbol || "OTHER", (k) => k);
    const groupPnlSum = groups.reduce((s, g) => s + g.pnlCents, 0);
    const groupTradesSum = groups.reduce((s, g) => s + g.trades, 0);
    expect(groupPnlSum).toBe(engineAgg.netPnlCents);
    expect(groupTradesSum).toBe(engineAgg.closedTrades + engineAgg.partialTrades);
  });

  test("REGRESSION-FIN-004: Instrument bridge derives quote & base currencies for ALL non-USD crosses and indices", () => {
    const eurgbp = toInstrumentEconomics(resolveInstrument("EURGBP"), "USD");
    expect(eurgbp.quoteCurrency).toBe("GBP");
    expect(eurgbp.baseCurrency).toBe("EUR");
    expect(eurgbp.currencyConversionRequired).toBe(true);

    const usdchf = toInstrumentEconomics(resolveInstrument("USDCHF"), "USD");
    expect(usdchf.quoteCurrency).toBe("CHF");
    expect(usdchf.baseCurrency).toBe("USD");
    expect(usdchf.currencyConversionRequired).toBe(true);

    const usdcad = toInstrumentEconomics(resolveInstrument("USDCAD"), "USD");
    expect(usdcad.quoteCurrency).toBe("CAD");
    expect(usdcad.currencyConversionRequired).toBe(true);

    const ger40 = toInstrumentEconomics(resolveInstrument("GER40"), "USD");
    expect(ger40.quoteCurrency).toBe("EUR");
    expect(ger40.currencyConversionRequired).toBe(true);

    const uk100 = toInstrumentEconomics(resolveInstrument("UK100"), "GBP");
    expect(uk100.quoteCurrency).toBe("GBP");
    expect(uk100.currencyConversionRequired).toBe(false);

    // Without FX rate, EURGBP in USD account MUST return UNAVAILABLE rather than pretending GBP cents == USD cents
    const missingFx = calculateTradeMetrics({
      instrument: eurgbp,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "0.85000",
      plannedStopPrice: "0.84800",
      plannedTargetPrice: "0.85400",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "0.85000", quantity: "1.00" },
        { kind: "exit", price: "0.85200", quantity: "1.00" },
      ],
    });
    expect(missingFx.pnlAvailability).toBe("UNAVAILABLE");
    expect(missingFx.convertedNetPnlCents).toBeNull();
  });

  test("REGRESSION-FIN-005: calculatePositionSize obeys FX conversion, exact decimal budget, and floor risk cap", () => {
    // GBP account trading USDJPY with 1 GBP = 190 JPY; balance £10,000, risk 1% = £100 = 19,000 JPY
    // Entry 155.00, Stop 154.00 => dist 1.00 => 1 lot risk = 100,000 JPY => rawLots = 0.19 lots exact!
    const usdjpy = toInstrumentEconomics(resolveInstrument("USDJPY"), "GBP");
    const sizeRes = calculatePositionSize({
      instrument: usdjpy,
      accountBalanceCents: 1_000_000, // £10,000.00
      accountCurrency: "GBP",
      riskPct: "0.01",
      entryPrice: "155.000",
      stopPrice: "154.000",
      accountToQuoteRate: 190,
    });
    expect(sizeRes.riskBudgetCents).toBe(10_000); // £100.00
    expect(sizeRes.roundedQuantity).toBe("0.19");
    expect(sizeRes.actualRiskCents).toBeLessThanOrEqual(sizeRes.riskBudgetCents);
    expect(sizeRes.actualRiskCents).toBe(10_000);

    // Custom FX rates round-trip consistency (RiskCalculator override algebra: 1 effectiveCurrency = numOverride quoteCurrency)
    const usdUsd = BENCHMARK_FX_RATES["USD"] ?? 1.0;
    const jpyOverride = { USD: usdUsd, JPY: usdUsd / 154.0 };
    expect(convertCurrency(100, "USD", "JPY", jpyOverride).converted).toBe(15400);
    expect(convertCurrency(15400, "JPY", "USD", jpyOverride).converted).toBe(100);

    const eurUsd = BENCHMARK_FX_RATES["EUR"];
    const eurGbpOverride = { EUR: eurUsd, GBP: eurUsd / 0.85 };
    expect(convertCurrency(1000, "EUR", "GBP", eurGbpOverride).converted).toBe(850);
    expect(convertCurrency(850, "GBP", "EUR", eurGbpOverride).converted).toBe(1000);
  });

  test("REGRESSION-FIN-006 & FIN-008: Prop challenge profitFactor uses 'Infinity' instead of 99.99, simulator distinguishes 'In Progress', lifecycle checks exitTime", () => {
    const start = new Date("2026-10-01T00:00:00Z");
    const m = evaluatePropChallenge(
      {
        startingBalanceCents: 10_000_000,
        profitTargetCents: 1_000_000,
        maxDrawdownCents: 1_000_000,
        dailyLossLimitCents: 500_000,
        startDate: start,
      },
      [
        {
          id: "p1",
          netPnlCents: 250_000,
          entryTime: "2026-10-02T10:00:00Z",
          exitTime: "2026-10-02T12:00:00Z",
          status: "win",
        },
      ],
      new Date("2026-10-03T00:00:00Z"),
    );
    expect(m.profitFactor).toBe("Infinity");
    expect(m.profitFactor).not.toBe(99.99);
    expect(formatProfitFactor(m.profitFactor)).toBe("∞ (0 losses)");

    const baseSim = createDefaultPropMetrics({
      startingBalanceCents: 10_000_000,
      profitTargetCents: 1_000_000,
      netProfitCents: 200_000,
      currentBalanceCents: 10_200_000,
    });
    const simResult = simulateChallengeScenario(
      baseSim,
      { startingBalanceCents: 10_000_000, startDate: start },
      { proposedRiskCents: 100_000, outcomeType: "win", netPnlCents: 150_000 },
    );
    expect(simResult.profitTargetImpact.remainingCents).toBe(650_000);
    expect(simResult.profitTargetImpact.status).toBe("In Progress");
    expect(simResult.profitTargetImpact.status).not.toBe("Passed");

    const meta = parsePropLifecycleMetadata(null, null, {
      startingBalanceCents: 10_000_000,
      profitTargetCents: 1_000_000,
      startDate: start.toISOString(),
    });
    meta.accountModel = "two_step";
    meta.phases = generateDefaultPhasesForModel("two_step", {
      startingBalanceCents: 10_000_000,
      profitTargetCents: 1_000_000,
      dailyLossLimitCents: 500_000,
      maxDrawdownCents: 1_000_000,
      startDate: start.toISOString(),
    });
    meta.currentPhaseId = meta.phases[0].id;
    const lc = evaluatePropLifecycle(
      { id: "prop-1", propFirm: "FTMO", startDate: start },
      meta,
      [
        {
          id: "no-exit",
          netPnlCents: 50_000,
          entryTime: "2026-10-02T10:00:00Z",
          exitTime: null,
          status: "win", // inconsistent row without exitTime
        },
      ],
    );
    expect(lc.tradeCount).toBe(0);
    expect(lc.currentBalanceCents).toBe(10_000_000);
    expect(lc.currentEquityCents).toBe(10_050_000);
  });

  test("REGRESSION-FIN-001, FIN-003, FIN-009, FIN-010, FIN-012..FIN-018: Canonical ROUND_HALF_EVEN, float elimination, FX bridge, catalog sweep & Prop breach boundaries", () => {
    // FIN-012: Canonical ROUND_HALF_EVEN policy (positive & negative symmetric banker's rounding)
    expect(toCents(1.005)).toBe(100);   // 100.5 -> even 100
    expect(toCents("1.015")).toBe(102); // 101.5 -> even 102
    expect(toCents("-1.005")).toBe(-100);
    expect(toCents("-1.015")).toBe(-102);
    expect(toCents("0.005")).toBe(0);
    expect(toCents("-0.005")).toBe(0);
    expect(toCents("19.995")).toBe(2000);
    expect(toCents("99999999.995")).toBe(10000000000);

    // parseCsvMoneyCents eliminated binary float drift (ROUND_HALF_EVEN via toCents)
    expect(parseCsvMoneyCents("1.005")).toBe(100);
    expect(parseCsvMoneyCents("1.015")).toBe(102);
    expect(parseCsvMoneyCents("(19.995)")).toBe(-2000);
    expect(parseCsvMoneyCents("-1,015")).toBe(-102);

    // Symmetric applyConversion (positive & negative midpoint under DIVIDE 2)
    const usdjpy = toInstrumentEconomics(resolveInstrument("USDJPY"), "USD");
    const posHalf = calculateTradeMetrics({
      instrument: usdjpy,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "150.000",
      plannedStopPrice: "149.990",
      plannedTargetPrice: "150.020",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "150.000", quantity: "0.01" },
        { kind: "exit", price: "150.201", quantity: "0.01" }, // +20,100 JPY cents
      ],
      conversionRate: 200,
      conversionDirection: "DIVIDE",
    });
    const negHalf = calculateTradeMetrics({
      instrument: usdjpy,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "150.000",
      plannedStopPrice: "149.990",
      plannedTargetPrice: "150.020",
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      fills: [
        { kind: "entry", price: "150.000", quantity: "0.01" },
        { kind: "exit", price: "149.799", quantity: "0.01" }, // -20,100 JPY cents
      ],
      conversionRate: 200,
      conversionDirection: "DIVIDE",
    });
    expect(posHalf.convertedGrossPnlCents).toBe(100);  // 100.5 -> even 100
    expect(negHalf.convertedGrossPnlCents).toBe(-100); // -100.5 -> even -100

    // R summation precision without binary float drift ("0.1" + "0.2" + "0.3" === "0.6")
    const rPrecisionAgg = computeAggregateMetrics(
      [
        { id: "r1", netPnlCents: 100, status: "closed", outcome: "win", actualR: "0.1" },
        { id: "r2", netPnlCents: 200, status: "closed", outcome: "win", actualR: "0.2" },
        { id: "r3", netPnlCents: 300, status: "closed", outcome: "win", actualR: "0.3" },
      ],
      null,
    );
    expect(rPrecisionAgg.totalR).toBe("0.6");
    expect(rPrecisionAgg.avgR).toBe("0.2");

    // Complete INSTRUMENT_CATALOG audit + non-USD conversions + unknown exotic FX refusal
    expect(INSTRUMENT_CATALOG.length).toBeGreaterThanOrEqual(20);
    for (const def of INSTRUMENT_CATALOG) {
      expect(def.pointValueCents).toBeGreaterThan(0);
      expect(Number(def.tickSize)).toBeGreaterThan(0);
      expect(Number(def.contractSize)).toBeGreaterThan(0);
      const quoteCurr = getInstrumentQuoteCurrency(def);
      expect(quoteCurr.length).toBe(3);
      const fx = resolveQuoteToAccountConversion(quoteCurr, "USD");
      expect(fx.rateSource).not.toBe("unavailable");
    }
    // Non-USD accounts trading Gold / Indices / Crosses
    const xauEur = resolveQuoteToAccountConversion("USD", "EUR");
    expect(xauEur.rateSource).toBe("benchmark");
    expect(xauEur.conversionRate).toBeLessThan(1);
    const exotic = resolveQuoteToAccountConversion("ZAR", "USD");
    expect(exotic.rateSource).toBe("unavailable");
    expect(exotic.conversionRate).toBeNull();
    const customInstr = toInstrumentEconomics(makeCustomInstrument("CUSTOM_DAX"), "USD");
    expect(customInstr.symbol).toBe("CUSTOMDAX");
    expect(customInstr.assetClass).toBe("custom");
    expect(customInstr.pointValueCents).toBe(100); // $1 per 1.0 price move default for unknown custom symbol

    // FIN-018 + Prop Breach exact boundary + NY 17:00 timezone rollover test (cycle D starts at 17:00 on day D)
    expect(getTradingCycleKey(new Date("2026-10-05T20:59:00Z"), "America/New_York", 17)).toBe("2026-10-04"); // 16:59 EDT -> D-1 cycle
    expect(getTradingCycleKey(new Date("2026-10-05T21:01:00Z"), "America/New_York", 17)).toBe("2026-10-05"); // 17:01 EDT -> D cycle!
    const exactDailyMinusOne = evaluatePropChallenge(
      {
        startingBalanceCents: 10_000_000,
        dailyLossLimitCents: 500_000,
        maxDrawdownCents: 1_000_000,
        drawdownType: "trailing",
        trailingHighWaterMarkCents: 10_400_000,
        startDate: "2026-10-01T00:00:00Z",
      },
      [
        {
          id: "b1",
          netPnlCents: -499_999,
          entryTime: "2026-10-05T12:00:00Z",
          exitTime: "2026-10-05T13:00:00Z",
          status: "loss",
        },
      ],
      new Date("2026-10-05T15:00:00Z"),
    );
    expect(exactDailyMinusOne.dailyLossBreached).toBe(false);
    expect(exactDailyMinusOne.highWaterMarkCents).toBe(10_400_000);
    expect(exactDailyMinusOne.currentDrawdownCents).toBe(899_999);

    const exactDailyBreach = evaluatePropChallenge(
      {
        startingBalanceCents: 10_000_000,
        dailyLossLimitCents: 500_000,
        maxDrawdownCents: 1_000_000,
        startDate: "2026-10-01T00:00:00Z",
      },
      [
        {
          id: "b2",
          netPnlCents: -500_000,
          entryTime: "2026-10-05T12:00:00Z",
          exitTime: "2026-10-05T13:00:00Z",
          status: "loss",
        },
      ],
      new Date("2026-10-05T15:00:00Z"),
    );
    expect(exactDailyBreach.dailyLossBreached).toBe(true);
    expect(exactDailyBreach.status).toBe("breached");

    // Zero currentBalanceCents must be preserved rather than overwritten via `||`
    const acctStats = new Map([["a1", { count: 2, wins: 0, losses: 2, pnlCents: -500_000 }]]);
    const summary = aggregateAccountsByCurrency(
      [{ id: "a1", currency: "USD", startingBalanceCents: 1_000_000, currentBalanceCents: 0 }],
      acctStats,
    );
    expect(summary.groups[0].currentBalanceCents).toBe(0);

    // Drawdown curve schema matches UI consumer fields
    const dd = computeDrawdownAnalytics(
      [
        { id: "d1", netPnlCents: 100_000, exitTime: "2026-10-01T10:00:00Z", status: "win" },
        { id: "d2", netPnlCents: -40_000, exitTime: "2026-10-02T10:00:00Z", status: "loss" },
        { id: "d3", netPnlCents: 60_000, exitTime: "2026-10-03T10:00:00Z", status: "win" },
      ],
      1_000_000,
    );
    expect(dd.curve.length).toBe(3);
    expect(dd.curve[0].exitTime).toBeDefined();
    expect(dd.curve[0].cumulativeBalanceCents).toBe(1_100_000);
    expect(dd.curve[1].drawdownCents).toBe(40_000);

    // extractChecklist parses both bare arrays and { rules: [...] } object wrappers
    expect(extractChecklist(JSON.stringify([{ id: "1", title: "HTF aligned", required: true }])).length).toBe(1);
    expect(extractChecklist(JSON.stringify({ rules: [{ id: "1", title: "HTF aligned", required: true }] })).length).toBe(1);

    // Registry completeness check
    expect(Object.keys(METRIC_DEFINITIONS).length).toBeGreaterThanOrEqual(20);
    for (const def of Object.values(METRIC_DEFINITIONS)) {
      expect(def.formula.length).toBeGreaterThan(5);
      expect(def.includedRecords.length).toBeGreaterThan(5);
      expect(def.excludedRecords.length).toBeGreaterThan(5);
      expect(def.currencyTreatment.length).toBeGreaterThan(3);
    }

    // GroupBy output matches report-builder flat schema
    const grouped = groupBy(
      [{ id: "g1", netPnlCents: 25_000, status: "closed", outcome: "win", actualR: "1.5", symbol: "EURUSD", exitTime: "2026-10-01T10:00:00Z" }],
      (r) => r.symbol!,
      (k) => k,
    );
    expect(grouped[0].trades).toBe(1);
    expect(formatWinRate(grouped[0].winRate)).toBe("100.0%");

    // normalizeTradeOutcome & sizing rules spot check
    expect(normalizeTradeOutcome({ status: "partial_win", netPnlCents: 100 }).outcome).toBe("partial_win");
    expect(getInstrumentSizingRules(resolveInstrument("US30")).quantityStep).toBe(1);
    expect(getInstrumentSizingRules(resolveInstrument("NAS100")).quantityStep).toBe(0.1);
    expect(getInstrumentQuoteCurrency(resolveInstrument("EURAUD"))).toBe("AUD");
  });

  test("REGRESSION-FIN-019: Non-USD cross import/broker-sync FX resolution & accounts cache invalidation", () => {
    const cases = [
      { symbol: "USDJPY", accountCurrency: "USD", direction: "long" as const, entry: "150.000", exit: "151.000", qty: "1.00", feesCents: 500 },
      { symbol: "EURGBP", accountCurrency: "USD", direction: "short" as const, entry: "0.85500", exit: "0.85000", qty: "1.00", feesCents: 400 },
      { symbol: "GER40", accountCurrency: "GBP", direction: "long" as const, entry: "19000", exit: "19100", qty: "2", feesCents: 0 },
    ];

    for (const c of cases) {
      const def = resolveInstrument(c.symbol);
      const econ = toInstrumentEconomics(def, c.accountCurrency);
      const fx = resolveQuoteToAccountConversion(econ.quoteCurrency, c.accountCurrency);
      expect(fx.rateSource).toBe("benchmark");
      expect(fx.conversionDirection).toBe("MULTIPLY");

      const expectedRatio = new Decimal(BENCHMARK_FX_RATES[econ.quoteCurrency])
        .div(BENCHMARK_FX_RATES[c.accountCurrency])
        .toDecimalPlaces(10, Decimal.ROUND_HALF_EVEN)
        .toNumber();
      expect(fx.conversionRate).toBe(expectedRatio);

      const fills: ExecutionFill[] = [
        { kind: "entry", price: c.entry, quantity: c.qty },
        { kind: "exit", price: c.exit, quantity: c.qty },
      ];
      const metrics = calculateTradeMetrics({
        instrument: econ,
        accountCurrency: c.accountCurrency,
        direction: c.direction,
        plannedEntryPrice: c.entry,
        plannedStopPrice: null,
        plannedTargetPrice: null,
        fills,
        feesCents: c.feesCents,
        commissionCents: 0,
        swapCents: 0,
        slippageCents: 0,
        conversionRate: fx.conversionRate,
        conversionDirection: fx.conversionDirection,
      });

      const oracle = oracleComputeTrade({
        direction: c.direction,
        pointValueCents: econ.pointValueCents,
        quoteCurrency: econ.quoteCurrency,
        accountCurrency: c.accountCurrency,
        fills,
        feesCents: c.feesCents,
        conversionRate: expectedRatio,
        conversionDirection: "MULTIPLY",
      });

      expect(metrics.pnlAvailability).toBe("AVAILABLE");
      expect(metrics.grossPnlNativeCents).toBe(oracle.grossNativeCents);
      expect(metrics.netPnlNativeCents).toBe(oracle.netNativeCents);
      expect(metrics.convertedGrossPnlCents).toBe(oracle.convertedGrossCents);
      expect(metrics.convertedNetPnlCents).toBe(oracle.convertedNetCents);
    }

    // Explicit broker rate overrides benchmark
    const explicitFx = resolveQuoteToAccountConversion("JPY", "USD", 0.0065);
    expect(explicitFx.rateSource).toBe("explicit");
    expect(explicitFx.conversionRate).toBe(0.0065);
    expect(explicitFx.conversionDirection).toBe("MULTIPLY");

    // In-memory cache invalidation contract for accounts + trade/import mutations
    setCached("accounts:u_sync:all:active", { ok: 1 }, 60_000);
    setCached("accounts:u_sync:default:active", { ok: 2 }, 60_000);
    setCached("accounts:u_other:all:active", { ok: 3 }, 60_000);
    invalidateCache("accounts:u_sync");
    expect(getCached("accounts:u_sync:all:active")).toBeNull();
    expect(getCached("accounts:u_sync:default:active")).toBeNull();
    expect(getCached("accounts:u_other:all:active")).toEqual({ ok: 3 });
    invalidateCache("accounts:u_other");
  });

  test("REGRESSION-FIN-020: CloseTradeModal FX preview matches calculateTradeMetrics & ROUND_HALF_EVEN on signed midpoints", () => {
    // Symmetric ROUND_HALF_EVEN verification for positive and negative values
    expect(toCents(1.005)).toBe(100);
    expect(toCents(1.015)).toBe(102);
    expect(toCents(-1.005)).toBe(-100);
    expect(toCents(-1.015)).toBe(-102);
    expect(toCents(-0.005)).toBe(0);
    expect(toCents(-0.015)).toBe(-2);
    expect(toCents(" -12.345 ")).toBe(-1234);
    expect(toCents(" -12.355 ")).toBe(-1236);

    // USDJPY Long partial/full exit preview in USD account vs authoritative engine
    const usdjpyPreview = estimateCloseExitPreview({
      direction: "long",
      entryPrice: "150.000",
      exitPrice: "151.000",
      quantity: "1.00",
      instrumentSymbol: "USDJPY",
      accountCurrency: "USD",
      plannedRiskAmountCents: 66_700,
    });
    const usdjpyEcon = toInstrumentEconomics(resolveInstrument("USDJPY"), "USD");
    const usdjpyFx = resolveQuoteToAccountConversion(usdjpyEcon.quoteCurrency, "USD");
    const usdjpyEngine = calculateTradeMetrics({
      instrument: usdjpyEcon,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "150.000",
      plannedStopPrice: null,
      plannedTargetPrice: null,
      fills: [
        { kind: "entry", price: "150.000", quantity: "1.00" },
        { kind: "exit", price: "151.000", quantity: "1.00" },
      ],
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      conversionRate: usdjpyFx.conversionRate,
      conversionDirection: usdjpyFx.conversionDirection,
    });
    expect(usdjpyPreview.quoteCurrency).toBe("JPY");
    expect(usdjpyPreview.accountCurrency).toBe("USD");
    expect(usdjpyPreview.conversionApplied).toBe(true);
    expect(usdjpyPreview.estimatedNativePnlCents).toBe(10_000_000);
    expect(usdjpyPreview.estimatedPnlCents).toBe(usdjpyEngine.convertedGrossPnlCents!);
    expect(usdjpyPreview.estimatedR).toBeCloseTo(usdjpyPreview.estimatedPnlCents / 66_700, 6);

    // EURGBP Short preview in EUR account (respects EUR symbol, GBP->EUR rate, AND fees/commissions/swap/slippage)
    const eurgbpPreview = estimateCloseExitPreview({
      direction: "short",
      entryPrice: "0.85500",
      exitPrice: "0.85000",
      quantity: "1.00",
      instrumentSymbol: "EURGBP",
      accountCurrency: "EUR",
      plannedRiskAmountCents: 50_000,
      feesCents: 500,
      commissionCents: 700,
      swapCents: 200,
      slippageCents: 100,
    });
    const eurgbpEcon = toInstrumentEconomics(resolveInstrument("EURGBP"), "EUR");
    const eurgbpFx = resolveQuoteToAccountConversion(eurgbpEcon.quoteCurrency, "EUR");
    const eurgbpEngine = calculateTradeMetrics({
      instrument: eurgbpEcon,
      accountCurrency: "EUR",
      direction: "short",
      plannedEntryPrice: "0.85500",
      plannedStopPrice: null,
      plannedTargetPrice: null,
      fills: [
        { kind: "entry", price: "0.85500", quantity: "1.00" },
        { kind: "exit", price: "0.85000", quantity: "1.00" },
      ],
      feesCents: 500,
      commissionCents: 700,
      swapCents: 200,
      slippageCents: 100,
      conversionRate: eurgbpFx.conversionRate,
      conversionDirection: eurgbpFx.conversionDirection,
    });
    expect(eurgbpPreview.quoteCurrency).toBe("GBP");
    expect(eurgbpPreview.accountCurrency).toBe("EUR");
    expect(eurgbpPreview.conversionApplied).toBe(true);
    expect(eurgbpPreview.estimatedNativePnlCents).toBe(50_000);
    expect(eurgbpPreview.estimatedPnlCents).toBe(eurgbpEngine.convertedNetPnlCents!);
    expect(formatSignedCents(eurgbpPreview.estimatedPnlCents, eurgbpPreview.accountCurrency).text).toMatch(/^\+ €/);

    // Invalid / non-positive exit quantity safely returns 0 without NaN
    const badQty = estimateCloseExitPreview({
      direction: "long",
      entryPrice: "1.10000",
      exitPrice: "1.11000",
      quantity: "0",
      instrumentSymbol: "EURUSD",
      accountCurrency: "USD",
    });
    expect(badQty.estimatedPnlCents).toBe(0);
    expect(Number.isNaN(badQty.estimatedR)).toBe(false);
  });

  test("REGRESSION-FIN-021: Risk Calculator manual FX override, multi-currency reverse conversion & invalid fallback", () => {
    // 1 USD = 154 JPY override
    const usdJpyRates = buildCustomFxRates("USD", "JPY", "154");
    expect(usdJpyRates).toBeDefined();
    expect(convertCurrency(100, "USD", "JPY", usdJpyRates).converted).toBe(15400);
    expect(convertCurrency(15400, "JPY", "USD", usdJpyRates).converted).toBe(100);

    // Position sizing under manual 154 rate: $10,000 USD balance, 1% risk ($100 = 15,400 JPY), 1.00 JPY stop distance
    const usdjpy = toInstrumentEconomics(resolveInstrument("USDJPY"), "USD");
    const sizeRes = calculatePositionSize({
      instrument: usdjpy,
      accountBalanceCents: 1_000_000,
      accountCurrency: "USD",
      riskPct: "0.01",
      entryPrice: "154.000",
      stopPrice: "153.000",
      accountToQuoteRate: 154,
    });
    expect(sizeRes.riskBudgetCents).toBe(10_000);
    expect(sizeRes.roundedQuantity).toBe("0.15"); // floor(15400 / 100000) = 0.15 lots
    expect(sizeRes.actualRiskCents).toBe(9_740); // round(15000 / 154 * 100) = $97.40 <= $100.00 budget
    expect(convertCurrency(15_000, "JPY", "USD", usdJpyRates).converted).toBe(97.4);

    // EUR -> GBP manual rate 0.85 and GBP -> USD manual rate 1.28
    const eurGbpRates = buildCustomFxRates("EUR", "GBP", "0.85");
    expect(eurGbpRates).toBeDefined();
    expect(convertCurrency(1000, "EUR", "GBP", eurGbpRates).converted).toBe(850);
    expect(convertCurrency(850, "GBP", "EUR", eurGbpRates).converted).toBe(1000);

    const gbpUsdRates = buildCustomFxRates("GBP", "USD", 1.28);
    expect(gbpUsdRates).toBeDefined();
    expect(convertCurrency(500, "GBP", "USD", gbpUsdRates).converted).toBe(640);
    expect(convertCurrency(640, "USD", "GBP", gbpUsdRates).converted).toBe(500);

    // EUR -> JPY (both directions), EUR -> USD (both directions), and non-USD+non-USD AUD -> CHF
    const eurJpyRates = buildCustomFxRates("EUR", "JPY", "166.5");
    expect(eurJpyRates).toBeDefined();
    expect(convertCurrency(200, "EUR", "JPY", eurJpyRates).converted).toBe(33300);
    expect(convertCurrency(33300, "JPY", "EUR", eurJpyRates).converted).toBe(200);

    const eurUsdRates = buildCustomFxRates("EUR", "USD", "1.12");
    expect(eurUsdRates).toBeDefined();
    expect(convertCurrency(500, "EUR", "USD", eurUsdRates).converted).toBe(560);
    expect(convertCurrency(560, "USD", "EUR", eurUsdRates).converted).toBe(500);

    const audChfRates = buildCustomFxRates("AUD", "CHF", "0.58");
    expect(audChfRates).toBeDefined();
    expect(convertCurrency(1000, "AUD", "CHF", audChfRates).converted).toBe(580);
    expect(convertCurrency(580, "CHF", "AUD", audChfRates).converted).toBe(1000);

    // Invalid / zero / negative / non-finite / same-currency overrides cleanly fall back to undefined
    expect(buildCustomFxRates("USD", "JPY", "")).toBeUndefined();
    expect(buildCustomFxRates("USD", "JPY", "   ")).toBeUndefined();
    expect(buildCustomFxRates("USD", "JPY", "0")).toBeUndefined();
    expect(buildCustomFxRates("USD", "JPY", "-150")).toBeUndefined();
    expect(buildCustomFxRates("USD", "JPY", "NaN")).toBeUndefined();
    expect(buildCustomFxRates("USD", "JPY", Infinity)).toBeUndefined();
    expect(buildCustomFxRates("USD", "USD", "1.5")).toBeUndefined();
  });

  test("REGRESSION-INSTRUMENT-ECONOMICS-PROVENANCE: Custom/DB/Catalog trust classification, invalid contractSize, and static FX provenance", () => {
    // 1. Unsupported custom symbol falls back to $1/pt USD, but MUST be flagged as estimated_default (NOT verified)
    const unknownSym = resolveInstrument("HK50_TEST");
    const unknownAssess = assessInstrumentEconomics(unknownSym, "custom");
    expect(unknownSym.pointValueCents).toBe(100);
    expect(unknownAssess.status).toBe("estimated_default");
    expect(unknownAssess.isVerified).toBe(false);
    expect(unknownAssess.isEstimatedDefault).toBe(true);

    // 2. Empty symbol is unresolved
    const emptyAssess = assessInstrumentEconomics(makeCustomInstrument(""), "custom");
    expect(emptyAssess.status).toBe("unresolved");
    expect(emptyAssess.isUnresolved).toBe(true);

    // 3. Catalog symbol is verified_catalog
    const catalogAssess = assessInstrumentEconomics(resolveInstrument("EURUSD"), "catalog");
    expect(catalogAssess.status).toBe("verified_catalog");
    expect(catalogAssess.isVerified).toBe(true);

    // 4. Broker-specific DB CFD contractSize (e.g. DAX futures/CFD at €25/point) uses Decimal ROUND_HALF_EVEN & preserves EUR quoteCurrency
    expect(computePointValueFromDb("25")).toBe(2500);
    expect(computePointValueFromDb("1.005")).toBe(100); // 100.5 -> half-even 100
    expect(computePointValueFromDb("1.015")).toBe(102); // 101.5 -> half-even 102
    expect(computePointValueFromDb("0")).toBe(100);
    expect(computePointValueFromDb("-5")).toBe(100);
    expect(computePointValueFromDb("not-a-number")).toBe(100);

    const brokerDaxDef = {
      ...makeCustomInstrument("DAX40_BROKER"),
      market: "indices" as const,
      contractSize: "25",
      pointValueCents: computePointValueFromDb("25"),
      quoteCurrency: "EUR",
    };
    const dbValidAssess = assessInstrumentEconomics(brokerDaxDef, "db");
    expect(dbValidAssess.status).toBe("user_configured");
    expect(dbValidAssess.isVerified).toBe(false);
    expect(dbValidAssess.isUnresolved).toBe(false);

    // Incomplete DB row (missing quoteCurrency or invalid contractSize <= 0) is flagged unresolved
    const dbInvalidAssess = assessInstrumentEconomics(
      { ...brokerDaxDef, contractSize: "0", quoteCurrency: "" },
      "db",
    );
    expect(dbInvalidAssess.status).toBe("unresolved");
    expect(dbInvalidAssess.isUnresolved).toBe(true);

    // 5. Historical user-entered trade calculations remain intact even on custom/broker overrides
    const daxEcon = toInstrumentEconomics(brokerDaxDef, "USD");
    expect(daxEcon.quoteCurrency).toBe("EUR");
    const eurUsdFx = resolveQuoteToAccountConversion("EUR", "USD");
    expect(eurUsdFx.rateSource).toBe("benchmark");
    expect(eurUsdFx.rateEffectiveDate).toBe(BENCHMARK_FX_METADATA.effectiveDate);
    expect(eurUsdFx.isLiveBrokerFeed).toBe(false);

    const histMetrics = calculateTradeMetrics({
      instrument: daxEcon,
      accountCurrency: "USD",
      direction: "long",
      plannedEntryPrice: "19000",
      plannedStopPrice: "18980",
      plannedTargetPrice: "19040",
      fills: [
        { kind: "entry", price: "19000", quantity: "1" },
        { kind: "exit", price: "19010", quantity: "1" },
      ],
      feesCents: 0,
      commissionCents: 0,
      swapCents: 0,
      slippageCents: 0,
      conversionRate: eurUsdFx.conversionRate,
      conversionDirection: eurUsdFx.conversionDirection,
    });
    // 10 pts * 1 * 2500 EUR cents = 25,000 EUR cents (€250) * 1.085 = 27,125 USD cents ($271.25)
    expect(histMetrics.grossPnlNativeCents).toBe(25_000);
    expect(histMetrics.convertedNetPnlCents).toBe(27_125);

    // 6. Explicit execution FX takes precedence and has null benchmark effectiveDate
    const explicitFx = resolveQuoteToAccountConversion("EUR", "USD", 1.1);
    expect(explicitFx.rateSource).toBe("explicit");
    expect(explicitFx.rateEffectiveDate).toBeNull();
    expect(explicitFx.conversionRate).toBe(1.1);

    const idFx = resolveQuoteToAccountConversion("USD", "USD");
    expect(idFx.rateSource).toBe("identity");
    expect(idFx.rateEffectiveDate).toBeNull();

    const unavailFx = resolveQuoteToAccountConversion("ZAR", "USD");
    expect(unavailFx.rateSource).toBe("unavailable");
    expect(unavailFx.conversionRate).toBeNull();

    // 7. Trust boundary enforcement helpers
    expect(shouldTrustEconomicsForFinalizedMetrics("verified_catalog")).toBe(true);
    expect(shouldTrustEconomicsForFinalizedMetrics("user_configured")).toBe(true);
    expect(shouldTrustEconomicsForFinalizedMetrics("broker_imported")).toBe(true);
    expect(shouldTrustEconomicsForFinalizedMetrics("estimated_default")).toBe(false);
    expect(shouldTrustEconomicsForFinalizedMetrics("unresolved")).toBe(false);

    const estProv = buildTradeProvenanceRecord({
      economicsStatus: "estimated_default",
      instrumentSource: "custom",
      quoteCurrency: "USD",
      pointValueCents: 100,
      fxResolution: idFx,
    });
    expect(estProv.isEstimatedOrUnresolved).toBe(true);
    expect(hasUnverifiedEconomics({ setupJson: JSON.stringify({ _economicsProvenance: estProv }) })).toBe(true);

    // Broker-reported cash P&L promotes provenance to broker_imported and keeps trade trusted
    const brokerProv = buildTradeProvenanceRecord({
      economicsStatus: "estimated_default",
      instrumentSource: "custom",
      quoteCurrency: "USD",
      pointValueCents: 100,
      fxResolution: eurUsdFx,
      hasBrokerReportedPnl: true,
    });
    expect(brokerProv.economicsStatus).toBe("broker_imported");
    expect(brokerProv.instrumentSource).toBe("broker");
    expect(brokerProv.fxRateEffectiveDate).toBe(BENCHMARK_FX_METADATA.effectiveDate);
    expect(hasUnverifiedEconomics({ setupJson: JSON.stringify({ _economicsProvenance: brokerProv }) })).toBe(false);
    expect(hasUnverifiedEconomics({ setupJson: "invalid-json" })).toBe(false);
    expect(hasUnverifiedEconomics({ setupJson: null })).toBe(false);

    // CloseTradeModal preview flags unverified custom symbols and static benchmark FX effective date
    const unverifiedPreview = estimateCloseExitPreview({
      direction: "long",
      entryPrice: "100",
      exitPrice: "110",
      quantity: "1",
      instrumentSymbol: "HK50_UNLISTED",
      accountCurrency: "USD",
    });
    expect(unverifiedPreview.isUnverifiedEconomics).toBe(true);
    expect(unverifiedPreview.economicsStatus).toBe("estimated_default");

    const benchmarkPreview = estimateCloseExitPreview({
      direction: "short",
      entryPrice: "0.85500",
      exitPrice: "0.85000",
      quantity: "1",
      instrumentSymbol: "EURGBP",
      accountCurrency: "EUR",
    });
    expect(benchmarkPreview.isUnverifiedEconomics).toBe(false);
    expect(benchmarkPreview.fxRateSource).toBe("benchmark");
    expect(benchmarkPreview.fxRateEffectiveDate).toBe(BENCHMARK_FX_METADATA.effectiveDate);
    expect(benchmarkPreview.isLiveBrokerFeed).toBe(false);
  });

  test("REGRESSION-LIFECYCLE-VS-FINANCIAL-INTEGRITY: Closed, partial, and cancelled trades retain true lifecycle status independently of financial trust", () => {
    // 1. Genuinely open trade with verified economics
    expect(
      derivePersistedTradeStatus({
        engineStatus: "open",
        engineOutcome: "open",
        economicsTrusted: true,
      }),
    ).toBe("open");

    // 2. Genuinely closed trade with verified economics
    expect(
      derivePersistedTradeStatus({
        engineStatus: "closed",
        engineOutcome: "win",
        economicsTrusted: true,
      }),
    ).toBe("win");

    // 3. Genuinely closed trade with estimated economics -> MUST stay "closed" (NOT "open")
    expect(
      derivePersistedTradeStatus({
        engineStatus: "closed",
        engineOutcome: "win",
        economicsTrusted: false,
      }),
    ).toBe("closed");

    // 4. Genuinely closed trade with unresolved economics -> MUST stay "closed" (NOT "open")
    expect(
      derivePersistedTradeStatus({
        engineStatus: "closed",
        engineOutcome: "loss",
        economicsTrusted: false,
      }),
    ).toBe("closed");

    // 5. Partial-exit trade with unresolved economics -> MUST stay "partial" (NOT "open")
    expect(
      derivePersistedTradeStatus({
        engineStatus: "partial",
        engineOutcome: "partial_win",
        economicsTrusted: false,
      }),
    ).toBe("partial");

    // 6. Cancelled trade -> MUST stay "cancelled" regardless of economics trust
    expect(
      derivePersistedTradeStatus({
        requestedStatus: "cancelled",
        engineStatus: "closed",
        engineOutcome: "win",
        economicsTrusted: false,
      }),
    ).toBe("cancelled");

    const idFx = resolveQuoteToAccountConversion("USD", "USD");
    const estProv = buildTradeProvenanceRecord({
      economicsStatus: "estimated_default",
      instrumentSource: "custom",
      quoteCurrency: "USD",
      pointValueCents: 100,
      fxResolution: idFx,
    });
    const unresProv = buildTradeProvenanceRecord({
      economicsStatus: "unresolved",
      instrumentSource: "db",
      quoteCurrency: "USD",
      pointValueCents: 0,
      fxResolution: idFx,
    });
    const verProv = buildTradeProvenanceRecord({
      economicsStatus: "verified_catalog",
      instrumentSource: "catalog",
      quoteCurrency: "USD",
      pointValueCents: 10000,
      fxResolution: idFx,
    });

    const tOpenVerified = {
      id: "t-open-ver",
      status: "open",
      netPnlCents: 0,
      entryTime: "2026-11-20T10:00:00Z",
      exitTime: null,
      setupJson: JSON.stringify({ _economicsProvenance: verProv }),
    };
    const tClosedVerified = {
      id: "t-closed-ver",
      status: "win",
      netPnlCents: 50000,
      entryTime: "2026-11-20T10:00:00Z",
      exitTime: "2026-11-20T12:00:00Z",
      setupJson: JSON.stringify({ _economicsProvenance: verProv }),
    };
    const tClosedEstimated = {
      id: "t-closed-est",
      status: "closed",
      netPnlCents: 0,
      entryTime: "2026-11-20T11:00:00Z",
      exitTime: "2026-11-20T13:00:00Z",
      setupJson: JSON.stringify({ _economicsProvenance: estProv }),
    };
    const tClosedUnresolved = {
      id: "t-closed-unres",
      status: "closed",
      netPnlCents: 0,
      entryTime: "2026-11-20T11:30:00Z",
      exitTime: "2026-11-20T13:30:00Z",
      setupJson: JSON.stringify({ _economicsProvenance: unresProv }),
    };
    const tPartialUnresolved = {
      id: "t-partial-unres",
      status: "partial",
      netPnlCents: 0,
      entryTime: "2026-11-20T12:00:00Z",
      exitTime: "2026-11-20T14:00:00Z",
      setupJson: JSON.stringify({ _economicsProvenance: unresProv }),
    };
    const tCancelled = {
      id: "t-cancelled",
      status: "cancelled",
      netPnlCents: 0,
      entryTime: "2026-11-20T12:30:00Z",
      exitTime: null,
      setupJson: null,
    };

    // Lifecycle normalization preserves closed / partial / cancelled / open
    expect(normalizeTradeOutcome(tOpenVerified).status).toBe("open");
    expect(normalizeTradeOutcome(tClosedVerified).status).toBe("closed");
    expect(normalizeTradeOutcome(tClosedEstimated).status).toBe("closed");
    expect(normalizeTradeOutcome(tClosedUnresolved).status).toBe("closed");
    expect(normalizeTradeOutcome(tPartialUnresolved).status).toBe("partial");
    expect(normalizeTradeOutcome(tCancelled).status).toBe("cancelled");

    // Financial eligibility excludes unverified, open, and cancelled trades
    expect(isRealizedChallengeTrade(tOpenVerified)).toBe(false);
    expect(isRealizedChallengeTrade(tClosedVerified)).toBe(true);
    expect(isRealizedChallengeTrade(tClosedEstimated)).toBe(false);
    expect(isRealizedChallengeTrade(tClosedUnresolved)).toBe(false);
    expect(isRealizedChallengeTrade(tPartialUnresolved)).toBe(false);
    expect(isRealizedChallengeTrade(tCancelled)).toBe(false);

    const allFixtures = [
      tOpenVerified,
      tClosedVerified,
      tClosedEstimated,
      tClosedUnresolved,
      tPartialUnresolved,
      tCancelled,
    ];
    const challengeMetrics = evaluatePropChallenge(
      {
        startingBalanceCents: 10_000_000,
        profitTargetCents: 1_000_000,
        maxDrawdownCents: 1_000_000,
        startDate: "2026-11-01T00:00:00Z",
      },
      allFixtures,
      new Date("2026-11-25T00:00:00Z"),
    );
    expect(challengeMetrics.tradeCount).toBe(1);
    expect(challengeMetrics.winCount).toBe(1);
    expect(challengeMetrics.breakevenCount).toBe(0);
    expect(challengeMetrics.netProfitCents).toBe(50000);
    expect(challengeMetrics.currentBalanceCents).toBe(10_050_000);

    const lifecycleMeta = parsePropLifecycleMetadata(null, null, {
      startingBalanceCents: 10_000_000,
      propFirm: "FTMO",
      stage: "phase_1",
      status: "active",
      profitTargetCents: 1_000_000,
      maxDrawdownCents: 1_000_000,
      startDate: "2026-11-01T00:00:00Z",
    });
    const lifecycleEval = evaluatePropLifecycle(
      {
        id: "chal-1",
        propFirm: "FTMO",
        startDate: "2026-11-01T00:00:00Z",
      },
      lifecycleMeta,
      allFixtures.map((t) => ({ ...t, positionSize: "1.0" })),
    );
    expect(lifecycleEval.netProfitCents).toBe(50000);
    expect(lifecycleEval.currentEquityCents).toBe(10_050_000);
    expect(lifecycleEval.tradeCount).toBe(1);
    expect(lifecycleEval.winCount).toBe(1);
    expect(lifecycleEval.breakevenCount).toBe(0); // Unverified closed/partial trades must NOT inflate breakevenCount
  });

  test("REGRESSION-BROKER-PNL-PROVENANCE-AND-METADATA: Enforces broker P&L currency, gross/net cost semantics, and setupJson preservation", () => {
    // 1. Broker P&L already in USD account currency -> NO second conversion
    const usdSame = resolveBrokerReportedPnl({
      brokerProvider: "mt5",
      rawProfitCents: 25000,
      rawProfitKind: "net",
      sourceCurrency: "USD",
      targetAccountCurrency: "USD",
      instrumentQuoteCurrency: "JPY",
      totalCostsCents: 700,
    });
    expect(usdSame.isResolved).toBe(true);
    expect(usdSame.netPnlCents).toBe(25000);
    expect(usdSame.grossPnlCents).toBe(25700);
    expect(usdSame.provenance?.brokerAlreadyConverted).toBe(true);
    expect(usdSame.provenance?.fxRateUsed).toBe(1);

    // 2. Broker P&L in EUR on USD account -> converted via benchmark EUR->USD
    const eurToUsd = resolveBrokerReportedPnl({
      brokerProvider: "ctrader",
      rawProfitCents: 10000, // €100.00 net
      rawProfitKind: "net",
      sourceCurrency: "EUR",
      targetAccountCurrency: "USD",
      instrumentQuoteCurrency: "EUR",
      totalCostsCents: 500,
    });
    expect(eurToUsd.isResolved).toBe(true);
    expect(eurToUsd.provenance?.brokerAlreadyConverted).toBe(false);
    expect(eurToUsd.provenance?.fxRateSource).toBe("benchmark");
    const expectedUsdFromEur = new Decimal(10000)
      .times(eurToUsd.fxResolution.conversionRate!)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
      .toNumber();
    expect(eurToUsd.netPnlCents).toBe(expectedUsdFromEur);
    expect(eurToUsd.grossPnlCents).toBe(expectedUsdFromEur + 500);

    // 3. Broker P&L in USD on EUR account -> converted USD->EUR
    const usdToEur = resolveBrokerReportedPnl({
      brokerProvider: "ibkr",
      rawProfitCents: 10850,
      rawProfitKind: "net",
      sourceCurrency: "USD",
      targetAccountCurrency: "EUR",
      instrumentQuoteCurrency: "USD",
      totalCostsCents: 0,
    });
    expect(usdToEur.isResolved).toBe(true);
    expect(usdToEur.provenance?.fxRateSource).toBe("benchmark");
    expect(usdToEur.netPnlCents).toBeLessThan(10850);

    // 4. Explicit broker conversion rate
    const explicitFx = resolveBrokerReportedPnl({
      brokerProvider: "mt4",
      rawProfitCents: 10000,
      rawProfitKind: "net",
      sourceCurrency: "EUR",
      targetAccountCurrency: "USD",
      instrumentQuoteCurrency: "EUR",
      totalCostsCents: 200,
      explicitConversionRate: 1.12,
    });
    expect(explicitFx.isResolved).toBe(true);
    expect(explicitFx.provenance?.fxRateSource).toBe("explicit");
    expect(explicitFx.netPnlCents).toBe(11200);
    expect(explicitFx.grossPnlCents).toBe(11400);

    // 5. Missing source currency -> unresolved, raw value preserved, finalized P&L withheld
    const missingCurr = resolveBrokerReportedPnl({
      brokerProvider: "generic_csv",
      rawProfitCents: 50000,
      rawProfitKind: "net",
      sourceCurrency: null,
      targetAccountCurrency: "USD",
      instrumentQuoteCurrency: "JPY",
      totalCostsCents: 400,
    });
    expect(missingCurr.hasBrokerReportedPnl).toBe(true);
    expect(missingCurr.isResolved).toBe(false);
    expect(missingCurr.netPnlCents).toBe(0);
    expect(missingCurr.provenance?.rawProfitCents).toBe(50000);
    expect(missingCurr.provenance?.resolutionStatus).toBe("unresolved");

    // 6. Gross vs net profit (gross subtracts costs once; net does NOT subtract costs again)
    const grossProfit = resolveBrokerReportedPnl({
      brokerProvider: "ninjatrader",
      rawProfitCents: 20000,
      rawProfitKind: "gross",
      sourceCurrency: "USD",
      targetAccountCurrency: "USD",
      instrumentQuoteCurrency: "USD",
      totalCostsCents: 1500,
      costsIncluded: false,
    });
    expect(grossProfit.isResolved).toBe(true);
    expect(grossProfit.grossPnlCents).toBe(20000);
    expect(grossProfit.netPnlCents).toBe(18500);

    // 7. Commissions already included (costsIncluded: true) -> no double subtraction
    const costsIncluded = resolveBrokerReportedPnl({
      brokerProvider: "tradelocker",
      rawProfitCents: 18500,
      rawProfitKind: "net",
      sourceCurrency: "USD",
      targetAccountCurrency: "USD",
      instrumentQuoteCurrency: "USD",
      totalCostsCents: 1500,
      costsIncluded: true,
    });
    expect(costsIncluded.isResolved).toBe(true);
    expect(costsIncluded.netPnlCents).toBe(18500);
    expect(costsIncluded.grossPnlCents).toBe(20000);

    // 8. Missing broker profit -> hasBrokerReportedPnl=false, falls back to calculated economics
    const missingProfit = resolveBrokerReportedPnl({
      brokerProvider: "mt5",
      rawProfitCents: null,
      sourceCurrency: "USD",
      targetAccountCurrency: "USD",
      instrumentQuoteCurrency: "USD",
      totalCostsCents: 300,
    });
    expect(missingProfit.hasBrokerReportedPnl).toBe(false);
    expect(missingProfit.provenance).toBeNull();

    // Metadata preservation in setupJson
    const existingSetup = {
      htfContext: "Weekly FVG",
      liquidity: "Asian High",
      entryModel: "MSS + OTE",
    };
    const mergedSetup = JSON.stringify({
      ...existingSetup,
      _economicsProvenance: buildTradeProvenanceRecord({
        economicsStatus: "estimated_default",
        instrumentSource: "custom",
        quoteCurrency: "JPY",
        pointValueCents: 100,
        fxResolution: missingCurr.fxResolution,
        hasBrokerReportedPnl: true,
        brokerPnlResolved: false,
      }),
      _brokerPnlProvenance: missingCurr.provenance,
    });
    const parsedBack = JSON.parse(mergedSetup);
    expect(parsedBack.htfContext).toBe("Weekly FVG");
    expect(parsedBack.liquidity).toBe("Asian High");
    expect(parsedBack.entryModel).toBe("MSS + OTE");
    const prov = parseTradeProvenance({ setupJson: mergedSetup });
    expect(prov.economics?.economicsStatus).toBe("unresolved");
    expect(prov.brokerPnl?.rawProfitCents).toBe(50000);
    expect(hasUnverifiedEconomics({ setupJson: mergedSetup })).toBe(true);
  });
});
