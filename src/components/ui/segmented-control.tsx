"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface SegmentOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  count?: number;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "default";
  className?: string;
  ariaLabel?: string;
}

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  size = "default",
  className,
  ariaLabel,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex items-center bg-[var(--bg-surface-muted)] p-1 rounded-[10px] select-none border border-[var(--border-subtle)]",
        size === "sm" ? "h-8" : "h-10",
        className
      )}
    >
      {options.map((option) => {
        const isActive = option.value === value;
        const Icon = option.icon;

        return (
          <button
            key={option.value}
            role="tab"
            type="button"
            aria-selected={isActive}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex items-center justify-center gap-1.5 px-3 rounded-[7px] font-medium transition-all cursor-pointer disabled:pointer-events-none disabled:opacity-40 whitespace-nowrap",
              size === "sm" ? "text-xs h-6 py-0.5" : "text-[13px] h-8 py-1",
              isActive
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs border border-[var(--border-subtle)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            )}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
            <span>{option.label}</span>
            {option.count !== undefined && (
              <span
                className={cn(
                  "ml-1 text-[11px] font-mono px-1.5 py-0.2 rounded-md",
                  isActive
                    ? "bg-[var(--bg-surface-muted)] text-[var(--text-primary)]"
                    : "bg-[var(--bg-surface)]/60 text-[var(--text-muted)]"
                )}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
