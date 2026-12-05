"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth-store";
import { useNav } from "@/lib/nav-store";
import { useBackgroundOpsStore, type BackgroundOperation } from "@/lib/background-ops-store";
import { QUERY_KEYS, QUERY_POLICIES } from "@/lib/query-policies";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

/**
 * Unified compact TopBar Global Background Operation Center.
 * Tracks long-running server jobs (MT5 backfills, calendar imports, broker imports)
 * and client async tasks (reconciliations, backups, exports) cleanly without adding an 8th floating widget.
 */
export function BackgroundOperationsPill() {
  const { user } = useAuth();
  const { navigate } = useNav();
  const qc = useQueryClient();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopoverOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [popoverOpen]);

  const operations = useBackgroundOpsStore((s) => s.operations);
  const reconcileServerOps = useBackgroundOpsStore((s) => s.reconcileServerOps);
  const dismissOp = useBackgroundOpsStore((s) => s.dismissOp);
  const clearFinished = useBackgroundOpsStore((s) => s.clearFinished);
  const triggerRetry = useBackgroundOpsStore((s) => s.triggerRetry);
  const hasRetryHandler = useBackgroundOpsStore((s) => s.hasRetryHandler);

  const prevCalActiveRef = useRef<Set<string>>(new Set());
  const prevBackfillActiveRef = useRef<Set<string>>(new Set());

  const { data: serverOpsData } = useQuery({
    queryKey: QUERY_KEYS.backgroundOps(user?.id),
    queryFn: async () => {
      const res = await fetch("/api/operations", { cache: "no-store" });
      if (!res.ok) return { operations: [], activeCount: 0 };
      return res.json();
    },
    enabled: Boolean(user?.id),
    staleTime: QUERY_POLICIES.BACKGROUND_OPS.staleTime,
    refetchInterval: (query: any) => {
      const serverActive = query.state.data?.activeCount ?? 0;
      const clientActive = useBackgroundOpsStore
        .getState()
        .operations.filter((o) => o.source === "client" && (o.status === "queued" || o.status === "running")).length;
      return serverActive > 0 || clientActive > 0 ? 2500 : false;
    },
  });

  useEffect(() => {
    if (Array.isArray(serverOpsData?.operations)) {
      reconcileServerOps(serverOpsData.operations);

      // Reconcile completion side-effects for calendar imports & MT5 backfills
      const currentCalActive = new Set<string>(
        serverOpsData.operations
          .filter((o: any) => o.kind === "calendar_import" && (o.status === "queued" || o.status === "running"))
          .map((o: any) => o.id),
      );
      for (const oldId of prevCalActiveRef.current) {
        if (!currentCalActive.has(oldId)) {
          void qc.invalidateQueries({ queryKey: ["economic-calendar-batches"] });
          void qc.invalidateQueries({ queryKey: ["economic-calendar-events"] });
          void qc.invalidateQueries({ queryKey: ["telegram-news-alerts-status"] });
          toast.success("Economic Calendar JSON import finished.");
        }
      }
      prevCalActiveRef.current = currentCalActive;

      const currentBackfillActive = new Set<string>(
        serverOpsData.operations
          .filter((o: any) => o.kind === "mt5_backfill" && (o.status === "queued" || o.status === "running"))
          .map((o: any) => o.id),
      );
      for (const oldId of prevBackfillActiveRef.current) {
        if (!currentBackfillActive.has(oldId)) {
          void qc.invalidateQueries({ queryKey: ["mt5-overview"], refetchType: "active" });
          void qc.invalidateQueries({ queryKey: ["trades"], refetchType: "active" });
          void qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "active" });
          void qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "active" });
          void qc.invalidateQueries({ queryKey: ["prop-challenges"], refetchType: "active" });
        }
      }
      prevBackfillActiveRef.current = currentBackfillActive;
    }
  }, [serverOpsData, reconcileServerOps, qc]);

  const activeOps = operations.filter((o) => o.status === "queued" || o.status === "running");
  const failedOps = operations.filter((o) => o.status === "failed");
  const visibleOps = operations.slice(0, 12);

  // Only surface pill when there is an active, failed, or very recent (last 5 min) operation
  const nowMs = Date.now();
  const recentRelevant = operations.some(
    (o) =>
      o.status === "queued" ||
      o.status === "running" ||
      o.status === "failed" ||
      nowMs - Date.parse(o.updatedAt) < 5 * 60_000,
  );

  if (!user?.id || !recentRelevant || visibleOps.length === 0) {
    return null;
  }

  const primaryOp: BackgroundOperation | undefined = activeOps[0] || failedOps[0] || visibleOps[0];
  const isBusy = activeOps.length > 0;
  const hasErrors = failedOps.length > 0;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setPopoverOpen((p) => !p)}
        className={cn(
          "h-7 px-1.5 sm:px-2.5 rounded-lg border inline-flex items-center gap-1 sm:gap-1.5 text-[11px] font-medium transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isBusy
            ? "border-primary/35 bg-primary/10 text-primary hover:bg-primary/15"
            : hasErrors
              ? "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/15"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15",
        )}
        title="Background Operations & Tasks"
        aria-label="Background operations"
        aria-expanded={popoverOpen}
      >
        {isBusy ? (
          <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none shrink-0" />
        ) : hasErrors ? (
          <AlertTriangle className="h-3 w-3 shrink-0" />
        ) : (
          <CheckCircle2 className="h-3 w-3 shrink-0" />
        )}

        <span className="hidden sm:inline max-w-[165px] truncate font-mono">
          {isBusy
            ? primaryOp?.progressPct != null
              ? `${primaryOp.processedCount ?? 0}/${primaryOp.totalCount ?? 0} (${primaryOp.progressPct}%)`
              : activeOps.length > 1
                ? `${activeOps.length} running`
                : primaryOp?.status === "queued"
                  ? "Queued…"
                  : "Working…"
            : hasErrors
              ? `${failedOps.length} task alert`
              : "Tasks done"}
        </span>
      </button>

      {popoverOpen && (
          <Card className="fixed sm:absolute right-2 sm:right-0 top-14 sm:top-9 w-[calc(100vw-1rem)] sm:w-96 z-50 bg-card/95 backdrop-blur-md border border-border p-3.5 shadow-2xl rounded-xl space-y-2.5 text-xs max-h-[75vh] flex flex-col">
            <div className="flex items-center justify-between pb-2 border-b border-border shrink-0">
              <div className="flex items-center gap-1.5 font-bold font-jakarta text-foreground">
                <Activity className="h-3.5 w-3.5 text-primary" />
                <span>Background Operations</span>
                {activeOps.length > 0 && (
                  <Badge variant="secondary" className="text-[10px] font-mono px-1.5 py-0">
                    {activeOps.length} active
                  </Badge>
                )}
              </div>
              {operations.some((o) => o.status === "completed" || o.status === "failed") && (
                <button
                  type="button"
                  onClick={clearFinished}
                  className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Clear finished
                </button>
              )}
            </div>

            <div className="overflow-y-auto space-y-2 pr-0.5 scroll-thin">
              {visibleOps.map((op) => {
                const isRunning = op.status === "running" || op.status === "queued";
                const isFailed = op.status === "failed";
                return (
                  <div
                    key={op.id}
                    className={cn(
                      "p-2.5 rounded-lg border space-y-1.5",
                      isFailed
                        ? "border-rose-500/30 bg-rose-500/[0.06]"
                        : isRunning
                          ? "border-primary/25 bg-primary/[0.04]"
                          : "border-border bg-muted/20",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-foreground break-words leading-snug">
                          {op.label}
                        </div>
                        <div className="text-[11px] text-muted-foreground break-words mt-0.5">
                          {op.errorMessage || op.detail || (isRunning ? "Processing…" : "Completed")}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[9px] uppercase font-mono py-0",
                            isRunning
                              ? "border-primary/30 text-primary"
                              : isFailed
                                ? "border-rose-500/40 text-rose-600 dark:text-rose-400"
                                : "border-emerald-500/30 text-emerald-600 dark:text-emerald-400",
                          )}
                        >
                          {op.status}
                        </Badge>
                        {op.source === "client" && !isRunning && (
                          <button
                            type="button"
                            onClick={() => dismissOp(op.id)}
                            className="p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                            aria-label={`Dismiss ${op.label}`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Honest progress bar (determinate only when known, indeterminate pulse otherwise) */}
                    {isRunning && (
                      <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                        {op.progressPct != null ? (
                          <div
                            className="h-full bg-primary transition-[width] duration-300"
                            style={{ width: `${Math.max(4, Math.min(100, op.progressPct))}%` }}
                          />
                        ) : (
                          <div className="h-full w-2/5 bg-primary/70 rounded-full animate-pulse motion-reduce:animate-none" />
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground pt-0.5">
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Clock className="h-2.5 w-2.5" />
                        {new Date(op.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                      </span>

                      <div className="flex items-center gap-1.5">
                        {isFailed && hasRetryHandler(op.id) && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void triggerRetry(op.id)}
                            className="h-5 px-1.5 text-[10px] gap-1"
                          >
                            <RotateCcw className="h-2.5 w-2.5" /> Retry
                          </Button>
                        )}
                        {op.targetView && (
                          <button
                            type="button"
                            onClick={() => {
                              navigate(op.targetView!, op.targetParams);
                              setPopoverOpen(false);
                            }}
                            className="inline-flex items-center gap-0.5 text-primary hover:underline font-medium cursor-pointer"
                          >
                            <span>Open</span>
                            <ArrowUpRight className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
      )}
    </div>
  );
}
