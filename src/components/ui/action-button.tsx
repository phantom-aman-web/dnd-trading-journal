"use client";

import * as React from "react";
import { Loader2, Check, AlertCircle } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import type { VariantProps } from "class-variance-authority";
import type { ActionFeedbackState } from "@/lib/optimistic";
import { cn } from "@/lib/utils";

export interface ActionButtonProps
  extends Omit<React.ComponentProps<"button">, "children">,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** Controlled feedback state (`idle | pending | success | error`). */
  status?: ActionFeedbackState;
  /** Optional shorthand boolean pending flag (compatible with useMutation.isPending). */
  pending?: boolean;
  /** Explicit truthful label displayed while pending (e.g., "Saving…", "Recalculating…"). */
  pendingLabel?: React.ReactNode;
  /** Brief label shown on server confirmation when status === "success". */
  successLabel?: React.ReactNode;
  /** Optional concise label shown on error state. */
  errorLabel?: React.ReactNode;
  /** Optional leading icon rendered during idle state. */
  icon?: React.ReactNode;
  /** Show brief check icon on success state (default true). */
  showSuccessIcon?: boolean;
  /** Prevent duplicate clicks while pending (default true). */
  preventDoubleClick?: boolean;
  children?: React.ReactNode;
}

/**
 * Standardized AlphaPips interactive button enforcing:
 * - Immediate tactile press feedback (`active:scale-[0.98]`, reduced-motion safe)
 * - Consistent `idle -> pending -> success -> error` state rendering
 * - Duplicate-click prevention & accessible `aria-busy` state
 */
export const ActionButton = React.forwardRef<HTMLButtonElement, ActionButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      status: statusProp,
      pending = false,
      pendingLabel,
      successLabel,
      errorLabel,
      icon,
      showSuccessIcon = true,
      preventDoubleClick = true,
      disabled,
      onClick,
      children,
      type = "button",
      ...props
    },
    ref,
  ) => {
    const [autoPending, setAutoPending] = React.useState(false);
    const inFlightRef = React.useRef(false);
    const lastTriggerAtRef = React.useRef(0);
    const effectiveStatus: ActionFeedbackState =
      statusProp ?? (pending || autoPending ? "pending" : "idle");
    const isPending = effectiveStatus === "pending";

    const handleClick = React.useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        if (preventDoubleClick) {
          const now = Date.now();
          if (isPending || inFlightRef.current || now - lastTriggerAtRef.current < 250) {
            e.preventDefault();
            return;
          }
          lastTriggerAtRef.current = now;
        }
        if (!onClick) return;
        const ret = onClick(e) as unknown;
        if (ret && typeof (ret as Promise<unknown>).then === "function") {
          inFlightRef.current = true;
          if (statusProp === undefined) setAutoPending(true);
          void (ret as Promise<unknown>).finally(() => {
            inFlightRef.current = false;
            lastTriggerAtRef.current = 0;
            if (statusProp === undefined) setAutoPending(false);
          });
        }
      },
      [isPending, onClick, preventDoubleClick, statusProp],
    );

    return (
      <Button
        ref={ref}
        type={type}
        asChild={asChild}
        variant={effectiveStatus === "error" && variant === "default" ? "destructive" : variant}
        size={size}
        disabled={Boolean(disabled) || (preventDoubleClick && isPending)}
        aria-busy={isPending}
        data-action-state={effectiveStatus}
        onClick={handleClick}
        className={cn(
          "cursor-pointer transition-all duration-100 active:scale-[0.98] motion-reduce:active:scale-100",
          effectiveStatus === "success" && "border-emerald-500/40",
          effectiveStatus === "error" && "border-rose-500/50",
          className,
        )}
        {...props}
      >
        {isPending ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none shrink-0" aria-hidden="true" />
            <span>{pendingLabel ?? children}</span>
          </>
        ) : effectiveStatus === "success" ? (
          <>
            {showSuccessIcon && (
              <Check className="h-3.5 w-3.5 text-emerald-500 shrink-0" aria-hidden="true" />
            )}
            <span>{successLabel ?? children}</span>
          </>
        ) : effectiveStatus === "error" ? (
          <>
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{errorLabel ?? children}</span>
          </>
        ) : (
          <>
            {icon}
            {children}
          </>
        )}
      </Button>
    );
  },
);

ActionButton.displayName = "ActionButton";
