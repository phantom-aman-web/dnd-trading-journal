"use client";

import { AlertTriangle, CheckCircle2, Clock, Minus, TrendingDown, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  TRADE_OUTCOME_OPTIONS,
  checkOutcomeConflict,
  formatOutcomeLabel,
  formatSignedCurrencyFromCents,
  type TradeOutcomeSelection,
  type TradeResultEntryMode,
} from "@/lib/trade-outcome";

interface TradeOutcomeSelectorProps {
  value: TradeOutcomeSelection;
  onChange: (value: TradeOutcomeSelection) => void;
  lifecycle: string;
  hasRealizedPnl?: boolean;
  realizedNetPnlCents?: number | null;
  economicsTrusted?: boolean;
  isEstimated?: boolean;
  isQualitativeOnly?: boolean;
  resultMode?: TradeResultEntryMode;
  provenanceLabel?: string;
  currencyCode?: string;
  isPartialExit?: boolean;
  onApplyCalculatedOutcome?: (calculated: "win" | "loss" | "breakeven") => void;
  onSwitchToQualitative?: () => void;
  compact?: boolean;
  className?: string;
}

const OUTCOME_ICONS: Record<
  Exclude<TradeOutcomeSelection, "partial">,
  React.ComponentType<{ className?: string }>
> = {
  pending: Clock,
  win: TrendingUp,
  loss: TrendingDown,
  breakeven: Minus,
};

function getOutcomeButtonClasses(
  option: Exclude<TradeOutcomeSelection, "partial">,
  selected: boolean,
): string {
  if (!selected) {
    return "bg-muted/40 text-muted-foreground border-border hover:bg-muted";
  }
  switch (option) {
    case "win":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/40 shadow-xs";
    case "loss":
      return "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/40 shadow-xs";
    case "breakeven":
      return "bg-slate-500/15 text-foreground border-slate-500/40 shadow-xs";
    case "pending":
    default:
      return "bg-primary/15 text-primary border-primary/40 shadow-xs";
  }
}

export function TradeOutcomeSelector({
  value,
  onChange,
  lifecycle,
  hasRealizedPnl,
  realizedNetPnlCents,
  economicsTrusted,
  isEstimated,
  isQualitativeOnly,
  resultMode,
  provenanceLabel,
  currencyCode,
  isPartialExit,
  onApplyCalculatedOutcome,
  onSwitchToQualitative,
  compact = false,
  className,
}: TradeOutcomeSelectorProps) {
  const effectiveValue = value === "partial" ? "pending" : value;
  const effectiveQualitative =
    Boolean(isQualitativeOnly) || resultMode === "qualitative_only";

  const conflict = checkOutcomeConflict({
    lifecycle,
    selectedOutcome: effectiveValue,
    hasRealizedPnl,
    realizedNetPnlCents,
    economicsTrusted,
    isEstimated,
    isQualitativeOnly: effectiveQualitative,
    provenanceLabel,
    currencyCode,
    isPartialExit,
  });

  const lc = (lifecycle || "open").toLowerCase();
  const isCompletedLifecycle = lc === "closed";

  return (
    <div className={cn("space-y-2", className)}>
      <div
        className={cn(
          "grid gap-1.5",
          compact ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2 sm:grid-cols-4",
        )}
        role="radiogroup"
        aria-label="Trade Outcome"
      >
        {TRADE_OUTCOME_OPTIONS.map((opt) => {
          const Icon = OUTCOME_ICONS[opt.value];
          const selected = effectiveValue === opt.value;
          const disabledOption =
            (isCompletedLifecycle && opt.value === "pending") ||
            (!isCompletedLifecycle && opt.value !== "pending");
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabledOption}
              onClick={() => onChange(opt.value)}
              title={opt.description}
              className={cn(
                "h-9 px-2 rounded-md text-xs font-semibold flex items-center justify-center gap-1 border transition-all",
                disabledOption
                  ? "opacity-45 cursor-not-allowed bg-muted/20 text-muted-foreground border-border"
                  : "cursor-pointer",
                !disabledOption && getOutcomeButtonClasses(opt.value, selected),
                disabledOption && selected && getOutcomeButtonClasses(opt.value, true),
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{compact ? opt.shortLabel : opt.label}</span>
            </button>
          );
        })}
      </div>

      {conflict.error && (
        <div
          className="rounded-md border border-rose-500/35 bg-rose-500/10 p-2.5 space-y-2"
          role="alert"
        >
          <div className="flex items-start gap-2 text-[11px] text-rose-600 dark:text-rose-400 leading-snug">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">Financial Discrepancy Detected</p>
              {conflict.discrepancy ? (
                <>
                  <p>{conflict.discrepancy.reason}</p>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px] text-foreground/80 pt-0.5">
                    <span>
                      Selected Outcome:{" "}
                      <strong>{formatOutcomeLabel(conflict.discrepancy.selectedOutcome)}</strong>
                    </span>
                    <span>
                      Verified Net P&amp;L:{" "}
                      <strong className="font-mono">
                        {formatSignedCurrencyFromCents(
                          conflict.discrepancy.verifiedNetPnlCents,
                          conflict.discrepancy.currencyCode,
                        )}{" "}
                        ({conflict.discrepancy.currencyCode})
                      </strong>
                    </span>
                    <span className="col-span-2">
                      Source / Provenance: <strong>{conflict.discrepancy.provenanceLabel}</strong>
                    </span>
                  </div>
                </>
              ) : (
                <p>{conflict.error}</p>
              )}
            </div>
          </div>

          {conflict.discrepancy && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {onApplyCalculatedOutcome && (
                <button
                  type="button"
                  onClick={() => onApplyCalculatedOutcome(conflict.discrepancy!.calculatedOutcome)}
                  className="text-[11px] px-2 py-1 rounded border border-border bg-background hover:bg-muted font-medium text-foreground cursor-pointer"
                >
                  Use {formatOutcomeLabel(conflict.discrepancy.calculatedOutcome)}
                </button>
              )}
              {onSwitchToQualitative && (
                <button
                  type="button"
                  onClick={onSwitchToQualitative}
                  className="text-[11px] px-2 py-1 rounded border border-border bg-background hover:bg-muted font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Record Qualitative Only (clear execution/P&amp;L)
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {!conflict.error && conflict.warning && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2">
          <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-start gap-1.5 leading-snug">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>{conflict.warning}</span>
          </p>
        </div>
      )}

      {!conflict.error &&
        !conflict.warning &&
        hasRealizedPnl &&
        !effectiveQualitative &&
        economicsTrusted !== false &&
        !isEstimated && (
          <p className="text-[11px] text-muted-foreground flex items-center gap-1 leading-snug">
            <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
            <span>Outcome aligns with verified realized net P&amp;L.</span>
          </p>
        )}
    </div>
  );
}
