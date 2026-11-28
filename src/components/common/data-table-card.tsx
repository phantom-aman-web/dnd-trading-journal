"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Search, ChevronDown, MoreHorizontal, SlidersHorizontal, Download } from "lucide-react";

export interface DataTableTab {
  id: string;
  label: string;
  count?: number;
}

export interface DataTableCardProps {
  // Tabs
  tabs?: DataTableTab[];
  activeTab?: string;
  onTabChange?: (tabId: string) => void;
  // Toolbar
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  searchValue?: string;
  onSearchChange?: (val: string) => void;
  searchPlaceholder?: string;
  actions?: React.ReactNode;
  // Content
  children: React.ReactNode;
  // Pagination / Footer
  footer?: React.ReactNode;
  className?: string;
}

export function DataTableCard({
  tabs,
  activeTab,
  onTabChange,
  title,
  subtitle,
  searchValue,
  onSearchChange,
  searchPlaceholder = "Search...",
  actions,
  children,
  footer,
  className,
}: DataTableCardProps) {
  return (
    <div
      className={cn(
        "rounded-[16px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-card)] overflow-hidden",
        className
      )}
    >
      {/* Top Toolbar */}
      {(tabs || title || onSearchChange || actions) && (
        <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {/* Left: Title or Segmented Tabs */}
          <div className="flex items-center gap-3 flex-wrap">
            {title && (
              <div className="mr-2">
                <div className="text-[15px] font-semibold text-[var(--text-primary)] leading-none">
                  {title}
                </div>
                {subtitle && (
                  <div className="text-[12px] text-[var(--text-muted)] mt-1">
                    {subtitle}
                  </div>
                )}
              </div>
            )}

            {tabs && tabs.length > 0 && (
              <div className="inline-flex items-center bg-[var(--bg-surface-muted)] p-1 rounded-[10px] border border-[var(--border-subtle)] overflow-x-auto max-w-full">
                {tabs.map((tab) => {
                  const isActive = tab.id === activeTab;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => onTabChange?.(tab.id)}
                      className={cn(
                        "flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] text-[12.5px] font-medium transition-all whitespace-nowrap cursor-pointer",
                        isActive
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      )}
                    >
                      <span>{tab.label}</span>
                      {tab.count !== undefined && (
                        <span
                          className={cn(
                            "text-[10.5px] font-mono px-1.5 py-0.2 rounded-md",
                            isActive
                              ? "bg-[var(--bg-surface-muted)] text-[var(--text-primary)]"
                              : "bg-[var(--bg-surface)]/60 text-[var(--text-muted)]"
                          )}
                        >
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Search + Action buttons */}
          <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
            {onSearchChange && (
              <div className="relative flex-1 sm:w-60 min-w-[160px]">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={searchValue ?? ""}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder={searchPlaceholder}
                  className="w-full h-[34px] pl-8 pr-3 text-xs bg-[var(--bg-surface-subtle)] border border-[var(--border-subtle)] rounded-[9px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-focus)] transition-colors"
                />
              </div>
            )}

            {actions}
          </div>
        </div>
      )}

      {/* Main Table / Card Content */}
      <div className="min-w-0">{children}</div>

      {/* Footer / Pagination */}
      {footer && (
        <div className="px-4 py-3 sm:px-5 sm:py-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] flex items-center justify-between text-xs text-[var(--text-muted)]">
          {footer}
        </div>
      )}
    </div>
  );
}

/**
 * Clean Desktop Table Header Wrapper
 */
export function DataTableHeader({ children }: { children: React.ReactNode }) {
  return (
    <thead className="bg-[var(--bg-surface-subtle)] border-y border-[var(--border-subtle)]">
      {children}
    </thead>
  );
}

/**
 * Standard Header Cell
 */
export function DataTableHead({
  className,
  children,
  ...props
}: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        "h-10 px-4 text-left text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] select-none",
        className
      )}
      {...props}
    >
      {children}
    </th>
  );
}

/**
 * Standard Desktop Row with 52px-56px row height and subtle hover wash
 */
export function DataTableRow({
  className,
  children,
  onClick,
  ...props
}: React.HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      onClick={onClick}
      className={cn(
        "h-[52px] sm:h-[54px] border-b border-[var(--border-subtle)] hover:bg-[var(--bg-surface-subtle)] transition-colors group",
        onClick && "cursor-pointer",
        className
      )}
      {...props}
    >
      {children}
    </tr>
  );
}

/**
 * Standard Table Cell
 */
export function DataTableCell({
  className,
  children,
  ...props
}: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td
      className={cn(
        "px-4 text-[13px] text-[var(--text-primary)] align-middle",
        className
      )}
      {...props}
    >
      {children}
    </td>
  );
}
