import { derivePersistedTradeStatus } from "./instrument-bridge";
import { normalizeTradeOutcome } from "./financial-engine";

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

export interface OutcomeSelectionMetadata {
  selectedOutcome: TradeOutcomeSelection;
  source: "user" | "auto" | "system";
  recordedAt: string;
}

export const TRADE_OUTCOME_OPTIONS: ReadonlyArray<{
  value: TradeOutcomeSelection;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  { value: "pending", label: "Pending", shortLabel: "Pending", description: "Trade is still open or planned" },
  { value: "win", label: "Win", shortLabel: "Win", description: "Completed trade closed in net profit" },
  { value: "loss", label: "Loss", shortLabel: "Loss", description: "Completed trade closed in net loss" },
  { value: "breakeven", label: "Breakeven", shortLabel: "BE", description: "Completed trade closed flat (0 net P&L)" },
  { value: "partial", label: "Partial", shortLabel: "Partial", description: "Partial exit realized; remaining position open" },
];

export function normalizeOutcomeSelection(raw: unknown): TradeOutcomeSelection | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "pending" || v === "open") return "pending";
  if (v === "win") return "win";
  if (v === "loss") return "loss";
  if (v === "breakeven" || v === "be") return "breakeven";
  if (v === "partial" || v.startsWith("partial_")) return "partial";
  return null;
}

export function inferOutcomeFromPnlCents(netPnlCents: number): "win" | "loss" | "breakeven" {
  if (netPnlCents > 0) return "win";
  if (netPnlCents < 0) return "loss";
  return "breakeven";
}

export function checkOutcomeConflict(params: {
  lifecycle: string;
  selectedOutcome: TradeOutcomeSelection | null | undefined;
  hasRealizedPnl?: boolean;
  realizedNetPnlCents?: number | null;
  economicsTrusted?: boolean;
  isPartialExit?: boolean;
}): { valid: boolean; error: string | null; warning: string | null } {
  const lifecycle = (params.lifecycle || "open").toLowerCase();
  const sel = params.selectedOutcome;

  if (!sel) {
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "draft" || lifecycle === "planned") {
    if (sel !== "pending") {
      return {
        valid: false,
        error: "Draft and Planned trades must remain Pending until executed.",
        warning: null,
      };
    }
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "cancelled") {
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "open" && !params.isPartialExit) {
    if (sel === "partial") {
      return {
        valid: false,
        error: "Partial outcome requires recording a partial exit (remaining position open).",
        warning: null,
      };
    }
    if (sel !== "pending") {
      return {
        valid: false,
        error: "An open trade must keep a Pending outcome until partially exited or closed.",
        warning: null,
      };
    }
    return { valid: true, error: null, warning: null };
  }

  if (lifecycle === "partial" || params.isPartialExit) {
    if (sel !== "partial") {
      return {
        valid: false,
        error: "A partially exited trade still has remaining open quantity and must use Partial outcome.",
        warning: null,
      };
    }
    return { valid: true, error: null, warning: null };
  }

  // Closed lifecycle checks
  if (lifecycle === "closed") {
    if (sel === "pending") {
      return {
        valid: false,
        error: "A closed trade requires a confirmed outcome (Win, Loss, or Breakeven).",
        warning: null,
      };
    }
    if (sel === "partial") {
      return {
        valid: false,
        error: "A fully closed trade has no remaining open position. Use Partial only when exiting part of the position.",
        warning: null,
      };
    }
    if (params.hasRealizedPnl && params.economicsTrusted !== false && params.realizedNetPnlCents != null) {
      const actual = inferOutcomeFromPnlCents(params.realizedNetPnlCents);
      if (actual !== sel) {
        return {
          valid: false,
          error: `Selected outcome (${formatOutcomeLabel(sel)}) conflicts with realized net P&L (${formatOutcomeLabel(actual)}). Metrics always follow authoritative realized P&L.`,
          warning: null,
        };
      }
    } else if (params.economicsTrusted === false) {
      return {
        valid: true,
        error: null,
        warning: "Unverified instrument economics: qualitative outcome is saved without fabricating finalized dollar P&L.",
      };
    }
  }

  return { valid: true, error: null, warning: null };
}

/**
 * Server-side resolver pairing Trade lifecycle status with authoritative engine results
 * and validated explicit outcome selection. Never allows manual selection to fabricate P&L.
 */
export function resolveTradeStatusAndOutcome(params: {
  requestedStatus?: string | null;
  requestedOutcome?: string | null;
  hasExitFill: boolean;
  engineStatus: string;
  engineOutcome: string;
  netPnlCents: number;
  economicsTrusted: boolean;
  isDraft?: boolean;
}): {
  ok: boolean;
  error?: string;
  persistedStatus: string;
  selectedOutcome: TradeOutcomeSelection;
} {
  if (params.isDraft || params.requestedStatus === "draft") {
    return { ok: true, persistedStatus: "open", selectedOutcome: "pending" };
  }

  if (params.requestedStatus === "cancelled") {
    return { ok: true, persistedStatus: "cancelled", selectedOutcome: "pending" };
  }

  const normalizedOutcome = normalizeOutcomeSelection(params.requestedOutcome);
  const reqStatus = (params.requestedStatus || "open").toLowerCase();

  // Derive actual lifecycle from fills when exit execution exists, otherwise requested status.
  const effectiveLifecycle: TradeLifecycleState = params.hasExitFill
    ? (params.engineStatus === "partial" ? "partial" : "closed")
    : (reqStatus === "partial" || reqStatus.startsWith("partial_")
        ? "partial"
        : reqStatus === "win" || reqStatus === "loss" || reqStatus === "breakeven" || reqStatus === "closed"
          ? "closed"
          : reqStatus === "planned"
            ? "planned"
            : "open");

  // Default outcome when client omitted an explicit outcome field (backward compatibility)
  let resolvedOutcome: TradeOutcomeSelection;
  if (normalizedOutcome) {
    resolvedOutcome = normalizedOutcome;
  } else if (reqStatus === "win" || reqStatus === "loss" || reqStatus === "breakeven") {
    resolvedOutcome = reqStatus;
  } else if (effectiveLifecycle === "partial") {
    resolvedOutcome = "partial";
  } else if (effectiveLifecycle === "closed") {
    resolvedOutcome = params.economicsTrusted
      ? inferOutcomeFromPnlCents(params.netPnlCents)
      : "breakeven";
  } else {
    resolvedOutcome = "pending";
  }

  const check = checkOutcomeConflict({
    lifecycle: effectiveLifecycle,
    selectedOutcome: resolvedOutcome,
    hasRealizedPnl: params.hasExitFill,
    realizedNetPnlCents: params.netPnlCents,
    economicsTrusted: params.economicsTrusted,
    isPartialExit: effectiveLifecycle === "partial",
  });

  if (!check.valid) {
    return {
      ok: false,
      error: check.error ?? "Invalid trade outcome for current lifecycle.",
      persistedStatus: "open",
      selectedOutcome: resolvedOutcome,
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
      persistedStatus,
      selectedOutcome: resolvedOutcome,
    };
  }

  // No exit fill (planned, open, or historical record without exit execution rows)
  if (effectiveLifecycle === "planned") {
    return { ok: true, persistedStatus: "planned", selectedOutcome: "pending" };
  }
  if (effectiveLifecycle === "partial") {
    return { ok: true, persistedStatus: "partial", selectedOutcome: "partial" };
  }
  if (effectiveLifecycle === "closed") {
    // Only mark persistedStatus as win/loss/breakeven if economics are trusted; otherwise keep "closed"
    const persistedStatus =
      params.economicsTrusted && (resolvedOutcome === "win" || resolvedOutcome === "loss" || resolvedOutcome === "breakeven")
        ? resolvedOutcome
        : "closed";
    return { ok: true, persistedStatus, selectedOutcome: resolvedOutcome };
  }

  return { ok: true, persistedStatus: "open", selectedOutcome: "pending" };
}

export function formatOutcomeLabel(outcome: string | null | undefined): string {
  switch (outcome) {
    case "win":
      return "Win";
    case "loss":
      return "Loss";
    case "breakeven":
      return "Breakeven";
    case "partial":
    case "partial_win":
    case "partial_loss":
    case "partial_breakeven":
      return "Partial";
    case "cancelled":
      return "Cancelled";
    case "pending":
    case "open":
    default:
      return "Pending";
  }
}

export function parseStoredOutcomeSelection(setupJson?: string | null): TradeOutcomeSelection | null {
  if (!setupJson) return null;
  try {
    const parsed = JSON.parse(setupJson);
    return normalizeOutcomeSelection(parsed?._outcomeSelection?.selectedOutcome);
  } catch {
    return null;
  }
}

/**
 * Resolve clean display badges for Lifecycle and Outcome across Trades Log,
 * Trade Detail, and Exports without merging or confusing the two concepts.
 */
export function getTradeDisplayLifecycleAndOutcome(t: {
  status?: string | null;
  netPnlCents?: number | null;
  isDraft?: boolean | null;
  setupJson?: string | null;
}): {
  lifecycleKey: TradeLifecycleState;
  lifecycleLabel: string;
  outcomeKey: TradeOutcomeSelection | "cancelled";
  outcomeLabel: string;
} {
  if (t.isDraft || t.status === "draft") {
    return { lifecycleKey: "draft", lifecycleLabel: "Draft", outcomeKey: "pending", outcomeLabel: "Pending" };
  }
  if (t.status === "cancelled") {
    return { lifecycleKey: "cancelled", lifecycleLabel: "Cancelled", outcomeKey: "cancelled", outcomeLabel: "Cancelled" };
  }
  if (t.status === "planned") {
    return { lifecycleKey: "planned", lifecycleLabel: "Planned", outcomeKey: "pending", outcomeLabel: "Pending" };
  }

  const norm = normalizeTradeOutcome(t);
  const storedOutcome = parseStoredOutcomeSelection(t.setupJson);

  if (norm.status === "partial") {
    return {
      lifecycleKey: "partial",
      lifecycleLabel: "Partial",
      outcomeKey: "partial",
      outcomeLabel: "Partial",
    };
  }
  if (norm.status === "open") {
    return {
      lifecycleKey: "open",
      lifecycleLabel: "Open",
      outcomeKey: "pending",
      outcomeLabel: "Pending",
    };
  }

  // Closed trade: prefer authoritative outcome unless closed without finalized P&L and an explicit outcome was recorded
  const resolvedOutcome: TradeOutcomeSelection =
    t.status === "closed" && (t.netPnlCents ?? 0) === 0 && storedOutcome && storedOutcome !== "pending"
      ? storedOutcome
      : (norm.outcome as TradeOutcomeSelection);

  return {
    lifecycleKey: "closed",
    lifecycleLabel: "Closed",
    outcomeKey: resolvedOutcome,
    outcomeLabel: formatOutcomeLabel(resolvedOutcome),
  };
}
