"use client";

import React from "react";
import { cn } from "@/lib/utils";
import {
  formatCents,
  formatSignedCents,
  formatWinRate,
  formatProfitFactor,
  formatR,
} from "@/lib/money";
import { usePrivacyStore, maskSignedCents, maskSensitive } from "@/lib/privacy-store";

/* -------------------------------------------------------------------------- */
/* CurrencyValue                                                              */
/* -------------------------------------------------------------------------- */

export interface CurrencyValueProps {
  cents: number | null | undefined;
  currency?: string;
  mode?: "balance" | "delta" | "budget";
  isSensitive?: boolean;
  className?: string;
}

export function CurrencyValue({
  cents,
  currency = "USD",
  mode = "balance",
  isSensitive = true,
  className,
}: CurrencyValueProps) {
  const isPrivate = usePrivacyStore((s) => s.isPrivate);

  if (cents == null || !Number.isFinite(cents)) {
    return <span className={cn("font-mono text-[var(--text-muted)]", className)}>—</span>;
  }

  // 1. mode="delta" (P&L): ALWAYS show explicit + or - alongside semantic color
  if (mode === "delta") {
    const res = formatSignedCents(cents, currency);
    const masked = isSensitive && isPrivate ? maskSignedCents(res, true) : res;
    const toneClass =
      res.sign > 0
        ? "text-[var(--sem-profit)] font-semibold"
        : res.sign < 0
          ? "text-[var(--sem-loss)] font-semibold"
          : "text-[var(--text-muted)]";

    return (
      <span className={cn("font-mono tabular-nums whitespace-nowrap", toneClass, className)}>
        {masked.text}
      </span>
    );
  }

  // 2. mode="budget": Neutral positive amount (never red negative)
  if (mode === "budget") {
    const absVal = Math.abs(cents);
    const rawFormatted = formatCents(absVal, currency);
    const text = isSensitive && isPrivate ? maskSensitive(rawFormatted, true) : rawFormatted;
    return (
      <span className={cn("font-mono tabular-nums font-medium text-[var(--text-primary)] whitespace-nowrap", className)}>
        {text}
      </span>
    );
  }

  // 3. mode="balance" (default): NEVER show a leading +
  const rawFormatted = formatCents(cents, currency);
  const text = isSensitive && isPrivate ? maskSensitive(rawFormatted, true) : rawFormatted;

  return (
    <span className={cn("font-mono tabular-nums font-medium text-[var(--text-primary)] whitespace-nowrap", className)}>
      {text}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* ProfitLossValue (Alias / Specialization for mode="delta")                   */
/* -------------------------------------------------------------------------- */

export interface ProfitLossValueProps {
  cents: number | null | undefined;
  currency?: string;
  isSensitive?: boolean;
  showPlus?: boolean;
  className?: string;
}

export function ProfitLossValue({
  cents,
  currency = "USD",
  isSensitive = true,
  className,
}: ProfitLossValueProps) {
  return (
    <CurrencyValue
      cents={cents}
      currency={currency}
      mode="delta"
      isSensitive={isSensitive}
      className={className}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* PercentValue                                                               */
/* -------------------------------------------------------------------------- */

export interface PercentValueProps {
  value: number | string | null | undefined;
  isRatio?: boolean; // if true, 0.6744 -> 67.4%
  dp?: number;
  showSign?: boolean;
  tone?: "profit-loss" | "neutral" | "warning";
  className?: string;
}

export function PercentValue({
  value,
  isRatio = false,
  dp = 1,
  showSign = false,
  tone = "neutral",
  className,
}: PercentValueProps) {
  if (value == null || value === "") {
    return <span className={cn("font-mono text-[var(--text-muted)]", className)}>—</span>;
  }

  const num = typeof value === "string" ? parseFloat(value) : value;
  if (!Number.isFinite(num)) {
    return <span className={cn("font-mono text-[var(--text-muted)]", className)}>—</span>;
  }

  const pct = isRatio && num <= 1.0 && num >= -1.0 ? num * 100 : num;
  const signStr = showSign && pct > 0 ? "+" : "";
  const formatted = `${signStr}${pct.toFixed(dp)}%`;

  let toneClass = "text-[var(--text-primary)]";
  if (tone === "profit-loss") {
    toneClass = pct > 0 ? "text-[var(--sem-profit)] font-semibold" : pct < 0 ? "text-[var(--sem-loss)] font-semibold" : "text-[var(--text-muted)]";
  } else if (tone === "warning") {
    toneClass = "text-[var(--sem-warn)] font-semibold";
  }

  return (
    <span className={cn("font-mono tabular-nums whitespace-nowrap", toneClass, className)}>
      {formatted}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* ProfitFactorValue                                                          */
/* -------------------------------------------------------------------------- */

export interface ProfitFactorValueProps {
  profitFactor: number | string | null | undefined;
  dp?: number;
  className?: string;
}

export function ProfitFactorValue({
  profitFactor,
  dp = 2,
  className,
}: ProfitFactorValueProps) {
  if (profitFactor === Infinity || profitFactor === "Infinity" || profitFactor === "unbounded") {
    return <span className={cn("font-mono tabular-nums font-semibold text-[var(--text-primary)] whitespace-nowrap", className)}>∞</span>;
  }

  const formatted = formatProfitFactor(profitFactor, dp);

  return (
    <span
      className={cn(
        "font-mono tabular-nums whitespace-nowrap font-medium",
        formatted === "—" ? "text-[var(--text-muted)]" : "text-[var(--text-primary)] font-semibold",
        className
      )}
    >
      {formatted}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* RMultipleValue                                                             */
/* -------------------------------------------------------------------------- */

export interface RMultipleValueProps {
  r: number | string | null | undefined;
  dp?: number;
  className?: string;
}

export function RMultipleValue({ r, dp = 2, className }: RMultipleValueProps) {
  const formatted = formatR(r, dp);

  if (!formatted || formatted === "N/A") {
    return <span className={cn("font-mono text-[var(--text-muted)]", className)}>—</span>;
  }

  const num = typeof r === "string" ? parseFloat(r) : r;
  const toneClass =
    num != null && num > 0
      ? "text-[var(--sem-profit)] font-semibold"
      : num != null && num < 0
        ? "text-[var(--sem-loss)] font-semibold"
        : "text-[var(--text-muted)]";

  return (
    <span className={cn("font-mono tabular-nums font-medium whitespace-nowrap", toneClass, className)}>
      {formatted}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* RiskValue                                                                  */
/* -------------------------------------------------------------------------- */

export interface RiskValueProps {
  plannedRiskCents?: number | null;
  riskPct?: number | string | null;
  currency?: string;
  className?: string;
}

export function RiskValue({
  plannedRiskCents,
  riskPct,
  currency = "USD",
  className,
}: RiskValueProps) {
  const isPrivate = usePrivacyStore((s) => s.isPrivate);

  const hasCents = plannedRiskCents != null && Number.isFinite(plannedRiskCents) && plannedRiskCents > 0;
  const hasPct = riskPct != null && riskPct !== "";

  if (!hasCents && !hasPct) {
    return <span className={cn("font-mono text-[var(--text-muted)]", className)}>—</span>;
  }

  const centsText = hasCents ? formatCents(plannedRiskCents!, currency) : null;
  const maskedCents = centsText && isPrivate ? maskSensitive(centsText, true) : centsText;
  const pctNum = typeof riskPct === "string" ? parseFloat(riskPct) : riskPct;
  const pctText = pctNum != null && Number.isFinite(pctNum) ? `${pctNum}%` : null;

  return (
    <span
      className={cn(
        "font-mono tabular-nums font-medium text-[var(--text-primary)] whitespace-nowrap",
        className
      )}
    >
      {maskedCents && <span>{maskedCents}</span>}
      {maskedCents && pctText && <span className="text-[var(--text-muted)] text-xs ml-1">({pctText})</span>}
      {!maskedCents && pctText && <span>{pctText}</span>}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* MetricValue                                                                */
/* -------------------------------------------------------------------------- */

export interface MetricValueProps {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "profit" | "loss" | "warning" | "neutral";
  icon?: React.ComponentType<{ className?: string }>;
  className?: string;
}

export function MetricValue({
  label,
  value,
  sub,
  tone = "neutral",
  icon: Icon,
  className,
}: MetricValueProps) {
  const toneClass =
    tone === "profit"
      ? "text-[var(--sem-profit)]"
      : tone === "loss"
        ? "text-[var(--sem-loss)]"
        : tone === "warning"
          ? "text-[var(--sem-warn)]"
          : "text-[var(--text-primary)]";

  return (
    <div className={cn("space-y-1 select-none", className)}>
      <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
        <span className="truncate">{label}</span>
        {Icon && <Icon className={cn("h-3.5 w-3.5 shrink-0", toneClass)} />}
      </div>
      <div className={cn("text-lg font-bold font-mono tabular-nums whitespace-nowrap leading-none", toneClass)}>
        {value}
      </div>
      {sub && <div className="text-xs text-[var(--text-muted)] truncate">{sub}</div>}
    </div>
  );
}
