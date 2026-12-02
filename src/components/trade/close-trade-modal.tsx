"use client";

import { useEffect, useState, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Loader2, X, Check } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatSignedCents, formatR, toCents } from "@/lib/money";
import { dToNumber } from "@/lib/decimal";
import { useQueryClient } from "@tanstack/react-query";
import { calculateTradeMetrics } from "@/lib/financial-engine";
import { resolveInstrument } from "@/lib/instrument-catalog";
import {
  estimateCloseExitPreview,
  parseInitialRiskSnapshot,
  resolveQuoteToAccountConversion,
  toInstrumentEconomics,
} from "@/lib/instrument-bridge";
import {
  optimisticUpdate,
  notifyOptimisticFailure,
} from "@/lib/optimistic";
import { TradeOutcomeSelector } from "@/components/trade/trade-outcome-selector";
import {
  checkOutcomeConflict,
  computePositionExposure,
  inferOutcomeFromPnlCents,
  type TradeOutcomeSelection,
} from "@/lib/trade-outcome";
import { useAppTimezone } from "@/lib/use-app-timezone";
import {
  formatTimezoneDisplayLabel,
  getZonedDateTimeParts,
  zonedDateTimeToUtc,
} from "@/lib/trading-session";

interface CloseTradeModalProps {
  tradeId: string | null;
  onClose: () => void;
}

interface TradeData {
  id: string;
  instrumentSymbol: string;
  direction: string;
  status: string;
  positionSize: string | null;
  entryPriceAvg: string | null;
  plannedEntryPrice: string | null;
  plannedStopPrice: string | null;
  plannedTargetPrice: string | null;
  plannedRiskAmountCents: number | null;
  setupJson?: string | null;
  netPnlCents: number;
  actualR: string | null;
  feesCents: number;
  commissionCents: number;
  swapCents: number;
  slippageCents: number;
  entryTime: string | null;
  executions: { id: string; kind: string; price: string; quantity: string; timestamp?: string }[];
  account: { currency: string } | null;
}

export function CloseTradeModal({ tradeId, onClose }: CloseTradeModalProps) {
  const qc = useQueryClient();
  const { timezone: appTimezone } = useAppTimezone();
  const [trade, setTrade] = useState<TradeData | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Form fields
  const [exitPrice, setExitPrice] = useState("");
  const [exitQty, setExitQty] = useState("");
  const [exitDate, setExitDate] = useState("");
  const [exitTime, setExitTime] = useState("");
  const [dstDisambiguation, setDstDisambiguation] = useState<"earlier" | "later">("earlier");
  const [initialStop, setInitialStop] = useState("");
  const [fees, setFees] = useState("0");
  const [commission, setCommission] = useState("0");
  const [swap, setSwap] = useState("0");
  const [slippage, setSlippage] = useState("0");
  const [notes, setNotes] = useState("");
  const [selectedOutcome, setSelectedOutcome] = useState<TradeOutcomeSelection>("pending");
  const [outcomeTouched, setOutcomeTouched] = useState(false);

  useEffect(() => {
    if (!tradeId) {
      setTrade(null);
      setOutcomeTouched(false);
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
        // Pre-fill form in configured application timezone
        const now = new Date();
        const zoned = getZonedDateTimeParts(now, appTimezone);
        setExitDate(zoned ? zoned.dateStr : now.toISOString().slice(0, 10));
        setExitTime(zoned ? zoned.timeStr : now.toTimeString().slice(0, 5));
        setDstDisambiguation("earlier");
        setInitialStop("");
        setFees(String(data.feesCents ? (data.feesCents / 100).toFixed(2) : "0"));
        setCommission(String(data.commissionCents ? (data.commissionCents / 100).toFixed(2) : "0"));
        setSwap(String(data.swapCents ? (data.swapCents / 100).toFixed(2) : "0"));
        setSlippage(String(data.slippageCents ? (data.slippageCents / 100).toFixed(2) : "0"));

        // Calculate remaining quantity from existing exits
        const entryFills = (data.executions || []).filter((e: any) => e.kind === "entry");
        const exitFills = (data.executions || []).filter((e: any) => e.kind === "exit");
        const totalEntry = entryFills.reduce((s: number, e: any) => s + parseFloat(e.quantity || "0"), 0);
        const totalExit = exitFills.reduce((s: number, e: any) => s + parseFloat(e.quantity || "0"), 0);
        const remaining = totalEntry - totalExit;
        setExitQty(String(remaining > 0 ? remaining : totalEntry));
      })
      .catch(() => {
        toast.error("Network error loading trade.");
        onClose();
      })
      .finally(() => setLoading(false));
  }, [tradeId, onClose, appTimezone]);

  const zonedExit = useMemo(
    () => zonedDateTimeToUtc(exitDate, exitTime, appTimezone, dstDisambiguation),
    [exitDate, exitTime, appTimezone, dstDisambiguation],
  );
  const exitTimezoneLabel = useMemo(
    () => formatTimezoneDisplayLabel(appTimezone, zonedExit.instant ?? new Date()),
    [appTimezone, zonedExit.instant],
  );

  // Live summary calculations using canonical exposure + aggregate executions
  const summary = useMemo(() => {
    if (!trade) return null;

    const entryPrice = trade.entryPriceAvg ?? trade.plannedEntryPrice;
    const exPrice = parseFloat(exitPrice) || 0;
    const qty = parseFloat(exitQty) || 0;
    const currentExecs = (trade.executions || []).map((e) => ({
      kind: e.kind as "entry" | "exit",
      price: String(e.price),
      quantity: String(e.quantity),
    }));
    const exposureBefore = computePositionExposure(currentExecs, trade.positionSize);
    const nextExecs = [
      ...currentExecs,
      ...(qty > 0 && exPrice > 0
        ? [{ kind: "exit" as const, price: String(exitPrice), quantity: String(exitQty) }]
        : []),
    ];
    const exposureAfter = computePositionExposure(nextExecs, trade.positionSize);

    const remainingBefore = Number(exposureBefore.remainingQuantity) || 0;
    const remainingAfter = Number(exposureAfter.remainingQuantity) || 0;
    const isFullClose = !exposureAfter.isOverClosed && remainingAfter <= 0.000001;

    const initialRiskSnapshot = parseInitialRiskSnapshot(trade.setupJson);
    const effectiveStopForPreview =
      initialRiskSnapshot?.initialStopPrice ?? (initialStop.trim() || null);

    // Preview for THIS exit slice
    const slicePreview = estimateCloseExitPreview({
      direction: trade.direction,
      entryPrice,
      exitPrice: exPrice,
      quantity: qty,
      instrumentSymbol: trade.instrumentSymbol,
      accountCurrency: trade.account?.currency,
      actualInitialRiskCents: initialRiskSnapshot?.initialRiskAccountCents ?? null,
      plannedRiskAmountCents: trade.plannedRiskAmountCents,
      requireStrictInitialRisk: true,
      feesCents: toCents(fees || "0"),
      commissionCents: toCents(commission || "0"),
      swapCents: toCents(swap || "0"),
      slippageCents: toCents(slippage || "0"),
    });

    // Aggregate realized P&L and Initial Risk across ALL exits (prior + this slice)
    let aggregatePnlCents = slicePreview.estimatedPnlCents;
    let aggregateRCents: string | null = null;
    let resolvedActualInitialRiskCents: number | null =
      initialRiskSnapshot?.initialRiskAccountCents ?? null;
    try {
      const instr = resolveInstrument(trade.instrumentSymbol);
      const acctCurr = trade.account?.currency ?? "USD";
      const econ = toInstrumentEconomics(instr, acctCurr);
      const fx = resolveQuoteToAccountConversion(econ.quoteCurrency, acctCurr);
      if (fx.conversionRate != null) {
        const agg = calculateTradeMetrics({
          direction: trade.direction as "long" | "short",
          instrument: econ,
          accountCurrency: acctCurr,
          plannedEntryPrice: trade.plannedEntryPrice,
          plannedStopPrice: trade.plannedStopPrice,
          plannedTargetPrice: trade.plannedTargetPrice,
          plannedQuantity: exposureBefore.initialQuantity,
          actualStopPrice: effectiveStopForPreview,
          requireActualStopForR: true,
          fills: nextExecs,
          feesCents: toCents(fees || "0"),
          commissionCents: toCents(commission || "0"),
          swapCents: toCents(swap || "0"),
          slippageCents: toCents(slippage || "0"),
          conversionRate: fx.conversionRate,
          conversionDirection: fx.conversionDirection,
        });
        aggregatePnlCents = agg.convertedNetPnlCents ?? agg.netPnlNativeCents;
        if (resolvedActualInitialRiskCents == null) {
          resolvedActualInitialRiskCents = agg.convertedActualInitialRiskCents ?? null;
        }
        aggregateRCents =
          initialRiskSnapshot && initialRiskSnapshot.initialRiskAccountCents > 0
            ? (aggregatePnlCents / initialRiskSnapshot.initialRiskAccountCents).toFixed(4).replace(/\.?0+$/, "")
            : agg.actualR;
      }
    } catch {}

    return {
      entryPrice: entryPrice ?? "—",
      exitPrice: exPrice || "—",
      qty,
      initialQty: Number(exposureBefore.initialQuantity) || 0,
      alreadyClosedQty: Number(exposureBefore.closedQuantity) || 0,
      remainingBefore,
      remainingAfter,
      overClosed: exposureAfter.isOverClosed,
      isFullClose,
      slicePnlCents: slicePreview.estimatedPnlCents,
      estimatedPnlCents: aggregatePnlCents,
      estimatedPnl: aggregatePnlCents / 100,
      estimatedR: aggregateRCents != null ? parseFloat(aggregateRCents) : slicePreview.estimatedR,
      estimatedRAvailable: aggregateRCents != null || slicePreview.estimatedRAvailable,
      actualInitialRiskCents: resolvedActualInitialRiskCents,
      accountCurrency: slicePreview.accountCurrency,
      conversionUnavailable: slicePreview.conversionUnavailable,
      isUnverifiedEconomics: slicePreview.isUnverifiedEconomics,
      fxRateSource: slicePreview.fxRateSource,
      fxRateEffectiveDate: slicePreview.fxRateEffectiveDate,
      direction: trade.direction,
      symbol: trade.instrumentSymbol,
    };
  }, [trade, exitPrice, exitQty, initialStop, fees, commission, swap, slippage]);

  // Keep outcome synchronized with lifecycle: Partially Closed -> Pending; Full Close -> aggregate P&L inference
  useEffect(() => {
    if (!summary) return;
    if (!summary.isFullClose) {
      setSelectedOutcome("pending");
      return;
    }
    if (!outcomeTouched) {
      setSelectedOutcome(inferOutcomeFromPnlCents(summary.estimatedPnlCents));
    }
  }, [summary?.isFullClose, summary?.estimatedPnlCents, outcomeTouched]);

  const outcomeConflict = useMemo(() => {
    if (!summary) return { valid: true, error: null, warning: null };
    return checkOutcomeConflict({
      lifecycle: summary.isFullClose ? "closed" : "partial",
      selectedOutcome,
      hasRealizedPnl: Boolean(exitPrice && parseFloat(exitPrice) > 0),
      realizedNetPnlCents: summary.estimatedPnlCents,
      economicsTrusted: !summary.isUnverifiedEconomics,
      isEstimated: summary.fxRateSource === "benchmark",
      currencyCode: summary.accountCurrency,
      isPartialExit: !summary.isFullClose,
    });
  }, [summary, selectedOutcome, exitPrice]);

  async function handleSubmit() {
    if (!trade || !summary || saving) return;

    // Validation
    if (!exitPrice || parseFloat(exitPrice) <= 0) {
      toast.error("Please enter a valid exit price.");
      return;
    }
    if (!exitQty || parseFloat(exitQty) <= 0) {
      toast.error("Please enter a valid quantity.");
      return;
    }
    if (summary.overClosed) {
      toast.error("Exit quantity exceeds remaining open position.");
      return;
    }
    if (!outcomeConflict.valid && outcomeConflict.error) {
      toast.error(outcomeConflict.error);
      return;
    }
    if (!zonedExit.ok || !zonedExit.instant) {
      toast.error(zonedExit.message ?? "Please enter a valid exit date and time.");
      return;
    }

    setSaving(true);
    // Snapshot caches for rollback on rejection
    const prevTrade = qc.getQueryData(["trade", trade.id]);
    const prevTrades = qc.getQueriesData({ queryKey: ["trades"] });
    const prevTradesLog = qc.getQueriesData({ queryKey: ["trades-log"] });
    const prevRecentTrades = qc.getQueriesData({ queryKey: ["dashboard-recent-trades"] });

    try {
      // Build exit execution
      const exitTimestamp = zonedExit.instant.toISOString();
      const newExit = {
        kind: "exit",
        price: exitPrice,
        quantity: exitQty,
        timestamp: exitTimestamp,
        notes: notes || undefined,
      };

      // Merge with existing executions (preserving each prior execution's own timestamp!)
      const existingExecs = (trade.executions || []).map((e) => ({
        kind: e.kind,
        price: e.price,
        quantity: e.quantity,
        timestamp: e.timestamp || trade.entryTime || new Date().toISOString(),
        notes: undefined,
      }));

      const allExecutions = [...existingExecs, newExit];

      const payload: Record<string, unknown> = {
        executions: allExecutions,
        status: summary.isFullClose ? "closed" : "partial",
        outcome: summary.isFullClose ? selectedOutcome : "pending",
        feesCents: toCents(fees || "0"),
        commissionCents: toCents(commission || "0"),
        swapCents: toCents(swap || "0"),
        slippageCents: toCents(slippage || "0"),
        exitTime: exitTimestamp,
      };

      // If closing/exiting and trade didn't have an initial risk snapshot yet, allow user-confirmed initial protective stop
      const existingRiskSnapshot = parseInitialRiskSnapshot(trade.setupJson);
      if (!existingRiskSnapshot && initialStop.trim()) {
        payload.initialStopPrice = initialStop.trim();
        payload.actualStopPrice = initialStop.trim();
      }

      // Optimistic preview update while API executes
      const optimisticPatch = {
        status: summary.isFullClose ? selectedOutcome : "partial",
        exitPriceAvg: String(summary.exitPrice),
        exitTime: exitTimestamp,
        netPnlCents: summary.isUnverifiedEconomics ? 0 : summary.estimatedPnlCents,
        actualR:
          summary.isFullClose && !summary.isUnverifiedEconomics && summary.estimatedRAvailable
            ? String(summary.estimatedR)
            : null,
        executions: allExecutions,
        updatedAt: new Date().toISOString(),
      };

      qc.setQueryData(["trade", trade.id], (old: any) =>
        old ? { ...old, ...optimisticPatch } : old
      );
      qc.setQueriesData({ queryKey: ["trades"] }, (old: any) =>
        optimisticUpdate(old, trade.id, optimisticPatch)
      );
      qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) =>
        optimisticUpdate(old, trade.id, optimisticPatch)
      );
      qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) =>
        optimisticUpdate(old, trade.id, optimisticPatch)
      );

      const res = await fetch(`/api/trades/${trade.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const updatedData = await res.json().catch(() => null);
      if (!res.ok || !updatedData) {
        throw new Error(updatedData?.error ?? "Failed to close trade.");
      }

      // Reconcile caches with authoritative server record immediately
      qc.setQueryData(["trade", trade.id], updatedData);
      qc.setQueriesData({ queryKey: ["trades"] }, (old: any) =>
        optimisticUpdate(old, trade.id, updatedData)
      );
      qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) =>
        optimisticUpdate(old, trade.id, updatedData)
      );
      qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) =>
        optimisticUpdate(old, trade.id, updatedData)
      );

      toast.success(summary.isFullClose ? "Trade closed." : "Partial exit recorded.");
      onClose();

      // Refresh aggregates in background (active + keep-alive views)
      Promise.all([
        qc.invalidateQueries({ queryKey: ["trades"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["analytics"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["strategies"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["strategy"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["calendar"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["prop-challenges"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["trade", trade.id], refetchType: "all" }),
      ]).catch(() => {});
    } catch (err: any) {
      if (prevTrade) qc.setQueryData(["trade", trade.id], prevTrade);
      for (const [k, v] of prevTrades) qc.setQueryData(k, v);
      for (const [k, v] of prevTradesLog) qc.setQueryData(k, v);
      for (const [k, v] of prevRecentTrades) qc.setQueryData(k, v);
      notifyOptimisticFailure(err, "Failed to close trade.");
    } finally {
      setSaving(false);
    }
  }

  const open = !!tradeId;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Close Trade
            {trade && (
              <Badge variant="outline" className="text-[10px] uppercase">
                {trade.instrumentSymbol}
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription>
            {summary?.isFullClose
              ? "Close the full remaining position."
              : "Record a partial exit. The trade stays open until fully closed."}
          </DialogDescription>
        </DialogHeader>

        {loading || !trade ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto scroll-thin space-y-4">
            {/* Position summary */}
            <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-muted/30 p-3">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Direction</div>
                <div className={cn("text-sm font-semibold", trade.direction === "long" ? "text-profit" : "text-loss")}>
                  {trade.direction === "long" ? "Long" : "Short"}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Entry Price</div>
                <div className="text-sm font-semibold tabular-nums">{summary?.entryPrice}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Remaining Qty</div>
                <div className="text-sm font-semibold tabular-nums">{summary?.remainingBefore ?? "—"}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Risk Amount</div>
                <div className="text-sm font-semibold tabular-nums">
                  {trade.plannedRiskAmountCents ? formatSignedCents(trade.plannedRiskAmountCents).text : "—"}
                </div>
              </div>
            </div>

            {/* Exit fields */}
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Exit Price *</Label>
                  <Input
                    type="number"
                    step="any"
                    value={exitPrice}
                    onChange={(e) => setExitPrice(e.target.value)}
                    placeholder="0.00"
                    className="h-9 text-sm"
                    autoFocus
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Quantity to Close *</Label>
                  <Input
                    type="number"
                    step="any"
                    value={exitQty}
                    onChange={(e) => setExitQty(e.target.value)}
                    placeholder="0"
                    className="h-9 text-sm"
                  />
                  {summary && summary.remainingAfter > 0 && (
                    <p className="text-[10px] text-warning">
                      Partial: {summary.remainingAfter} remaining
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-semibold">
                  Exit Time — <span className="font-mono text-primary">{exitTimezoneLabel}</span>
                </Label>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Exit Date</Label>
                    <Input
                      type="date"
                      value={exitDate}
                      onChange={(e) => setExitDate(e.target.value)}
                      className="h-9 text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Exit Time</Label>
                    <Input
                      type="time"
                      value={exitTime}
                      onChange={(e) => setExitTime(e.target.value)}
                      className="h-9 text-sm"
                    />
                  </div>
                </div>
                {zonedExit.status === "nonexistent" && (
                  <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                    {zonedExit.message}
                  </div>
                )}
                {zonedExit.status === "ambiguous" && zonedExit.candidates.length > 1 && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300 space-y-1">
                    <div>{zonedExit.message}</div>
                    <div className="flex flex-wrap gap-1">
                      {zonedExit.candidates.map((cand, idx) => {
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

              {/* Initial Protective Stop (when no immutable snapshot exists yet) */}
              {!parseInitialRiskSnapshot(trade.setupJson) && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-xs font-semibold">
                      Initial Protective Stop <span className="font-normal text-muted-foreground">(unlocks Actual R)</span>
                    </Label>
                    {trade.plannedStopPrice && (
                      <button
                        type="button"
                        onClick={() => setInitialStop(String(trade.plannedStopPrice))}
                        className="text-[10px] px-2 py-0.5 rounded border border-amber-500/40 bg-background hover:bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium cursor-pointer"
                      >
                        Use Planned SL ({trade.plannedStopPrice})
                      </button>
                    )}
                  </div>
                  <Input
                    type="number"
                    step="any"
                    value={initialStop}
                    onChange={(e) => setInitialStop(e.target.value)}
                    placeholder={
                      trade.plannedStopPrice
                        ? `Enter actual initial stop or click Use Planned SL (${trade.plannedStopPrice})`
                        : "Enter actual initial protective stop price"
                    }
                    className="h-8 text-xs font-mono"
                  />
                  {!initialStop.trim() && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      No initial stop snapshot was locked at entry. Without confirming it here, Actual R will save as Unavailable.
                    </p>
                  )}
                </div>
              )}

              {/* Costs */}
              <div className="rounded-md border border-border p-3 space-y-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Costs (optional)
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-0.5">
                    <Label className="text-[11px] text-muted-foreground">Fees ($)</Label>
                    <Input type="number" step="0.01" value={fees} onChange={(e) => setFees(e.target.value)} className="h-8 text-xs" />
                  </div>
                  <div className="space-y-0.5">
                    <Label className="text-[11px] text-muted-foreground">Commission ($)</Label>
                    <Input type="number" step="0.01" value={commission} onChange={(e) => setCommission(e.target.value)} className="h-8 text-xs" />
                  </div>
                  <div className="space-y-0.5">
                    <Label className="text-[11px] text-muted-foreground">Swap ($)</Label>
                    <Input type="number" step="0.01" value={swap} onChange={(e) => setSwap(e.target.value)} className="h-8 text-xs" />
                  </div>
                  <div className="space-y-0.5">
                    <Label className="text-[11px] text-muted-foreground">Slippage ($)</Label>
                    <Input type="number" step="0.01" value={slippage} onChange={(e) => setSlippage(e.target.value)} className="h-8 text-xs" />
                  </div>
                </div>
              </div>

              {/* Trade Outcome Selection */}
              {summary && (
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">
                    Trade Outcome <span className="font-normal text-muted-foreground">(confirmed against realized P&amp;L)</span>
                  </Label>
                  <TradeOutcomeSelector
                    value={summary.isFullClose ? selectedOutcome : "pending"}
                    onChange={(val) => {
                      setOutcomeTouched(true);
                      setSelectedOutcome(val);
                    }}
                    lifecycle={summary.isFullClose ? "closed" : "partial"}
                    hasRealizedPnl={Boolean(exitPrice && parseFloat(exitPrice) > 0)}
                    realizedNetPnlCents={summary.estimatedPnlCents}
                    economicsTrusted={!summary.isUnverifiedEconomics}
                    isEstimated={summary.fxRateSource === "benchmark"}
                    currencyCode={summary.accountCurrency}
                    isPartialExit={!summary.isFullClose}
                    onApplyCalculatedOutcome={(calcOut) => {
                      setOutcomeTouched(true);
                      setSelectedOutcome(calcOut);
                    }}
                    compact
                  />
                </div>
              )}

              {/* Notes */}
              <div className="space-y-1">
                <Label className="text-xs font-semibold">Exit Notes</Label>
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Why did you close this trade? What happened?"
                  rows={2}
                  className="resize-none text-sm"
                />
              </div>
            </div>

            {/* Live summary */}
            {summary && (
              <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Live Summary
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Exit Price:</span>
                    <span className="font-semibold tabular-nums">{summary.exitPrice}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Quantity:</span>
                    <span className="font-semibold tabular-nums">{summary.qty}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">
                      Est. P&L{summary.isUnverifiedEconomics ? " (Unverified)" : ""}:
                    </span>
                    <span className={cn("font-semibold tabular-nums", summary.conversionUnavailable ? "text-amber-600 dark:text-amber-400" : summary.estimatedPnlCents > 0 ? "text-profit" : summary.estimatedPnlCents < 0 ? "text-loss" : "")}>
                      {summary.conversionUnavailable
                        ? "FX Unavailable"
                        : formatSignedCents(summary.estimatedPnlCents, summary.accountCurrency).text}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Est. R:</span>
                    <span className={cn("font-semibold tabular-nums", summary.estimatedRAvailable ? (summary.estimatedR > 0 ? "text-profit" : summary.estimatedR < 0 ? "text-loss" : "") : "text-muted-foreground")}>
                      {summary.estimatedRAvailable ? formatR(String(summary.estimatedR)) : "Unavailable (no initial stop)"}
                    </span>
                  </div>
                  {summary.fxRateSource === "benchmark" && summary.fxRateEffectiveDate && (
                    <div className="col-span-2 text-[10px] text-muted-foreground">
                      Estimated via static benchmark FX ({summary.fxRateEffectiveDate}), not a live broker quote.
                    </div>
                  )}
                  <div className="flex justify-between col-span-2">
                    <span className="text-muted-foreground">Position Accounting:</span>
                    <span className="font-semibold tabular-nums">
                      Initial {summary.initialQty} · Prior Closed {summary.alreadyClosedQty} · Closing {summary.qty} · Remaining {summary.remainingAfter}
                    </span>
                  </div>
                  <div className="flex justify-between col-span-2">
                    <span className="text-muted-foreground">Position Lifecycle:</span>
                    <Badge variant="outline" className={cn("text-[10px]", summary.isFullClose ? "text-profit" : "text-warning")}>
                      {summary.isFullClose ? "CLOSED" : "PARTIALLY CLOSED (final outcome Pending)"}
                    </Badge>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex justify-between gap-2 border-t border-border pt-3">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button size="sm" onClick={handleSubmit} disabled={saving || loading || !trade || !outcomeConflict.valid}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            {summary?.isFullClose ? "Close Trade" : "Record Partial Exit"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
