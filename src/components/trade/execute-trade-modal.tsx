"use client";

import { useEffect, useState, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/ui/action-button";
import { optimisticUpdate } from "@/lib/optimistic";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Loader2, Check, Play } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useAppTimezone } from "@/lib/use-app-timezone";
import {
  CANONICAL_SESSIONS,
  classifyTradingSession,
  formatTimezoneDisplayLabel,
  getZonedDateTimeParts,
  zonedDateTimeToUtc,
} from "@/lib/trading-session";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface ExecuteTradeModalProps {
  tradeId: string | null;
  onClose: () => void;
}

interface TradeData {
  id: string;
  instrumentSymbol: string;
  market?: string | null;
  direction: string;
  status: string;
  session?: string | null;
  setupJson?: string | null;
  plannedEntryPrice: string | null;
  plannedStopPrice: string | null;
  plannedTargetPrice: string | null;
  plannedRiskPct: string | null;
  positionSize: string | null;
  entryTime: string | null;
  strategy?: { name: string } | null;
}

export function ExecuteTradeModal({ tradeId, onClose }: ExecuteTradeModalProps) {
  const qc = useQueryClient();
  const { timezone: appTimezone } = useAppTimezone();
  const [trade, setTrade] = useState<TradeData | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [actualEntry, setActualEntry] = useState("");
  const [actualQty, setActualQty] = useState("");
  const [initialStop, setInitialStop] = useState("");
  const [execDate, setExecDate] = useState("");
  const [execTime, setExecTime] = useState("");
  const [sessionMode, setSessionMode] = useState<"auto" | "manual">("auto");
  const [manualSession, setManualSession] = useState<string>("");
  const [dstDisambiguation, setDstDisambiguation] = useState<"earlier" | "later">("earlier");

  useEffect(() => {
    if (!tradeId) {
      setTrade(null);
      return;
    }
    setLoading(true);
    fetch(`/api/trades/${tradeId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) {
          toast.error("Failed to load trade.");
          onClose();
          return;
        }
        setTrade(data);
        setActualEntry(data.plannedEntryPrice ?? "");
        setActualQty(data.positionSize ?? "1");
        const now = new Date();
        const zoned = getZonedDateTimeParts(now, appTimezone);
        setExecDate(zoned ? zoned.dateStr : now.toISOString().slice(0, 10));
        setExecTime(zoned ? zoned.timeStr : now.toTimeString().slice(0, 5));
        setSessionMode("auto");
        setManualSession(data.session ?? "");
        setDstDisambiguation("earlier");
      })
      .catch(() => {
        toast.error("Network error loading trade.");
        onClose();
      })
      .finally(() => setLoading(false));
  }, [tradeId, onClose, appTimezone]);

  const zonedExec = useMemo(
    () => zonedDateTimeToUtc(execDate, execTime, appTimezone, dstDisambiguation),
    [execDate, execTime, appTimezone, dstDisambiguation],
  );
  const execTimezoneLabel = useMemo(
    () => formatTimezoneDisplayLabel(appTimezone, zonedExec.instant ?? new Date()),
    [appTimezone, zonedExec.instant],
  );
  const autoSessionInfo = useMemo(() => {
    if (!zonedExec.instant) return null;
    return classifyTradingSession(zonedExec.instant, { market: trade?.market ?? null });
  }, [zonedExec.instant, trade?.market]);
  const effectiveSession =
    sessionMode === "manual" ? manualSession : (autoSessionInfo?.session ?? "");

  async function handleExecute() {
    if (!trade) return;
    if (!actualEntry || parseFloat(actualEntry) <= 0) {
      toast.error("Please enter a valid entry price.");
      return;
    }
    if (!actualQty || parseFloat(actualQty) <= 0) {
      toast.error("Please enter a valid quantity.");
      return;
    }
    if (!zonedExec.ok || !zonedExec.instant) {
      toast.error(zonedExec.message ?? "Please enter a valid execution date and time.");
      return;
    }

    setSaving(true);
    try {
      const execTimestamp = zonedExec.instant.toISOString();

      let existingSetup: Record<string, unknown> = {};
      try {
        if (trade.setupJson) existingSetup = JSON.parse(trade.setupJson);
      } catch {}
      const preservedPlannedSession =
        (existingSetup.plannedSession as string | undefined) ?? trade.session ?? null;

      // Build entry execution with actual values
      const entryExecution = {
        kind: "entry",
        price: actualEntry,
        quantity: actualQty,
        timestamp: execTimestamp,
      };

      const res = await fetch(`/api/trades/${trade.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          executions: [entryExecution],
          status: "open",
          outcome: "pending",
          entryTime: execTimestamp,
          tradingTimezone: appTimezone,
          session: effectiveSession || null,
          setup: {
            ...existingSetup,
            ...(preservedPlannedSession ? { plannedSession: preservedPlannedSession } : {}),
            _sessionMode: sessionMode,
            _actualExecutionSession: effectiveSession || null,
            session: effectiveSession || null,
          },
          ...(initialStop.trim() ? { initialStopPrice: initialStop.trim() } : {}),
        }),
      });

      const updated = await res.json().catch(() => null);
      if (!res.ok || !updated) {
        toast.error(updated?.error ?? "Failed to execute trade.");
        setSaving(false);
        return;
      }

      // Immediately reconcile caches with authoritative server record and close dialog cleanly
      qc.setQueryData(["trade", trade.id], updated);
      qc.setQueriesData({ queryKey: ["trades"] }, (old: any) => optimisticUpdate(old, trade.id, updated));
      qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) => optimisticUpdate(old, trade.id, updated));
      qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) => optimisticUpdate(old, trade.id, updated));

      toast.success("Trade executed — now open.");
      setSaving(false);
      onClose();

      // Synchronize dependent aggregates cleanly in background
      void Promise.all([
        qc.invalidateQueries({ queryKey: ["trades"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["analytics"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["calendar"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["prop-challenges"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["trade", trade.id], refetchType: "active" }),
      ]).catch(() => {});
    } catch {
      toast.error("Network error while executing trade.");
      setSaving(false);
    }
  }

  const open = !!tradeId;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Play className="h-4 w-4" />
            Execute Trade
            {trade && (
              <Badge variant="outline" className="text-[10px] uppercase">
                {trade.instrumentSymbol}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {loading || !trade ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto scroll-thin space-y-4">
            {/* Planned values summary */}
            <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">
                Planned Values
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Direction:</span>
                  <span className={cn("font-semibold", trade.direction === "long" ? "text-profit" : "text-loss")}>
                    {trade.direction === "long" ? "Long" : "Short"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Planned Entry:</span>
                  <span className="font-semibold tabular-nums">{trade.plannedEntryPrice ?? "—"}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Stop:</span>
                  <span className="font-semibold tabular-nums">{trade.plannedStopPrice ?? "—"}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Target:</span>
                  <span className="font-semibold tabular-nums">{trade.plannedTargetPrice ?? "—"}</span>
                </div>
                {trade.strategy?.name && (
                  <div className="flex justify-between col-span-2">
                    <span className="text-muted-foreground">Strategy:</span>
                    <span className="font-semibold">{trade.strategy.name}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Actual execution fields */}
            <div className="space-y-3">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Actual Execution
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Actual Entry Price *</Label>
                  <Input
                    type="number"
                    step="any"
                    value={actualEntry}
                    onChange={(e) => setActualEntry(e.target.value)}
                    placeholder="0.00"
                    className="h-9 text-sm"
                    autoFocus
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Quantity *</Label>
                  <Input
                    type="number"
                    step="any"
                    value={actualQty}
                    onChange={(e) => setActualQty(e.target.value)}
                    placeholder="1"
                    className="h-9 text-sm"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold">Initial Protective Stop</Label>
                  {trade.plannedStopPrice && (
                    <button
                      type="button"
                      onClick={() => setInitialStop(String(trade.plannedStopPrice))}
                      className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      Use Planned ({trade.plannedStopPrice})
                    </button>
                  )}
                </div>
                <Input
                  type="number"
                  step="any"
                  value={initialStop}
                  onChange={(e) => setInitialStop(e.target.value)}
                  placeholder="Optional — leave blank if unknown (keeps Actual R unavailable)"
                  className="h-9 text-sm font-mono"
                />
              </div>
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <Label className="text-xs font-semibold">
                    Execution Time — <span className="font-mono text-primary">{execTimezoneLabel}</span>
                  </Label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Execution Date</Label>
                    <Input
                      type="date"
                      value={execDate}
                      onChange={(e) => setExecDate(e.target.value)}
                      className="h-9 text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Execution Time</Label>
                    <Input
                      type="time"
                      value={execTime}
                      onChange={(e) => setExecTime(e.target.value)}
                      className="h-9 text-sm"
                    />
                  </div>
                </div>
                {zonedExec.status === "nonexistent" && (
                  <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                    {zonedExec.message}
                  </div>
                )}
                {zonedExec.status === "ambiguous" && zonedExec.candidates.length > 1 && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300 space-y-1">
                    <div>{zonedExec.message}</div>
                    <div className="flex flex-wrap gap-1">
                      {zonedExec.candidates.map((cand, idx) => {
                        const val = idx === 0 ? "earlier" : "later";
                        return (
                          <button
                            key={cand.iso}
                            type="button"
                            onClick={() => setDstDisambiguation(val)}
                            className={cn(
                              "px-2 py-0.5 rounded border text-[10px]",
                              dstDisambiguation === val
                                ? "bg-amber-500 text-white border-amber-600"
                                : "bg-background text-foreground border-border",
                            )}
                          >
                            {cand.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold">Actual Execution Session</Label>
                  {sessionMode === "manual" ? (
                    <button
                      type="button"
                      onClick={() => setSessionMode("auto")}
                      className="text-[10px] underline text-primary cursor-pointer"
                    >
                      Manual override · Reset to Auto
                    </button>
                  ) : (
                    <Badge variant="secondary" className="text-[10px] h-5 px-1.5 font-normal">
                      {autoSessionInfo?.applicable ? "Auto-detected" : "24/7 Market"}
                    </Badge>
                  )}
                </div>
                <Select
                  value={effectiveSession || "__none"}
                  onValueChange={(v) => {
                    setSessionMode("manual");
                    setManualSession(v === "__none" ? "" : v);
                  }}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="No session" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No session (24/7 / Unspecified)</SelectItem>
                    {CANONICAL_SESSIONS.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

          </div>
        )}

        {/* Footer */}
        <div className="flex justify-between gap-2 border-t border-border pt-3">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <ActionButton
            size="sm"
            pending={saving}
            pendingLabel="Starting…"
            icon={<Play className="h-4 w-4" />}
            onClick={handleExecute}
            disabled={loading || !trade}
          >
            Start Trade
          </ActionButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
