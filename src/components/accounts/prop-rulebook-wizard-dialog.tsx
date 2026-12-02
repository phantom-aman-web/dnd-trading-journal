"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AlertTriangle, BookOpenCheck, CheckCircle2, Copy, FileText, Layers, Plus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatCents } from "@/lib/money";
import { instantiateRulebookFromTemplate } from "@/lib/prop-rules/templates";
import type {
  AccountSaverRecoveryCondition,
  AccountSaverTriggerReference,
  PropRulebookTemplateData,
} from "@/lib/prop-rules/types";
import { useAppTimezone } from "@/lib/use-app-timezone";
import { getZonedDateTimeParts } from "@/lib/trading-session";
import { isRealizedChallengeTrade } from "@/lib/prop-firm-engine";

interface PropRulebookWizardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: Array<{
    id: string;
    name: string;
    accountType: string;
    currency?: string;
    startingBalanceCents: number;
  }>;
  defaultAccountId?: string;
  onCreated?: (challenge: any) => void;
}

export function PropRulebookWizardDialog({
  open,
  onOpenChange,
  accounts,
  defaultAccountId,
  onCreated,
}: PropRulebookWizardDialogProps) {
  const qc = useQueryClient();
  const { timezone: appTimezone } = useAppTimezone();
  const [step, setStep] = useState<1 | 2 | 3>(1);

  const [selectedSlug, setSelectedSlug] = useState<string>("maven-2-step-omo");
  const [accountId, setAccountId] = useState<string>(defaultAccountId || accounts[0]?.id || "");
  const [challengeName, setChallengeName] = useState<string>("");
  const [accountSizeDollars, setAccountSizeDollars] = useState<string>("5000");
  const [currency, setCurrency] = useState<string>("USD");
  const [selectedAddons, setSelectedAddons] = useState<string[]>([]);
  const [customDailyLossPct, setCustomDailyLossPct] = useState<string>("");
  const [customMaxDdPct, setCustomMaxDdPct] = useState<string>("");
  const [saverRefBasis, setSaverRefBasis] = useState<AccountSaverTriggerReference>("unset");
  const [saverRecoveryCond, setSaverRecoveryCond] = useState<AccountSaverRecoveryCondition>("unset");
  const [startDate, setStartDate] = useState<string>(() => getZonedDateTimeParts(new Date(), "UTC")?.dateStr || "");
  const [startDateTouched, setStartDateTouched] = useState(false);

  // Text extraction helper state (for custom / guided rule import)
  const [showTextImport, setShowTextImport] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [extractedPreview, setExtractedPreview] = useState<any | null>(null);

  const templatesQuery = useQuery<{ items: PropRulebookTemplateData[] }>({
    queryKey: ["prop-rulebook-templates"],
    queryFn: async () => {
      const res = await fetch("/api/prop-challenges/templates", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load templates");
      return res.json();
    },
    enabled: open,
  });

  const templates = templatesQuery.data?.items ?? [];
  const activeTemplate = useMemo(
    () => templates.find((t) => t.slug === selectedSlug) || templates[0] || null,
    [templates, selectedSlug],
  );

  useEffect(() => {
    if (!open) return;
    setStep(1);
    const initialAcc =
      accounts.find((a) => a.id === (defaultAccountId || accountId)) || accounts[0];
    if (initialAcc) {
      setAccountId(initialAcc.id);
      setCurrency(initialAcc.currency || "USD");
      if (initialAcc.startingBalanceCents > 0) {
        setAccountSizeDollars(String(Math.round(initialAcc.startingBalanceCents / 100)));
      }
    }
    setStartDateTouched(false);
  }, [open, defaultAccountId]);

  const accountHistoryQuery = useQuery({
    queryKey: ["prop-wizard-account-history", accountId],
    queryFn: async () => {
      const res = await fetch(
        `/api/trades?accountId=${encodeURIComponent(accountId)}&limit=100&sortBy=exitTime&sortDir=asc`,
        { cache: "no-store" },
      );
      if (!res.ok) return { items: [] };
      return res.json();
    },
    enabled: open && Boolean(accountId),
  });

  const earliestAccountTradeDate = useMemo(() => {
    const items: any[] = Array.isArray(accountHistoryQuery.data?.items)
      ? accountHistoryQuery.data.items
      : [];
    const realized = items.filter((t) => isRealizedChallengeTrade(t));
    if (realized.length === 0) return null;
    const rawTime = realized[0]?.exitTime || realized[0]?.entryTime;
    const parts = rawTime ? getZonedDateTimeParts(rawTime, "UTC") : null;
    return { count: realized.length, earliestDateStr: parts?.dateStr || null };
  }, [accountHistoryQuery.data]);

  useEffect(() => {
    if (open && !startDateTouched && earliestAccountTradeDate?.earliestDateStr) {
      setStartDate(earliestAccountTradeDate.earliestDateStr);
    }
  }, [open, startDateTouched, earliestAccountTradeDate?.earliestDateStr]);

  const accountSizeCents = Math.max(10000, Math.round((Number(accountSizeDollars) || 0) * 100));

  const instantiated = useMemo(() => {
    if (!activeTemplate) return null;
    return instantiateRulebookFromTemplate(activeTemplate, {
      accountSizeCents,
      currency,
      selectedAddonKeys: selectedAddons,
      customTierDailyLossPct: customDailyLossPct ? Number(customDailyLossPct) : null,
      customTierMaxDrawdownPct: customMaxDdPct ? Number(customMaxDdPct) : null,
      saverReferenceBasis: saverRefBasis,
      saverRecoveryCondition: saverRecoveryCond,
    });
  }, [
    activeTemplate,
    accountSizeCents,
    currency,
    selectedAddons,
    customDailyLossPct,
    customMaxDdPct,
    saverRefBasis,
    saverRecoveryCond,
  ]);

  const unresolvedMaterial = useMemo(
    () => (instantiated?.unresolvedItems || []).filter((u) => u.severity === "material" && !u.resolved),
    [instantiated],
  );

  const duplicateMutation = useMutation({
    mutationFn: async (tpl: PropRulebookTemplateData) => {
      const res = await fetch("/api/prop-challenges/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "duplicate",
          sourceSlug: tpl.slug,
          name: `${tpl.name} Custom Copy`,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to duplicate template");
      return json.template as PropRulebookTemplateData;
    },
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["prop-rulebook-templates"] });
      setSelectedSlug(created.slug);
      toast.success(`Duplicated "${created.name}" as an editable custom template`);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const extractMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/prop-challenges/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "extract_text", text: ruleText }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Extraction failed");
      return json;
    },
    onSuccess: (res) => {
      setExtractedPreview(res);
      if (res.extracted?.dailyLossPct) setCustomDailyLossPct(String(res.extracted.dailyLossPct));
      if (res.extracted?.maxDrawdownPct) setCustomMaxDdPct(String(res.extracted.maxDrawdownPct));
      toast.success("Candidate rules extracted for review");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const createChallengeMutation = useMutation({
    mutationFn: async (opts: { activateStrict: boolean }) => {
      if (!activeTemplate) throw new Error("Select a rulebook template first");
      const firstPhase = instantiated?.phases[0];
      const res = await fetch("/api/prop-challenges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId,
          name: challengeName.trim() || `${activeTemplate.propFirm} $${Math.round(accountSizeCents / 100).toLocaleString()}`,
          propFirm: activeTemplate.propFirm,
          programName: activeTemplate.name,
          accountModel: activeTemplate.accountModel,
          currency,
          stage: firstPhase?.phaseType === "funded" ? "funded" : "phase1",
          startingBalanceCents: accountSizeCents,
          profitTargetCents: firstPhase?.profitTargetCents ?? null,
          dailyLossLimitCents: firstPhase?.dailyLossLimitCents ?? null,
          dailyLossLimitPct: firstPhase?.dailyLossLimitPct ?? null,
          maxDrawdownCents: firstPhase?.maxDrawdownCents ?? null,
          maxDrawdownPct: firstPhase?.maxDrawdownPct ?? null,
          drawdownType: firstPhase?.drawdownType ?? "static",
          minTradingDays: firstPhase?.minProfitableDays ?? 4,
          maxTradingDays: firstPhase?.timeLimitDays ?? null,
          resetTimezone:
            instantiated?.rules.find((r) => r.ruleKey === "daily_loss")?.config.resetTimezone || "UTC",
          resetHour:
            instantiated?.rules.find((r) => r.ruleKey === "daily_loss")?.config.resetHour ?? 0,
          startDate: startDate || undefined,
          reconcileExistingHistory: true,
          templateSlug: activeTemplate.slug,
          selectedAddonKeys: selectedAddons,
          customTierDailyLossPct: customDailyLossPct ? Number(customDailyLossPct) : null,
          customTierMaxDrawdownPct: customMaxDdPct ? Number(customMaxDdPct) : null,
          saverReferenceBasis: saverRefBasis,
          saverRecoveryCondition: saverRecoveryCond,
          activateRulebook: opts.activateStrict,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to create rulebook challenge");
      return json;
    },
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["prop-challenges"] });
      toast.success(`Created "${created.name}" with versioned Rulebook v1`);
      onOpenChange(false);
      onCreated?.(created);
    },
    onError: (e: any) => toast.error(e.message),
  });

  function selectTemplate(tpl: PropRulebookTemplateData) {
    setSelectedSlug(tpl.slug);
    setSelectedAddons([]);
    setCustomDailyLossPct("");
    setCustomMaxDdPct("");
    setSaverRefBasis("unset");
    setSaverRecoveryCond("unset");
    if (tpl.slug === "maven-2-step-omo") {
      setAccountSizeDollars("5000");
      setChallengeName("Maven 2-Step OMO $5K");
    } else if (tpl.slug === "neo-nova-1-step") {
      setAccountSizeDollars("10000");
      setChallengeName("Neo Nova 1-Step $10K");
    } else {
      setChallengeName(`${tpl.propFirm} ${tpl.name}`);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <BookOpenCheck className="h-4 w-4 text-primary" />
            Guided Prop Rulebook Setup
          </DialogTitle>
          <DialogDescription className="text-xs">
            Configure a versioned, phase-aware rulebook with editable templates, size tiers, add-ons, and compliance checks.
          </DialogDescription>
        </DialogHeader>

        {/* Step Indicator */}
        <div className="flex items-center gap-2 text-[11px] font-medium border-b border-border pb-3">
          {[
            { n: 1 as const, label: "1. Provider & Template" },
            { n: 2 as const, label: "2. Size, Tiers & Add-ons" },
            { n: 3 as const, label: "3. Review & Activate" },
          ].map((s) => (
            <button
              key={s.n}
              type="button"
              onClick={() => setStep(s.n)}
              className={cn(
                "px-2.5 py-1 rounded-md transition-colors cursor-pointer",
                step === s.n
                  ? "bg-primary text-primary-foreground font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* STEP 1: Select or Duplicate Template / Extract Rule Text */}
        {step === 1 && (
          <div className="space-y-4 text-xs py-1">
            <div className="grid grid-cols-1 gap-2.5">
              {templates.map((tpl) => {
                const isSelected = tpl.slug === activeTemplate?.slug;
                return (
                  <div
                    key={tpl.slug}
                    onClick={() => selectTemplate(tpl)}
                    className={cn(
                      "p-3.5 rounded-xl border cursor-pointer transition-all space-y-2",
                      isSelected
                        ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                        : "border-border bg-card hover:bg-muted/30",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm text-foreground">{tpl.name}</span>
                          <Badge variant="outline" className="text-[10px] font-mono uppercase">
                            {tpl.accountModel.replace("_", " ")}
                          </Badge>
                          <Badge variant="secondary" className="text-[10px]">
                            {tpl.phases.length} stages · {tpl.rules.length} rules
                          </Badge>
                        </div>
                        <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                          {tpl.description}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          duplicateMutation.mutate(tpl);
                        }}
                        className="h-7 px-2 text-[10px] shrink-0 gap-1"
                        title="Duplicate into custom editable template"
                      >
                        <Copy className="h-3 w-3" /> Duplicate
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-border pt-3 space-y-2">
              <button
                type="button"
                onClick={() => setShowTextImport((v) => !v)}
                className="text-xs text-primary hover:underline flex items-center gap-1.5 font-medium cursor-pointer"
              >
                <FileText className="h-3.5 w-3.5" />
                {showTextImport ? "Hide Guided Rule Text Extractor" : "Paste Custom Rulebook Text for Guided Extraction"}
              </button>
              {showTextImport && (
                <div className="space-y-2 p-3 rounded-lg border border-border bg-muted/20">
                  <Textarea
                    rows={3}
                    value={ruleText}
                    onChange={(e) => setRuleText(e.target.value)}
                    placeholder="Paste firm terms (e.g. 'Profit target 8%, daily loss 4%, static drawdown 8%, min 4 profitable days >= 0.5%, min hold 150 seconds, 80% split')..."
                    className="text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => extractMutation.mutate()}
                    disabled={!ruleText.trim() || extractMutation.isPending}
                    className="h-7 text-[11px] gap-1"
                  >
                    <Sparkles className="h-3 w-3" /> Extract Candidate Parameters
                  </Button>
                  {extractedPreview && (
                    <div className="text-[11px] p-2 rounded bg-background border border-border space-y-1">
                      <div className="font-semibold">Extracted Candidates (Requires User Review):</div>
                      <div className="font-mono text-[10px] text-muted-foreground">
                        {JSON.stringify(extractedPreview.extracted)}
                      </div>
                      {extractedPreview.warnings?.map((w: string, i: number) => (
                        <div key={i} className="text-amber-600 dark:text-amber-400">
                          • {w}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* STEP 2: Account, Size Tiers & Add-Ons */}
        {step === 2 && activeTemplate && (
          <div className="space-y-4 text-xs py-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Linked Trading Account</Label>
                <Select
                  value={accountId}
                  onValueChange={(val) => {
                    setAccountId(val);
                    setStartDateTouched(false);
                    const acc = accounts.find((a) => a.id === val);
                    if (acc) {
                      setCurrency(acc.currency || "USD");
                      if (acc.startingBalanceCents > 0) {
                        setAccountSizeDollars(String(Math.round(acc.startingBalanceCents / 100)));
                      }
                    }
                  }}
                >
                  <SelectTrigger className="h-9">
                    <SelectValue placeholder="Select account" />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name} ({formatCents(a.startingBalanceCents, a.currency || "USD")})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Challenge Label</Label>
                <Input
                  value={challengeName}
                  onChange={(e) => setChallengeName(e.target.value)}
                  className="h-9"
                  placeholder={`${activeTemplate.propFirm} Tracker`}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label>Account Size ($)</Label>
                <Input
                  type="number"
                  value={accountSizeDollars}
                  onChange={(e) => setAccountSizeDollars(e.target.value)}
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Currency</Label>
                <Input
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Start Date</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDateTouched(true);
                    setStartDate(e.target.value);
                  }}
                  className="h-9"
                />
              </div>
            </div>

            {earliestAccountTradeDate && (
              <div className="p-2.5 rounded-lg border border-primary/30 bg-primary/5 flex items-center justify-between gap-2 text-[11px]">
                <span>
                  Detected {earliestAccountTradeDate.count} existing realized trade(s) from{" "}
                  <strong className="font-mono">{earliestAccountTradeDate.earliestDateStr}</strong>.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 text-[10px]"
                  onClick={() => {
                    setStartDateTouched(true);
                    setStartDate(getZonedDateTimeParts(new Date(), appTimezone)?.dateStr || "");
                  }}
                >
                  Start Fresh Today
                </Button>
              </div>
            )}

            {/* Tier Validation Warning if unsupported tier e.g. Neo Nova $75K */}
            {instantiated && !instantiated.tierSupported && (
              <div className="p-3 rounded-xl border border-rose-500/40 bg-rose-500/10 space-y-2.5">
                <div className="font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  Unsupported Account Size Tier (${Number(accountSizeDollars || 0).toLocaleString()})
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Supplied tiers for <strong>{activeTemplate.name}</strong> only cover{" "}
                  {activeTemplate.supportedTiers.map((t) => t.label).join(" and ")}. AlphaPips will not guess intermediate tiers; enter explicit limits below:
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-[11px]">Custom Daily Loss (%)</Label>
                    <Input
                      type="number"
                      step="0.1"
                      placeholder="e.g. 4"
                      value={customDailyLossPct}
                      onChange={(e) => setCustomDailyLossPct(e.target.value)}
                      className="h-8 font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">Custom Max Drawdown (%)</Label>
                    <Input
                      type="number"
                      step="0.1"
                      placeholder="e.g. 4"
                      value={customMaxDdPct}
                      onChange={(e) => setCustomMaxDdPct(e.target.value)}
                      className="h-8 font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            {instantiated?.matchedTier && (
              <div className="p-2.5 rounded-lg border border-profit/30 bg-profit/5 text-profit text-[11px] flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                Matched Tier: <strong>{instantiated.matchedTier.label}</strong>
              </div>
            )}

            {/* Add-ons */}
            {activeTemplate.addons.length > 0 && (
              <div className="space-y-2">
                <Label className="text-xs font-semibold">Optional Add-Ons</Label>
                <div className="space-y-2">
                  {activeTemplate.addons.map((addon) => {
                    const checked = selectedAddons.includes(addon.key);
                    return (
                      <label
                        key={addon.key}
                        className={cn(
                          "flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer",
                          checked ? "border-primary bg-primary/5" : "border-border bg-card",
                        )}
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(v) => {
                            if (v) setSelectedAddons((prev) => [...prev, addon.key]);
                            else setSelectedAddons((prev) => prev.filter((k) => k !== addon.key));
                          }}
                          className="mt-0.5"
                        />
                        <div className="space-y-0.5">
                          <div className="font-semibold text-foreground">{addon.name}</div>
                          <div className="text-[11px] text-muted-foreground">{addon.description}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 3: Review Phases, Rules & Resolve Ambiguities */}
        {step === 3 && activeTemplate && instantiated && (
          <div className="space-y-4 text-xs py-1">
            {/* Phase Matrix Preview */}
            <div className="space-y-2">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-primary" /> Phase Rule Breakdown ({formatCents(accountSizeCents, currency)})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {instantiated.phases.map((p) => (
                  <div key={p.id} className="p-3 rounded-lg border border-border bg-muted/20 space-y-1">
                    <div className="font-semibold text-foreground">{p.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      Target: {p.profitTargetPct != null ? `${p.profitTargetPct}% (${formatCents(p.profitTargetCents || 0, currency)})` : "None (Funded)"}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Daily Loss: {p.dailyLossLimitPct}% ({formatCents(p.dailyLossLimitCents || 0, currency)})
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Max {p.drawdownType} DD: {p.maxDrawdownPct}% ({formatCents(p.maxDrawdownCents || 0, currency)})
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Floor: {p.drawdownType === "static" ? formatCents(accountSizeCents - (p.maxDrawdownCents || 0), currency) : "Trailing HWM"}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* M2 Account Saver / Material Ambiguity Confirmation */}
            {activeTemplate.rules.some((r) => r.ruleKey === "m2_account_saver") && (
              <div
                className={cn(
                  "p-3.5 rounded-xl border space-y-3",
                  unresolvedMaterial.some((u) => u.ruleKey === "m2_account_saver")
                    ? "border-amber-500/40 bg-amber-500/10"
                    : "border-profit/30 bg-profit/5",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-foreground flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                      M2 Account Saver Configuration (2% Trigger)
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      The supplied Maven summary leaves the 2% reference baseline and recovery condition ambiguous. Configure both before activating automated trigger evaluation.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-[11px]">2% Trigger Reference Baseline</Label>
                    <Select
                      value={saverRefBasis}
                      onValueChange={(v) => setSaverRefBasis(v as AccountSaverTriggerReference)}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unset">Unresolved — Needs Confirmation</SelectItem>
                        <SelectItem value="initial_balance">Initial Account Balance</SelectItem>
                        <SelectItem value="current_balance">Current Realized Balance</SelectItem>
                        <SelectItem value="daily_start_equity">Start-of-Day Equity</SelectItem>
                        <SelectItem value="high_water_mark">Peak High-Water Mark</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-[11px]">Trigger Reset / Recovery Policy</Label>
                    <Select
                      value={saverRecoveryCond}
                      onValueChange={(v) => setSaverRecoveryCond(v as AccountSaverRecoveryCondition)}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unset">Unresolved — Needs Confirmation</SelectItem>
                        <SelectItem value="per_trigger_event_reset_to_new_baseline">
                          Reset Baseline After Trigger
                        </SelectItem>
                        <SelectItem value="lifetime_cumulative_triggers">
                          Cumulative Lifetime Triggers (Max 2)
                        </SelectItem>
                        <SelectItem value="reset_on_next_payout">Reset on Approved Payout</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            )}

            {unresolvedMaterial.length > 0 && (
              <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200 space-y-1">
                <div className="font-semibold">
                  {unresolvedMaterial.length} Material Rule Configuration(s) Unresolved:
                </div>
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                  {unresolvedMaterial.map((u) => (
                    <li key={u.id}>{u.title}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 pt-2">
          {step > 1 && (
            <Button type="button" variant="outline" onClick={() => setStep((s) => (s === 3 ? 2 : 1))}>
              Back
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {step < 3 ? (
            <Button type="button" onClick={() => setStep((s) => (s === 1 ? 2 : 3))}>
              Continue
            </Button>
          ) : (
            <>
              {unresolvedMaterial.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => createChallengeMutation.mutate({ activateStrict: false })}
                  disabled={createChallengeMutation.isPending || !accountId}
                >
                  Save as Pending Confirmation
                </Button>
              )}
              <Button
                type="button"
                onClick={() => createChallengeMutation.mutate({ activateStrict: true })}
                disabled={createChallengeMutation.isPending || !accountId}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                Activate Challenge Rulebook
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
