"use client";

import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatCents, formatR, formatSignedCents } from "@/lib/money";

interface HistoricalRiskModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trade: {
    id: string;
    instrumentSymbol: string;
    direction: string;
    netPnlCents: number;
    actualR?: string | null;
    account?: { currency?: string | null } | null;
  };
  onUpdated?: (updatedTrade: any) => void;
}

type CorrectionMode = "confirm_planned_stop" | "actual_stop_price" | "manual_initial_risk";

export function HistoricalRiskModal({
  open,
  onOpenChange,
  trade,
  onUpdated,
}: HistoricalRiskModalProps) {
  const qc = useQueryClient();
  const currency = trade.account?.currency || "USD";

  const [mode, setMode] = useState<CorrectionMode>("confirm_planned_stop");
  const [confirmPlannedChecked, setConfirmPlannedChecked] = useState(false);
  const [stopPriceInput, setStopPriceInput] = useState("");
  const [manualRiskDollars, setManualRiskDollars] = useState("");
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const diagQuery = useQuery({
    queryKey: ["trade-initial-risk-diag", trade.id],
    queryFn: async () => {
      const res = await fetch(`/api/trades/${trade.id}/initial-risk`, { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to diagnose historical risk");
      return res.json();
    },
    enabled: open && Boolean(trade.id),
    staleTime: 0,
  });

  const assessment = diagQuery.data?.assessment;

  useEffect(() => {
    if (!open || !assessment) return;
    setSubmitError(null);
    setConfirmPlannedChecked(false);
    if (assessment.canConfirmPlannedStop) {
      setMode("confirm_planned_stop");
      setStopPriceInput(assessment.plannedStopPrice || "");
    } else if (assessment.canEnterInitialStop) {
      setMode("actual_stop_price");
      setStopPriceInput(assessment.explicitActualStopFound || "");
    } else {
      setMode("manual_initial_risk");
      setStopPriceInput("");
    }
    setManualRiskDollars("");
  }, [open, assessment?.tradeId, assessment?.canConfirmPlannedStop, assessment?.canEnterInitialStop]);

  // Live server Decimal.js preview when user types a historical initial stop price
  const trimmedStop = stopPriceInput.trim();
  const stopPreviewQuery = useQuery({
    queryKey: ["trade-initial-risk-preview", trade.id, trimmedStop],
    queryFn: async () => {
      const res = await fetch(
        `/api/trades/${trade.id}/initial-risk?stopPrice=${encodeURIComponent(trimmedStop)}`,
        { cache: "no-store" },
      );
      if (!res.ok) return null;
      return res.json();
    },
    enabled: open && mode === "actual_stop_price" && trimmedStop !== "",
    staleTime: 0,
  });

  const manualRiskNum = parseFloat(manualRiskDollars);
  const manualRiskCents =
    Number.isFinite(manualRiskNum) && manualRiskNum > 0
      ? Math.round(manualRiskNum * 100)
      : 0;
  const manualPreviewR =
    manualRiskCents > 0
      ? (trade.netPnlCents / manualRiskCents).toFixed(4).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")
      : null;

  async function handleSubmit() {
    setSubmitError(null);
    if (mode === "confirm_planned_stop" && !confirmPlannedChecked) {
      setSubmitError("Check the confirmation box verifying that the Planned Stop was the Actual Initial Protective Stop.");
      return;
    }
    if (mode === "actual_stop_price" && !trimmedStop) {
      setSubmitError("Enter the actual initial protective stop price.");
      return;
    }
    if (mode === "manual_initial_risk" && manualRiskCents <= 0) {
      setSubmitError("Enter a valid positive risk amount in account currency.");
      return;
    }

    setSaving(true);
    try {
      const payload =
        mode === "confirm_planned_stop"
          ? { mode: "confirm_planned_stop" }
          : mode === "actual_stop_price"
            ? { mode: "actual_stop_price", initialStopPrice: trimmedStop }
            : { mode: "manual_initial_risk", manualInitialRiskCents: manualRiskCents };

      const res = await fetch(`/api/trades/${trade.id}/initial-risk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error || "Failed to save initial risk snapshot");
      }

      if (json?.trade) {
        qc.setQueryData(["trade", trade.id], json.trade);
        onUpdated?.(json.trade);
      }
      qc.invalidateQueries({ queryKey: ["trade", trade.id] });
      qc.invalidateQueries({ queryKey: ["trade-initial-risk-diag", trade.id] });
      qc.invalidateQueries({ queryKey: ["trades"] });
      qc.invalidateQueries({ queryKey: ["trades-log"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"] });
      qc.invalidateQueries({ queryKey: ["analytics"] });

      toast.success(`Initial risk recorded · Actual R = ${formatR(json?.actualR ?? null)}`);
      onOpenChange(false);
    } catch (err: any) {
      setSubmitError(err?.message || "Failed to save initial risk");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Historical Initial Risk Correction
          </DialogTitle>
          <DialogDescription className="text-xs">
            Establish the initial risk when {trade.instrumentSymbol} ({trade.direction.toUpperCase()}) was opened so Actual R = Realized Net P&amp;L ÷ Actual Initial Risk can be locked without altering execution history or Net P&amp;L.
          </DialogDescription>
        </DialogHeader>

        {diagQuery.isLoading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Inspecting execution and stop history...
          </div>
        ) : !assessment ? (
          <div className="py-6 text-xs text-loss">Could not load trade risk diagnosis.</div>
        ) : !assessment.isClosedRealized ? (
          <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Initial Risk Snapshot Unavailable
            </div>
            <p>{assessment.unavailableReason || "This trade cannot lock historical initial risk."}</p>
          </div>
        ) : (
          <div className="space-y-4 text-xs py-1">
            {/* Execution Context Strip */}
            <div className="grid grid-cols-3 gap-2 p-2.5 rounded-lg bg-muted/40 border border-border/60">
              <div>
                <div className="text-[10px] font-mono uppercase text-muted-foreground">Realized Net P&amp;L</div>
                <div
                  className={cn(
                    "font-mono font-bold mt-0.5",
                    trade.netPnlCents > 0 ? "text-profit" : trade.netPnlCents < 0 ? "text-loss" : "text-foreground",
                  )}
                >
                  {formatSignedCents(trade.netPnlCents, currency).text}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-mono uppercase text-muted-foreground">Actual Entry</div>
                <div className="font-mono font-semibold mt-0.5">{assessment.actualEntryPrice || "Unavailable"}</div>
              </div>
              <div>
                <div className="text-[10px] font-mono uppercase text-muted-foreground">Executed Qty</div>
                <div className="font-mono font-semibold mt-0.5">{assessment.actualQuantity || "Unavailable"}</div>
              </div>
            </div>

            {/* Mode Selector */}
            <div className="flex flex-wrap gap-1.5">
              {assessment.canConfirmPlannedStop && (
                <button
                  type="button"
                  onClick={() => {
                    setMode("confirm_planned_stop");
                    setSubmitError(null);
                  }}
                  className={cn(
                    "px-2.5 py-1.5 rounded-md border text-xs font-medium cursor-pointer transition-colors",
                    mode === "confirm_planned_stop"
                      ? "bg-primary/15 border-primary text-primary"
                      : "bg-muted/30 border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  Confirm Planned SL
                </button>
              )}
              {assessment.canEnterInitialStop && (
                <button
                  type="button"
                  onClick={() => {
                    setMode("actual_stop_price");
                    setSubmitError(null);
                  }}
                  className={cn(
                    "px-2.5 py-1.5 rounded-md border text-xs font-medium cursor-pointer transition-colors",
                    mode === "actual_stop_price"
                      ? "bg-primary/15 border-primary text-primary"
                      : "bg-muted/30 border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  Enter Actual Stop
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setMode("manual_initial_risk");
                  setSubmitError(null);
                }}
                className={cn(
                  "px-2.5 py-1.5 rounded-md border text-xs font-medium cursor-pointer transition-colors",
                  mode === "manual_initial_risk"
                    ? "bg-primary/15 border-primary text-primary"
                    : "bg-muted/30 border-border text-muted-foreground hover:text-foreground",
                )}
              >
                Manual Risk ({currency})
              </button>
            </div>

            {/* Mode 1: Confirm Planned Stop */}
            {mode === "confirm_planned_stop" && assessment.plannedStopPreview && (
              <div className="space-y-3 p-3 rounded-xl border border-border bg-card">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">Planned Stop Confirmation</span>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    Stop: {assessment.plannedStopPreview.initialStopPrice}
                  </Badge>
                </div>

                {assessment.plannedStopPreview.differsFromPlannedEntryOrQty && (
                  <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-700 dark:text-amber-300">
                    Note: Actual Entry or Executed Qty differs from the original Plan. Initial Risk below uses your actual entry ({assessment.plannedStopPreview.actualEntryPrice}) and executed quantity ({assessment.plannedStopPreview.actualQuantity}).
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5 p-2.5 rounded-lg bg-muted/40">
                  <div>
                    <div className="text-[10px] font-mono uppercase text-muted-foreground">Calculated Initial Risk</div>
                    <div className="font-mono font-bold text-sm text-foreground mt-0.5">
                      {formatCents(assessment.plannedStopPreview.initialRiskAccountCents, currency)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-mono uppercase text-muted-foreground">Resulting Actual R</div>
                    <div
                      className={cn(
                        "font-mono font-bold text-sm mt-0.5",
                        Number(assessment.plannedStopPreview.previewActualR) > 0
                          ? "text-profit"
                          : Number(assessment.plannedStopPreview.previewActualR) < 0
                            ? "text-loss"
                            : "text-foreground",
                      )}
                    >
                      {formatR(assessment.plannedStopPreview.previewActualR)}
                    </div>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer pt-1">
                  <Checkbox
                    checked={confirmPlannedChecked}
                    onCheckedChange={(v) => setConfirmPlannedChecked(Boolean(v))}
                    className="mt-0.5"
                  />
                  <span className="text-[11px] text-foreground leading-relaxed">
                    I confirm that <strong>{assessment.plannedStopPreview.initialStopPrice}</strong> was my actual initial protective stop-loss when entering this position (not a later trailing or breakeven stop).
                  </span>
                </label>
              </div>
            )}

            {/* Mode 2: Enter Historical Actual Initial Stop */}
            {mode === "actual_stop_price" && (
              <div className="space-y-3 p-3 rounded-xl border border-border bg-card">
                <div className="space-y-1.5">
                  <Label htmlFor="hist-initial-stop">Actual Initial Protective Stop Price</Label>
                  <Input
                    id="hist-initial-stop"
                    type="number"
                    step="any"
                    value={stopPriceInput}
                    onChange={(e) => setStopPriceInput(e.target.value)}
                    placeholder={
                      trade.direction === "short"
                        ? `Above entry (${assessment.actualEntryPrice})`
                        : `Below entry (${assessment.actualEntryPrice})`
                    }
                    className="h-9 font-mono"
                  />
                </div>

                {stopPreviewQuery.data?.stopPreviewError && (
                  <p className="text-[11px] text-loss">{stopPreviewQuery.data.stopPreviewError}</p>
                )}

                {stopPreviewQuery.data?.stopPreview && (
                  <div className="grid grid-cols-2 gap-2.5 p-2.5 rounded-lg bg-muted/40">
                    <div>
                      <div className="text-[10px] font-mono uppercase text-muted-foreground">Calculated Initial Risk</div>
                      <div className="font-mono font-bold text-sm text-foreground mt-0.5">
                        {formatCents(stopPreviewQuery.data.stopPreview.initialRiskAccountCents, currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-mono uppercase text-muted-foreground">Resulting Actual R</div>
                      <div
                        className={cn(
                          "font-mono font-bold text-sm mt-0.5",
                          Number(stopPreviewQuery.data.stopPreview.previewActualR) > 0
                            ? "text-profit"
                            : Number(stopPreviewQuery.data.stopPreview.previewActualR) < 0
                              ? "text-loss"
                              : "text-foreground",
                        )}
                      >
                        {formatR(stopPreviewQuery.data.stopPreview.previewActualR)}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Mode 3: User-Entered Manual Initial Risk */}
            {mode === "manual_initial_risk" && (
              <div className="space-y-3 p-3 rounded-xl border border-border bg-card">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="hist-manual-risk">Actual Initial Risk ({currency})</Label>
                  <Badge variant="secondary" className="text-[10px]">
                    User Entered Provenance
                  </Badge>
                </div>
                <Input
                  id="hist-manual-risk"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={manualRiskDollars}
                  onChange={(e) => setManualRiskDollars(e.target.value)}
                  placeholder="e.g. 500.00"
                  className="h-9 font-mono"
                />
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  Recorded explicitly as <strong>User Entered</strong> historical risk without stop-price execution verification.
                </p>

                {manualRiskCents > 0 && (
                  <div className="grid grid-cols-2 gap-2.5 p-2.5 rounded-lg bg-muted/40">
                    <div>
                      <div className="text-[10px] font-mono uppercase text-muted-foreground">Entered Initial Risk</div>
                      <div className="font-mono font-bold text-sm text-foreground mt-0.5">
                        {formatCents(manualRiskCents, currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-mono uppercase text-muted-foreground">Resulting Actual R</div>
                      <div
                        className={cn(
                          "font-mono font-bold text-sm mt-0.5",
                          Number(manualPreviewR) > 0
                            ? "text-profit"
                            : Number(manualPreviewR) < 0
                              ? "text-loss"
                              : "text-foreground",
                        )}
                      >
                        {formatR(manualPreviewR)}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {submitError && (
              <div className="p-2.5 rounded-lg border border-loss/40 bg-loss/10 text-[11px] text-loss">
                {submitError}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          {assessment?.isClosedRealized && (
            <Button size="sm" onClick={handleSubmit} disabled={saving} className="gap-1.5 cursor-pointer">
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              Save Initial Risk &amp; Calculate R
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
