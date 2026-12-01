"use client";

import { AlertTriangle, CheckCircle2, Clock, Minus, Split, TrendingDown, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  TRADE_OUTCOME_OPTIONS,
  checkOutcomeConflict,
  type TradeOutcomeSelection,
} from "@/lib/trade-outcome";

interface TradeOutcomeSelectorProps {
  value: TradeOutcomeSelection;
  onChange: (value: TradeOutcomeSelection) => void;
  lifecycle: string;
  hasRealizedPnl?: boolean;
  realizedNetPnlCents?: number | null;
  economicsTrusted?: boolean;
  isPartialExit?: boolean;
  compact?: boolean;
  className?: string;
}

const OUTCOME_ICONS: Record<TradeOutcomeSelection, React.ComponentType<{ className?: string }>> = {
  pending: Clock,
  win: TrendingUp,
  loss: TrendingDown,
  breakeven: Minus,
  partial: Split,
};

function getOutcomeButtonClasses(option: TradeOutcomeSelection, selected: boolean): string {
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
    case "partial":
      return "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/40 shadow-xs";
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
  isPartialExit,
  compact = false,
  className,
}: TradeOutcomeSelectorProps) {
  const conflict = checkOutcomeConflict({
    lifecycle,
    selectedOutcome: value,
    hasRealizedPnl,
    realizedNetPnlCents,
    economicsTrusted,
    isPartialExit,
  });

  return (
    <div className={cn("space-y-1.5", className)}>
      <div
        className={cn(
          "grid gap-1.5",
          compact ? "grid-cols-3 sm:grid-cols-5" : "grid-cols-2 sm:grid-cols-5",
        )}
        role="radiogroup"
        aria-label="Trade Outcome"
      >
        {TRADE_OUTCOME_OPTIONS.map((opt) => {
          const Icon = OUTCOME_ICONS[opt.value];
          const selected = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(opt.value)}
              title={opt.description}
              className={cn(
                "h-9 px-2 rounded-md text-xs font-semibold flex items-center justify-center gap-1 border transition-all cursor-pointer",
                getOutcomeButtonClasses(opt.value, selected),
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{compact ? opt.shortLabel : opt.label}</span>
            </button>
          );
        })}
      </div>

      {conflict.error && (
        <p className="text-[11px] text-rose-600 dark:text-rose-400 flex items-start gap-1.5 leading-snug" role="alert">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{conflict.error}</span>
        </p>
      )}
      {!conflict.error && conflict.warning && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-start gap-1.5 leading-snug">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{conflict.warning}</span>
        </p>
      )}
      {!conflict.error && !conflict.warning && hasRealizedPnl && economicsTrusted !== false && (
        <p className="text-[11px] text-muted-foreground flex items-center gap-1 leading-snug">
          <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
          <span>Outcome aligns with authoritative account-currency P&amp;L.</span>
        </p>
      )}
    </div>
  );
}
