import DecimalJs from "decimal.js";
import { normalizeTradeOutcome } from "./financial-engine";
import {
  derivePersistedTradeStatus,
  hasUnverifiedEconomics,
  parseInitialRiskSnapshot,
  parseTradeProvenance,
  type FinancialProvenanceLevel,
  type InitialRiskSnapshot,
  type InitialRiskSource,
} from "./instrument-bridge";

export type TradeLifecycleState =
  | "open"
  | "partial"
  | "closed"
  | "planned"
  | "cancelled"
  | "draft";

export type TradeOutcomeSelection =
  | "pending"
  | "win"
  | "loss"
  | "breakeven"
  | "partial";

export type TradeResultEntryMode =
  | "executions"
  | "manual_pnl"
  | "qualitative_only";

export interface OutcomeSelectionMetadata {
  selectedOutcome: TradeOutcomeSelection;
  source: "user" | "auto" | "system";
  recordedAt: string;
  resultMode?: TradeResultEntryMode;
  calculatedOutcome?: "win" | "loss" | "breakeven" | null;
  authoritativeNetPnlCents?: number | null;
  isEstimatedResult?: boolean;
  isQualitativeOnly?: boolean;
}

export interface OutcomeDiscrepancyDetail {
  selectedOutcome: "win" | "loss" | "breakeven";
  calculatedOutcome: "win" | "loss" | "breakeven";
  verifiedNetPnlCents: number;
  currencyCode: string;
  provenanceLabel: string;
  reason: string;
}

export interface OutcomeConflictResult {
  valid: boolean;
  error: string | null;
  warning: string | null;
  hasDiscrepancy?: boolean;
  calculatedOutcome?: "win" | "loss" | "breakeven" | null;
  discrepancy?: OutcomeDiscrepancyDetail | null;
}

export const TRADE_OUTCOME_OPTIONS: ReadonlyArray<{
  value: Exclude<TradeOutcomeSelection, "partial">;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    value: "pending",
    label: "Pending",
    shortLabel: "Pending",
    description: "Position is planned, open, or partially closed with remaining exposure",
  },
  {
    value: "win",
    label: "Win",
    shortLabel: "Win",
    description: "Completed position closed in net profit",
  },
  {
    value: "loss",
    label: "Loss",
    shortLabel: "Loss",
    description: "Completed position closed in net loss",
  },
  {
    value: "breakeven",
    label: "Breakeven",
    shortLabel: "BE",
    description: "Completed position closed flat (zero net P&L after costs)",
  },
];

export function formatSignedCurrencyFromCents(cents: number, currency = "USD"): string {
  const abs = (Math.abs(cents) / 100).toFixed(2);
  const symbol = currency === "USD" ? "$" : `${currency} `;
  if (cents > 0) return `+${symbol}${abs}`;
  if (cents < 0) return `-${symbol}${abs}`;
  return `${symbol}0.00`;
}

export function normalizeOutcomeSelection(raw: unknown): TradeOutcomeSelection | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "pending" || v === "open") return "pending";
  if (v === "win") return "win";
  if (v === "loss") return "loss";
  if (v === "breakeven" || v === "be") return "breakeven";
  // Partial position exposure always keeps final outcome Pending until fully closed.
  if (v === "partial" || v.startsWith("partial_")) return "pending";
  return null;
}

export function inferOutcomeFromPnlCents(netPnlCents: number): "win" | "loss" | "breakeven" {
  if (netPnlCents > 0) return "win";
  if (netPnlCents < 0) return "loss";
  return "breakeven";
}

export interface PositionExposureSummary {
  initialQuantity: string;
  closedQuantity: string;
  remainingQuantity: string;
  overClosedQuantity: string;
  isOverClosed: boolean;
  isPartiallyClosed: boolean;
  isFullyClosed: boolean;
  isOpenPosition: boolean;
  hasEntryExecutions: boolean;
  hasExitExecutions: boolean;
  weightedEntryPrice: string | null;
  weightedExitPrice: string | null;
  entryLegsCount: number;
  exitLegsCount: number;
}

function safeDec(v: string | number | null | undefined): DecimalJs {
  if (v == null || v === "") return new DecimalJs(0);
  try {
    const d = new DecimalJs(String(v).trim());
    return d.isFinite() ? d : new DecimalJs(0);
  } catch {
    return new DecimalJs(0);
  }
}

function decToCleanStr(d: DecimalJs): string {
  if (d.isZero()) return "0";
  return d.toFixed(8).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/**
 * Canonical execution-ledger quantity & exposure calculation shared across forms,
 * modals, API routes, and Trade Detail views.
 */
export function computePositionExposure(
  executions: Array<{ kind: string; price?: string | number | null; quantity?: string | number | null }> = [],
  plannedSize?: string | number | null,
): PositionExposureSummary {
  const entries = executions.filter((e) => e.kind === "entry");
  const exits = executions.filter((e) => e.kind === "exit");

  let entryQty = new DecimalJs(0);
  let entryNotional = new DecimalJs(0);
  for (const e of entries) {
    const q = safeDec(e.quantity);
    const p = safeDec(e.price);
    if (q.gt(0)) {
      entryQty = entryQty.plus(q);
      if (p.gt(0)) entryNotional = entryNotional.plus(q.times(p));
    }
  }

  let exitQty = new DecimalJs(0);
  let exitNotional = new DecimalJs(0);
  for (const x of exits) {
    const q = safeDec(x.quantity);
    const p = safeDec(x.price);
    if (q.gt(0)) {
      exitQty = exitQty.plus(q);
      if (p.gt(0)) exitNotional = exitNotional.plus(q.times(p));
    }
  }

  const effectiveInitial = entryQty.gt(0) ? entryQty : safeDec(plannedSize);
  const eps = new DecimalJs("0.00000001");
  const rawRemaining = effectiveInitial.minus(exitQty);
  const isOverClosed = rawRemaining.lt(eps.neg());
  const remaining = rawRemaining.gt(eps) ? rawRemaining : new DecimalJs(0);
  const overClosed = isOverClosed ? rawRemaining.abs() : new DecimalJs(0);

  const hasEntryExecutions = entryQty.gt(0);
  const hasExitExecutions = exitQty.gt(0);
  const isPartiallyClosed = hasEntryExecutions && hasExitExecutions && remaining.gt(eps);
  const isFullyClosed = hasEntryExecutions && hasExitExecutions && remaining.lte(eps) && !isOverClosed;
  const isOpenPosition = hasEntryExecutions && !hasExitExecutions;

  return {
    initialQuantity: decToCleanStr(effectiveInitial),
    closedQuantity: decToCleanStr(exitQty),
    remainingQuantity: decToCleanStr(remaining),
    overClosedQuantity: decToCleanStr(overClosed),
    isOverClosed,
    isPartiallyClosed,
    isFullyClosed,
    isOpenPosition,
    hasEntryExecutions,
    hasExitExecutions,
    weightedEntryPrice: entryQty.gt(0) && entryNotional.gt(0) ? decToCleanStr(entryNotional.div(entryQty)) : null,
    weightedExitPrice: exitQty.gt(0) && exitNotional.gt(0) ? decToCleanStr(exitNotional.div(exitQty)) : null,
    entryLegsCount: entries.length,
    exitLegsCount: exits.length,
  };
}

export function checkOutcomeConflict(params: {
  lifecycle: string;
  selectedOutcome: TradeOutcomeSelection | null | undefined;
  hasRealizedPnl?: boolean;
  realizedNetPnlCents?: number | null;
  economicsTrusted?: boolean;
  isEstimated?: boolean;
  isQualitativeOnly?: boolean;
  provenanceLabel?: string;
  currencyCode?: string;
  isPartialExit?: boolean;
}): OutcomeConflictResult {
  const lifecycle = (params.lifecycle || "open").toLowerCase();
  const sel = params.selectedOutcome ? (normalizeOutcomeSelection(params.selectedOutcome) ?? params.selectedOutcome) : null;

  if (!sel) {
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "draft" || lifecycle === "planned") {
    if (sel !== "pending") {
      return {
        valid: false,
        error: "Draft and Planned setups have not executed and must remain Pending until entered and closed.",
        warning: null,
      };
    }
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "cancelled") {
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "open" && !params.isPartialExit) {
    if (sel !== "pending") {
      return {
        valid: false,
        error: "An open position has not completed and must keep a Pending outcome until fully closed.",
        warning: null,
      };
    }
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "partial" || params.isPartialExit) {
    if (sel !== "pending") {
      return {
        valid: false,
        error:
          "Position is Partially Closed with remaining open exposure. Final Trade Outcome must remain Pending until the remaining quantity is closed.",
        warning: null,
      };
    }
    return {
      valid: true,
      error: null,
      warning:
        "Position is Partially Closed: realized cash from partial exits is tracked separately, while final Trade Outcome remains Pending until full close.",
    };
  }

  // Closed lifecycle checks
  if (lifecycle === "closed") {
    if (sel === "pending" || sel === "partial") {
      return {
        valid: false,
        error: "A completed (Closed) trade requires a final outcome: Win, Loss, or Breakeven.",
        warning: null,
      };
    }

    // Level 4: Qualitative Outcome Only (historical trade without trusted execution/monetary P&L)
    if (params.isQualitativeOnly || !params.hasRealizedPnl || params.realizedNetPnlCents == null) {
      return {
        valid: true,
        error: null,
        hasDiscrepancy: false,
        calculatedOutcome: null,
        warning:
          "Qualitative outcome only (User Recorded): realized P&L and Actual R remain unavailable rather than $0.00.",
      };
    }

    const actual = inferOutcomeFromPnlCents(params.realizedNetPnlCents);
    const currency = params.currencyCode || "USD";
    const formattedPnl = formatSignedCurrencyFromCents(params.realizedNetPnlCents, currency);

    // Level 5a: Unverified / unresolved instrument or FX economics
    if (params.economicsTrusted === false) {
      return {
        valid: true,
        error: null,
        hasDiscrepancy: actual !== sel && params.realizedNetPnlCents !== 0,
        calculatedOutcome: actual,
        warning:
          "Unverified or unavailable instrument/FX economics: qualitative outcome is preserved without fabricating finalized dollar P&L or Actual R.",
      };
    }

    // Level 5b: Estimated preview or benchmark FX (non-authoritative)
    if (params.isEstimated) {
      if (actual !== sel) {
        return {
          valid: true,
          error: null,
          hasDiscrepancy: true,
          calculatedOutcome: actual,
          warning: `Estimated P&L (${formattedPnl} / ${formatOutcomeLabel(actual)}) uses non-authoritative benchmark/estimated rates and does not override your selected ${formatOutcomeLabel(sel)} outcome. Values remain labeled Estimated.`,
        };
      }
      return {
        valid: true,
        error: null,
        hasDiscrepancy: false,
        calculatedOutcome: actual,
        warning: "Estimated FX/economics preview: values remain labeled Estimated and do not represent live broker settlement.",
      };
    }

    // Level 1, 2, or 3: Finalized, verified/user-entered monetary P&L
    if (actual !== sel) {
      const provenance = params.provenanceLabel || "Verified Calculated Executions";
      const reason = `Verified realized net P&L (${formattedPnl} ${currency}) is ${formatOutcomeLabel(actual).toLowerCase()}, which contradicts the selected outcome (${formatOutcomeLabel(sel)}).`;
      return {
        valid: false,
        hasDiscrepancy: true,
        calculatedOutcome: actual,
        discrepancy: {
          selectedOutcome: sel as "win" | "loss" | "breakeven",
          calculatedOutcome: actual,
          verifiedNetPnlCents: params.realizedNetPnlCents,
          currencyCode: currency,
          provenanceLabel: provenance,
          reason,
        },
        error: `Financial discrepancy (${provenance}): Selected outcome (${formatOutcomeLabel(sel)}) conflicts with realized net P&L (${formattedPnl} ${currency} / ${formatOutcomeLabel(actual)}). Correct execution prices, direction, costs, or select ${formatOutcomeLabel(actual)}.`,
        warning: null,
      };
    }
  }

  return { valid: true, error: null, warning: null };
}

/**
 * Canonical server-side resolver pairing Trade lifecycle status with authoritative engine results,
 * manual monetary P&L, or Level 4 qualitative outcome.
 */
export function resolveTradeStatusAndOutcome(params: {
  requestedStatus?: string | null;
  requestedOutcome?: string | null;
  hasExitFill: boolean;
  hasManualPnl?: boolean;
  resultMode?: TradeResultEntryMode;
  engineStatus: string;
  engineOutcome: string;
  netPnlCents: number;
  economicsTrusted: boolean;
  isEstimated?: boolean;
  provenanceLabel?: string;
  currencyCode?: string;
  isDraft?: boolean;
}): {
  ok: boolean;
  error?: string;
  warning?: string | null;
  hasDiscrepancy?: boolean;
  calculatedOutcome?: "win" | "loss" | "breakeven" | null;
  discrepancy?: OutcomeDiscrepancyDetail | null;
  persistedStatus: string;
  selectedOutcome: TradeOutcomeSelection;
  effectiveLifecycle: TradeLifecycleState;
  isQualitativeOnly: boolean;
} {
  if (params.isDraft || params.requestedStatus === "draft") {
    return {
      ok: true,
      persistedStatus: "open",
      selectedOutcome: "pending",
      effectiveLifecycle: "draft",
      isQualitativeOnly: false,
    };
  }

  if (params.requestedStatus === "cancelled") {
    return {
      ok: true,
      persistedStatus: "cancelled",
      selectedOutcome: "pending",
      effectiveLifecycle: "cancelled",
      isQualitativeOnly: false,
    };
  }

  const normalizedOutcome = normalizeOutcomeSelection(params.requestedOutcome);
  const reqStatus = (params.requestedStatus || "open").toLowerCase();

  // Derive lifecycle strictly from execution state when fills exist, or explicit requested workflow.
  const effectiveLifecycle: TradeLifecycleState = params.hasExitFill
    ? params.engineStatus === "partial"
      ? "partial"
      : "closed"
    : reqStatus === "partial" || reqStatus.startsWith("partial_")
      ? "partial"
      : reqStatus === "win" || reqStatus === "loss" || reqStatus === "breakeven" || reqStatus === "closed"
        ? "closed"
        : reqStatus === "planned"
          ? "planned"
          : "open";

  const hasMonetarySettlement =
    effectiveLifecycle === "closed" && (params.hasExitFill || Boolean(params.hasManualPnl));
  const isQualitativeOnly =
    effectiveLifecycle === "closed" &&
    !hasMonetarySettlement &&
    (params.resultMode === "qualitative_only" || !params.hasExitFill);

  // Default outcome when client omitted an explicit outcome field (backward compatibility)
  let resolvedOutcome: TradeOutcomeSelection;
  if (effectiveLifecycle === "partial") {
    // Allow legacy callers sending outcome: "win"|"loss"|"partial"|"pending" on partial exits
    // ONLY when requested explicitly as win/loss/be we reject; for omitted or "partial"/"pending" -> "pending".
    resolvedOutcome =
      normalizedOutcome && normalizedOutcome !== "pending" ? normalizedOutcome : "pending";
  } else if (normalizedOutcome) {
    resolvedOutcome = normalizedOutcome;
  } else if (reqStatus === "win" || reqStatus === "loss" || reqStatus === "breakeven") {
    resolvedOutcome = reqStatus;
  } else if (effectiveLifecycle === "closed") {
    resolvedOutcome =
      hasMonetarySettlement && params.economicsTrusted
        ? inferOutcomeFromPnlCents(params.netPnlCents)
        : "breakeven";
  } else {
    resolvedOutcome = "pending";
  }

  const check = checkOutcomeConflict({
    lifecycle: effectiveLifecycle,
    selectedOutcome: resolvedOutcome,
    hasRealizedPnl: hasMonetarySettlement,
    realizedNetPnlCents: hasMonetarySettlement ? params.netPnlCents : null,
    economicsTrusted: params.economicsTrusted,
    isEstimated: params.isEstimated,
    isQualitativeOnly,
    provenanceLabel: params.provenanceLabel,
    currencyCode: params.currencyCode,
    isPartialExit: effectiveLifecycle === "partial",
  });

  if (!check.valid) {
    return {
      ok: false,
      error: check.error ?? "Invalid trade outcome for current lifecycle.",
      hasDiscrepancy: check.hasDiscrepancy,
      calculatedOutcome: check.calculatedOutcome,
      discrepancy: check.discrepancy,
      persistedStatus: "open",
      selectedOutcome: resolvedOutcome,
      effectiveLifecycle,
      isQualitativeOnly,
    };
  }

  if (params.hasExitFill) {
    const persistedStatus = derivePersistedTradeStatus({
      requestedStatus: params.requestedStatus,
      engineStatus: params.engineStatus,
      engineOutcome: params.engineOutcome,
      economicsTrusted: params.economicsTrusted,
    });
    return {
      ok: true,
      warning: check.warning,
      hasDiscrepancy: check.hasDiscrepancy,
      calculatedOutcome: check.calculatedOutcome,
      persistedStatus,
      selectedOutcome: effectiveLifecycle === "partial" ? "pending" : resolvedOutcome,
      effectiveLifecycle,
      isQualitativeOnly: false,
    };
  }

  if (effectiveLifecycle === "planned") {
    return {
      ok: true,
      persistedStatus: "planned",
      selectedOutcome: "pending",
      effectiveLifecycle,
      isQualitativeOnly: false,
    };
  }

  if (effectiveLifecycle === "partial") {
    return {
      ok: true,
      warning: check.warning,
      persistedStatus: "partial",
      selectedOutcome: "pending",
      effectiveLifecycle,
      isQualitativeOnly: false,
    };
  }

  if (effectiveLifecycle === "closed") {
    // Level 3 User-Entered P&L derives status win/loss/breakeven when FX/monetary data is trusted;
    // Level 4 Qualitative-Only keeps status="closed" so it is never mistaken for verified $0 breakeven.
    const persistedStatus =
      params.hasManualPnl && params.economicsTrusted
        ? inferOutcomeFromPnlCents(params.netPnlCents)
        : "closed";
    return {
      ok: true,
      warning: check.warning,
      hasDiscrepancy: check.hasDiscrepancy,
      calculatedOutcome: check.calculatedOutcome,
      persistedStatus,
      selectedOutcome: resolvedOutcome,
      effectiveLifecycle,
      isQualitativeOnly,
    };
  }

  return {
    ok: true,
    persistedStatus: "open",
    selectedOutcome: "pending",
    effectiveLifecycle,
    isQualitativeOnly: false,
  };
}

export function formatLifecycleLabel(lifecycle: TradeLifecycleState): string {
  switch (lifecycle) {
    case "planned":
      return "Planned";
    case "open":
      return "Open";
    case "partial":
      return "Partially Closed";
    case "closed":
      return "Closed";
    case "cancelled":
      return "Cancelled";
    case "draft":
    default:
      return "Draft";
  }
}

export function formatOutcomeLabel(outcome: string | null | undefined): string {
  switch (outcome) {
    case "win":
      return "Win";
    case "loss":
      return "Loss";
    case "breakeven":
      return "Breakeven";
    case "cancelled":
      return "Cancelled";
    case "partial":
    case "partial_win":
    case "partial_loss":
    case "partial_breakeven":
    case "pending":
    case "open":
    default:
      return "Pending";
  }
}

export function parseStoredOutcomeMetadata(setupJson?: string | null): OutcomeSelectionMetadata | null {
  if (!setupJson) return null;
  try {
    const parsed = JSON.parse(setupJson);
    const raw = parsed?._outcomeSelection;
    if (!raw || typeof raw !== "object") return null;
    const selectedOutcome = normalizeOutcomeSelection(raw.selectedOutcome);
    if (!selectedOutcome) return null;
    return {
      selectedOutcome,
      source: raw.source === "auto" || raw.source === "system" ? raw.source : "user",
      recordedAt: typeof raw.recordedAt === "string" ? raw.recordedAt : "",
      resultMode:
        raw.resultMode === "executions" ||
        raw.resultMode === "manual_pnl" ||
        raw.resultMode === "qualitative_only"
          ? raw.resultMode
          : undefined,
      calculatedOutcome: normalizeOutcomeSelection(raw.calculatedOutcome) as "win" | "loss" | "breakeven" | null,
      authoritativeNetPnlCents: typeof raw.authoritativeNetPnlCents === "number" ? raw.authoritativeNetPnlCents : null,
      isEstimatedResult: Boolean(raw.isEstimatedResult),
      isQualitativeOnly: Boolean(raw.isQualitativeOnly),
    };
  } catch {
    return null;
  }
}

export function parseStoredOutcomeSelection(setupJson?: string | null): TradeOutcomeSelection | null {
  return parseStoredOutcomeMetadata(setupJson)?.selectedOutcome ?? null;
}

/**
 * Canonical display badges for Lifecycle and Outcome across Trades Log,
 * Trade Detail, Dashboard, and Exports without merging or confusing them.
 */
export function getTradeDisplayLifecycleAndOutcome(t: {
  status?: string | null;
  netPnlCents?: number | null;
  isDraft?: boolean | null;
  setupJson?: string | null;
  _isProvisional?: boolean | null;
  executions?: Array<{ kind: string; price?: string | number | null; quantity?: string | number | null }>;
}): {
  lifecycleKey: TradeLifecycleState;
  lifecycleLabel: string;
  outcomeKey: Exclude<TradeOutcomeSelection, "partial"> | "cancelled";
  outcomeLabel: string;
  isQualitativeOnly: boolean;
  isUserRecorded: boolean;
} {
  if (t._isProvisional) {
    const provStatus = (t.status || "open").toLowerCase();
    const lcKey: TradeLifecycleState =
      t.isDraft || provStatus === "draft"
        ? "draft"
        : provStatus === "planned"
          ? "planned"
          : provStatus === "partial"
            ? "partial"
            : provStatus === "closed"
              ? "closed"
              : "open";
    return {
      lifecycleKey: lcKey,
      lifecycleLabel:
        lcKey === "draft"
          ? "Draft"
          : lcKey === "planned"
            ? "Planned"
            : lcKey === "partial"
              ? "Partially Closed"
              : lcKey === "closed"
                ? "Saving"
                : "Open",
      outcomeKey: "pending",
      outcomeLabel: "Saving…",
      isQualitativeOnly: false,
      isUserRecorded: false,
    };
  }
  if (t.isDraft || t.status === "draft") {
    return {
      lifecycleKey: "draft",
      lifecycleLabel: "Draft",
      outcomeKey: "pending",
      outcomeLabel: "Pending",
      isQualitativeOnly: false,
      isUserRecorded: false,
    };
  }
  if (t.status === "cancelled") {
    return {
      lifecycleKey: "cancelled",
      lifecycleLabel: "Cancelled",
      outcomeKey: "cancelled",
      outcomeLabel: "Cancelled",
      isQualitativeOnly: false,
      isUserRecorded: false,
    };
  }
  if (t.status === "planned") {
    return {
      lifecycleKey: "planned",
      lifecycleLabel: "Planned",
      outcomeKey: "pending",
      outcomeLabel: "Pending",
      isQualitativeOnly: false,
      isUserRecorded: false,
    };
  }

  const norm = normalizeTradeOutcome(t);
  const storedMeta = parseStoredOutcomeMetadata(t.setupJson);
  const storedOutcome = storedMeta?.selectedOutcome ?? null;
  const prov = parseTradeProvenance(t);

  const exposure = Array.isArray(t.executions) && t.executions.length > 0
    ? computePositionExposure(t.executions)
    : null;

  if (norm.status === "partial" || exposure?.isPartiallyClosed) {
    return {
      lifecycleKey: "partial",
      lifecycleLabel: "Partially Closed",
      outcomeKey: "pending",
      outcomeLabel: "Pending",
      isQualitativeOnly: false,
      isUserRecorded: false,
    };
  }
  if (norm.status === "open" || exposure?.isOpenPosition) {
    return {
      lifecycleKey: "open",
      lifecycleLabel: "Open",
      outcomeKey: "pending",
      outcomeLabel: "Pending",
      isQualitativeOnly: false,
      isUserRecorded: false,
    };
  }

  const isQualitativeOnly =
    Boolean(storedMeta?.isQualitativeOnly) ||
    storedMeta?.resultMode === "qualitative_only" ||
    prov.economics?.economicsStatus === "qualitative_only";

  const preserveStoredOutcome =
    storedOutcome &&
    storedOutcome !== "pending" &&
    storedOutcome !== "partial" &&
    (isQualitativeOnly ||
      Boolean(storedMeta?.isEstimatedResult) ||
      (t.status === "closed" && (t.netPnlCents ?? 0) === 0));

  const resolvedOutcome = (
    preserveStoredOutcome ? storedOutcome : norm.outcome
  ) as "win" | "loss" | "breakeven";

  return {
    lifecycleKey: "closed",
    lifecycleLabel: "Closed",
    outcomeKey: resolvedOutcome,
    outcomeLabel: formatOutcomeLabel(resolvedOutcome),
    isQualitativeOnly,
    isUserRecorded: isQualitativeOnly || prov.economics?.economicsStatus === "user_entered",
  };
}

export interface TradeFinancialDisplaySummary {
  pnlAvailable: boolean;
  actualRAvailable: boolean;
  isPartialRealized: boolean;
  isEstimated: boolean;
  isUnverified: boolean;
  isQualitativeOnly: boolean;
  unavailableReason: string | null;
  actualRUnavailableReason: string | null;
  provenanceLevel: FinancialProvenanceLevel | "pending";
  provenanceLabel: string;
  initialRiskSnapshot: InitialRiskSnapshot | null;
  initialRiskSource: InitialRiskSource | null;
  isUserEnteredInitialRisk: boolean;
  actualInitialRiskCents: number | null;
  plannedRiskCents: number | null;
  actualRBasis: "actual_initial_risk" | "legacy_planned_qualified" | "unavailable";
}

/**
 * Canonical financial display helper ensuring Planned setups, Open trades,
 * Level 4 Qualitative-Only trades, and unverified records never display $0.00
 * as a misleading breakeven result.
 */
export function getTradeFinancialDisplay(t: {
  status?: string | null;
  netPnlCents?: number | null;
  actualR?: string | null;
  plannedRiskAmountCents?: number | null;
  isDraft?: boolean | null;
  setupJson?: string | null;
  _isProvisional?: boolean | null;
  executions?: Array<{ kind: string; price?: string | number | null; quantity?: string | number | null }>;
}): TradeFinancialDisplaySummary {
  const display = getTradeDisplayLifecycleAndOutcome(t);
  const prov = parseTradeProvenance(t);
  const initialRiskSnapshot = parseInitialRiskSnapshot(t.setupJson);
  const actualInitialRiskCents = initialRiskSnapshot?.initialRiskAccountCents ?? null;
  const plannedRiskCents =
    typeof t.plannedRiskAmountCents === "number" && t.plannedRiskAmountCents > 0
      ? t.plannedRiskAmountCents
      : null;
  const unverified = hasUnverifiedEconomics(t);

  if (t._isProvisional) {
    return {
      pnlAvailable: false,
      actualRAvailable: false,
      isPartialRealized: false,
      isEstimated: false,
      isUnverified: false,
      isQualitativeOnly: false,
      unavailableReason: "Saving trade to server…",
      actualRUnavailableReason: "Awaiting server confirmation",
      provenanceLevel: "pending",
      provenanceLabel: "Saving…",
      initialRiskSnapshot,
      initialRiskSource: initialRiskSnapshot?.source ?? null,
      isUserEnteredInitialRisk: initialRiskSnapshot?.source === "user_entered",
      actualInitialRiskCents,
      plannedRiskCents,
      actualRBasis: "unavailable",
    };
  }

  if (display.lifecycleKey === "draft" || display.lifecycleKey === "planned" || display.lifecycleKey === "cancelled") {
    return {
      pnlAvailable: false,
      actualRAvailable: false,
      isPartialRealized: false,
      isEstimated: false,
      isUnverified: false,
      isQualitativeOnly: false,
      unavailableReason:
        display.lifecycleKey === "planned" ? "Not executed yet (Planned Setup)" : "Not executed",
      actualRUnavailableReason:
        display.lifecycleKey === "planned"
          ? "Planned setup — not executed yet"
          : "Trade not executed",
      provenanceLevel: "pending",
      provenanceLabel: display.lifecycleLabel,
      initialRiskSnapshot: null,
      initialRiskSource: null,
      isUserEnteredInitialRisk: false,
      actualInitialRiskCents: null,
      plannedRiskCents,
      actualRBasis: "unavailable",
    };
  }

  if (display.lifecycleKey === "open") {
    return {
      pnlAvailable: false,
      actualRAvailable: false,
      isPartialRealized: false,
      isEstimated: false,
      isUnverified: false,
      isQualitativeOnly: false,
      unavailableReason: "Open position — unrealized P&L separate",
      actualRUnavailableReason: "Position still open",
      provenanceLevel: "pending",
      provenanceLabel: "Open Position",
      initialRiskSnapshot,
      initialRiskSource: initialRiskSnapshot?.source ?? null,
      isUserEnteredInitialRisk: initialRiskSnapshot?.source === "user_entered",
      actualInitialRiskCents,
      plannedRiskCents,
      actualRBasis: "unavailable",
    };
  }

  if (display.isQualitativeOnly) {
    return {
      pnlAvailable: false,
      actualRAvailable: false,
      isPartialRealized: false,
      isEstimated: false,
      isUnverified: true,
      isQualitativeOnly: true,
      unavailableReason: "Insufficient execution data (Qualitative Only)",
      actualRUnavailableReason: "Qualitative-only trade — financial result unverified",
      provenanceLevel: "qualitative_only",
      provenanceLabel: "Qualitative Only (User Recorded)",
      initialRiskSnapshot: null,
      initialRiskSource: null,
      isUserEnteredInitialRisk: false,
      actualInitialRiskCents: null,
      plannedRiskCents,
      actualRBasis: "unavailable",
    };
  }

  if (unverified) {
    return {
      pnlAvailable: false,
      actualRAvailable: false,
      isPartialRealized: display.lifecycleKey === "partial",
      isEstimated: true,
      isUnverified: true,
      isQualitativeOnly: false,
      unavailableReason: "Unverified instrument or FX economics",
      actualRUnavailableReason: "Financial result unverified",
      provenanceLevel: "estimated",
      provenanceLabel: "Unverified / Estimated",
      initialRiskSnapshot,
      initialRiskSource: initialRiskSnapshot?.source ?? null,
      isUserEnteredInitialRisk: initialRiskSnapshot?.source === "user_entered",
      actualInitialRiskCents,
      plannedRiskCents,
      actualRBasis: "unavailable",
    };
  }

  const isBenchmarkEstimated =
    prov.economics?.fxRateSource === "benchmark" && !prov.economics?.isLiveBrokerFeed;

  const provenanceLevel: FinancialProvenanceLevel =
    prov.economics?.financialProvenanceLevel ??
    (prov.economics?.economicsStatus === "broker_imported"
      ? "broker_verified"
      : prov.economics?.economicsStatus === "user_entered"
        ? "user_entered"
        : isBenchmarkEstimated
          ? "estimated"
          : "calculated_verified");

  const provenanceLabel =
    provenanceLevel === "broker_verified"
      ? "Broker Verified"
      : provenanceLevel === "user_entered"
        ? "User Entered"
        : provenanceLevel === "estimated"
          ? `Estimated FX (${prov.economics?.fxRateEffectiveDate ?? "Benchmark"})`
          : "Verified Execution Calc";

  const hasPersistedR = display.lifecycleKey === "closed" && t.actualR != null && t.actualR !== "";
  const actualRBasis: "actual_initial_risk" | "legacy_planned_qualified" | "unavailable" =
    hasPersistedR
      ? actualInitialRiskCents != null
        ? "actual_initial_risk"
        : "legacy_planned_qualified"
      : "unavailable";
  const actualRUnavailableReason = hasPersistedR
    ? null
    : display.lifecycleKey === "partial"
      ? "Position partially closed — final Actual R calculated on full close"
      : actualInitialRiskCents == null
        ? "Initial protective stop not recorded"
        : "Initial-risk snapshot unavailable";

  return {
    pnlAvailable: true,
    actualRAvailable: hasPersistedR,
    isPartialRealized: display.lifecycleKey === "partial",
    isEstimated: provenanceLevel === "estimated" || isBenchmarkEstimated,
    isUnverified: false,
    isQualitativeOnly: false,
    unavailableReason: null,
    actualRUnavailableReason,
    provenanceLevel,
    provenanceLabel,
    initialRiskSnapshot,
    initialRiskSource: initialRiskSnapshot?.source ?? null,
    isUserEnteredInitialRisk: initialRiskSnapshot?.source === "user_entered",
    actualInitialRiskCents,
    plannedRiskCents,
    actualRBasis,
  };
}
