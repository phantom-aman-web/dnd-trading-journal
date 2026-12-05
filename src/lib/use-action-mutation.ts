"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  IdempotentSubmitCoordinator,
  notifyOptimisticFailure,
  restoreQuerySnapshots,
  snapshotQueryKeys,
  type ActionFeedbackState,
  type ActionSafetyClass,
  type QuerySnapshotEntry,
} from "@/lib/optimistic";
import { useBackgroundOpsStore, type BackgroundOpKind } from "@/lib/background-ops-store";
import type { ViewKey } from "@/lib/nav-store";
import { toast } from "sonner";

export interface UseActionFeedbackOptions {
  /** Brief reset timeout back to idle after success (ms). Set 0 to keep success state. */
  successResetMs?: number;
}

/**
 * Lightweight hook for immediate interactive button feedback + duplicate click guard
 * cleanly aligned with AlphaPips UX standards.
 */
export function useActionFeedback(options: UseActionFeedbackOptions = {}) {
  const { successResetMs = 1300 } = options;
  const [status, setStatus] = useState<ActionFeedbackState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const run = useCallback(
    async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
      if (inFlightRef.current) return undefined;
      inFlightRef.current = true;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setErrorMessage(null);
      setStatus("pending");
      try {
        const res = await fn();
        setStatus("success");
        if (successResetMs > 0) {
          timerRef.current = setTimeout(() => {
            setStatus("idle");
          }, successResetMs);
        }
        return res;
      } catch (err: any) {
        setStatus("error");
        setErrorMessage(err?.message ?? "Action failed");
        throw err;
      } finally {
        inFlightRef.current = false;
      }
    },
    [successResetMs],
  );

  const reset = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    inFlightRef.current = false;
    setErrorMessage(null);
    setStatus("idle");
  }, []);

  return {
    status,
    errorMessage,
    isPending: status === "pending",
    run,
    reset,
  };
}

export interface OptimisticActionConfig<TInput, TResult> {
  safetyClass: ActionSafetyClass;
  mutationFn: (input: TInput, ctx: { idempotencyKey: string | null }) => Promise<TResult>;
  /** Keys to snapshot before optimistic updates and restore if the server fails. */
  snapshotKeys?: readonly (readonly unknown[])[];
  /** Apply optimistic cache updates synchronously before the server roundtrip completes. */
  onOptimisticApply?: (input: TInput, qc: ReturnType<typeof useQueryClient>) => void;
  /** Reconcile authoritative server response into React Query caches. */
  onReconcile?: (result: TResult, input: TInput, qc: ReturnType<typeof useQueryClient>) => void;
  /** Keys to invalidate in the background after confirmation. */
  invalidateKeys?: readonly (readonly unknown[])[];
  /** Optional success toast (shown strictly AFTER server confirms). */
  successMessage?: string | ((result: TResult, input: TInput) => string | null | undefined);
  fallbackErrorMessage?: string;
  /** Enable client idempotency key coordination across retries. */
  idempotentPrefix?: string;
  /** Optional integration with Global Background Operation Center. */
  backgroundOp?: {
    kind: BackgroundOpKind;
    label: string | ((input: TInput) => string);
    runningDetail?: string;
    completedDetail?: string | ((result: TResult) => string);
    targetView?: ViewKey;
    targetParams?: Record<string, string>;
    dedupeKey?: string | ((input: TInput) => string);
  };
}

/**
 * Canonical action hook implementing AlphaPips Class A–D feedback, optimistic UI,
 * atomic snapshot rollback, duplicate-click suppression, idempotent retries, and
 * background operation tracking.
 */
export function useOptimisticAction<TInput = void, TResult = any>(
  config: OptimisticActionConfig<TInput, TResult>,
) {
  const qc = useQueryClient();
  const feedback = useActionFeedback();
  const coordinatorRef = useRef<IdempotentSubmitCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new IdempotentSubmitCoordinator();
  }
  const lastInputRef = useRef<TInput | null>(null);
  const backgroundOps = useBackgroundOpsStore;

  const execute = useCallback(
    async (input: TInput): Promise<TResult | undefined> => {
      const sig = JSON.stringify(input ?? {});
      const coord = coordinatorRef.current!;
      const idemKey = config.idempotentPrefix ? coord.begin(sig, config.idempotentPrefix) : "none";
      if (config.idempotentPrefix && idemKey === null) {
        return undefined; // Duplicate click prevented
      }

      lastInputRef.current = input;
      const snapshots: QuerySnapshotEntry[] =
        config.snapshotKeys && config.snapshotKeys.length > 0
          ? snapshotQueryKeys(qc, config.snapshotKeys)
          : [];

      let opId: string | null = null;
      if (config.backgroundOp) {
        const dedupeKey =
          typeof config.backgroundOp.dedupeKey === "function"
            ? config.backgroundOp.dedupeKey(input)
            : config.backgroundOp.dedupeKey;
        const label =
          typeof config.backgroundOp.label === "function"
            ? config.backgroundOp.label(input)
            : config.backgroundOp.label;
        const started = backgroundOps.getState().startOp({
          kind: config.backgroundOp.kind,
          label,
          detail: config.backgroundOp.runningDetail ?? "Processing…",
          targetView: config.backgroundOp.targetView,
          targetParams: config.backgroundOp.targetParams,
          dedupeKey,
          onRetry: () => {
            if (lastInputRef.current !== null) {
              void execute(lastInputRef.current);
            }
          },
        });
        opId = started.id;
      }

      let succeeded = false;
      try {
        return await feedback.run(async () => {
          // Class A & B apply safe optimistic updates immediately.
          // Class C & D only apply pre-confirmation updates if the caller explicitly marks provisional state.
          if (config.onOptimisticApply && (config.safetyClass === "A" || config.safetyClass === "B")) {
            config.onOptimisticApply(input, qc);
          }

          const result = await config.mutationFn(input, {
            idempotencyKey: config.idempotentPrefix ? idemKey : null,
          });
          succeeded = true;

          if (config.onReconcile) {
            config.onReconcile(result, input, qc);
          }

          if (config.invalidateKeys && config.invalidateKeys.length > 0) {
            void Promise.all(
              config.invalidateKeys.map((k) =>
                qc.invalidateQueries({ queryKey: [...k], refetchType: "active" }),
              ),
            ).catch(() => {});
          }

          if (opId) {
            const detail =
              typeof config.backgroundOp?.completedDetail === "function"
                ? config.backgroundOp.completedDetail(result)
                : config.backgroundOp?.completedDetail;
            backgroundOps.getState().completeOp(opId, detail);
          }

          const msg =
            typeof config.successMessage === "function"
              ? config.successMessage(result, input)
              : config.successMessage;
          if (msg) toast.success(msg);

          return result;
        });
      } catch (err: any) {
        if (snapshots.length > 0) {
          restoreQuerySnapshots(qc, snapshots);
        }
        if (opId) {
          backgroundOps.getState().failOp(
            opId,
            err?.message ?? config.fallbackErrorMessage ?? "Operation failed",
            () => {
              if (lastInputRef.current !== null) {
                void execute(lastInputRef.current);
              }
            },
          );
        }
        notifyOptimisticFailure(
          err,
          config.fallbackErrorMessage ?? "Request failed. Previous state restored.",
        );
        throw err;
      } finally {
        if (config.idempotentPrefix) {
          coord.finish(succeeded);
        }
      }
    },
    [config, feedback, qc, backgroundOps],
  );

  const retry = useCallback(() => {
    if (lastInputRef.current !== null) {
      return execute(lastInputRef.current);
    }
    return Promise.resolve(undefined);
  }, [execute]);

  return {
    execute,
    retry,
    status: feedback.status,
    errorMessage: feedback.errorMessage,
    isPending: feedback.isPending,
    reset: feedback.reset,
  };
}
