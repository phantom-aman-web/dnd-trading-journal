"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Activity,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  FileCheck2,
  HelpCircle,
  Lock,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { mt5StatusBadge } from "@/components/mt5/mt5-workspace-panel";
import { formatCents, formatSignedCents } from "@/lib/money";
import { formatInstantInTimezone } from "@/lib/trading-session";
import { useAppTimezone } from "@/lib/use-app-timezone";
import type {
  AccountSaverRecoveryCondition,
  AccountSaverTriggerReference,
  EvaluatedRuleResult,
  PropRuleCategory,
  PropRulebookRuleSpec,
  RulebookEvaluationResult,
  RuleEvaluationState,
} from "@/lib/prop-rules/types";

const CATEGORY_ORDER: Array<{ key: PropRuleCategory; label: string }> = [
  { key: "financial_target", label: "Evaluation Targets" },
  { key: "daily_loss", label: "Daily Loss Limit" },
  { key: "drawdown", label: "Maximum Overall Drawdown" },
  { key: "trading_days", label: "Profitable-Day Requirements" },
  { key: "time_restriction", label: "Time Limits, Holding & Inactivity" },
  { key: "position_sizing", label: "Position Risk, Stops & Volume" },
  { key: "instrument_leverage", label: "Leverage & Instrument Restrictions" },
  { key: "execution", label: "Execution & Holding Duration" },
  { key: "news", label: "News Restrictions & Profit Caps" },
  { key: "payout", label: "Payouts & Profit Split" },
  { key: "conditional_penalty", label: "Penalties & Special Mechanisms" },
  { key: "prohibited_practice", label: "Prohibited Trading Practices" },
  { key: "administrative", label: "Administrative & Verification" },
  { key: "custom", label: "Custom Rules" },
];

function stateBadgeStyle(state: RuleEvaluationState): { className: string; icon: any } {
  switch (state) {
    case "satisfied":
      return { className: "bg-profit/15 text-profit border-profit/30", icon: CheckCircle2 };
    case "at_risk":
      return { className: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30", icon: AlertTriangle };
    case "breached":
      return { className: "bg-loss/15 text-loss border-loss/30", icon: XCircle };
    case "not_yet_satisfied":
      return { className: "bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30", icon: Clock };
    case "pending_verification":
      return { className: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30", icon: ShieldAlert };
    case "unverifiable":
      return { className: "bg-muted text-muted-foreground border-border", icon: HelpCircle };
    case "not_applicable":
    default:
      return { className: "bg-muted/40 text-muted-foreground border-border/60", icon: Lock };
  }
}

interface PropRulesCompliancePanelProps {
  challenge: any;
  evaluation: RulebookEvaluationResult;
  activeVersion: any | null;
  rulebookVersions: any[];
  currency: string;
  isPrivate: boolean;
}

export function PropRulesCompliancePanel({
  challenge,
  evaluation,
  activeVersion,
  rulebookVersions,
  currency,
  isPrivate,
}: PropRulesCompliancePanelProps) {
  const qc = useQueryClient();
  const { timezone } = useAppTimezone();
  const [expandedRules, setExpandedRules] = useState<Record<string, boolean>>({});

  // Manual Attestation Dialog
  const [attestRule, setAttestRule] = useState<EvaluatedRuleResult | null>(null);
  const [attestStatus, setAttestStatus] = useState<string>("compliant_user_confirmed");
  const [attestNotes, setAttestNotes] = useState<string>("");

  // Equity Snapshot Dialog
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [snapBalance, setSnapBalance] = useState<string>(() =>
    String((evaluation.drawdownMonitor.currentBalanceCents / 100).toFixed(2)),
  );
  const [snapEquity, setSnapEquity] = useState<string>(() =>
    String(((evaluation.drawdownMonitor.currentEquityCents ?? evaluation.drawdownMonitor.currentBalanceCents) / 100).toFixed(2)),
  );
  const [snapOpenLots, setSnapOpenLots] = useState<string>("");

  // Versioned Rulebook Editor Dialog
  const [editorOpen, setEditorOpen] = useState(false);
  const parsedRules: PropRulebookRuleSpec[] = activeVersion?.rulesJson
    ? (() => {
        try {
          return JSON.parse(activeVersion.rulesJson);
        } catch {
          return [];
        }
      })()
    : [];
  const saverRuleSpec = parsedRules.find((r) => r.ruleKey === "m2_account_saver");
  const [saverRefBasis, setSaverRefBasis] = useState<AccountSaverTriggerReference>(
    saverRuleSpec?.config?.saverReferenceBasis || "unset",
  );
  const [saverRecCond, setSaverRecCond] = useState<AccountSaverRecoveryCondition>(
    saverRuleSpec?.config?.saverRecoveryCondition || "unset",
  );
  const [editChangeReason, setEditChangeReason] = useState("Updated rulebook configuration");
  const [customDailyPct, setCustomDailyPct] = useState(
    String(evaluation.dailyLossMonitor.limitPct ?? ""),
  );
  const [customDdPct, setCustomDdPct] = useState(
    String(evaluation.drawdownMonitor.drawdownLimitPct ?? ""),
  );

  const attestMutation = useMutation({
    mutationFn: async () => {
      if (!attestRule) throw new Error("No rule selected");
      const res = await fetch(`/api/prop-challenges/${challenge.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "attest_compliance",
          ruleId: attestRule.ruleId,
          ruleKey: attestRule.ruleKey,
          ruleName: attestRule.name,
          status: attestStatus,
          notes: attestNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to log compliance attestation");
      return json;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["prop-challenge", challenge.id] });
      qc.invalidateQueries({ queryKey: ["prop-challenges"] });
      toast.success("Manual compliance log updated");
      setAttestRule(null);
      setAttestNotes("");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const snapshotMutation = useMutation({
    mutationFn: async () => {
      const balCents = Math.round(Number(snapBalance) * 100);
      const eqCents = Math.round(Number(snapEquity) * 100);
      if (!Number.isFinite(balCents) || !Number.isFinite(eqCents)) {
        throw new Error("Enter valid numeric Balance and Equity figures.");
      }
      const res = await fetch(`/api/prop-challenges/${challenge.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "record_equity_snapshot",
          balanceCents: balCents,
          equityCents: eqCents,
          openVolumeLots: snapOpenLots.trim() ? Number(snapOpenLots) : null,
          source: "manual",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to record snapshot");
      return json;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["prop-challenge", challenge.id] });
      qc.invalidateQueries({ queryKey: ["prop-challenges"] });
      toast.success("Verified equity & volume snapshot saved and evaluated");
      setSnapshotOpen(false);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const saveRulebookVersionMutation = useMutation({
    mutationFn: async () => {
      const existingPhases: any[] = activeVersion?.phaseConfigsJson
        ? JSON.parse(activeVersion.phaseConfigsJson)
        : [];
      const nextDailyPct = customDailyPct ? Number(customDailyPct) : null;
      const nextDdPct = customDdPct ? Number(customDdPct) : null;

      const updatedPhases = existingPhases.map((p) => ({
        ...p,
        ...(nextDailyPct != null
          ? {
              dailyLossLimitPct: nextDailyPct,
              dailyLossLimitCents: Math.round(challenge.startingBalanceCents * (nextDailyPct / 100)),
            }
          : {}),
        ...(nextDdPct != null
          ? {
              maxDrawdownPct: nextDdPct,
              maxDrawdownCents: Math.round(challenge.startingBalanceCents * (nextDdPct / 100)),
            }
          : {}),
      }));

      const updatedRules = parsedRules.map((r) => {
        if (r.ruleKey === "m2_account_saver") {
          return {
            ...r,
            unresolvedReason:
              saverRefBasis !== "unset" && saverRecCond !== "unset"
                ? null
                : r.unresolvedReason,
            config: {
              ...r.config,
              saverReferenceBasis: saverRefBasis,
              saverRecoveryCondition: saverRecCond,
            },
          };
        }
        if (r.ruleKey === "daily_loss" && nextDailyPct != null) {
          return {
            ...r,
            config: {
              ...r.config,
              dailyLossLimitPct: nextDailyPct,
              dailyLossLimitCents: Math.round(challenge.startingBalanceCents * (nextDailyPct / 100)),
            },
          };
        }
        if (r.ruleKey === "max_drawdown" && nextDdPct != null) {
          return {
            ...r,
            config: {
              ...r.config,
              maxDrawdownPct: nextDdPct,
              maxDrawdownCents: Math.round(challenge.startingBalanceCents * (nextDdPct / 100)),
              ...(r.config.lockAtInitialBalance
                ? {
                    lockTriggerProfitPct: nextDdPct,
                    lockTriggerProfitCents: Math.round(challenge.startingBalanceCents * (nextDdPct / 100)),
                  }
                : {}),
            },
          };
        }
        return r;
      });

      const resolvedTierDaily = nextDailyPct != null && nextDdPct != null;
      const existingUnresolved: any[] = activeVersion?.unresolvedItemsJson
        ? JSON.parse(activeVersion.unresolvedItemsJson)
        : [];
      const updatedUnresolved = existingUnresolved.map((u) => {
        if (u.ruleKey === "m2_account_saver" && saverRefBasis !== "unset" && saverRecCond !== "unset") {
          return { ...u, resolved: true };
        }
        if (u.id?.startsWith("unsupported_tier_") && resolvedTierDaily) {
          return { ...u, resolved: true };
        }
        return u;
      });

      const res = await fetch(`/api/prop-challenges/${challenge.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_rulebook",
          phases: updatedPhases,
          rules: updatedRules,
          unresolvedItems: updatedUnresolved,
          changeReason: editChangeReason,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to save rulebook version");
      return json;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["prop-challenge", challenge.id] });
      qc.invalidateQueries({ queryKey: ["prop-challenges"] });
      toast.success("Saved new Rulebook Version and re-evaluated challenge");
      setEditorOpen(false);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const dm = evaluation.drawdownMonitor;
  const dl = evaluation.dailyLossMonitor;
  const tm = evaluation.targetMonitor;
  const pdm = evaluation.profitableDaysMonitor;
  const tlm = evaluation.timeLimitMonitor;
  const unresolvedPending = evaluation.unresolvedItems.filter((u) => !u.resolved);

  return (
    <div className="space-y-5">
      {/* Header Summary Strip */}
      <div className="p-4 rounded-xl border border-border bg-card space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <ShieldCheck className="h-4 w-4 text-primary" />
              <span className="font-bold text-sm text-foreground">
                Rulebook v{evaluation.rulebookVersionNumber} — {evaluation.phaseName}
              </span>
              <Badge
                variant="outline"
                className={cn("text-[10px] font-mono", stateBadgeStyle(evaluation.overallComplianceState).className)}
              >
                {evaluation.overallComplianceState.replace(/_/g, " ").toUpperCase()}
              </Badge>
              <Badge variant="secondary" className="text-[10px] font-mono">
                Data Completeness: {evaluation.dataCompletenessPct}%
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{evaluation.statusReason}</p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setSnapshotOpen(true)}
              className="h-8 text-xs gap-1.5"
            >
              <Activity className="h-3.5 w-3.5 text-primary" />
              Record Equity / Volume Snapshot
            </Button>
            {activeVersion && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setEditorOpen(true)}
                className="h-8 text-xs gap-1.5"
              >
                <Edit3 className="h-3.5 w-3.5 text-primary" />
                Edit Rulebook (New Version)
              </Button>
            )}
          </div>
        </div>

        {unresolvedPending.length > 0 && (
          <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-0.5 text-amber-800 dark:text-amber-200">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {unresolvedPending.length} Ambiguous / Unresolved Rule Parameter(s)
              </div>
              <div className="text-[11px]">{unresolvedPending.map((u) => u.title).join(" • ")}</div>
            </div>
            {activeVersion && (
              <Button size="sm" variant="outline" onClick={() => setEditorOpen(true)} className="h-7 text-[11px] shrink-0">
                Resolve Parameters
              </Button>
            )}
          </div>
        )}

        {evaluation.missingDataRequirements.length > 0 && (
          <div className="p-3 rounded-lg border border-border bg-muted/30 text-xs space-y-1">
            <div className="font-semibold text-foreground flex items-center gap-1.5">
              <HelpCircle className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              Data Completeness Notices (Why Some Rules Are Pending or Unverifiable)
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-muted-foreground">
              {evaluation.missingDataRequirements.map((msg, idx) => (
                <li key={idx}>{msg}</li>
              ))}
            </ul>
          </div>
        )}

        {evaluation.mt5Telemetry && (() => {
          const tel = evaluation.mt5Telemetry;
          const badge = mt5StatusBadge(tel.effectiveStatus);
          return (
            <div className="p-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 text-xs space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="font-semibold text-foreground flex items-center gap-2 flex-wrap">
                  <Activity className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  <span>MT5 Live Account Monitor: {tel.brokerCompany} #{tel.accountLogin}</span>
                  <Badge variant="outline" className={cn("text-[10px]", badge.className)}>
                    {badge.label}
                  </Badge>
                </div>
                <div className="text-[11px] text-muted-foreground flex items-center gap-3 flex-wrap">
                  <span>Telemetry: <strong className="text-foreground">{tel.completenessPct}%</strong></span>
                  <span>Live Open: <strong className="text-foreground">{tel.openPositionsCount}</strong></span>
                  <span>Pending Orders: <strong className="text-foreground">{tel.pendingOrdersCount}</strong></span>
                  {tel.lastTerminalPollAt && (
                    <span>Last Poll: <strong className="text-foreground">{formatInstantInTimezone(tel.lastTerminalPollAt, timezone)}</strong></span>
                  )}
                  {tel.lastDealSyncAt && (
                    <span>Deals Sync: <strong className="text-foreground">{formatInstantInTimezone(tel.lastDealSyncAt, timezone)}</strong></span>
                  )}
                  {tel.lastPropReconcileAt && (
                    <span>Prop Recalc: <strong className="text-foreground">{formatInstantInTimezone(tel.lastPropReconcileAt, timezone)}</strong></span>
                  )}
                </div>
              </div>
              {Array.isArray(tel.staleReasons) && tel.staleReasons.length > 0 && (
                <div className="p-2 rounded border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>{tel.staleReasons.join(" · ")}</span>
                </div>
              )}
              {tel.incompleteWindows.length > 0 && (
                <div className="p-2 rounded border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-200 space-y-0.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    MT5 Telemetry Gap Detected ({tel.incompleteWindows.length} window{tel.incompleteWindows.length > 1 ? "s" : ""})
                  </div>
                  {tel.incompleteWindows.slice(0, 2).map((g, i) => (
                    <div key={i}>
                      {g.fromUtc.slice(0, 16).replace("T", " ")} → {g.toUtc.slice(0, 16).replace("T", " ")} UTC · {g.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* Live Drawdown, Daily Loss, Target, Profitable Days & Time Limit Compact Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="p-3.5 rounded-xl border border-border bg-card space-y-1.5">
          <div className="text-[10px] font-mono uppercase text-muted-foreground">Maximum Drawdown Monitor</div>
          <div className="font-bold text-sm font-mono text-foreground">
            {dm.floorState === "locked_at_initial"
              ? "LOCKED AT INITIAL"
              : `${dm.drawdownType.toUpperCase()} (${dm.evalBasis})`}
          </div>
          <div className="text-[11px] text-muted-foreground space-y-0.5">
            <div>HWM: <strong className="font-mono text-foreground">{isPrivate ? "••••" : formatCents(dm.highWaterMarkCents, currency)}</strong></div>
            <div>Floor: <strong className="font-mono text-foreground">{dm.drawdownFloorCents != null ? (isPrivate ? "••••" : formatCents(dm.drawdownFloorCents, currency)) : "—"}</strong></div>
            <div>Buffer Left: <strong className="font-mono text-foreground">{dm.remainingBufferCents != null ? (isPrivate ? "••••" : formatCents(dm.remainingBufferCents, currency)) : "—"}</strong></div>
          </div>
        </div>

        <div className="p-3.5 rounded-xl border border-border bg-card space-y-1.5">
          <div className="text-[10px] font-mono uppercase text-muted-foreground">Daily Loss Monitor</div>
          <div className="font-bold text-sm font-mono text-foreground">
            {dl.limitCents != null ? (isPrivate ? "••••" : formatCents(dl.limitCents, currency)) : "None"}
          </div>
          <div className="text-[11px] text-muted-foreground space-y-0.5">
            <div>Ref: <span className="font-mono">{dl.referenceBasis.replace(/_/g, " ")}</span></div>
            <div>Daily Floor: <strong className="font-mono text-foreground">{dl.todayFloorCents != null ? (isPrivate ? "••••" : formatCents(dl.todayFloorCents, currency)) : "—"}</strong></div>
            <div>Reset: <strong className="font-mono text-foreground">{dl.resetLabel}</strong></div>
          </div>
        </div>

        <div className="p-3.5 rounded-xl border border-border bg-card space-y-1.5">
          <div className="text-[10px] font-mono uppercase text-muted-foreground">Profitable Days & Target</div>
          <div className="font-bold text-sm font-mono text-foreground">
            {pdm.completedQualifyingDays} / {pdm.requiredDays} Qualifying Days
          </div>
          <div className="text-[11px] text-muted-foreground space-y-0.5">
            <div>Min Day Threshold: <strong className="font-mono text-foreground">{formatCents(pdm.minDailyProfitCents, currency)}</strong></div>
            <div>Eligible Profit: <strong className="font-mono text-foreground">{isPrivate ? "••••" : formatSignedCents(tm.eligibleProfitCents, currency).text}</strong></div>
            {tm.disqualifiedProfitCents !== 0 && (
              <div className="text-loss">Disqualified / Deducted: -{formatCents(tm.disqualifiedProfitCents, currency)}</div>
            )}
          </div>
        </div>

        <div className="p-3.5 rounded-xl border border-border bg-card space-y-1.5">
          <div className="text-[10px] font-mono uppercase text-muted-foreground">Time & Special Mechanisms</div>
          <div className="font-bold text-sm font-mono text-foreground">
            {tlm.hasLimit ? `${tlm.remainingDays} / ${tlm.limitDays} ${tlm.limitUnit} ${tlm.limitDays === 1 ? "day" : "days"} left` : "Unlimited Time"}
          </div>
          <div className="text-[11px] text-muted-foreground space-y-0.5">
            {tlm.combinedGroup && <div>Combined deadline: {tlm.combinedGroup}</div>}
            <div>Inactivity: {evaluation.executionMonitor.inactivityDaysElapsed ?? 0}d {evaluation.executionMonitor.maxInactivityDays ? `/ ${evaluation.executionMonitor.maxInactivityDays}d` : ""}</div>
            {evaluation.accountSaverMonitor.configured && (
              <div>Account Saver: {evaluation.accountSaverMonitor.triggerCount}/2 triggers {evaluation.accountSaverMonitor.permanentPenaltyActive ? "(50% Split Active)" : ""}</div>
            )}
          </div>
        </div>
      </div>

      {/* Categorized Rule Matrix */}
      {CATEGORY_ORDER.map(({ key, label }) => {
        const groupRules = evaluation.evaluatedRules.filter((r) => r.category === key);
        if (groupRules.length === 0) return null;

        return (
          <Card key={key}>
            <CardHeader className="pb-2.5">
              <CardTitle className="text-sm font-semibold">{label}</CardTitle>
              <CardDescription className="text-[11px]">
                Evaluated deterministically against Rulebook v{evaluation.rulebookVersionNumber}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2.5 text-xs">
              {groupRules.map((rule) => {
                const badge = stateBadgeStyle(rule.state);
                const StateIcon = badge.icon;
                const isExpanded = Boolean(expandedRules[rule.ruleId]);
                const canAttest =
                  rule.category === "prohibited_practice" ||
                  rule.enforcementType === "manual_compliance" ||
                  rule.ruleKey === "stop_loss_policy" ||
                  rule.ruleKey === "stop_loss_deadline";

                return (
                  <div
                    key={rule.ruleId}
                    className="rounded-lg border border-border/70 bg-muted/15 p-3 space-y-2"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-foreground">{rule.name}</span>
                          <Badge variant="outline" className={cn("text-[10px] gap-1 font-mono", badge.className)}>
                            <StateIcon className="h-3 w-3" />
                            {rule.stateLabel}
                          </Badge>
                          <Badge variant="secondary" className="text-[10px]">
                            {rule.applicablePhase}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-muted-foreground">{rule.explanation}</p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {canAttest && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setAttestRule(rule);
                              setAttestStatus("compliant_user_confirmed");
                              setAttestNotes("");
                            }}
                            className="h-7 text-[11px] gap-1"
                          >
                            <FileCheck2 className="h-3 w-3" /> Log Compliance
                          </Button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedRules((prev) => ({
                              ...prev,
                              [rule.ruleId]: !prev[rule.ruleId],
                            }))
                          }
                          className="p-1 rounded hover:bg-muted text-muted-foreground"
                          title="Inspect formula & data sources"
                        >
                          {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-[11px] pt-1 border-t border-border/50">
                      <div>
                        <span className="text-muted-foreground">Configured: </span>
                        <span className="font-mono font-medium text-foreground">{rule.configuredThreshold}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Measured: </span>
                        <span className="font-mono font-medium text-foreground">{rule.measuredValue}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Remaining: </span>
                        <span className="font-mono font-medium text-foreground">{rule.remainingAllowance}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Consequence: </span>
                        <span className="font-medium text-foreground">{rule.consequence}</span>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="p-2.5 rounded bg-background border border-border/60 space-y-1.5 text-[11px]">
                        <div>
                          <strong className="text-foreground">Formula:</strong>{" "}
                          <span className="font-mono text-muted-foreground">{rule.formula}</span>
                        </div>
                        <div>
                          <strong className="text-foreground">Inputs & Verification:</strong>{" "}
                          <span className="text-muted-foreground">
                            {rule.inputsSummary} ({rule.verificationStatus})
                          </span>
                        </div>
                        <div className="flex items-center gap-1 flex-wrap">
                          <strong className="text-foreground">Data Sources:</strong>
                          {rule.dataSources.map((src) => (
                            <Badge key={src} variant="outline" className="text-[9px] font-mono">
                              {src}
                            </Badge>
                          ))}
                        </div>
                        {rule.missingDataHint && (
                          <div className="text-amber-600 dark:text-amber-400">
                            <strong>Missing Data Notice:</strong> {rule.missingDataHint}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        );
      })}

      {/* Qualifying Profitable Days History */}
      {pdm.dayHistory.length > 0 && (
        <Card>
          <CardHeader className="pb-2.5">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-primary" />
              Qualifying Profitable Days History ({pdm.completedQualifyingDays} / {pdm.requiredDays} days)
            </CardTitle>
            <CardDescription className="text-[11px]">
              Grouped in {pdm.timezone} · Threshold per qualifying day: {formatCents(pdm.minDailyProfitCents, currency)}
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground text-left">
                  <th className="py-2 pr-3 font-medium">Trading Day</th>
                  <th className="py-2 px-3 font-medium text-right">Trades</th>
                  <th className="py-2 px-3 font-medium text-right">Raw P&amp;L</th>
                  <th className="py-2 px-3 font-medium text-right">Excluded / Void</th>
                  <th className="py-2 px-3 font-medium text-right">Eligible P&amp;L</th>
                  <th className="py-2 pl-3 font-medium text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {pdm.dayHistory.map((d) => (
                  <tr key={d.cycleKey}>
                    <td className="py-2 pr-3 font-mono">{d.cycleKey}</td>
                    <td className="py-2 px-3 text-right font-mono">{d.tradeCount}</td>
                    <td className="py-2 px-3 text-right font-mono">
                      {isPrivate ? "••••" : formatSignedCents(d.grossRealizedCents, currency).text}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-muted-foreground">
                      {d.disqualifiedPnlCents !== 0 ? `-${formatCents(Math.abs(d.disqualifiedPnlCents), currency)}` : "—"}
                    </td>
                    <td className={cn("py-2 px-3 text-right font-mono font-semibold", d.eligibleRealizedCents >= 0 ? "text-profit" : "text-loss")}>
                      {isPrivate ? "••••" : formatSignedCents(d.eligibleRealizedCents, currency).text}
                    </td>
                    <td className="py-2 pl-3 text-right">
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[10px]",
                          d.qualifies ? "bg-profit/15 text-profit border-profit/30" : "bg-muted text-muted-foreground",
                        )}
                      >
                        {d.qualifies ? "Qualifies ✓" : "Below threshold"}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* Version History Audit */}
      {rulebookVersions.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">Rulebook Version History</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-xs">
            {rulebookVersions.map((v) => (
              <div key={v.id} className="flex items-center justify-between p-2 rounded border border-border/60 bg-muted/20">
                <div>
                  <span className="font-mono font-semibold">v{v.versionNumber}</span> · {v.changeReason || "Activated"}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-muted-foreground font-mono">
                    {new Date(v.createdAt).toLocaleDateString()}
                  </span>
                  {v.isActive && <Badge className="text-[10px]">Active</Badge>}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Manual Compliance Attestation Modal */}
      <Dialog open={Boolean(attestRule)} onOpenChange={(o) => !o && setAttestRule(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Manual Compliance Attestation</DialogTitle>
            <DialogDescription className="text-xs">
              Record user attestation or external verification status for <strong>{attestRule?.name}</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs py-2">
            <div className="space-y-1">
              <Label>Compliance Status</Label>
              <Select value={attestStatus} onValueChange={setAttestStatus}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="compliant_user_confirmed">Compliant (User Confirmed)</SelectItem>
                  <SelectItem value="warning">Warning</SelectItem>
                  <SelectItem value="potential_violation">Potential Violation Detected</SelectItem>
                  <SelectItem value="violation_confirmed">Violation Confirmed</SelectItem>
                  <SelectItem value="requires_confirmation">Requires User Confirmation</SelectItem>
                  <SelectItem value="unverifiable">Cannot Be Verified</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Supporting Notes / Evidence Reference</Label>
              <Textarea
                rows={3}
                value={attestNotes}
                onChange={(e) => setAttestNotes(e.target.value)}
                placeholder="Document broker ticket confirmation, strategy explanation, or travel notice..."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAttestRule(null)}>Cancel</Button>
            <Button onClick={() => attestMutation.mutate()} disabled={attestMutation.isPending}>
              Save Attestation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Equity & Volume Telemetry Snapshot Modal */}
      <Dialog open={snapshotOpen} onOpenChange={setSnapshotOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Record Account Equity &amp; Open Volume Snapshot</DialogTitle>
            <DialogDescription className="text-xs">
              Supplies verified intraday equity highs/lows and simultaneous open volume for equity-trailing locks and volume compliance.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs py-2">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Account Balance ({currency})</Label>
                <Input type="number" step="0.01" value={snapBalance} onChange={(e) => setSnapBalance(e.target.value)} className="h-9 font-mono" />
              </div>
              <div className="space-y-1">
                <Label>Verified Live Equity ({currency})</Label>
                <Input type="number" step="0.01" value={snapEquity} onChange={(e) => setSnapEquity(e.target.value)} className="h-9 font-mono" />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Simultaneous Open Lots (Optional)</Label>
              <Input type="number" step="0.01" placeholder="e.g. 12.5" value={snapOpenLots} onChange={(e) => setSnapOpenLots(e.target.value)} className="h-9 font-mono" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSnapshotOpen(false)}>Cancel</Button>
            <Button onClick={() => snapshotMutation.mutate()} disabled={snapshotMutation.isPending}>
              Save Snapshot &amp; Evaluate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Versioned Rulebook Editor Modal */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-sm">Edit Rulebook (Creates Version v{(activeVersion?.versionNumber ?? 1) + 1})</DialogTitle>
            <DialogDescription className="text-xs">
              Editing rules on an active challenge preserves v{activeVersion?.versionNumber ?? 1} and historical events while creating a new version.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs py-2">
            <div className="p-2.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200 text-[11px]">
              Warning: Changing risk thresholds creates a new rulebook version and recalculates active compliance against the updated terms.
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Daily Loss Limit (%)</Label>
                <Input type="number" step="0.1" value={customDailyPct} onChange={(e) => setCustomDailyPct(e.target.value)} className="h-8 font-mono" />
              </div>
              <div className="space-y-1">
                <Label>Max Overall Drawdown (%)</Label>
                <Input type="number" step="0.1" value={customDdPct} onChange={(e) => setCustomDdPct(e.target.value)} className="h-8 font-mono" />
              </div>
            </div>
            {saverRuleSpec && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>M2 Account Saver Trigger Reference</Label>
                  <Select value={saverRefBasis} onValueChange={(v) => setSaverRefBasis(v as AccountSaverTriggerReference)}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unset">Unresolved</SelectItem>
                      <SelectItem value="initial_balance">Initial Balance</SelectItem>
                      <SelectItem value="current_balance">Current Balance</SelectItem>
                      <SelectItem value="daily_start_equity">Start-of-Day Equity</SelectItem>
                      <SelectItem value="high_water_mark">High-Water Mark</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>M2 Saver Recovery Policy</Label>
                  <Select value={saverRecCond} onValueChange={(v) => setSaverRecCond(v as AccountSaverRecoveryCondition)}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unset">Unresolved</SelectItem>
                      <SelectItem value="per_trigger_event_reset_to_new_baseline">Reset Baseline After Trigger</SelectItem>
                      <SelectItem value="lifetime_cumulative_triggers">Lifetime Cumulative Triggers</SelectItem>
                      <SelectItem value="reset_on_next_payout">Reset After Payout</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
            <div className="space-y-1">
              <Label>Version Change Reason</Label>
              <Input value={editChangeReason} onChange={(e) => setEditChangeReason(e.target.value)} className="h-8" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditorOpen(false)}>Cancel</Button>
            <Button onClick={() => saveRulebookVersionMutation.mutate()} disabled={saveRulebookVersionMutation.isPending}>
              Save New Version
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
