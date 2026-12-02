/**
 * AlphaPips — Historical Initial Risk Diagnosis, Safe Case-A Repair & Explicit Correction Engine
 *
 * Domain invariants:
 * 1. Actual R = Realized Net P&L / Actual Initial Risk (never Planned Risk silently).
 * 2. Case A auto-repair ONLY reconstructs missing `_initialRiskSnapshot` when an explicit
 *    actual initial stop (e.g., setupJson.actualStopPrice / initialStopPrice) AND
 *    actual entry + executed quantity + verified economics already exist.
 * 3. Case B (plannedStopPrice only) NEVER silently upgrades planned SL into actual initial stop:
 *    it surfaces an explicit confirmation workflow in Trade Detail.
 * 4. Case C allows entering a historical actual initial stop price or an explicit
 *    `user_entered` initial risk amount in account currency without fabricating execution-verified provenance.
 * 5. Never overwrites existing `_initialRiskSnapshot`, execution fills, or realized Net P&L.
 */

import DecimalJs from "decimal.js";
import { db } from "@/lib/db";
import { auditForUser } from "@/lib/audit";
import { invalidateCache } from "@/lib/server-cache";
import { calculateTradeMetrics } from "@/lib/financial-engine";
import {
  buildInitialRiskSnapshot,
  buildManualInitialRiskSnapshot,
  hasUnverifiedEconomics,
  parseInitialRiskSnapshot,
  parseTradeProvenance,
  resolveQuoteToAccountConversion,
  shouldTrustEconomicsForFinalizedMetrics,
  toInstrumentEconomics,
  type InitialRiskSnapshot,
} from "@/lib/instrument-bridge";
import { resolveInstrumentForServer, type ResolvedInstrument } from "@/lib/instrument-resolver";
import {
  computePositionExposure,
  getTradeDisplayLifecycleAndOutcome,
} from "@/lib/trade-outcome";

export type HistoricalRiskState =
  | "has_snapshot"
  | "auto_repairable"
  | "needs_user_confirmation"
  | "unverified_locked"
  | "not_closed";

export interface HistoricalStopPreview {
  initialStopPrice: string;
  actualEntryPrice: string;
  actualQuantity: string;
  initialRiskNativeCents: number;
  initialRiskAccountCents: number;
  previewActualR: string | null;
  accountCurrency: string;
  fxRateUsed: number | null;
  fxRateSource: string;
  differsFromPlannedStop: boolean;
  differsFromPlannedEntryOrQty: boolean;
}

export interface TradeHistoricalRiskAssessment {
  tradeId: string;
  state: HistoricalRiskState;
  hasSnapshot: boolean;
  snapshot: InitialRiskSnapshot | null;
  isClosedRealized: boolean;
  economicsTrusted: boolean;
  actualEntryPrice: string | null;
  actualQuantity: string | null;
  plannedEntryPrice: string | null;
  plannedStopPrice: string | null;
  plannedQuantity: string | null;
  plannedRiskAmountCents: number | null;
  explicitActualStopFound: string | null;
  canConfirmPlannedStop: boolean;
  canEnterInitialStop: boolean;
  canEnterManualRisk: boolean;
  plannedStopPreview: HistoricalStopPreview | null;
  currentActualR: string | null;
  unavailableReason: string | null;
}

function safeParseSetup(setupJson: string | null | undefined): Record<string, any> {
  if (!setupJson) return {};
  try {
    const parsed = JSON.parse(setupJson);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function extractExplicitActualStop(trade: {
  setupJson?: string | null;
  planAdherenceJson?: string | null;
}): string | null {
  const setup = safeParseSetup(trade.setupJson);
  const setupCandidates = [
    setup.initialStopPrice,
    setup.actualStopPrice,
    setup.initialProtectiveStop,
  ];
  for (const cand of setupCandidates) {
    if (typeof cand === "string" && cand.trim() !== "") return cand.trim();
    if (typeof cand === "number" && Number.isFinite(cand) && cand > 0) return String(cand);
  }
  if (trade.planAdherenceJson) {
    try {
      const pa = JSON.parse(trade.planAdherenceJson);
      if (pa && typeof pa.actualStopPrice === "string" && pa.actualStopPrice.trim() !== "") {
        return pa.actualStopPrice.trim();
      }
    } catch {}
  }
  return null;
}

export function computeActualRFromCents(
  netPnlCents: number,
  initialRiskAccountCents: number,
): string | null {
  if (!Number.isFinite(initialRiskAccountCents) || initialRiskAccountCents <= 0) {
    return null;
  }
  if (!Number.isFinite(netPnlCents)) return null;
  if (netPnlCents === 0) return "0";
  const ratio = new DecimalJs(netPnlCents).div(initialRiskAccountCents);
  return ratio.toFixed(4).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

export async function previewHistoricalStopRisk(params: {
  userId: string;
  direction: string;
  instrumentSymbol: string;
  accountCurrency: string;
  actualEntryPrice: string | null;
  actualQuantity: string | null;
  initialStopPrice: string;
  netPnlCents: number | null;
  plannedEntryPrice?: string | null;
  plannedStopPrice?: string | null;
  plannedQuantity?: string | null;
  storedFxRate?: number | null;
  storedFxDirection?: "IDENTITY" | "MULTIPLY" | "DIVIDE" | null;
  resolvedInstrumentOverride?: ResolvedInstrument;
}): Promise<{ ok: true; preview: HistoricalStopPreview } | { ok: false; error: string }> {
  const stopRaw = (params.initialStopPrice || "").trim();
  if (!stopRaw) {
    return { ok: false, error: "Enter an initial protective stop price." };
  }
  if (!params.actualEntryPrice || !params.actualQuantity) {
    return {
      ok: false,
      error: "Actual executed entry price and quantity are required to compute stop-based risk. Use Manual Risk ($) instead.",
    };
  }

  let stopDec: DecimalJs;
  let entryDec: DecimalJs;
  let qtyDec: DecimalJs;
  try {
    stopDec = new DecimalJs(stopRaw);
    entryDec = new DecimalJs(params.actualEntryPrice);
    qtyDec = new DecimalJs(params.actualQuantity);
  } catch {
    return { ok: false, error: "Invalid numeric entry, quantity, or stop price." };
  }

  if (!stopDec.isFinite() || stopDec.lte(0)) {
    return { ok: false, error: "Initial protective stop price must be positive." };
  }
  if (!entryDec.isFinite() || entryDec.lte(0) || !qtyDec.isFinite() || qtyDec.lte(0)) {
    return { ok: false, error: "Valid actual entry price and quantity are required." };
  }

  const dir = (params.direction || "").toLowerCase();
  if (dir === "long" && stopDec.gte(entryDec)) {
    return {
      ok: false,
      error: `For a Long trade, the initial protective stop must be strictly below the actual entry price (${params.actualEntryPrice}).`,
    };
  }
  if (dir === "short" && stopDec.lte(entryDec)) {
    return {
      ok: false,
      error: `For a Short trade, the initial protective stop must be strictly above the actual entry price (${params.actualEntryPrice}).`,
    };
  }

  const resolved =
    params.resolvedInstrumentOverride ??
    (await resolveInstrumentForServer(params.instrumentSymbol, params.userId));
  const economics = toInstrumentEconomics(resolved.def, params.accountCurrency);
  if (!shouldTrustEconomicsForFinalizedMetrics(resolved.economicsStatus)) {
    return {
      ok: false,
      error: `Instrument ${params.instrumentSymbol} does not have verified point/contract economics.`,
    };
  }

  const fx = resolveQuoteToAccountConversion(
    economics.quoteCurrency,
    params.accountCurrency,
    params.storedFxRate ?? null,
    params.storedFxDirection ?? null,
  );
  if (fx.rateSource === "unavailable" || fx.conversionRate == null) {
    return {
      ok: false,
      error: `Verified conversion rate from ${economics.quoteCurrency} to ${params.accountCurrency} is unavailable.`,
    };
  }

  const calc = calculateTradeMetrics({
    direction: dir === "short" ? "short" : "long",
    instrument: economics,
    accountCurrency: params.accountCurrency,
    plannedEntryPrice: params.plannedEntryPrice ?? null,
    plannedStopPrice: params.plannedStopPrice ?? null,
    plannedTargetPrice: null,
    plannedQuantity: params.plannedQuantity ?? null,
    actualStopPrice: stopRaw,
    requireActualStopForR: true,
    fills: [
      {
        kind: "entry",
        price: params.actualEntryPrice,
        quantity: params.actualQuantity,
      },
    ],
    feesCents: 0,
    commissionCents: 0,
    swapCents: 0,
    slippageCents: 0,
    conversionRate: fx.conversionRate,
    conversionDirection: fx.conversionDirection,
  });

  if (
    !calc.actualInitialRiskNativeCents ||
    calc.actualInitialRiskNativeCents <= 0 ||
    !calc.convertedActualInitialRiskCents ||
    calc.convertedActualInitialRiskCents <= 0
  ) {
    return {
      ok: false,
      error: "Calculated initial risk must be greater than $0.00.",
    };
  }

  const previewActualR =
    params.netPnlCents != null
      ? computeActualRFromCents(params.netPnlCents, calc.convertedActualInitialRiskCents)
      : null;

  const differsFromPlannedStop = Boolean(
    params.plannedStopPrice &&
      new DecimalJs(params.plannedStopPrice).minus(stopDec).abs().gt("0.00000001"),
  );
  const differsFromPlannedEntryOrQty = Boolean(
    (params.plannedEntryPrice &&
      new DecimalJs(params.plannedEntryPrice).minus(entryDec).abs().gt("0.00000001")) ||
      (params.plannedQuantity &&
        new DecimalJs(params.plannedQuantity).minus(qtyDec).abs().gt("0.00000001")),
  );

  return {
    ok: true,
    preview: {
      initialStopPrice: stopRaw,
      actualEntryPrice: params.actualEntryPrice,
      actualQuantity: params.actualQuantity,
      initialRiskNativeCents: calc.actualInitialRiskNativeCents,
      initialRiskAccountCents: calc.convertedActualInitialRiskCents,
      previewActualR,
      accountCurrency: params.accountCurrency,
      fxRateUsed: fx.conversionRate,
      fxRateSource: fx.rateSource,
      differsFromPlannedStop,
      differsFromPlannedEntryOrQty,
    },
  };
}

export async function assessTradeHistoricalRisk(
  userId: string,
  trade: {
    id: string;
    instrumentSymbol: string;
    direction: string;
    status: string;
    isDraft?: boolean;
    entryPriceAvg?: string | null;
    positionSize?: string | null;
    netPnlCents: number;
    actualR?: string | null;
    plannedEntryPrice?: string | null;
    plannedStopPrice?: string | null;
    plannedRiskAmountCents?: number | null;
    setupJson?: string | null;
    planAdherenceJson?: string | null;
    account?: { currency?: string | null } | null;
    executions?: Array<{ kind: string; price: string; quantity: string }>;
  },
  resolvedInstrumentOverride?: ResolvedInstrument,
): Promise<TradeHistoricalRiskAssessment> {
  const accountCurrency = trade.account?.currency || "USD";
  const setup = safeParseSetup(trade.setupJson);
  const snapshot = parseInitialRiskSnapshot(trade.setupJson);
  const display = getTradeDisplayLifecycleAndOutcome(trade);
  const unverified = hasUnverifiedEconomics(trade);
  const prov = parseTradeProvenance(trade);

  const exposure = Array.isArray(trade.executions) && trade.executions.length > 0
    ? computePositionExposure(trade.executions, trade.positionSize)
    : null;

  const actualEntryPrice =
    exposure?.weightedEntryPrice ||
    (trade.entryPriceAvg && trade.entryPriceAvg.trim() !== "" ? trade.entryPriceAvg.trim() : null);
  const actualQuantity =
    exposure && Number(exposure.initialQuantity) > 0
      ? exposure.initialQuantity
      : trade.positionSize && Number(trade.positionSize) > 0
        ? trade.positionSize.trim()
        : null;
  const plannedQuantity =
    typeof setup.plannedQuantity === "string" && setup.plannedQuantity.trim() !== ""
      ? setup.plannedQuantity.trim()
      : null;

  const isClosedRealized = display.lifecycleKey === "closed" && !display.isQualitativeOnly && !unverified;
  const explicitActualStopFound = extractExplicitActualStop(trade);

  if (snapshot) {
    return {
      tradeId: trade.id,
      state: "has_snapshot",
      hasSnapshot: true,
      snapshot,
      isClosedRealized,
      economicsTrusted: !unverified && !display.isQualitativeOnly,
      actualEntryPrice,
      actualQuantity,
      plannedEntryPrice: trade.plannedEntryPrice ?? null,
      plannedStopPrice: trade.plannedStopPrice ?? null,
      plannedQuantity,
      plannedRiskAmountCents: trade.plannedRiskAmountCents ?? null,
      explicitActualStopFound,
      canConfirmPlannedStop: false,
      canEnterInitialStop: false,
      canEnterManualRisk: false,
      plannedStopPreview: null,
      currentActualR: trade.actualR ?? null,
      unavailableReason: null,
    };
  }

  if (display.lifecycleKey !== "closed") {
    return {
      tradeId: trade.id,
      state: "not_closed",
      hasSnapshot: false,
      snapshot: null,
      isClosedRealized: false,
      economicsTrusted: !unverified,
      actualEntryPrice,
      actualQuantity,
      plannedEntryPrice: trade.plannedEntryPrice ?? null,
      plannedStopPrice: trade.plannedStopPrice ?? null,
      plannedQuantity,
      plannedRiskAmountCents: trade.plannedRiskAmountCents ?? null,
      explicitActualStopFound,
      canConfirmPlannedStop: false,
      canEnterInitialStop: false,
      canEnterManualRisk: false,
      plannedStopPreview: null,
      currentActualR: null,
      unavailableReason:
        display.lifecycleKey === "partial"
          ? "Position is partially closed; Actual R finalizes when remaining exposure closes."
          : "Trade is not completed yet.",
    };
  }

  if (display.isQualitativeOnly || unverified) {
    return {
      tradeId: trade.id,
      state: "unverified_locked",
      hasSnapshot: false,
      snapshot: null,
      isClosedRealized: false,
      economicsTrusted: false,
      actualEntryPrice,
      actualQuantity,
      plannedEntryPrice: trade.plannedEntryPrice ?? null,
      plannedStopPrice: trade.plannedStopPrice ?? null,
      plannedQuantity,
      plannedRiskAmountCents: trade.plannedRiskAmountCents ?? null,
      explicitActualStopFound,
      canConfirmPlannedStop: false,
      canEnterInitialStop: false,
      canEnterManualRisk: false,
      plannedStopPreview: null,
      currentActualR: null,
      unavailableReason: display.isQualitativeOnly
        ? "Qualitative-only trade has no verified monetary Net P&L."
        : "Instrument or FX economics are unverified; realized P&L and R cannot be fabricated.",
    };
  }

  const resolved =
    resolvedInstrumentOverride ??
    (await resolveInstrumentForServer(trade.instrumentSymbol, userId));
  const economicsTrusted = shouldTrustEconomicsForFinalizedMetrics(resolved.economicsStatus);
  const canUseStopMath = Boolean(actualEntryPrice && actualQuantity && economicsTrusted);

  let plannedStopPreview: HistoricalStopPreview | null = null;
  if (canUseStopMath && trade.plannedStopPrice) {
    const prev = await previewHistoricalStopRisk({
      userId,
      direction: trade.direction,
      instrumentSymbol: trade.instrumentSymbol,
      accountCurrency,
      actualEntryPrice,
      actualQuantity,
      initialStopPrice: trade.plannedStopPrice,
      netPnlCents: trade.netPnlCents,
      plannedEntryPrice: trade.plannedEntryPrice ?? null,
      plannedStopPrice: trade.plannedStopPrice,
      plannedQuantity,
      storedFxRate: prov.economics?.fxRateUsed ?? null,
      resolvedInstrumentOverride: resolved,
    });
    if (prev.ok) {
      plannedStopPreview = prev.preview;
    }
  }

  let autoRepairStopPreview: HistoricalStopPreview | null = null;
  if (canUseStopMath && explicitActualStopFound) {
    const prev = await previewHistoricalStopRisk({
      userId,
      direction: trade.direction,
      instrumentSymbol: trade.instrumentSymbol,
      accountCurrency,
      actualEntryPrice,
      actualQuantity,
      initialStopPrice: explicitActualStopFound,
      netPnlCents: trade.netPnlCents,
      plannedEntryPrice: trade.plannedEntryPrice ?? null,
      plannedStopPrice: trade.plannedStopPrice ?? null,
      plannedQuantity,
      storedFxRate: prov.economics?.fxRateUsed ?? null,
      resolvedInstrumentOverride: resolved,
    });
    if (prev.ok) {
      autoRepairStopPreview = prev.preview;
    }
  }

  const state: HistoricalRiskState = autoRepairStopPreview
    ? "auto_repairable"
    : "needs_user_confirmation";

  return {
    tradeId: trade.id,
    state,
    hasSnapshot: false,
    snapshot: null,
    isClosedRealized: true,
    economicsTrusted,
    actualEntryPrice,
    actualQuantity,
    plannedEntryPrice: trade.plannedEntryPrice ?? null,
    plannedStopPrice: trade.plannedStopPrice ?? null,
    plannedQuantity,
    plannedRiskAmountCents: trade.plannedRiskAmountCents ?? null,
    explicitActualStopFound,
    canConfirmPlannedStop: Boolean(plannedStopPreview),
    canEnterInitialStop: canUseStopMath,
    canEnterManualRisk: true,
    plannedStopPreview,
    currentActualR: trade.actualR ?? null,
    unavailableReason: explicitActualStopFound
      ? "Initial-risk snapshot was never generated from recorded stop."
      : trade.plannedStopPrice
        ? "Planned Stop exists, but Actual Initial Protective Stop has not been confirmed."
        : "Actual Initial Protective Stop was not recorded when this trade was logged.",
  };
}

export type InitialRiskCorrectionInput =
  | { mode: "confirm_planned_stop" }
  | { mode: "actual_stop_price"; initialStopPrice: string }
  | { mode: "manual_initial_risk"; manualInitialRiskCents: number };

export async function applyHistoricalInitialRiskCorrection(
  userId: string,
  tradeId: string,
  input: InitialRiskCorrectionInput,
): Promise<
  | { ok: true; snapshot: InitialRiskSnapshot; actualR: string; setupJson: string }
  | { ok: false; error: string; status?: number }
> {
  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId },
    include: {
      executions: { orderBy: { seq: "asc" } },
      account: { select: { id: true, currency: true } },
    },
  });
  if (!trade) {
    return { ok: false, error: "Trade not found", status: 404 };
  }

  const existingSnap = parseInitialRiskSnapshot(trade.setupJson);
  if (existingSnap) {
    return {
      ok: false,
      error: "An immutable Initial Risk Snapshot already exists for this trade and cannot be overwritten.",
      status: 409,
    };
  }

  const assessment = await assessTradeHistoricalRisk(userId, trade as any);
  if (!assessment.isClosedRealized) {
    return {
      ok: false,
      error: assessment.unavailableReason || "Initial risk correction is only allowed on closed trades with verified realized P&L.",
      status: 400,
    };
  }

  const accountCurrency = trade.account?.currency || "USD";
  let nextSnapshot: InitialRiskSnapshot | null = null;
  let nextActualR: string | null = null;

  if (input.mode === "manual_initial_risk") {
    const cents = Math.round(Number(input.manualInitialRiskCents));
    if (!Number.isFinite(cents) || cents <= 0) {
      return { ok: false, error: "Enter a positive initial risk amount in account currency.", status: 400 };
    }
    nextSnapshot = buildManualInitialRiskSnapshot({
      manualInitialRiskAccountCents: cents,
      accountCurrency,
      actualEntryPrice: assessment.actualEntryPrice,
      actualQuantity: assessment.actualQuantity,
    });
    nextActualR = computeActualRFromCents(trade.netPnlCents, cents);
  } else {
    const targetStop =
      input.mode === "confirm_planned_stop"
        ? (trade.plannedStopPrice || "").trim()
        : (input.initialStopPrice || "").trim();

    if (!targetStop) {
      return {
        ok: false,
        error:
          input.mode === "confirm_planned_stop"
            ? "This trade does not have a Planned Stop to confirm."
            : "Enter the actual initial protective stop price.",
        status: 400,
      };
    }

    const prov = parseTradeProvenance(trade as any);
    const previewRes = await previewHistoricalStopRisk({
      userId,
      direction: trade.direction,
      instrumentSymbol: trade.instrumentSymbol,
      accountCurrency,
      actualEntryPrice: assessment.actualEntryPrice,
      actualQuantity: assessment.actualQuantity,
      initialStopPrice: targetStop,
      netPnlCents: trade.netPnlCents,
      plannedEntryPrice: trade.plannedEntryPrice ?? null,
      plannedStopPrice: trade.plannedStopPrice ?? null,
      plannedQuantity: assessment.plannedQuantity,
      storedFxRate: prov.economics?.fxRateUsed ?? null,
    });

    if (!previewRes.ok) {
      return { ok: false, error: previewRes.error, status: 400 };
    }

    const p = previewRes.preview;
    const nowIso = new Date().toISOString();
    nextSnapshot = buildInitialRiskSnapshot({
      initialStopPrice: p.initialStopPrice,
      actualEntryPrice: p.actualEntryPrice,
      actualQuantity: p.actualQuantity,
      initialRiskNativeCents: p.initialRiskNativeCents,
      initialRiskAccountCents: p.initialRiskAccountCents,
      accountCurrency: p.accountCurrency,
      fxResolution: {
        conversionRate: p.fxRateUsed,
        conversionDirection: p.fxRateUsed === 1 ? "IDENTITY" : "MULTIPLY",
        rateSource: p.fxRateSource as any,
        rateEffectiveDate: null,
        isLiveBrokerFeed: false,
      },
      source:
        input.mode === "confirm_planned_stop"
          ? "planned_stop_confirmed"
          : "historical_stop_entry",
      correctedAt: nowIso,
    });
    nextActualR = p.previewActualR;
  }

  if (!nextSnapshot || nextActualR == null) {
    return { ok: false, error: "Could not build a valid Initial Risk Snapshot.", status: 400 };
  }

  const setup = safeParseSetup(trade.setupJson);
  const updatedSetupJson = JSON.stringify({
    ...setup,
    _initialRiskSnapshot: nextSnapshot,
    _initialRiskCorrectionAudit: {
      mode: input.mode,
      source: nextSnapshot.source,
      correctedAt: nextSnapshot.correctedAt ?? nextSnapshot.capturedAt,
      previousActualR: trade.actualR ?? null,
      recalculatedActualR: nextActualR,
    },
  });

  await db.$transaction(async (tx) => {
    await tx.trade.update({
      where: { id: trade.id },
      data: {
        setupJson: updatedSetupJson,
        actualR: nextActualR,
      },
    });
  });

  await auditForUser(userId, "trade.initial_risk_recorded", "Trade", trade.id, {
    mode: input.mode,
    source: nextSnapshot.source,
    initialRiskAccountCents: nextSnapshot.initialRiskAccountCents,
    actualR: nextActualR,
  });

  invalidateCache(`dashboard:${userId}`);
  invalidateCache(`analytics:${userId}`);
  invalidateCache(`trades:${userId}`);
  invalidateCache(`trade:${userId}:${trade.id}`);

  return {
    ok: true,
    snapshot: nextSnapshot,
    actualR: nextActualR,
    setupJson: updatedSetupJson,
  };
}

/**
 * Case A safe repair: ONLY reconstructs missing `_initialRiskSnapshot` + `actualR`
 * for closed trades that ALREADY record an explicit actual initial stop (`setupJson.initialStopPrice`
 * / `actualStopPrice` / `planAdherence.actualStopPrice`) alongside verified entry, qty, and economics.
 * Never silently converts planned-only stops.
 */
export async function repairCaseAHistoricalSnapshots(userId: string): Promise<{
  scanned: number;
  repairedIds: string[];
}> {
  const trades = await db.trade.findMany({
    where: { userId, isArchived: false, isDraft: false },
    include: {
      executions: { orderBy: { seq: "asc" } },
      account: { select: { id: true, currency: true } },
    },
  });

  const repairedIds: string[] = [];
  for (const trade of trades) {
    const assessment = await assessTradeHistoricalRisk(userId, trade as any);
    if (assessment.state !== "auto_repairable" || !assessment.explicitActualStopFound) {
      continue;
    }
    const res = await applyHistoricalInitialRiskCorrection(userId, trade.id, {
      mode: "actual_stop_price",
      initialStopPrice: assessment.explicitActualStopFound,
    });
    if (res.ok) {
      repairedIds.push(trade.id);
    }
  }

  return { scanned: trades.length, repairedIds };
}
