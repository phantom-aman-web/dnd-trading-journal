"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { PrivacyMask } from "@/components/common/privacy-mask";

export interface KpiCardProps {
  label: string;
  value: React.ReactNode;
  variant?: "standard" | "hero";
  icon?: React.ComponentType<{ className?: string }>;
  trend?: {
    value: string;
    isPositive?: boolean;
    isNegative?: boolean;
  } | string;
  caption?: string;
  metadata?: Array<{ label: string; value: React.ReactNode }>;
  isSensitive?: boolean;
  className?: string;
  onClick?: () => void;
}

export function KpiCard({
  label,
  value,
  variant = "standard",
  icon: Icon,
  trend,
  caption,
  metadata,
  isSensitive = false,
  className,
  onClick,
}: KpiCardProps) {
  const isHero = variant === "hero";

  const trendObj = typeof trend === "string" ? { value: trend } : trend;
  const isTrendPos = trendObj?.isPositive ?? (trendObj?.value?.includes("+") || trendObj?.value?.includes("↗"));
  const isTrendNeg = trendObj?.isNegative ?? (trendObj?.value?.includes("-") || trendObj?.value?.includes("↘"));

  return (
    <div
      onClick={onClick}
      className={cn(
        "rounded-[16px] p-5 transition-all select-none",
        isHero
          ? "bg-[var(--bg-hero-card)] text-[var(--text-hero-primary)] border border-[var(--border-strong)] shadow-[var(--shadow-popover)]"
          : "bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)] shadow-[var(--shadow-card)]",
        onClick && "cursor-pointer hover:border-[var(--border-strong)]",
        className
      )}
    >
      {/* Top Row: Label & Monochrome Rounded Icon Tile */}
      <div className="flex items-center justify-between gap-2">
        <span
          className={cn(
            "text-[13px] font-medium tracking-tight truncate",
            isHero ? "text-[var(--text-hero-muted)]" : "text-[var(--text-secondary)]"
          )}
        >
          {label}
        </span>

        {Icon && (
          <div
            className={cn(
              "h-[34px] w-[34px] rounded-[10px] flex items-center justify-center shrink-0 border",
              isHero
                ? "bg-white/10 border-white/15 text-white"
                : "bg-[var(--bg-surface-subtle)] border-[var(--border-subtle)] text-[var(--text-primary)]"
            )}
          >
            <Icon className="h-4 w-4 stroke-[1.8]" />
          </div>
        )}
      </div>

      {/* Value Row: Bold Monospace Hero Metric */}
      <div
        className={cn(
          "mt-2 font-mono font-bold tabular-nums tracking-tight whitespace-nowrap",
          isHero ? "text-[28px] text-[var(--text-hero-primary)]" : "text-[26px] text-[var(--text-primary)]"
        )}
      >
        {isSensitive && typeof value === "string" ? <PrivacyMask value={value} /> : value}
      </div>

      {/* Bottom Row: Trend Badge + Comparison Caption */}
      {(trendObj?.value || caption) && (
        <div className="mt-3 flex items-center gap-2 flex-wrap text-xs">
          {trendObj?.value && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full font-medium font-mono text-[11px] border",
                isHero
                  ? "bg-white/10 text-white border-white/20"
                  : isTrendPos
                    ? "bg-[var(--sem-profit-bg)] text-[var(--sem-profit)] border-[var(--sem-profit-border)]"
                    : isTrendNeg
                      ? "bg-[var(--sem-loss-bg)] text-[var(--sem-loss)] border-[var(--sem-loss-border)]"
                      : "bg-[var(--sem-neutral-bg)] text-[var(--sem-neutral-text)] border-[var(--sem-neutral-border)]"
              )}
            >
              {trendObj.value}
            </span>
          )}

          {caption && (
            <span
              className={cn(
                "text-[12px] truncate",
                isHero ? "text-[var(--text-hero-muted)]" : "text-[var(--text-muted)]"
              )}
            >
              {caption}
            </span>
          )}
        </div>
      )}

      {/* Optional Metadata rows with dashed divider */}
      {metadata && metadata.length > 0 && (
        <div className="mt-4 pt-3 border-t border-dashed border-[var(--border-dashed)] grid grid-cols-2 gap-2 text-xs">
          {metadata.map((item, idx) => (
            <div key={idx} className="flex flex-col">
              <span className={cn("text-[11px]", isHero ? "text-[var(--text-hero-muted)]" : "text-[var(--text-muted)]")}>
                {item.label}
              </span>
              <span className={cn("font-mono font-medium mt-0.5", isHero ? "text-white" : "text-[var(--text-primary)]")}>
                {item.value}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
