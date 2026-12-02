/**
 * DnD — Bridge from the legacy instrument catalog to the authoritative
 * FinancialEngine's InstrumentEconomics model.
 *
 * This adapter lets us adopt the new engine WITHOUT a massive catalog
 * rewrite. The legacy InstrumentDef is converted to InstrumentEconomics
 * at the boundary, then the engine uses the spec-compliant model.
 */

import DecimalJs from "decimal.js";
import {
  BENCHMARK_FX_METADATA,
  BENCHMARK_FX_RATES,
  findInstrument,
  getInstrumentQuoteCurrency,
  resolveInstrument,
  type InstrumentDef,
} from "./instrument-catalog";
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
  rateEffectiveDate: string | null;
  isLiveBrokerFeed: boolean;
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
    return {
      conversionRate: 1,
      conversionDirection: "IDENTITY",
      rateSource: "identity",
      rateEffectiveDate: null,
      isLiveBrokerFeed: false,
    };
  }
  if (suppliedRate != null && Number.isFinite(suppliedRate) && suppliedRate > 0) {
    return {
      conversionRate: suppliedRate,
      conversionDirection: suppliedDirection ?? "MULTIPLY",
      rateSource: "explicit",
      rateEffectiveDate: null,
      isLiveBrokerFeed: false,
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
      rateEffectiveDate: BENCHMARK_FX_METADATA.effectiveDate,
      isLiveBrokerFeed: BENCHMARK_FX_METADATA.isLiveBrokerFeed,
    };
  }
  return {
    conversionRate: null,
    conversionDirection: null,
    rateSource: "unavailable",
    rateEffectiveDate: null,
    isLiveBrokerFeed: false,
  };
}

export interface InstrumentEconomicsAssessment {
  status: "verified_catalog" | "user_configured" | "estimated_default" | "unresolved";
  isVerified: boolean;
  isEstimatedDefault: boolean;
  isUnresolved: boolean;
  reasons: string[];
}

/**
 * Classify trustworthiness of resolved instrument economics without mutating
 * or discarding historical user-entered trade records.
 */
export function assessInstrumentEconomics(
  def: InstrumentDef,
  source?: "db" | "catalog" | "custom",
): InstrumentEconomicsAssessment {
  const reasons: string[] = [];
  if (!def.symbol || !def.symbol.trim()) {
    return {
      status: "unresolved",
      isVerified: false,
      isEstimatedDefault: false,
      isUnresolved: true,
      reasons: ["Instrument symbol is empty."],
    };
  }

  if (source === "db") {
    const cs = Number(def.contractSize);
    if (!Number.isFinite(cs) || cs <= 0) {
      reasons.push("Database instrument has invalid or non-positive contractSize.");
    }
    if (!def.quoteCurrency || !def.quoteCurrency.trim()) {
      reasons.push("Database instrument is missing explicit quoteCurrency.");
    }
    if (!Number.isFinite(def.pointValueCents) || def.pointValueCents <= 0) {
      reasons.push("Database instrument pointValueCents could not be derived positively.");
    }
    if (reasons.length > 0) {
      return {
        status: "unresolved",
        isVerified: false,
        isEstimatedDefault: false,
        isUnresolved: true,
        reasons,
      };
    }
    return {
      status: "user_configured",
      isVerified: false,
      isEstimatedDefault: false,
      isUnresolved: false,
      reasons: ["User-configured DB instrument metadata (assumed contractSize * 100 in quoteCurrency)."],
    };
  }

  const inCatalog = Boolean(findInstrument(def.symbol));
  if (source === "catalog" || (source !== "custom" && inCatalog)) {
    return {
      status: "verified_catalog",
      isVerified: true,
      isEstimatedDefault: false,
      isUnresolved: false,
      reasons: [],
    };
  }

  return {
    status: "estimated_default",
    isVerified: false,
    isEstimatedDefault: true,
    isUnresolved: false,
    reasons: [
      "Symbol is not in verified catalog; makeCustomInstrument defaulted to market='custom', pointValueCents=100 ($1/pt), quoteCurrency='USD'.",
    ],
  };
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
  estimatedRAvailable: boolean;
  estimatedRBasis: "actual_initial_risk" | "planned_risk_qualified" | "unavailable";
  quoteCurrency: string;
  accountCurrency: string;
  conversionApplied: boolean;
  conversionUnavailable: boolean;
  economicsStatus: "verified_catalog" | "user_configured" | "estimated_default" | "unresolved";
  isUnverifiedEconomics: boolean;
  fxRateSource: "identity" | "explicit" | "benchmark" | "unavailable";
  fxRateEffectiveDate: string | null;
  isLiveBrokerFeed: boolean;
}

export type InitialRiskSource =
  | "execution_stop"
  | "planned_stop_confirmed"
  | "historical_stop_entry"
  | "user_entered";

export interface InitialRiskSnapshot {
  initialStopPrice: string;
  actualEntryPrice: string;
  actualQuantity: string;
  initialRiskNativeCents: number;
  initialRiskAccountCents: number;
  accountCurrency: string;
  fxRateUsed: number | null;
  fxRateSource: string;
  capturedAt: string;
  source?: InitialRiskSource;
  correctedAt?: string;
}

export function parseInitialRiskSnapshot(
  setupJson: string | null | undefined,
): InitialRiskSnapshot | null {
  if (!setupJson) return null;
  try {
    const parsed = JSON.parse(setupJson);
    const snap = parsed?._initialRiskSnapshot;
    if (
      !snap ||
      typeof snap !== "object" ||
      typeof snap.initialRiskAccountCents !== "number" ||
      !Number.isFinite(snap.initialRiskAccountCents) ||
      snap.initialRiskAccountCents <= 0
    ) {
      return null;
    }

    // Explicit manual account-currency risk entered when entry/stop prices are unavailable
    if (snap.source === "user_entered" && typeof snap.accountCurrency === "string") {
      return {
        initialStopPrice: typeof snap.initialStopPrice === "string" ? snap.initialStopPrice : "",
        actualEntryPrice: typeof snap.actualEntryPrice === "string" ? snap.actualEntryPrice : "",
        actualQuantity: typeof snap.actualQuantity === "string" ? snap.actualQuantity : "",
        initialRiskNativeCents:
          typeof snap.initialRiskNativeCents === "number" && snap.initialRiskNativeCents > 0
            ? snap.initialRiskNativeCents
            : snap.initialRiskAccountCents,
        initialRiskAccountCents: snap.initialRiskAccountCents,
        accountCurrency: snap.accountCurrency,
        fxRateUsed: typeof snap.fxRateUsed === "number" ? snap.fxRateUsed : 1,
        fxRateSource: typeof snap.fxRateSource === "string" ? snap.fxRateSource : "user_entered",
        capturedAt: typeof snap.capturedAt === "string" ? snap.capturedAt : new Date().toISOString(),
        source: "user_entered",
        ...(typeof snap.correctedAt === "string" ? { correctedAt: snap.correctedAt } : {}),
      };
    }

    if (
      typeof snap.initialStopPrice === "string" &&
      snap.initialStopPrice.trim() !== "" &&
      typeof snap.actualEntryPrice === "string" &&
      snap.actualEntryPrice.trim() !== "" &&
      typeof snap.actualQuantity === "string" &&
      snap.actualQuantity.trim() !== ""
    ) {
      return snap as InitialRiskSnapshot;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildInitialRiskSnapshot(params: {
  initialStopPrice: string | null | undefined;
  actualEntryPrice: string | null | undefined;
  actualQuantity: string | null | undefined;
  initialRiskNativeCents: number | null | undefined;
  initialRiskAccountCents: number | null | undefined;
  accountCurrency: string;
  fxResolution: QuoteToAccountFxResolution;
  source?: InitialRiskSource;
  correctedAt?: string;
}): InitialRiskSnapshot | null {
  if (
    !params.initialStopPrice ||
    !params.initialStopPrice.trim() ||
    !params.actualEntryPrice ||
    !params.actualQuantity ||
    params.initialRiskNativeCents == null ||
    params.initialRiskNativeCents <= 0 ||
    params.initialRiskAccountCents == null ||
    params.initialRiskAccountCents <= 0
  ) {
    return null;
  }
  const nowIso = new Date().toISOString();
  return {
    initialStopPrice: params.initialStopPrice.trim(),
    actualEntryPrice: params.actualEntryPrice,
    actualQuantity: params.actualQuantity,
    initialRiskNativeCents: params.initialRiskNativeCents,
    initialRiskAccountCents: params.initialRiskAccountCents,
    accountCurrency: params.accountCurrency,
    fxRateUsed: params.fxResolution.conversionRate,
    fxRateSource: params.fxResolution.rateSource,
    capturedAt: nowIso,
    source: params.source ?? "execution_stop",
    ...(params.correctedAt ? { correctedAt: params.correctedAt } : {}),
  };
}

export function buildManualInitialRiskSnapshot(params: {
  manualInitialRiskAccountCents: number;
  accountCurrency: string;
  actualEntryPrice?: string | null;
  actualQuantity?: string | null;
  initialStopPrice?: string | null;
}): InitialRiskSnapshot | null {
  if (
    !Number.isFinite(params.manualInitialRiskAccountCents) ||
    params.manualInitialRiskAccountCents <= 0
  ) {
    return null;
  }
  const cents = Math.round(params.manualInitialRiskAccountCents);
  const nowIso = new Date().toISOString();
  return {
    initialStopPrice: params.initialStopPrice?.trim() || "",
    actualEntryPrice: params.actualEntryPrice?.trim() || "",
    actualQuantity: params.actualQuantity?.trim() || "",
    initialRiskNativeCents: cents,
    initialRiskAccountCents: cents,
    accountCurrency: params.accountCurrency || "USD",
    fxRateUsed: 1,
    fxRateSource: "user_entered",
    capturedAt: nowIso,
    source: "user_entered",
    correctedAt: nowIso,
  };
}

export type FinancialProvenanceLevel =
  | "broker_verified"
  | "calculated_verified"
  | "user_entered"
  | "qualitative_only"
  | "estimated";

export interface TradeProvenanceRecord {
  economicsStatus:
    | "verified_catalog"
    | "user_configured"
    | "broker_imported"
    | "user_entered"
    | "qualitative_only"
    | "estimated_default"
    | "unresolved";
  instrumentSource: "db" | "catalog" | "custom" | "broker" | "manual";
  quoteCurrency: string;
  pointValueCents: number;
  isEstimatedOrUnresolved: boolean;
  financialProvenanceLevel?: FinancialProvenanceLevel;
  fxRateUsed: number | null;
  fxRateSource: "identity" | "explicit" | "benchmark" | "unavailable";
  fxRateEffectiveDate: string | null;
  isLiveBrokerFeed: boolean;
  manualPnlIncludedCosts?: boolean | "unknown";
  manualPnlKind?: "net" | "gross";
  manualPnlSourceCurrency?: string | null;
  manualRawProfitCents?: number | null;
}

export interface BrokerPnlProvenanceRecord {
  brokerProvider: string;
  rawProfitCents: number;
  rawProfitKind: "net" | "gross" | "ambiguous";
  sourceCurrency: string | null;
  targetAccountCurrency: string;
  instrumentQuoteCurrency: string;
  costsIncluded: boolean | "unknown";
  brokerAlreadyConverted: boolean;
  fxRateUsed: number | null;
  fxRateSource: "identity" | "explicit" | "benchmark" | "unavailable";
  fxRateEffectiveDate: string | null;
  resolvedNetPnlCents: number | null;
  resolvedGrossPnlCents: number | null;
  resolutionStatus: "resolved" | "unresolved";
  unresolvedReason?: string;
}

export interface BrokerPnlResolutionResult {
  hasBrokerReportedPnl: boolean;
  isResolved: boolean;
  netPnlCents: number;
  grossPnlCents: number;
  fxResolution: QuoteToAccountFxResolution;
  provenance: BrokerPnlProvenanceRecord | null;
}

/**
 * Determine whether economics trust level allows finalizing P&L, R-multiples,
 * position sizing, and realized performance analytics.
 */
export function shouldTrustEconomicsForFinalizedMetrics(
  status:
    | "verified_catalog"
    | "user_configured"
    | "broker_imported"
    | "user_entered"
    | "qualitative_only"
    | "estimated_default"
    | "unresolved"
    | undefined,
): boolean {
  return (
    status === "verified_catalog" ||
    status === "user_configured" ||
    status === "broker_imported" ||
    status === "user_entered"
  );
}

/**
 * Preserve true trade lifecycle status ("open", "closed", "partial", "cancelled")
 * independently of financial-integrity trust status.
 * Unverified closed or partial trades MUST remain "closed" or "partial" (never
 * downgraded to "open"), while downstream analytics exclude their P&L/R via
 * hasUnverifiedEconomics().
 */
export function derivePersistedTradeStatus(params: {
  requestedStatus?: string | null;
  engineStatus: string;
  engineOutcome: string;
  economicsTrusted: boolean;
}): string {
  if (params.requestedStatus === "cancelled") {
    return "cancelled";
  }
  if (!params.economicsTrusted) {
    if (params.engineStatus === "closed") return "closed";
    if (params.engineStatus === "partial") return "partial";
    return "open";
  }
  if (params.engineOutcome === "open") {
    return "open";
  }
  if (params.engineStatus === "closed" || params.engineStatus === "partial") {
    return params.engineOutcome;
  }
  return "open";
}

/**
 * Resolve broker-reported P&L with explicit currency, cost-inclusion, and FX provenance.
 * - Never converts an account-currency broker figure a second time.
 * - Never treats a different source currency (or native quote currency) as account cents.
 * - Never double-subtracts costs when broker profit is already net.
 * - Preserves raw values and marks resolutionStatus="unresolved" when source currency or
 *   cost semantics are missing/ambiguous or FX conversion is unavailable.
 */
export function resolveBrokerReportedPnl(params: {
  brokerProvider?: string | null;
  rawProfitCents: number | null | undefined;
  rawProfitKind?: "net" | "gross" | "ambiguous";
  sourceCurrency?: string | null;
  targetAccountCurrency: string;
  instrumentQuoteCurrency: string;
  totalCostsCents: number;
  costsIncluded?: boolean | "unknown";
  explicitConversionRate?: number | null;
}): BrokerPnlResolutionResult {
  const targetAcct = (params.targetAccountCurrency || "USD").toUpperCase();
  const quoteCurr = (params.instrumentQuoteCurrency || "USD").toUpperCase();
  const brokerProvider = (params.brokerProvider || "generic").trim() || "generic";
  const costs = Number.isFinite(params.totalCostsCents) ? params.totalCostsCents : 0;

  if (params.rawProfitCents == null || !Number.isFinite(params.rawProfitCents)) {
    return {
      hasBrokerReportedPnl: false,
      isResolved: false,
      netPnlCents: 0,
      grossPnlCents: 0,
      fxResolution: resolveQuoteToAccountConversion(quoteCurr, targetAcct, params.explicitConversionRate),
      provenance: null,
    };
  }

  const rawCents = Math.trunc(params.rawProfitCents);
  const normalizedSourceCurr = params.sourceCurrency?.trim()
    ? params.sourceCurrency.trim().toUpperCase()
    : null;
  const rawKind = params.rawProfitKind ?? "net";
  const costsIncluded: boolean | "unknown" =
    params.costsIncluded !== undefined
      ? params.costsIncluded
      : rawKind === "net"
        ? true
        : rawKind === "gross"
          ? false
          : "unknown";

  if (!normalizedSourceCurr) {
    const fallbackFx = resolveQuoteToAccountConversion(quoteCurr, targetAcct, params.explicitConversionRate);
    return {
      hasBrokerReportedPnl: true,
      isResolved: false,
      netPnlCents: 0,
      grossPnlCents: 0,
      fxResolution: fallbackFx,
      provenance: {
        brokerProvider,
        rawProfitCents: rawCents,
        rawProfitKind: rawKind,
        sourceCurrency: null,
        targetAccountCurrency: targetAcct,
        instrumentQuoteCurrency: quoteCurr,
        costsIncluded,
        brokerAlreadyConverted: false,
        fxRateUsed: null,
        fxRateSource: "unavailable",
        fxRateEffectiveDate: null,
        resolvedNetPnlCents: null,
        resolvedGrossPnlCents: null,
        resolutionStatus: "unresolved",
        unresolvedReason: "Broker-reported P&L is missing explicit source currency.",
      },
    };
  }

  if (rawKind === "ambiguous" || costsIncluded === "unknown") {
    const fxRes = resolveQuoteToAccountConversion(
      normalizedSourceCurr,
      targetAcct,
      params.explicitConversionRate,
    );
    return {
      hasBrokerReportedPnl: true,
      isResolved: false,
      netPnlCents: 0,
      grossPnlCents: 0,
      fxResolution: fxRes,
      provenance: {
        brokerProvider,
        rawProfitCents: rawCents,
        rawProfitKind: "ambiguous",
        sourceCurrency: normalizedSourceCurr,
        targetAccountCurrency: targetAcct,
        instrumentQuoteCurrency: quoteCurr,
        costsIncluded: "unknown",
        brokerAlreadyConverted: normalizedSourceCurr === targetAcct,
        fxRateUsed: fxRes.conversionRate,
        fxRateSource: fxRes.rateSource,
        fxRateEffectiveDate: fxRes.rateEffectiveDate,
        resolvedNetPnlCents: null,
        resolvedGrossPnlCents: null,
        resolutionStatus: "unresolved",
        unresolvedReason: "Broker-reported P&L gross/net cost semantics are ambiguous.",
      },
    };
  }

  const brokerAlreadyConverted = normalizedSourceCurr === targetAcct;
  const fxResolution = resolveQuoteToAccountConversion(
    normalizedSourceCurr,
    targetAcct,
    params.explicitConversionRate,
  );

  if (fxResolution.conversionRate == null) {
    return {
      hasBrokerReportedPnl: true,
      isResolved: false,
      netPnlCents: 0,
      grossPnlCents: 0,
      fxResolution,
      provenance: {
        brokerProvider,
        rawProfitCents: rawCents,
        rawProfitKind: rawKind,
        sourceCurrency: normalizedSourceCurr,
        targetAccountCurrency: targetAcct,
        instrumentQuoteCurrency: quoteCurr,
        costsIncluded,
        brokerAlreadyConverted: false,
        fxRateUsed: null,
        fxRateSource: "unavailable",
        fxRateEffectiveDate: null,
        resolvedNetPnlCents: null,
        resolvedGrossPnlCents: null,
        resolutionStatus: "unresolved",
        unresolvedReason: `FX rate unavailable to convert broker P&L from ${normalizedSourceCurr} to ${targetAcct}.`,
      },
    };
  }

  const convertedRawCents = brokerAlreadyConverted
    ? rawCents
    : new DecimalJs(rawCents)
        .times(fxResolution.conversionRate)
        .toDecimalPlaces(0, DecimalJs.ROUND_HALF_EVEN)
        .toNumber();

  const resolvedNetCents =
    rawKind === "net" || costsIncluded === true
      ? convertedRawCents
      : convertedRawCents - costs;
  const resolvedGrossCents =
    rawKind === "net" || costsIncluded === true
      ? convertedRawCents + costs
      : convertedRawCents;

  return {
    hasBrokerReportedPnl: true,
    isResolved: true,
    netPnlCents: resolvedNetCents === 0 ? 0 : resolvedNetCents,
    grossPnlCents: resolvedGrossCents === 0 ? 0 : resolvedGrossCents,
    fxResolution,
    provenance: {
      brokerProvider,
      rawProfitCents: rawCents,
      rawProfitKind: rawKind,
      sourceCurrency: normalizedSourceCurr,
      targetAccountCurrency: targetAcct,
      instrumentQuoteCurrency: quoteCurr,
      costsIncluded,
      brokerAlreadyConverted,
      fxRateUsed: fxResolution.conversionRate,
      fxRateSource: fxResolution.rateSource,
      fxRateEffectiveDate: fxResolution.rateEffectiveDate,
      resolvedNetPnlCents: resolvedNetCents === 0 ? 0 : resolvedNetCents,
      resolvedGrossPnlCents: resolvedGrossCents === 0 ? 0 : resolvedGrossCents,
      resolutionStatus: "resolved",
    },
  };
}

/**
 * Build deterministic economics & FX provenance metadata for persistence in Trade.setupJson.
 */
export function buildTradeProvenanceRecord(params: {
  economicsStatus:
    | "verified_catalog"
    | "user_configured"
    | "broker_imported"
    | "user_entered"
    | "qualitative_only"
    | "estimated_default"
    | "unresolved";
  instrumentSource: "db" | "catalog" | "custom" | "manual";
  quoteCurrency: string;
  pointValueCents: number;
  fxResolution: QuoteToAccountFxResolution;
  hasBrokerReportedPnl?: boolean;
  brokerPnlResolved?: boolean;
  hasUserEnteredPnl?: boolean;
  isQualitativeOnly?: boolean;
  manualPnlKind?: "net" | "gross";
  manualPnlIncludedCosts?: boolean | "unknown";
  manualPnlSourceCurrency?: string | null;
  manualRawProfitCents?: number | null;
}): TradeProvenanceRecord {
  const effectiveStatus = params.hasBrokerReportedPnl
    ? params.brokerPnlResolved === false
      ? "unresolved"
      : "broker_imported"
    : params.isQualitativeOnly
      ? "qualitative_only"
      : params.hasUserEnteredPnl
        ? "user_entered"
        : params.economicsStatus;

  const isEstimatedFx =
    params.fxResolution.rateSource === "benchmark" && !params.fxResolution.isLiveBrokerFeed;
  const financialProvenanceLevel: FinancialProvenanceLevel =
    effectiveStatus === "broker_imported"
      ? "broker_verified"
      : effectiveStatus === "qualitative_only"
        ? "qualitative_only"
        : effectiveStatus === "user_entered"
          ? isEstimatedFx || params.fxResolution.rateSource === "unavailable"
            ? "estimated"
            : "user_entered"
          : effectiveStatus === "estimated_default" || effectiveStatus === "unresolved" || isEstimatedFx || params.fxResolution.rateSource === "unavailable"
            ? "estimated"
            : "calculated_verified";

  return {
    economicsStatus: effectiveStatus,
    instrumentSource: params.hasBrokerReportedPnl
      ? "broker"
      : params.hasUserEnteredPnl || params.isQualitativeOnly
        ? "manual"
        : params.instrumentSource,
    quoteCurrency: params.quoteCurrency,
    pointValueCents: params.pointValueCents,
    isEstimatedOrUnresolved: !shouldTrustEconomicsForFinalizedMetrics(effectiveStatus),
    financialProvenanceLevel,
    fxRateUsed: params.fxResolution.conversionRate,
    fxRateSource: params.fxResolution.rateSource,
    fxRateEffectiveDate: params.fxResolution.rateEffectiveDate,
    isLiveBrokerFeed: params.fxResolution.isLiveBrokerFeed,
    ...(params.hasUserEnteredPnl
      ? {
          manualPnlKind: params.manualPnlKind ?? "net",
          manualPnlIncludedCosts: params.manualPnlIncludedCosts ?? true,
          manualPnlSourceCurrency: params.manualPnlSourceCurrency ?? null,
          manualRawProfitCents: params.manualRawProfitCents ?? null,
        }
      : {}),
  };
}

/**
 * Parse economics & broker P&L provenance metadata from Trade.setupJson.
 */
export function parseTradeProvenance(trade: { setupJson?: string | null }): {
  economics: TradeProvenanceRecord | null;
  brokerPnl: BrokerPnlProvenanceRecord | null;
} {
  if (!trade.setupJson) return { economics: null, brokerPnl: null };
  try {
    const parsed = JSON.parse(trade.setupJson);
    return {
      economics: parsed?._economicsProvenance ?? null,
      brokerPnl: parsed?._brokerPnlProvenance ?? null,
    };
  } catch {
    return { economics: null, brokerPnl: null };
  }
}

/**
 * Check whether a persisted trade carries unverified/estimated economics provenance
 * or unresolved broker P&L provenance.
 */
export function hasUnverifiedEconomics(trade: { setupJson?: string | null }): boolean {
  if (
    !trade.setupJson ||
    (!trade.setupJson.includes("_economicsProvenance") &&
      !trade.setupJson.includes("_brokerPnlProvenance"))
  ) {
    return false;
  }
  const { economics, brokerPnl } = parseTradeProvenance(trade);
  if (brokerPnl && brokerPnl.resolutionStatus === "unresolved") return true;
  return Boolean(economics?.isEstimatedOrUnresolved);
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
  actualInitialRiskCents?: number | null;
  plannedRiskAmountCents?: number | null;
  requireStrictInitialRisk?: boolean;
  feesCents?: number | null;
  commissionCents?: number | null;
  swapCents?: number | null;
  slippageCents?: number | null;
}): CloseExitPreview {
  const acctCurr = (params.accountCurrency || "USD").toUpperCase();
  const instr = resolveInstrument(params.instrumentSymbol);
  const economicsAssessment = assessInstrumentEconomics(instr);
  const isUnverifiedEconomics = economicsAssessment.isEstimatedDefault || economicsAssessment.isUnresolved;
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
      estimatedRAvailable: false,
      estimatedRBasis: "unavailable",
      quoteCurrency: quoteCurr,
      accountCurrency: acctCurr,
      conversionApplied: false,
      conversionUnavailable: false,
      economicsStatus: economicsAssessment.status,
      isUnverifiedEconomics,
      fxRateSource: "identity",
      fxRateEffectiveDate: null,
      isLiveBrokerFeed: false,
    };
  }

  if (!entryDec.isFinite() || !exitDec.isFinite() || !qtyDec.isFinite() || qtyDec.lte(0)) {
    return {
      estimatedNativePnlCents: 0,
      estimatedPnlCents: 0,
      estimatedPnl: 0,
      estimatedR: 0,
      estimatedRAvailable: false,
      estimatedRBasis: "unavailable",
      quoteCurrency: quoteCurr,
      accountCurrency: acctCurr,
      conversionApplied: false,
      conversionUnavailable: false,
      economicsStatus: economicsAssessment.status,
      isUnverifiedEconomics,
      fxRateSource: "identity",
      fxRateEffectiveDate: null,
      isLiveBrokerFeed: false,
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
  const totalCostsCents =
    (params.feesCents ?? 0) +
    (params.commissionCents ?? 0) +
    (params.swapCents ?? 0) +
    (params.slippageCents ?? 0);
  const netNativeCents = estimatedNativePnlCents - totalCostsCents;

  const fx = resolveQuoteToAccountConversion(quoteCurr, acctCurr);
  const conversionUnavailable = fx.conversionRate == null;
  const convertedRaw = fx.conversionRate != null
    ? new DecimalJs(netNativeCents)
        .times(fx.conversionRate)
        .toDecimalPlaces(0, DecimalJs.ROUND_HALF_EVEN)
        .toNumber()
    : netNativeCents;
  const estimatedPnlCents = convertedRaw === 0 ? 0 : convertedRaw;
  const estimatedPnl = estimatedPnlCents / 100;

  let estimatedRAvailable = false;
  let estimatedRBasis: "actual_initial_risk" | "planned_risk_qualified" | "unavailable" = "unavailable";
  let riskCents = 0;
  if (params.actualInitialRiskCents != null && params.actualInitialRiskCents > 0) {
    riskCents = params.actualInitialRiskCents;
    estimatedRAvailable = true;
    estimatedRBasis = "actual_initial_risk";
  } else if (
    !params.requireStrictInitialRisk &&
    params.plannedRiskAmountCents != null &&
    params.plannedRiskAmountCents > 0
  ) {
    riskCents = params.plannedRiskAmountCents;
    estimatedRAvailable = true;
    estimatedRBasis = "planned_risk_qualified";
  }
  const estimatedR = riskCents > 0 ? estimatedPnlCents / riskCents : 0;

  return {
    estimatedNativePnlCents,
    estimatedPnlCents,
    estimatedPnl,
    estimatedR,
    estimatedRAvailable,
    estimatedRBasis,
    quoteCurrency: quoteCurr,
    accountCurrency: acctCurr,
    conversionApplied: quoteCurr !== acctCurr && fx.conversionRate != null,
    conversionUnavailable,
    economicsStatus: economicsAssessment.status,
    isUnverifiedEconomics,
    fxRateSource: fx.rateSource,
    fxRateEffectiveDate: fx.rateEffectiveDate,
    isLiveBrokerFeed: fx.isLiveBrokerFeed,
  };
}
