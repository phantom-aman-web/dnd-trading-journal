"use client";

import { create } from "zustand";
import type { ViewKey } from "@/lib/nav-store";

export type BackgroundOpKind =
  | "mt5_backfill"
  | "prop_reconcile"
  | "calendar_import"
  | "broker_import"
  | "backup_export"
  | "backup_restore"
  | "trade_sync"
  | "generic";

export type BackgroundOpStatus = "queued" | "running" | "completed" | "failed";

export interface BackgroundOperation {
  id: string;
  dedupeKey?: string;
  kind: BackgroundOpKind;
  label: string;
  status: BackgroundOpStatus;
  detail?: string;
  /** Real percentage (0-100) only when total is genuinely known, else `null` for indeterminate. */
  progressPct: number | null;
  processedCount?: number;
  totalCount?: number;
  targetView?: ViewKey;
  targetParams?: Record<string, string>;
  startedAt: string;
  updatedAt: string;
  errorMessage?: string;
  source: "client" | "server";
}

export interface ServerOperationInput {
  id: string;
  kind: BackgroundOpKind;
  label: string;
  status: BackgroundOpStatus;
  detail?: string;
  progressPct: number | null;
  processedCount?: number;
  totalCount?: number;
  targetView?: ViewKey;
  targetParams?: Record<string, string>;
  startedAt: string;
  updatedAt: string;
  errorMessage?: string;
}

const retryCallbacks = new Map<string, () => Promise<void> | void>();

interface BackgroundOpsState {
  operations: BackgroundOperation[];
  startOp: (input: {
    id?: string;
    dedupeKey?: string;
    kind: BackgroundOpKind;
    label: string;
    status?: "queued" | "running";
    detail?: string;
    progressPct?: number | null;
    processedCount?: number;
    totalCount?: number;
    targetView?: ViewKey;
    targetParams?: Record<string, string>;
    onRetry?: () => Promise<void> | void;
  }) => { id: string; deduplicated: boolean };
  updateOp: (id: string, patch: Partial<BackgroundOperation>) => void;
  completeOp: (id: string, detail?: string, progressPct?: number | null) => void;
  failOp: (id: string, errorMessage: string, onRetry?: () => Promise<void> | void) => void;
  dismissOp: (id: string) => void;
  clearFinished: () => void;
  reconcileServerOps: (serverOps: ServerOperationInput[]) => void;
  triggerRetry: (id: string) => Promise<void>;
  hasRetryHandler: (id: string) => boolean;
  resetAll: () => void;
}

export const useBackgroundOpsStore = create<BackgroundOpsState>((set, get) => ({
  operations: [],

  startOp: (input) => {
    const existingByDedupe = input.dedupeKey
      ? get().operations.find(
          (op) =>
            op.dedupeKey === input.dedupeKey &&
            (op.status === "queued" || op.status === "running"),
        )
      : undefined;

    if (existingByDedupe) {
      return { id: existingByDedupe.id, deduplicated: true };
    }

    const now = new Date().toISOString();
    const id = input.id || `op_${input.kind}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    if (input.onRetry) {
      retryCallbacks.set(id, input.onRetry);
    }

    const op: BackgroundOperation = {
      id,
      dedupeKey: input.dedupeKey,
      kind: input.kind,
      label: input.label,
      status: input.status ?? "running",
      detail: input.detail,
      progressPct: input.progressPct === undefined ? null : input.progressPct,
      processedCount: input.processedCount,
      totalCount: input.totalCount,
      targetView: input.targetView,
      targetParams: input.targetParams,
      startedAt: now,
      updatedAt: now,
      source: "client",
    };

    set((state) => ({
      operations: [op, ...state.operations.filter((o) => o.id !== id)].slice(0, 25),
    }));
    return { id, deduplicated: false };
  },

  updateOp: (id, patch) => {
    const now = new Date().toISOString();
    set((state) => ({
      operations: state.operations.map((op) =>
        op.id === id ? { ...op, ...patch, updatedAt: now } : op,
      ),
    }));
  },

  completeOp: (id, detail, progressPct) => {
    const now = new Date().toISOString();
    retryCallbacks.delete(id);
    set((state) => ({
      operations: state.operations.map((op) =>
        op.id === id
          ? {
              ...op,
              status: "completed",
              detail: detail ?? op.detail,
              progressPct: progressPct === undefined ? (op.totalCount ? 100 : null) : progressPct,
              errorMessage: undefined,
              updatedAt: now,
            }
          : op,
      ),
    }));
  },

  failOp: (id, errorMessage, onRetry) => {
    const now = new Date().toISOString();
    if (onRetry) retryCallbacks.set(id, onRetry);
    set((state) => ({
      operations: state.operations.map((op) =>
        op.id === id
          ? {
              ...op,
              status: "failed",
              errorMessage,
              updatedAt: now,
            }
          : op,
      ),
    }));
  },

  dismissOp: (id) => {
    retryCallbacks.delete(id);
    set((state) => ({
      operations: state.operations.filter((op) => op.id !== id),
    }));
  },

  clearFinished: () => {
    const current = get().operations;
    for (const op of current) {
      if (op.status === "completed" || op.status === "failed") {
        retryCallbacks.delete(op.id);
      }
    }
    set((state) => ({
      operations: state.operations.filter(
        (op) => op.status === "queued" || op.status === "running",
      ),
    }));
  },

  reconcileServerOps: (serverOps) => {
    set((state) => {
      const clientOnlyOps = state.operations.filter((o) => o.source === "client");
      const mappedServer: BackgroundOperation[] = serverOps.map((s) => ({
        ...s,
        source: "server",
      }));
      const combined = [...mappedServer, ...clientOnlyOps];
      combined.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      return { operations: combined.slice(0, 25) };
    });
  },

  triggerRetry: async (id) => {
    const cb = retryCallbacks.get(id);
    if (!cb) return;
    await cb();
  },

  hasRetryHandler: (id) => retryCallbacks.has(id),

  resetAll: () => {
    retryCallbacks.clear();
    set({ operations: [] });
  },
}));
