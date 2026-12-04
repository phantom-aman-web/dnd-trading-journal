import DecimalJs from "decimal.js";
import { db } from "@/lib/db";
import { findInstrument, getInstrumentQuoteCurrency, normalizeSymbol, type InstrumentDef } from "@/lib/instrument-catalog";
import { resolveInstrumentForServer, type ResolvedInstrument } from "@/lib/instrument-resolver";
import type { Mt5SymbolSpecInput } from "./types";

/**
 * AlphaPips — Broker Symbol Mapping & Canonical Instrument Reconciliation
 *
 * Maps MT5 broker symbol specifications cleanly without blindly overwriting
 * manually verified canonical/user instruments or conflating cent/mini lots.
 */

export interface SymbolCandidateMatch {
  canonicalSymbol: string | null;
  confidence: "exact" | "normalized_suffix" | "unmapped";
  catalogDef: InstrumentDef | null;
  specCompatibilityWarning: string | null;
}

const KNOWN_BROKER_SUFFIX_PATTERNS = [
  /\.cash$/i,
  /\.pro$/i,
  /\.raw$/i,
  /\.ecn$/i,
  /\.std$/i,
  /\.mini$/i,
  /\.micro$/i,
  /\.cmd$/i,
  /\.idx$/i,
  /[._-](?:a|b|c|e|f|i|m|r|s|x|z)$/i,
  /(?<=[A-Z]{6})[a-z]$/, // e.g. EURUSDm, GBPUSDr
  /(?<=(?:XAUUSD|XAGUSD|US30|NAS100|SPX500|GER40|UK100|BTCUSD|ETHUSD))[a-z]$/i,
];

const COMMON_BROKER_ALIAS_MAP: Record<string, string> = {
  GOLD: "XAUUSD",
  "GOLD.PRO": "XAUUSD",
  SILVER: "XAGUSD",
  DJ30: "US30",
  WS30: "US30",
  US30CASH: "US30",
  USTEC: "NAS100",
  NDX100: "NAS100",
  NAS100CASH: "NAS100",
  US100: "NAS100",
  US500: "SPX500",
  SP500: "SPX500",
  US500CASH: "SPX500",
  DE40: "GER40",
  DAX40: "GER40",
  GER40CASH: "GER40",
  FTSE100: "UK100",
  WTI: "USOIL",
  XTIUSD: "USOIL",
};

export function stripBrokerSymbolSuffix(rawSymbol: string): string {
  const trimmed = rawSymbol.trim().replace(/^#/, "");
  const upperNoSpace = trimmed.toUpperCase().replace(/\s+/g, "");
  if (COMMON_BROKER_ALIAS_MAP[upperNoSpace]) {
    return COMMON_BROKER_ALIAS_MAP[upperNoSpace];
  }
  let candidate = trimmed;
  for (const re of KNOWN_BROKER_SUFFIX_PATTERNS) {
    candidate = candidate.replace(re, "");
  }
  const normalized = normalizeSymbol(candidate);
  if (COMMON_BROKER_ALIAS_MAP[normalized]) {
    return COMMON_BROKER_ALIAS_MAP[normalized];
  }
  return normalized;
}

export function matchBrokerSymbolToCatalog(spec: {
  brokerSymbol: string;
  contractSize?: string | number | null;
  profitCurrency?: string | null;
}): SymbolCandidateMatch {
  const rawNorm = normalizeSymbol(spec.brokerSymbol);
  const direct = findInstrument(rawNorm);
  const stripped = stripBrokerSymbolSuffix(spec.brokerSymbol);
  const strippedDef = !direct && stripped ? findInstrument(stripped) : null;

  const chosen = direct ?? strippedDef;
  if (!chosen) {
    return {
      canonicalSymbol: null,
      confidence: "unmapped",
      catalogDef: null,
      specCompatibilityWarning: `Unknown broker symbol "${spec.brokerSymbol}". Requires user confirmation/mapping before relying on automated risk/leverage sizing.`,
    };
  }

  // Verify economic compatibility (avoid silently equating mini/cent lots to standard contracts!)
  let compatWarning: string | null = null;
  const brokerCs = spec.contractSize != null ? Number(spec.contractSize) : NaN;
  const catalogCs = Number(chosen.contractSize);
  if (Number.isFinite(brokerCs) && brokerCs > 0 && Number.isFinite(catalogCs) && catalogCs > 0) {
    const ratio = brokerCs / catalogCs;
    if (ratio < 0.99 || ratio > 1.01) {
      compatWarning = `Broker contractSize (${brokerCs}) differs from canonical ${chosen.symbol} (${catalogCs}). Marked for review instead of assuming identical contract economics.`;
      return {
        canonicalSymbol: chosen.symbol,
        confidence: "unmapped",
        catalogDef: chosen,
        specCompatibilityWarning: compatWarning,
      };
    }
  }

  const brokerProfitCcy = spec.profitCurrency?.trim().toUpperCase();
  const catalogProfitCcy = getInstrumentQuoteCurrency(chosen).toUpperCase();
  if (brokerProfitCcy && brokerProfitCcy !== catalogProfitCcy) {
    compatWarning = `Broker profitCurrency (${brokerProfitCcy}) differs from canonical ${chosen.symbol} (${catalogProfitCcy}).`;
    return {
      canonicalSymbol: chosen.symbol,
      confidence: "unmapped",
      catalogDef: chosen,
      specCompatibilityWarning: compatWarning,
    };
  }

  return {
    canonicalSymbol: chosen.symbol,
    confidence: direct ? "exact" : "normalized_suffix",
    catalogDef: chosen,
    specCompatibilityWarning: null,
  };
}

/**
 * Resolve an MT5 symbol for backend financial calculation without overriding
 * existing user-verified DB `Instrument` entries.
 */
export async function resolveMt5InstrumentForCalculation(params: {
  userId: string;
  connectionId: string;
  brokerSymbol: string;
}): Promise<{
  resolved: ResolvedInstrument;
  specRow: any | null;
  mappingConfidence: string;
}> {
  const rawUpper = params.brokerSymbol.trim().toUpperCase();
  const specRow = await db.mt5SymbolSpec.findFirst({
    where: {
      userId: params.userId,
      connectionId: params.connectionId,
      brokerSymbol: rawUpper,
    },
  });

  if (specRow?.canonicalInstrumentId) {
    const instr = await db.instrument.findFirst({
      where: { id: specRow.canonicalInstrumentId, userId: params.userId },
    });
    if (instr) {
      const r = await resolveInstrumentForServer(instr.symbol, params.userId);
      return {
        resolved: r,
        specRow,
        mappingConfidence: specRow.mappingConfidence,
      };
    }
  }

  if (
    specRow?.canonicalSymbol &&
    (specRow.mappingConfidence === "exact" ||
      specRow.mappingConfidence === "normalized_suffix" ||
      specRow.mappingConfidence === "user_mapped")
  ) {
    const r = await resolveInstrumentForServer(specRow.canonicalSymbol, params.userId);
    return {
      resolved: r,
      specRow,
      mappingConfidence: specRow.mappingConfidence,
    };
  }

  // Fallback check via DB user instrument matching exact normalized symbol
  const directServer = await resolveInstrumentForServer(rawUpper, params.userId);
  if (directServer.source === "db" || directServer.source === "catalog") {
    return {
      resolved: directServer,
      specRow,
      mappingConfidence: directServer.source === "catalog" ? "exact" : "user_mapped",
    };
  }

  // If stripped catalog candidate exists and no contradictory broker spec exists, check compatibility
  if (!specRow) {
    const cand = matchBrokerSymbolToCatalog({ brokerSymbol: params.brokerSymbol });
    if (cand.canonicalSymbol && cand.confidence !== "unmapped") {
      const r = await resolveInstrumentForServer(cand.canonicalSymbol, params.userId);
      return {
        resolved: r,
        specRow: null,
        mappingConfidence: cand.confidence,
      };
    }
  }

  // Build spec-derived custom definition ONLY when broker spec provides positive contractSize/point/tick
  // while honestly marking economicsStatus based on completeness!
  if (specRow && Number(specRow.contractSize) > 0 && specRow.profitCurrency) {
    const cs = new DecimalJs(specRow.contractSize);
    const pointValueCents = Number(cs.times(100).toDecimalPlaces(0, DecimalJs.ROUND_HALF_EVEN));
    const isVerified = specRow.mappingConfidence !== "unmapped" || specRow.mappingVerifiedByUser;
    return {
      resolved: {
        def: {
          symbol: rawUpper,
          displayName: specRow.description || rawUpper,
          market: "custom",
          category: "Broker MT5",
          pricePrecision: specRow.digits ?? 5,
          pipSize: specRow.point || specRow.tickSize || "0.0001",
          tickSize: specRow.tickSize || "0.0001",
          contractSize: specRow.contractSize,
          pointValueCents: Number.isFinite(pointValueCents) && pointValueCents > 0 ? pointValueCents : 100,
          quoteCurrency: specRow.profitCurrency.toUpperCase(),
        },
        instrumentId: null,
        source: "custom",
        economicsStatus: isVerified ? "user_configured" : "estimated_default",
      },
      specRow,
      mappingConfidence: specRow.mappingConfidence,
    };
  }

  return {
    resolved: directServer,
    specRow,
    mappingConfidence: specRow?.mappingConfidence ?? "unmapped",
  };
}

export async function upsertMt5SymbolSpecs(
  tx: any,
  userId: string,
  connectionId: string,
  specs: Mt5SymbolSpecInput[],
): Promise<{ upsertedCount: number; unmappedSymbols: string[] }> {
  let upsertedCount = 0;
  const unmappedSymbols: string[] = [];

  for (const s of specs) {
    const rawSymbol = s.brokerSymbol.trim();
    const brokerSymbol = rawSymbol.toUpperCase();
    const existing = await tx.mt5SymbolSpec.findUnique({
      where: { connectionId_brokerSymbol: { connectionId, brokerSymbol } },
    });

    // Preserve explicit user mappings if already confirmed by user!
    let canonicalSymbol = existing?.canonicalSymbol ?? null;
    let canonicalInstrumentId = existing?.canonicalInstrumentId ?? null;
    let mappingConfidence = existing?.mappingConfidence ?? "unmapped";

    if (!existing?.mappingVerifiedByUser) {
      // Check if user already has a DB Instrument for exact brokerSymbol or stripped symbol with compatible contract size
      const userInstrExact = await tx.instrument.findFirst({
        where: { userId, symbol: { in: [brokerSymbol, normalizeSymbol(rawSymbol)] } },
      });
      const brokerCs = Number(s.contractSize);
      const userInstrCs = userInstrExact ? Number(userInstrExact.contractSize) : NaN;
      const userInstrCompatible =
        Boolean(userInstrExact) &&
        (!Number.isFinite(brokerCs) ||
          brokerCs <= 0 ||
          !Number.isFinite(userInstrCs) ||
          userInstrCs <= 0 ||
          (brokerCs / userInstrCs >= 0.99 && brokerCs / userInstrCs <= 1.01));

      if (userInstrExact && userInstrCompatible) {
        canonicalSymbol = userInstrExact.symbol;
        canonicalInstrumentId = userInstrExact.id;
        mappingConfidence = userInstrExact.symbol === brokerSymbol ? "exact" : "normalized_suffix";
      } else {
        const match = matchBrokerSymbolToCatalog({
          brokerSymbol: rawSymbol,
          contractSize: s.contractSize,
          profitCurrency: s.profitCurrency,
        });
        canonicalSymbol = match.canonicalSymbol;
        mappingConfidence = match.confidence;
      }
    }

    if (mappingConfidence === "unmapped") {
      unmappedSymbols.push(brokerSymbol);
    }

    await tx.mt5SymbolSpec.upsert({
      where: { connectionId_brokerSymbol: { connectionId, brokerSymbol } },
      update: {
        description: s.description ?? null,
        baseCurrency: s.baseCurrency?.toUpperCase() ?? null,
        profitCurrency: s.profitCurrency?.toUpperCase() ?? null,
        marginCurrency: s.marginCurrency?.toUpperCase() ?? null,
        contractSize: s.contractSize,
        tickSize: s.tickSize,
        tickValue: s.tickValue ?? null,
        tickValueProfit: s.tickValueProfit ?? null,
        tickValueLoss: s.tickValueLoss ?? null,
        point: s.point ?? null,
        digits: s.digits,
        volumeMin: s.volumeMin ?? null,
        volumeMax: s.volumeMax ?? null,
        volumeStep: s.volumeStep ?? null,
        calcMode: s.calcMode ?? null,
        tradeMode: s.tradeMode ?? null,
        marginInitial: s.marginInitial ?? null,
        marginMaintenance: s.marginMaintenance ?? null,
        canonicalSymbol,
        canonicalInstrumentId,
        mappingConfidence,
        rawSpecJson: JSON.stringify(s),
        lastVerifiedAt: new Date(),
      },
      create: {
        userId,
        connectionId,
        brokerSymbol,
        canonicalSymbol,
        canonicalInstrumentId,
        mappingConfidence,
        mappingVerifiedByUser: false,
        description: s.description ?? null,
        baseCurrency: s.baseCurrency?.toUpperCase() ?? null,
        profitCurrency: s.profitCurrency?.toUpperCase() ?? null,
        marginCurrency: s.marginCurrency?.toUpperCase() ?? null,
        contractSize: s.contractSize,
        tickSize: s.tickSize,
        tickValue: s.tickValue ?? null,
        tickValueProfit: s.tickValueProfit ?? null,
        tickValueLoss: s.tickValueLoss ?? null,
        point: s.point ?? null,
        digits: s.digits,
        volumeMin: s.volumeMin ?? null,
        volumeMax: s.volumeMax ?? null,
        volumeStep: s.volumeStep ?? null,
        calcMode: s.calcMode ?? null,
        tradeMode: s.tradeMode ?? null,
        marginInitial: s.marginInitial ?? null,
        marginMaintenance: s.marginMaintenance ?? null,
        rawSpecJson: JSON.stringify(s),
        lastVerifiedAt: new Date(),
      },
    });
    upsertedCount++;
  }

  return { upsertedCount, unmappedSymbols };
}
