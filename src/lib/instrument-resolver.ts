/**
 * DnD — Server-side instrument resolver.
 *
 * Single authoritative path for resolving instrument metadata on the server.
 *
 * Resolution order (per spec section 2A — server-side authority):
 *   1. If a DB `Instrument` row exists for the (userId, normalizedSymbol)
 *      pair, use it (user overrides / custom instruments).
 *   2. Otherwise, if the symbol exists in the static catalog
 *      (`INSTRUMENT_CATALOG`), use the catalog entry.
 *   3. Otherwise, return a synthetic custom def with sensible defaults.
 *
 * The server NEVER trusts client-provided financial metadata
 * (contractSize, tickSize, pipSize, pointValueCents). Those values are
 * always resolved from the DB or catalog.
 */

import DecimalJs from "decimal.js";
import { db } from "./db";
import {
  INSTRUMENT_CATALOG,
  findInstrument,
  makeCustomInstrument,
  normalizeSymbol,
  type InstrumentDef,
  type InstrumentMarket,
} from "./instrument-catalog";

export type EconomicsVerificationStatus =
  | "verified_catalog"
  | "user_configured"
  | "estimated_default"
  | "unresolved";

export interface ResolvedInstrument {
  /** The resolved `InstrumentDef` (catalog or custom). */
  def: InstrumentDef;
  /** The DB `Instrument` row's `id` if one exists (for FK linking). */
  instrumentId: string | null;
  /** Where the metadata came from. */
  source: "db" | "catalog" | "custom";
  /** Provenance/trust classification for downstream safety checks. */
  economicsStatus?: EconomicsVerificationStatus;
}

/**
 * Resolve an instrument for server-side financial calculations.
 *
 * @param symbol Raw symbol from the client (will be normalized).
 * @param userId The session user's id (for DB lookup).
 * @returns A `ResolvedInstrument` with the authoritative metadata.
 */
export async function resolveInstrumentForServer(
  symbol: string | null | undefined,
  userId: string,
): Promise<ResolvedInstrument> {
  const normalized = normalizeSymbol(symbol);
  if (!normalized) {
    return {
      def: makeCustomInstrument(""),
      instrumentId: null,
      source: "custom",
      economicsStatus: "unresolved",
    };
  }

  // 1. Check the DB for a user-owned Instrument row (overrides catalog).
  const dbInstr = await db.instrument.findFirst({
    where: { userId, symbol: normalized },
  });
  if (dbInstr) {
    const csNum = Number(dbInstr.contractSize ?? "");
    const hasValidContractSize = Number.isFinite(csNum) && csNum > 0;
    const hasCurrency = Boolean(dbInstr.currency && dbInstr.currency.trim());
    return {
      def: {
        symbol: dbInstr.symbol,
        displayName: dbInstr.name ?? dbInstr.symbol,
        market: (dbInstr.market as InstrumentMarket) ?? "custom",
        category: "Custom",
        pricePrecision: dbInstr.pricePrecision,
        pipSize: dbInstr.pipSize,
        tickSize: dbInstr.tickSize,
        contractSize: dbInstr.contractSize,
        quoteCurrency: dbInstr.currency?.trim().toUpperCase() || "USD",
        // Derive pointValueCents from the DB row's contractSize using canonical ROUND_HALF_EVEN.
        pointValueCents: computePointValueFromDb(
          dbInstr.contractSize,
          dbInstr.tickSize,
          dbInstr.pipSize,
        ),
      },
      instrumentId: dbInstr.id,
      source: "db",
      economicsStatus: hasValidContractSize && hasCurrency ? "user_configured" : "unresolved",
    };
  }

  // 2. Check the static catalog.
  const catalogDef = findInstrument(normalized);
  if (catalogDef) {
    return {
      def: catalogDef,
      instrumentId: null, // No DB row; the catalog is the authority.
      source: "catalog",
      economicsStatus: "verified_catalog",
    };
  }

  // 3. Synthetic custom instrument.
  return {
    def: makeCustomInstrument(normalized),
    instrumentId: null,
    source: "custom",
    economicsStatus: "estimated_default",
  };
}

/**
 * Compute pointValueCents from a DB Instrument row's decimal-string fields.
 *
 * pointValueCents = monetary value (in cents) of a 1.0 price move per 1.0 quantity.
 * This is the FULL POINT value, computed as contractSize × 100 via ROUND_HALF_EVEN.
 *
 * NOTE: Assumes 1.0 price move per 1.0 quantity equals `contractSize` units of quoteCurrency.
 * Returns 100 ($1/pt fallback) if contractSize is missing or non-positive; callers
 * should inspect `economicsStatus` ("unresolved" vs "user_configured") before trusting defaults.
 */
export function computePointValueFromDb(
  contractSizeStr: string | null,
  _tickSizeStr?: string | null,
  _pipSizeStr?: string | null,
): number {
  const trimmed = contractSizeStr?.trim();
  if (!trimmed) return 100;
  try {
    const cs = new DecimalJs(trimmed);
    if (!cs.isFinite() || cs.lte(0)) return 100;
    const cents = cs.times(100).toDecimalPlaces(0, DecimalJs.ROUND_HALF_EVEN).toNumber();
    if (!Number.isFinite(cents) || cents <= 0) return 100;
    return cents;
  } catch {
    return 100;
  }
}

/**
 * Synchronous catalog-only resolver. Used when we don't have a userId
 * (e.g. import preview) or want to avoid a DB roundtrip. Does NOT check
 * the DB for user overrides.
 */
export function resolveInstrumentFromCatalog(symbol: string | null | undefined): InstrumentDef {
  const found = findInstrument(symbol);
  if (found) return found;
  return makeCustomInstrument(normalizeSymbol(symbol));
}

/** Re-export for convenience. */
export { INSTRUMENT_CATALOG, normalizeSymbol };
