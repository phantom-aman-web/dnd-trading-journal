"use client";

import { useState, useEffect, useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import {
  Play,
  Pause,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  TrendingUp,
  TrendingDown,
  Layers,
  Clock,
  DollarSign,
  Activity,
} from "lucide-react";
import DecimalJs from "decimal.js";
import { cn } from "@/lib/utils";
import { formatPrice, formatSignedCents, formatR } from "@/lib/money";
import { getInstrumentQuoteCurrency, resolveInstrument } from "@/lib/instrument-catalog";
import {
  assessInstrumentEconomics,
  parseInitialRiskSnapshot,
  parseTradeProvenance,
  resolveQuoteToAccountConversion,
} from "@/lib/instrument-bridge";

interface ExecutionFill {
  id: string;
  kind: "entry" | "exit";
  price: string;
  quantity: string;
  timestamp: string;
  notes?: string | null;
}

interface TradeReplayProps {
  trade: {
    id: string;
    instrumentSymbol: string;
    direction: "long" | "short";
    status: string;
    accountCurrency?: string | null;
    setupJson?: string | null;
    executions: ExecutionFill[];
    plannedRiskAmountCents?: number | null;
    plannedEntryPrice?: string | null;
    plannedStopPrice?: string | null;
    plannedTargetPrice?: string | null;
    actualR?: string | null;
    netPnlCents?: number | null;
    feesCents?: number | null;
    commissionCents?: number | null;
    swapCents?: number | null;
    slippageCents?: number | null;
  };
}

interface ReplayStepState {
  stepIndex: number;
  currentFill: ExecutionFill;
  cumulativeEntryQty: number;
  cumulativeExitQty: number;
  activeRemainingQty: number;
  avgEntryPrice: number;
  realizedPnlCents: number;
  realizedR: number | null;
  phaseLabel: string;
}

export function TradeReplay({ trade }: TradeReplayProps) {
  const [currentStep, setCurrentStep] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const sortedFills = useMemo(() => {
    return [...(trade.executions || [])].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
    );
  }, [trade.executions]);

  const instrument = useMemo(() => {
    return resolveInstrument(trade.instrumentSymbol);
  }, [trade.instrumentSymbol]);

  const provenance = useMemo(() => parseTradeProvenance(trade), [trade]);
  const accountCurrency = (trade.accountCurrency || "USD").toUpperCase();
  const quoteCurrency = provenance.economics?.quoteCurrency || getInstrumentQuoteCurrency(instrument);
  const economicsAssessment = useMemo(() => assessInstrumentEconomics(instrument), [instrument]);
  const fxResolution = useMemo(
    () =>
      resolveQuoteToAccountConversion(
        quoteCurrency,
        accountCurrency,
        provenance.economics?.fxRateSource === "explicit" ? provenance.economics.fxRateUsed : null,
      ),
    [quoteCurrency, accountCurrency, provenance.economics],
  );

  const replayTrustStatus: "verified" | "broker_reported" | "estimated" | "unavailable" = useMemo(() => {
    if (provenance.economics?.economicsStatus === "broker_imported") {
      return provenance.brokerPnl?.resolutionStatus === "unresolved" ? "unavailable" : "broker_reported";
    }
    if (
      economicsAssessment.isUnresolved ||
      provenance.economics?.economicsStatus === "unresolved" ||
      fxResolution.rateSource === "unavailable"
    ) {
      return "unavailable";
    }
    if (
      economicsAssessment.isEstimatedDefault ||
      provenance.economics?.isEstimatedOrUnresolved ||
      fxResolution.rateSource === "benchmark"
    ) {
      return "estimated";
    }
    return "verified";
  }, [provenance, economicsAssessment, fxResolution]);

  const pointValueCents = provenance.economics?.pointValueCents ?? instrument.pointValueCents ?? 100;
  const directionSign = trade.direction === "long" ? 1 : -1;
  const initialRiskSnapshot = useMemo(() => parseInitialRiskSnapshot(trade.setupJson), [trade.setupJson]);
  const riskCents = initialRiskSnapshot?.initialRiskAccountCents ?? 0;

  // Compute cumulative state at each fill index using Decimal.js ROUND_HALF_EVEN + FX resolution
  const replayTimeline = useMemo<ReplayStepState[]>(() => {
    if (sortedFills.length === 0) return [];

    const timeline: ReplayStepState[] = [];
    let cumEntryQty = new DecimalJs(0);
    let cumEntryCost = new DecimalJs(0);
    let cumExitQty = new DecimalJs(0);
    let runningNativeCents = new DecimalJs(0);

    for (let i = 0; i < sortedFills.length; i++) {
      const fill = sortedFills[i];
      const fillPrice = new DecimalJs(fill.price || "0");
      const fillQty = new DecimalJs(fill.quantity || "0");

      let currentAvgEntry = new DecimalJs(0);

      if (fill.kind === "entry") {
        cumEntryQty = cumEntryQty.plus(fillQty);
        cumEntryCost = cumEntryCost.plus(fillPrice.times(fillQty));
        currentAvgEntry = cumEntryQty.gt(0) ? cumEntryCost.div(cumEntryQty) : fillPrice;
      } else {
        cumExitQty = cumExitQty.plus(fillQty);
        currentAvgEntry = cumEntryQty.gt(0) ? cumEntryCost.div(cumEntryQty) : fillPrice;
        const fillNativeCents = fillPrice
          .minus(currentAvgEntry)
          .times(directionSign)
          .times(fillQty)
          .times(pointValueCents);
        runningNativeCents = runningNativeCents.plus(fillNativeCents);
      }

      const activeQty = DecimalJs.max(0, cumEntryQty.minus(cumExitQty)).toNumber();
      const isFinalClosedStep =
        i === sortedFills.length - 1 &&
        activeQty <= 0.0001 &&
        (trade.status === "closed" ||
          trade.status === "win" ||
          trade.status === "loss" ||
          trade.status === "breakeven");
      const rawStepPnlCents =
        fxResolution.conversionRate != null
          ? runningNativeCents
              .times(fxResolution.conversionRate)
              .toDecimalPlaces(0, DecimalJs.ROUND_HALF_EVEN)
              .toNumber()
          : 0;
      const realizedCents =
        isFinalClosedStep && trade.netPnlCents != null && replayTrustStatus !== "unavailable"
          ? trade.netPnlCents
          : rawStepPnlCents;
      const currentR =
        riskCents > 0 && fxResolution.conversionRate != null && replayTrustStatus !== "unavailable"
          ? isFinalClosedStep && trade.actualR != null && trade.actualR !== ""
            ? Number(trade.actualR)
            : realizedCents / riskCents
          : null;

      let phase = "Building Position";
      if (fill.kind === "exit") {
        phase = activeQty <= 0.0001 ? "Position Fully Closed" : "Taking Partial / De-risking";
      } else if (cumEntryQty.gt(fillQty)) {
        phase = "Adding to Position";
      }

      timeline.push({
        stepIndex: i,
        currentFill: fill,
        cumulativeEntryQty: cumEntryQty.toNumber(),
        cumulativeExitQty: cumExitQty.toNumber(),
        activeRemainingQty: activeQty,
        avgEntryPrice: currentAvgEntry.toNumber(),
        realizedPnlCents: realizedCents === 0 ? 0 : realizedCents,
        realizedR: currentR,
        phaseLabel: phase,
      });
    }

    return timeline;
  }, [sortedFills, directionSign, pointValueCents, riskCents, fxResolution.conversionRate]);

  // Auto-play timer
  useEffect(() => {
    if (!isPlaying) return;
    if (currentStep >= replayTimeline.length - 1) {
      setIsPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      setCurrentStep((prev) => Math.min(prev + 1, replayTimeline.length - 1));
    }, 1500);
    return () => clearTimeout(timer);
  }, [isPlaying, currentStep, replayTimeline.length]);

  if (replayTimeline.length === 0) {
    return (
      <Card className="p-6 text-center text-muted-foreground">
        <Activity className="h-8 w-8 mx-auto mb-2 opacity-40" />
        <p className="text-sm font-medium">No execution fills to replay</p>
      </Card>
    );
  }

  const activeState = replayTimeline[currentStep] || replayTimeline[0];
  const isFinalStep = currentStep === replayTimeline.length - 1;

  return (
    <div className="space-y-4">
      {/* Playback Controls & Progress */}
      <Card className="p-4 bg-card/60 backdrop-blur-sm border-border">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <Badge
              variant="outline"
              className={cn(
                "uppercase tracking-wider text-[11px] font-semibold px-2.5 py-0.5",
                activeState.currentFill.kind === "entry"
                  ? "bg-profit/10 text-profit border-profit/20"
                  : "bg-loss/10 text-loss border-loss/20",
              )}
            >
              Step {currentStep + 1} of {replayTimeline.length} — {activeState.currentFill.kind.toUpperCase()}
            </Badge>
            <span className="text-xs text-muted-foreground font-medium truncate">
              {activeState.phaseLabel}
            </span>
          </div>

          <div className="flex items-center gap-1.5 self-end sm:self-auto">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setIsPlaying(false);
                setCurrentStep(0);
              }}
              title="Reset to beginning"
              className="h-8 w-8 p-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentStep === 0}
              onClick={() => {
                setIsPlaying(false);
                setCurrentStep((s) => Math.max(0, s - 1));
              }}
              title="Previous fill"
              className="h-8 w-8 p-0"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant={isPlaying ? "secondary" : "default"}
              size="sm"
              onClick={() => {
                if (isFinalStep) {
                  setCurrentStep(0);
                  setIsPlaying(true);
                } else {
                  setIsPlaying((p) => !p);
                }
              }}
              className="h-8 px-3 gap-1.5 font-medium text-xs"
            >
              {isPlaying ? (
                <>
                  <Pause className="h-3.5 w-3.5" /> Pause
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" /> {isFinalStep ? "Replay" : "Play"}
                </>
              )}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={isFinalStep}
              onClick={() => {
                setIsPlaying(false);
                setCurrentStep((s) => Math.min(replayTimeline.length - 1, s + 1));
              }}
              title="Next fill"
              className="h-8 w-8 p-0"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Timeline Slider */}
        <div className="space-y-1.5">
          <Slider
            value={[currentStep]}
            max={replayTimeline.length - 1}
            step={1}
            onValueChange={([val]) => {
              setIsPlaying(false);
              setCurrentStep(val);
            }}
            className="cursor-pointer"
          />
          <div className="flex justify-between text-[11px] text-muted-foreground/80 font-mono">
            <span>{new Date(replayTimeline[0].currentFill.timestamp).toLocaleTimeString()}</span>
            <span>
              {new Date(
                replayTimeline[replayTimeline.length - 1].currentFill.timestamp,
              ).toLocaleTimeString()}
            </span>
          </div>
        </div>
      </Card>

      {/* Snapshot Cards at Current Step */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card className="p-3.5 bg-card/40">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center gap-1.5">
            <DollarSign className="h-3.5 w-3.5 text-primary" /> Fill Price
          </div>
          <div className="text-lg font-bold font-mono tracking-tight text-foreground mt-1">
            {formatPrice(activeState.currentFill.price, instrument.pricePrecision)}
          </div>
          <div className="text-[11px] text-muted-foreground mt-0.5">
            Quantity: <span className="font-mono text-foreground">{activeState.currentFill.quantity}</span>
          </div>
        </Card>

        <Card className="p-3.5 bg-card/40">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-primary" /> Active Position
          </div>
          <div className="text-lg font-bold font-mono tracking-tight text-foreground mt-1">
            {activeState.activeRemainingQty.toFixed(2)}
          </div>
          <div className="text-[11px] text-muted-foreground mt-0.5">
            Avg Entry:{" "}
            <span className="font-mono text-foreground">
              {formatPrice(activeState.avgEntryPrice, instrument.pricePrecision)}
            </span>
          </div>
        </Card>

        <Card className="p-3.5 bg-card/40">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center gap-1.5">
            {activeState.realizedPnlCents >= 0 ? (
              <TrendingUp className="h-3.5 w-3.5 text-profit" />
            ) : (
              <TrendingDown className="h-3.5 w-3.5 text-loss" />
            )}
            {replayTrustStatus === "verified"
              ? "Realized P&L"
              : replayTrustStatus === "broker_reported"
                ? "Est. Fill Replay"
                : replayTrustStatus === "estimated"
                  ? "Est. Preview P&L"
                  : "P&L Unavailable"}
          </div>
          {replayTrustStatus === "unavailable" ? (
            <div className="text-sm font-semibold text-amber-600 dark:text-amber-400 mt-1">
              Unavailable (unresolved economics/FX)
            </div>
          ) : (
            <>
              <div
                className={cn(
                  "text-lg font-bold font-mono tracking-tight mt-1",
                  activeState.realizedPnlCents > 0
                    ? "text-profit"
                    : activeState.realizedPnlCents < 0
                      ? "text-loss"
                      : "text-foreground",
                )}
              >
                {replayTrustStatus !== "verified" ? "~" : ""}
                {formatSignedCents(activeState.realizedPnlCents, accountCurrency).text}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {replayTrustStatus === "verified" ? "Realized R: " : "Est. R: "}
                <span
                  className={cn(
                    "font-mono font-medium",
                    activeState.realizedR != null && activeState.realizedR > 0
                      ? "text-profit"
                      : activeState.realizedR != null && activeState.realizedR < 0
                        ? "text-loss"
                        : "text-muted-foreground",
                  )}
                >
                  {activeState.realizedR != null ? formatR(String(activeState.realizedR)) : "Unavailable"}
                </span>
              </div>
              {replayTrustStatus !== "verified" && (
                <div className="text-[10px] text-amber-600 dark:text-amber-400 mt-0.5">
                  {replayTrustStatus === "broker_reported"
                    ? "Step replay is estimated; authoritative P&L is broker-reported."
                    : fxResolution.rateSource === "benchmark"
                      ? `Benchmark FX (${fxResolution.rateEffectiveDate ?? "2026-11-15"})`
                      : "Estimated ($1/pt USD fallback — unverified)"}
                </div>
              )}
            </>
          )}
        </Card>

        <Card className="p-3.5 bg-card/40">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-primary" /> Time of Fill
          </div>
          <div className="text-sm font-semibold font-mono text-foreground mt-1 truncate">
            {new Date(activeState.currentFill.timestamp).toLocaleTimeString()}
          </div>
          <div className="text-[11px] text-muted-foreground mt-0.5">
            {new Date(activeState.currentFill.timestamp).toLocaleDateString()}
          </div>
        </Card>
      </div>

      {/* Planned vs Actual Comparison Strip */}
      {(trade.plannedEntryPrice || trade.plannedStopPrice || trade.plannedTargetPrice) && (
        <Card className="p-4 bg-card/50 border-border">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2.5 flex items-center justify-between">
            <span>Planned vs Actual Comparison</span>
          </h4>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-muted/20 border border-border">
              <span className="text-muted-foreground block text-[11px]">Entry Price</span>
              <div className="font-mono mt-0.5">
                <span className="text-muted-foreground">Plan: </span>
                <span className="font-semibold text-foreground">
                  {trade.plannedEntryPrice ? formatPrice(trade.plannedEntryPrice, instrument.pricePrecision) : "—"}
                </span>
              </div>
              <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                Act VWAP: <span className="font-semibold text-foreground">{formatPrice(activeState.avgEntryPrice, instrument.pricePrecision)}</span>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-muted/20 border border-border">
              <span className="text-muted-foreground block text-[11px]">Stop-Loss (SL)</span>
              <div className="font-mono mt-0.5">
                <span className="text-muted-foreground">Plan: </span>
                <span className="font-semibold text-foreground">
                  {trade.plannedStopPrice ? formatPrice(trade.plannedStopPrice, instrument.pricePrecision) : "—"}
                </span>
              </div>
              <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                Planned Risk: <span className="text-foreground">{trade.plannedRiskAmountCents ? formatSignedCents(trade.plannedRiskAmountCents).text : "—"}</span>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-muted/20 border border-border">
              <span className="text-muted-foreground block text-[11px]">Target Price (TP)</span>
              <div className="font-mono mt-0.5">
                <span className="text-muted-foreground">Plan: </span>
                <span className="font-semibold text-foreground">
                  {trade.plannedTargetPrice ? formatPrice(trade.plannedTargetPrice, instrument.pricePrecision) : "—"}
                </span>
              </div>
              <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                Status: <span className="font-semibold text-foreground uppercase text-[10px]">{trade.status}</span>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-muted/20 border border-border">
              <span className="text-muted-foreground block text-[11px]">Step Realized Return</span>
              <div className="font-mono mt-0.5">
                <span className="font-semibold text-foreground">
                  {formatSignedCents(activeState.realizedPnlCents).text}
                </span>
              </div>
              <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                {activeState.activeRemainingQty <= 0.0001 ? "Actual R:" : "Step R:"}{" "}
                <span
                  className={cn(
                    "font-semibold",
                    activeState.realizedR != null && activeState.realizedR > 0
                      ? "text-profit"
                      : activeState.realizedR != null && activeState.realizedR < 0
                        ? "text-loss"
                        : "text-muted-foreground",
                  )}
                  title={
                    activeState.realizedR != null
                      ? initialRiskSnapshot?.source === "user_entered"
                        ? "Computed from User-Entered Historical Initial Risk"
                        : "Computed from locked Actual Initial Risk"
                      : riskCents <= 0
                        ? "Initial protective stop not confirmed — record in Trade Detail Summary to unlock step-by-step R"
                        : "Financial result unverified"
                  }
                >
                  {activeState.realizedR != null ? formatR(String(activeState.realizedR)) : "R Unavailable"}
                </span>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Execution Sequence Tracker */}
      <Card className="p-4 bg-card/40">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
          Chronological Execution Flow
        </h4>
        <div className="space-y-2">
          {replayTimeline.map((step, idx) => {
            const isCurrent = idx === currentStep;
            const isPast = idx < currentStep;
            return (
              <div
                key={step.currentFill.id || idx}
                onClick={() => {
                  setIsPlaying(false);
                  setCurrentStep(idx);
                }}
                className={cn(
                  "flex items-center justify-between p-2.5 rounded-lg border text-xs cursor-pointer transition-all",
                  isCurrent
                    ? "border-primary bg-primary/5 shadow-sm"
                    : isPast
                      ? "border-border/60 bg-muted/20 opacity-80 hover:opacity-100"
                      : "border-border/30 bg-background/50 opacity-50 hover:opacity-80",
                )}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={cn(
                      "h-5 w-5 rounded-full flex items-center justify-center font-mono text-[10px] font-semibold shrink-0",
                      isCurrent
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {idx + 1}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn(
                      "uppercase text-[10px] font-semibold py-0 px-1.5 shrink-0",
                      step.currentFill.kind === "entry" ? "text-profit border-profit/30" : "text-loss border-loss/30",
                    )}
                  >
                    {step.currentFill.kind}
                  </Badge>
                  <span className="font-mono tabular-nums text-foreground">
                    {step.currentFill.quantity} @ {formatPrice(step.currentFill.price, instrument.pricePrecision)}
                  </span>
                  {step.currentFill.notes && (
                    <span className="text-muted-foreground italic truncate hidden md:inline">
                      "{step.currentFill.notes}"
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-4 shrink-0 font-mono text-[11px]">
                  <span className="text-muted-foreground">
                    Rem: <span className="text-foreground">{step.activeRemainingQty.toFixed(2)}</span>
                  </span>
                  <span
                    className={cn(
                      "font-semibold",
                      step.realizedPnlCents > 0
                        ? "text-profit"
                        : step.realizedPnlCents < 0
                          ? "text-loss"
                          : "text-muted-foreground",
                    )}
                  >
                    {formatSignedCents(step.realizedPnlCents).text}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
