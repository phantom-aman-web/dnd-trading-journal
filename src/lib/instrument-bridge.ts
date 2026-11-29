/**
 * DnD — Bridge from the legacy instrument catalog to the authoritative
 * FinancialEngine's InstrumentEconomics model.
 *
 * This adapter lets us adopt the new engine WITHOUT a massive catalog
 * rewrite. The legacy InstrumentDef is converted to InstrumentEconomics
 * at the boundary, then the engine uses the spec-compliant model.
 */

import DecimalJs from "decimal.js";
import { BENCHMARK_FX_RATES, getInstrumentQuoteCurrency, resolveInstrument, type InstrumentDef } from "./instrument-catalog";
import type { InstrumentEconomics } from "./financial-engine";

/**
 * Convert a legacy InstrumentDef to the spec-compliant InstrumentEconomics.
 *
 * Legacy field mapping:
 *   market         → assetClass
 *   contractSize   → contractSize (informational, preserved)
 *   pointValueCents → pointValueCents (AUTHORITATIVE, preserved)
 *   tickSize       → tickSize + priceIncrement (alias)
 *   pipSize        → pipSize (forex only)
 *   pricePrecision → (used for display, not in engine)
 *
 * New fields derived with sensible defaults:
 *   quantityUnit     → 'lots' for forex/gold/crypto, 'contracts' for futures/indices
 *   quantityScale    → 2 for lots, 0 for contracts
 *   quantityStep     → '0.01' for lots, '1' for contracts
 *   minimumQuantity  → '0.01' for lots, '1' for contracts
 *   baseCurrency     → null (forex base currency handled at trade level)
 *   quoteCurrency    → 'USD' (default; production should override per-instrument)
 *   currencyConversionRequired → false (default; override when quote ≠ account)
 */
export function toInstrumentEconomics(
  def: InstrumentDef,
  accountCurrency: string = "USD",
): InstrumentEconomics {
  const isLotBased =
    def.market === "forex" || def.market === "gold" || def.market === "crypto";
  const quantityUnit = isLotBased ? "lots" : "contracts";
  const quantityScale = isLotBased ? 2 : 0;
  const quantityStep = isLotBased ? "0.01" : "1";
  const minimumQuantity = isLotBased ? "0.01" : "1";

  // Derive quote currency canonically via getInstrumentQuoteCurrency
  // (handles JPY crosses, CHF, CAD, GBP, AUD, NZD, GER40->EUR, UK100->GBP, etc.).
  const quoteCurrency = getInstrumentQuoteCurrency(def);
  const symUpper = def.symbol.toUpperCase();
  const baseCurrency =
    def.market === "forex" && symUpper.length >= 6
      ? symUpper.slice(0, 3)
      : null;

  return {
    symbol: def.symbol,
    assetClass: def.market as InstrumentEconomics["assetClass"],
    baseCurrency,
    quoteCurrency,
    quantityUnit,
    quantityScale,
    quantityStep,
    minimumQuantity,
    contractSize: def.contractSize,
    priceIncrement: def.tickSize,
    tickSize: def.tickSize,
    pointValueCents: def.pointValueCents,
    pipSize: def.pipSize ?? null,
    currencyConversionRequired: quoteCurrency !== accountCurrency,
  };
}

export interface QuoteToAccountFxResolution {
  conversionRate: number | null;
  conversionDirection: "IDENTITY" | "MULTIPLY" | "DIVIDE" | null;
  rateSource: "identity" | "explicit" | "benchmark" | "unavailable";
}

/**
 * Resolve quote-currency to account-currency FX parameters cleanly:
 * 1) Same currency -> IDENTITY
 * 2) Explicit user/broker conversionRate supplied -> use verbatim
 * 3) Static BENCHMARK_FX_RATES available for both currencies -> compute DecimalJs ratio
 * 4) Otherwise -> UNAVAILABLE (never fabricate a 1.0 parity rate)
 */
export function resolveQuoteToAccountConversion(
  quoteCurrency: string,
  accountCurrency: string,
  suppliedRate?: number | null,
  suppliedDirection?: "IDENTITY" | "MULTIPLY" | "DIVIDE" | null,
): QuoteToAccountFxResolution {
  const quote = (quoteCurrency || "USD").toUpperCase();
  const acct = (accountCurrency || "USD").toUpperCase();
  if (quote === acct) {
    return { conversionRate: 1, conversionDirection: "IDENTITY", rateSource: "identity" };
  }
  if (suppliedRate != null && Number.isFinite(suppliedRate) && suppliedRate > 0) {
    return {
      conversionRate: suppliedRate,
      conversionDirection: suppliedDirection ?? "MULTIPLY",
      rateSource: "explicit",
    };
  }
  const quoteUsd = BENCHMARK_FX_RATES[quote];
  const acctUsd = BENCHMARK_FX_RATES[acct];
  if (quoteUsd != null && acctUsd != null && acctUsd > 0) {
    const ratio = new DecimalJs(quoteUsd).div(acctUsd).toDecimalPlaces(10, DecimalJs.ROUND_HALF_EVEN).toNumber();
    return {
      conversionRate: ratio,
      conversionDirection: "MULTIPLY",
      rateSource: "benchmark",
    };
  }
  return { conversionRate: null, conversionDirection: null, rateSource: "unavailable" };
}

/**
 * Build custom FX benchmark table override for Risk Calculator when user supplies
 * "1 effectiveCurrency = X quoteCurrency". Invalid, non-finite, zero, negative,
 * or same-currency inputs return undefined so caller falls back to benchmark rates.
 */
export function buildCustomFxRates(
  fromCurrency: string,
  toCurrency: string,
  overrideRateInput: string | number | null | undefined,
): Record<string, number> | undefined {
  const numOverride = typeof overrideRateInput === "number"
    ? overrideRateInput
    : parseFloat(String(overrideRateInput ?? "").trim());
  const fromCurr = (fromCurrency || "USD").toUpperCase();
  const toCurr = (toCurrency || "USD").toUpperCase();
  if (!Number.isFinite(numOverride) || numOverride <= 0 || fromCurr === toCurr) {
    return undefined;
  }
  const fromUsd = BENCHMARK_FX_RATES[fromCurr] ?? 1.0;
  return { [fromCurr]: fromUsd, [toCurr]: fromUsd / numOverride };
}

export interface CloseExitPreview {
  estimatedNativePnlCents: number;
  estimatedPnlCents: number;
  estimatedPnl: number;
  estimatedR: number;
  quoteCurrency: string;
  accountCurrency: string;
  conversionApplied: boolean;
  conversionUnavailable: boolean;
}

/**
 * Pure Decimal.js estimation for CloseTradeModal partial/full exit preview,
 * matching backend calculateTradeMetrics quote->account conversion and ROUND_HALF_EVEN.
 */
export function estimateCloseExitPreview(params: {
  direction: string;
  entryPrice: number | string | null | undefined;
  exitPrice: number | string | null | undefined;
  quantity: number | string | null | undefined;
  instrumentSymbol: string;
  accountCurrency?: string | null;
  plannedRiskAmountCents?: number | null;
}): CloseExitPreview {
  const acctCurr = (params.accountCurrency || "USD").toUpperCase();
  const instr = resolveInstrument(params.instrumentSymbol);
  const quoteCurr = getInstrumentQuoteCurrency(instr);
  const pointValueCents = instr?.pointValueCents ?? 100;

  let entryDec = new DecimalJs(0);
  let exitDec = new DecimalJs(0);
  let qtyDec = new DecimalJs(0);
  try {
    const rawEntry = String(params.entryPrice ?? "").trim();
    if (rawEntry) entryDec = new DecimalJs(rawEntry);
    const rawExit = String(params.exitPrice ?? "").trim();
    if (rawExit) exitDec = new DecimalJs(rawExit);
    const rawQty = String(params.quantity ?? "").trim();
    if (rawQty) qtyDec = new DecimalJs(rawQty);
  } catch {
    return {
      estimatedNativePnlCents: 0,
      estimatedPnlCents: 0,
      estimatedPnl: 0,
      estimatedR: 0,
      quoteCurrency: quoteCurr,
      accountCurrency: acctCurr,
      conversionApplied: false,
      conversionUnavailable: false,
    };
  }

  if (!entryDec.isFinite() || !exitDec.isFinite() || !qtyDec.isFinite() || qtyDec.lte(0)) {
    return {
      estimatedNativePnlCents: 0,
      estimatedPnlCents: 0,
      estimatedPnl: 0,
      estimatedR: 0,
      quoteCurrency: quoteCurr,
      accountCurrency: acctCurr,
      conversionApplied: false,
      conversionUnavailable: false,
    };
  }

  const sideSign = params.direction === "long" ? 1 : -1;
  const nativeCentsRaw = exitDec
    .minus(entryDec)
    .times(sideSign)
    .times(qtyDec)
    .times(pointValueCents)
    .toDecimalPlaces(0, DecimalJs.ROUND_HALF_EVEN)
    .toNumber();
  const estimatedNativePnlCents = nativeCentsRaw === 0 ? 0 : nativeCentsRaw;

  const fx = resolveQuoteToAccountConversion(quoteCurr, acctCurr);
  const conversionUnavailable = fx.conversionRate == null;
  const convertedRaw = fx.conversionRate != null
    ? new DecimalJs(estimatedNativePnlCents)
        .times(fx.conversionRate)
        .toDecimalPlaces(0, DecimalJs.ROUND_HALF_EVEN)
        .toNumber()
    : estimatedNativePnlCents;
  const estimatedPnlCents = convertedRaw === 0 ? 0 : convertedRaw;
  const estimatedPnl = estimatedPnlCents / 100;

  const riskCents = params.plannedRiskAmountCents ?? 0;
  const estimatedR = riskCents > 0 ? estimatedPnlCents / riskCents : 0;

  return {
    estimatedNativePnlCents,
    estimatedPnlCents,
    estimatedPnl,
    estimatedR,
    quoteCurrency: quoteCurr,
    accountCurrency: acctCurr,
    conversionApplied: quoteCurr !== acctCurr && fx.conversionRate != null,
    conversionUnavailable,
  };
}
