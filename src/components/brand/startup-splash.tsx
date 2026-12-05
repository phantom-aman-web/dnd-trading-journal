"use client";

import React from "react";
import { BrandLogoMark } from "@/components/brand/brand-logo";
import { ActionButton } from "@/components/ui/action-button";
import { AlertTriangle, RotateCcw, LogOut } from "lucide-react";
import { cn } from "@/lib/utils";

export interface StartupSplashProps {
  visible: boolean;
  exiting?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onSignOut?: () => void;
  statusText?: string;
}

/**
 * Branded AlphaPips authenticated startup splash.
 * Renders existing logo mark, wordmark, theme tokens (Nordic / Sleek Terminal / Slate Contrast),
 * short slogan ("Clarity in every trade."), and a clean hairline indeterminate indicator.
 */
export function StartupSplash({
  visible,
  exiting = false,
  error = null,
  onRetry,
  onSignOut,
  statusText = "Preparing your trading workspace…",
}: StartupSplashProps) {
  if (!visible && !exiting) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading AlphaPips"
      data-testid="startup-splash"
      className={cn(
        "fixed inset-0 z-[100] flex flex-col items-center justify-center bg-background text-foreground px-6 select-none transition-opacity duration-200 motion-reduce:transition-none",
        exiting ? "opacity-0 pointer-events-none" : "opacity-100",
      )}
    >
      <div className="w-full max-w-xs flex flex-col items-center text-center space-y-5 alphapips-splash-card">
        {/* Existing AlphaPips Logo & Wordmark */}
        <div className="flex items-center gap-3">
          <BrandLogoMark size="lg" />
          <div className="flex flex-col items-start leading-none">
            <div className="flex items-center gap-2">
              <span className="font-jakarta font-bold text-2xl tracking-tight text-foreground">
                AlphaPips
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 uppercase tracking-widest font-semibold">
                PRO
              </span>
            </div>
            <span className="text-xs text-muted-foreground mt-1 tracking-wide">
              Clarity in every trade.
            </span>
          </div>
        </div>

        {error ? (
          <div className="w-full rounded-xl border border-destructive/30 bg-destructive/5 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-center gap-1.5 text-destructive font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>Workspace startup failed</span>
            </div>
            <p className="text-muted-foreground break-words">{error}</p>
            <div className="flex items-center justify-center gap-2 pt-1">
              {onRetry && (
                <ActionButton
                  size="sm"
                  onClick={onRetry}
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                  pendingLabel="Retrying…"
                  className="h-8 text-xs"
                >
                  Retry
                </ActionButton>
              )}
              {onSignOut && (
                <ActionButton
                  size="sm"
                  variant="outline"
                  onClick={onSignOut}
                  icon={<LogOut className="h-3.5 w-3.5" />}
                  className="h-8 text-xs"
                >
                  Sign Out
                </ActionButton>
              )}
            </div>
          </div>
        ) : (
          <div className="w-full space-y-2.5">
            <div className="h-1 w-full rounded-full bg-muted overflow-hidden border border-border/50">
              <div className="h-full w-2/5 rounded-full bg-primary alphapips-splash-bar motion-reduce:w-full motion-reduce:opacity-60" />
            </div>
            <p className="text-[11px] font-mono text-muted-foreground tracking-wide">
              {statusText}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
