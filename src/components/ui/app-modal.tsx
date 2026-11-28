"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AppModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidth?: "sm" | "md" | "lg" | "xl" | "2xl" | "3xl" | "4xl" | "5xl";
  className?: string;
}

export function AppModal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  maxWidth = "2xl",
  className,
}: AppModalProps) {
  const maxWidthClass = {
    sm: "sm:max-w-sm",
    md: "sm:max-w-md",
    lg: "sm:max-w-lg",
    xl: "sm:max-w-xl",
    "2xl": "sm:max-w-2xl",
    "3xl": "sm:max-w-3xl",
    "4xl": "sm:max-w-4xl",
    "5xl": "sm:max-w-5xl",
  }[maxWidth];

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        {/* Backdrop Overlay */}
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 duration-150" />

        {/* Modal Sheet / Card */}
        <DialogPrimitive.Content
          className={cn(
            // Mobile: Fullscreen 100dvh sheet strictly on top of mobile bars
            "fixed inset-0 z-50 flex flex-col bg-[var(--bg-surface)] text-[var(--text-primary)] outline-none overflow-x-hidden",
            // Desktop: Centered card with rounded geometry
            "sm:inset-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:w-full sm:max-h-[90vh] sm:rounded-[18px] sm:border sm:border-[var(--border-subtle)] sm:shadow-[var(--shadow-popover)]",
            maxWidthClass,
            className
          )}
        >
          {/* Sticky Modal Header */}
          <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-xs px-5 py-4 shrink-0">
            <div className="space-y-0.5 pr-6 min-w-0">
              <DialogPrimitive.Title className="text-[17px] font-semibold text-[var(--text-primary)] tracking-tight truncate">
                {title}
              </DialogPrimitive.Title>
              {description && (
                <DialogPrimitive.Description className="text-[13px] text-[var(--text-secondary)] line-clamp-2">
                  {description}
                </DialogPrimitive.Description>
              )}
            </div>

            <DialogPrimitive.Close asChild>
              <button
                type="button"
                className="h-11 w-11 sm:h-8 sm:w-8 rounded-[8px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors shrink-0 cursor-pointer"
                aria-label="Close dialog"
              >
                <X className="h-5 w-5 sm:h-4 sm:w-4" />
              </button>
            </DialogPrimitive.Close>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-5 sm:p-6 space-y-4">
            {children}
          </div>

          {/* Sticky Modal Footer */}
          {footer && (
            <div className="sticky bottom-0 z-10 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-xs px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-4 flex items-center justify-end gap-2.5 shrink-0">
              {footer}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
