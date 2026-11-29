"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  CandlestickChart,
  Check,
  Loader2,
  Palette,
  ShieldAlert,
  Sparkles,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import {
  useOnboarding,
  TOTAL_SETUP_STEPS,
  CURRENT_ONBOARDING_VERSION,
  type SetupStep,
} from "@/lib/onboarding-store";
import { usePreferences, type DndTheme, type DndDensity } from "@/components/theme-provider";
import { TimezoneSelect } from "@/components/common/timezone-select";
import { INSTRUMENT_CATALOG } from "@/lib/instrument-catalog";
import { useNav } from "@/lib/nav-store";

const STEP_META: Array<{
  key: SetupStep;
  title: string;
  subtitle: string;
  icon: typeof Palette;
}> = [
  {
    key: "welcome",
    title: "Workspace & Theme",
    subtitle: "Choose your visual environment and local timezone.",
    icon: Palette,
  },
  {
    key: "instruments",
    title: "Markets & Instruments",
    subtitle: "Select the pairs, metals, indices, futures, or crypto you trade.",
    icon: CandlestickChart,
  },
  {
    key: "account",
    title: "Trading Account (Optional)",
    subtitle: "Add your starting account or keep existing accounts as-is.",
    icon: Wallet,
  },
  {
    key: "preferences",
    title: "Trading & Risk Rules",
    subtitle: "Set your default session and personal risk guardrails.",
    icon: ShieldAlert,
  },
  {
    key: "alerts",
    title: "Alerts & Review",
    subtitle: "Enable daily workflow preferences and launch AlphaPips.",
    icon: Bell,
  },
];

const THEME_CHOICES: Array<{
  id: DndTheme;
  name: string;
  desc: string;
  swatches: [string, string, string];
}> = [
  {
    id: "nordic",
    name: "Nordic Daylight",
    desc: "Clean crisp light canvas for long analytical sessions",
    swatches: ["#FFFFFF", "#0F172A", "#2F6DF6"],
  },
  {
    id: "terminal",
    name: "Sleek Terminal",
    desc: "Hybrid deep teal sidebar, bright white cards & #BBE6E4 aqua",
    swatches: ["#BBE6E4", "#FFFFFF", "#3C6E71"],
  },
  {
    id: "institutional",
    name: "Slate Contrast",
    desc: "High-legibility slate grey workspace palette",
    swatches: ["#141923", "#1F2937", "#E2E8F0"],
  },
];

const MARKET_GROUPS: Array<{
  id: string;
  label: string;
  symbols: string[];
}> = [
  {
    id: "forex",
    label: "Forex Pairs",
    symbols: ["EURUSD", "GBPUSD", "USDJPY", "USDCAD", "AUDUSD", "GBPJPY", "EURJPY"],
  },
  {
    id: "metals",
    label: "Metals (Gold & Silver)",
    symbols: ["XAUUSD", "XAGUSD", "GC", "SI"],
  },
  {
    id: "indices",
    label: "Indices & Futures",
    symbols: ["NAS100", "SPX500", "US30", "GER40", "NQ", "ES", "CL"],
  },
  {
    id: "crypto",
    label: "Crypto",
    symbols: ["BTCUSD", "ETHUSD", "SOLUSD"],
  },
];

const SESSIONS = [
  { value: "asia", label: "Asia Session" },
  { value: "london", label: "London Session" },
  { value: "ny_am", label: "New York AM" },
  { value: "ny_pm", label: "New York PM" },
] as const;

const ACCOUNT_TYPES = [
  { value: "demo", label: "Demo Account" },
  { value: "live", label: "Live Broker" },
  { value: "prop_eval", label: "Prop Evaluation" },
  { value: "funded", label: "Funded Account" },
] as const;

const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF"];

export function SetupWizard() {
  const {
    state,
    setupStep,
    setupDraft,
    updateDraft,
    nextSetupStep,
    prevSetupStep,
    completeStep,
    setState,
  } = useOnboarding();
  const { setTheme, setDensity } = usePreferences();
  const { navigate } = useNav();
  const qc = useQueryClient();

  const visible = state === "setup";
  const [customSymbolInput, setCustomSymbolInput] = useState("");
  const [existingAccounts, setExistingAccounts] = useState<Array<{ id: string; name: string; accountType: string; currency: string }>>([]);
  const [existingSymbols, setExistingSymbols] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  // Hydrate existing user state cleanly without overwriting saved preferences
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    (async () => {
      try {
        const [meRes, settingsRes] = await Promise.all([
          fetch("/api/me", { cache: "no-store" }),
          fetch("/api/settings", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (meRes.ok) {
          const me = await meRes.json();
          if (Array.isArray(me?.accounts)) {
            setExistingAccounts(me.accounts);
          }
          if (Array.isArray(me?.instruments)) {
            setExistingSymbols(me.instruments.map((i: { symbol: string }) => i.symbol.toUpperCase()));
          }
        }
        if (settingsRes.ok) {
          const sData = await settingsRes.json();
          const s = sData?.settings;
          if (s) {
            const preferredFromServer: string[] = (() => {
              try {
                const parsed = s.preferredInstruments ? JSON.parse(s.preferredInstruments) : [];
                return Array.isArray(parsed) ? parsed : [];
              } catch {
                return [];
              }
            })();
            updateDraft({
              theme: (s.theme as DndTheme) || setupDraft.theme,
              density: s.density === "compact" ? "compact" : "comfortable",
              timezone: s.timezone && s.timezone !== "UTC" ? s.timezone : setupDraft.timezone,
              defaultSession:
                s.defaultSession === "asia" ||
                s.defaultSession === "london" ||
                s.defaultSession === "ny_am" ||
                s.defaultSession === "ny_pm"
                  ? s.defaultSession
                  : setupDraft.defaultSession,
              defaultRiskPct: s.defaultRiskPct ?? setupDraft.defaultRiskPct,
              maxTradesPerDay: s.maxTradesPerDay != null ? String(s.maxTradesPerDay) : setupDraft.maxTradesPerDay,
              dailyLossLimitPct: s.dailyLossLimitPct != null ? String(s.dailyLossLimitPct) : setupDraft.dailyLossLimitPct,
              selectedSymbols:
                preferredFromServer.length > 0 ? preferredFromServer : setupDraft.selectedSymbols,
            });
          }
        }
      } catch {
        // Non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        e.preventDefault();
        void handleSkipWizard();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [visible, saving]);

  if (!visible) return null;

  const currentMeta = STEP_META[setupStep] ?? STEP_META[0];
  const StepIcon = currentMeta.icon;
  const isLastStep = setupStep === TOTAL_SETUP_STEPS - 1;

  function toggleSymbol(symbol: string) {
    const upper = symbol.trim().toUpperCase();
    const list = setupDraft.selectedSymbols;
    if (list.includes(upper)) {
      updateDraft({ selectedSymbols: list.filter((s) => s !== upper) });
    } else {
      updateDraft({ selectedSymbols: [...list, upper] });
    }
  }

  function addCustomSymbol() {
    const clean = customSymbolInput.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, "");
    if (!clean) return;
    if (!setupDraft.selectedSymbols.includes(clean)) {
      updateDraft({ selectedSymbols: [...setupDraft.selectedSymbols, clean] });
    }
    setCustomSymbolInput("");
  }

  async function handleSkipWizard() {
    setState("skipped");
    try {
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          onboardingVersion: CURRENT_ONBOARDING_VERSION,
          onboardingCompletedAt: true,
        }),
      });
    } catch {
      // ignore
    }
  }

  function handleNextStep() {
    completeStep(currentMeta.key);
    nextSetupStep();
  }

  async function handleFinish(launchTour: boolean) {
    setSaving(true);
    try {
      // 1. Save theme, density, timezone, session, risk & instrument preferences
      const selected = setupDraft.selectedSymbols;
      const settingsPayload: Record<string, unknown> = {
        theme: setupDraft.theme,
        density: setupDraft.density,
        timezone: setupDraft.timezone || "UTC",
        displayTimezone: setupDraft.timezone || "UTC",
        tradingTimezone: setupDraft.timezone || "UTC",
        defaultSession: setupDraft.defaultSession,
        defaultRiskPct: setupDraft.defaultRiskPct || "1.0",
        defaultInstrument: selected[0] || null,
        preferredInstruments: JSON.stringify(selected),
        maxTradesPerDay:
          setupDraft.maxTradesPerDay && Number.isFinite(Number(setupDraft.maxTradesPerDay))
            ? Math.max(1, Math.round(Number(setupDraft.maxTradesPerDay)))
            : null,
        dailyLossLimitPct:
          setupDraft.dailyLossLimitPct != null && String(setupDraft.dailyLossLimitPct).trim() !== ""
            ? String(setupDraft.dailyLossLimitPct).trim()
            : null,
        onboardingVersion: CURRENT_ONBOARDING_VERSION,
        onboardingCompletedAt: true,
      };

      // 2. Optionally create trading account (only if opted in with valid non-duplicate name)
      let createdAccountId: string | null = null;
      if (setupDraft.createAccount && setupDraft.accountName.trim()) {
        const dup = existingAccounts.some(
          (a) => a.name.trim().toLowerCase() === setupDraft.accountName.trim().toLowerCase(),
        );
        if (!dup) {
          const balNum = Number(setupDraft.accountBalance);
          const startingBalanceCents = Number.isFinite(balNum) && balNum >= 0 ? Math.round(balNum * 100) : 0;
          const accRes = await fetch("/api/accounts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: setupDraft.accountName.trim(),
              broker: setupDraft.accountBroker.trim() || null,
              accountType: setupDraft.accountType,
              currency: setupDraft.accountCurrency || "USD",
              startingBalanceCents,
              isDefault: existingAccounts.length === 0,
            }),
          });
          if (accRes.ok) {
            const acc = await accRes.json();
            createdAccountId = acc?.id ?? null;
          }
        }
      }

      if (createdAccountId) {
        settingsPayload.defaultAccountId = createdAccountId;
      }

      const setRes = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settingsPayload),
      });
      if (!setRes.ok) {
        throw new Error("Could not save workspace settings.");
      }

      // 3. Create any missing Instrument rows sequentially (fast & avoids duplicates)
      const catalogMap = new Map(INSTRUMENT_CATALOG.map((d) => [d.symbol, d]));
      for (const sym of selected.slice(0, 12)) {
        if (existingSymbols.includes(sym)) continue;
        const def = catalogMap.get(sym);
        await fetch("/api/instruments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol: sym,
            name: def?.displayName ?? sym,
            market: def?.market ?? "custom",
            pipSize: def?.pipSize ?? "0.0001",
            tickSize: def?.tickSize ?? "0.0001",
            contractSize: def?.contractSize ?? "1",
            pricePrecision: def?.pricePrecision ?? 5,
            currency: "USD",
          }),
        }).catch(() => {});
      }

      // 4. Save notification preferences cleanly
      await fetch("/api/notification-preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefs: {
            trading: {
              dailyLoss: Boolean(setupDraft.dailyLossLimitPct),
              dailySummary: setupDraft.enableDailySummary,
            },
            telegram: {
              taskReminders: setupDraft.telegramReminders,
            },
          },
        }),
      }).catch(() => {});

      STEP_META.forEach((m) => completeStep(m.key));
      await qc.invalidateQueries();
      toast.success("Workspace setup saved.");

      if (launchTour) {
        setState("tour");
      } else {
        setState("completed");
        navigate("dashboard");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save setup.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-wizard-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 backdrop-blur-sm p-2 sm:p-4 animate-in fade-in duration-200"
    >
      <div className="w-full max-w-2xl max-h-[94vh] flex flex-col rounded-2xl border border-border bg-card text-card-foreground shadow-2xl overflow-hidden">
        {/* Header + 5-step progress indicator */}
        <div className="border-b border-border px-4 sm:px-6 py-4 space-y-3 bg-muted/20">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-9 w-9 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                <StepIcon className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-[10px] font-mono">
                    Step {setupStep + 1} of {TOTAL_SETUP_STEPS}
                  </Badge>
                  <span className="text-[11px] text-muted-foreground hidden sm:inline">
                    AlphaPips Workspace Setup
                  </span>
                </div>
                <h2 id="setup-wizard-title" className="text-base sm:text-lg font-semibold tracking-tight truncate mt-0.5">
                  {currentMeta.title}
                </h2>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close setup wizard"
              disabled={saving}
              onClick={handleSkipWizard}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-5 gap-1.5" aria-hidden="true">
            {STEP_META.map((step, idx) => (
              <div
                key={step.key}
                className={cn(
                  "h-1.5 rounded-full transition-colors duration-200",
                  idx < setupStep
                    ? "bg-profit"
                    : idx === setupStep
                      ? "bg-primary"
                      : "bg-border",
                )}
              />
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{currentMeta.subtitle}</p>
        </div>

        {/* Scrollable Step Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
          {setupStep === 0 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <label className="text-xs font-semibold text-foreground block">
                  Visual Theme
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {THEME_CHOICES.map((tc) => {
                    const active = setupDraft.theme === tc.id;
                    return (
                      <button
                        key={tc.id}
                        type="button"
                        onClick={() => {
                          updateDraft({ theme: tc.id });
                          setTheme(tc.id);
                        }}
                        className={cn(
                          "rounded-xl border p-3 text-left transition-all",
                          active
                            ? "border-primary bg-primary/5 ring-1 ring-primary"
                            : "border-border bg-background hover:bg-muted/40",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <div className="flex items-center gap-1">
                            {tc.swatches.map((hex) => (
                              <span
                                key={hex}
                                className="h-3.5 w-3.5 rounded-full border border-border/70"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                          {active && <Check className="h-4 w-4 text-primary shrink-0" />}
                        </div>
                        <div className="text-xs font-semibold text-foreground">{tc.name}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                          {tc.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground block">
                    Interface Density
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {(["comfortable", "compact"] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          updateDraft({ density: d });
                          setDensity(d as DndDensity);
                        }}
                        className={cn(
                          "px-3 py-2 rounded-lg border text-xs font-medium capitalize transition-colors",
                          setupDraft.density === d
                            ? "border-primary bg-primary/10 text-foreground font-semibold"
                            : "border-border text-muted-foreground hover:bg-muted/40",
                        )}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground block">
                    Local / Display Timezone
                  </label>
                  <TimezoneSelect
                    value={setupDraft.timezone}
                    onChange={(tz) => updateDraft({ timezone: tz })}
                  />
                </div>
              </div>
            </div>
          )}

          {setupStep === 1 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs text-muted-foreground">
                  Selected: <span className="font-semibold text-foreground">{setupDraft.selectedSymbols.length}</span> markets
                </div>
                <div className="flex items-center gap-1.5">
                  <Input
                    value={customSymbolInput}
                    onChange={(e) => setCustomSymbolInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addCustomSymbol();
                      }
                    }}
                    placeholder="Add custom (e.g. XAGUSD)"
                    className="h-8 w-44 text-xs font-mono"
                  />
                  <Button type="button" size="sm" variant="outline" onClick={addCustomSymbol} className="h-8 text-xs">
                    Add
                  </Button>
                </div>
              </div>

              <div className="space-y-3">
                {MARKET_GROUPS.map((group) => (
                  <div key={group.id} className="space-y-1.5">
                    <div className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
                      {group.label}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {group.symbols.map((sym) => {
                        const selected = setupDraft.selectedSymbols.includes(sym);
                        return (
                          <button
                            key={sym}
                            type="button"
                            onClick={() => toggleSymbol(sym)}
                            className={cn(
                              "px-2.5 py-1.5 rounded-lg border text-xs font-mono transition-colors flex items-center gap-1.5",
                              selected
                                ? "border-primary bg-primary text-primary-foreground font-semibold"
                                : "border-border bg-background text-foreground hover:bg-muted/50",
                            )}
                          >
                            {selected && <Check className="h-3 w-3" />}
                            {sym}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {setupStep === 2 && (
            <div className="space-y-4">
              {existingAccounts.length > 0 && (
                <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
                  <div className="text-xs font-semibold text-foreground">
                    Existing Accounts Detected ({existingAccounts.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {existingAccounts.map((acc) => (
                      <Badge key={acc.id} variant="secondary" className="text-[11px]">
                        {acc.name} · {acc.currency}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Your existing accounts will remain untouched unless you opt in to create an additional account below.
                  </p>
                </div>
              )}

              <div className="flex items-center justify-between rounded-xl border border-border p-3.5 bg-background">
                <div>
                  <div className="text-xs font-semibold text-foreground">
                    Create a New Trading Account Now
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Optional — you can also add or sync broker accounts later under Accounts.
                  </div>
                </div>
                <Switch
                  checked={setupDraft.createAccount}
                  onCheckedChange={(v) => updateDraft({ createAccount: v })}
                  aria-label="Create a new trading account"
                />
              </div>

              {setupDraft.createAccount && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Account Name</label>
                    <Input
                      value={setupDraft.accountName}
                      onChange={(e) => updateDraft({ accountName: e.target.value })}
                      placeholder="e.g. FTMO 100K Eval or IC Markets Live"
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Account Type</label>
                    <Select
                      value={setupDraft.accountType}
                      onValueChange={(v) => updateDraft({ accountType: v as typeof setupDraft.accountType })}
                    >
                      <SelectTrigger className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ACCOUNT_TYPES.map((t) => (
                          <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Broker / Prop Firm</label>
                    <Input
                      value={setupDraft.accountBroker}
                      onChange={(e) => updateDraft({ accountBroker: e.target.value })}
                      placeholder="Optional (e.g. FTMO, Pepperstone)"
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Currency</label>
                      <Select
                        value={setupDraft.accountCurrency}
                        onValueChange={(v) => updateDraft({ accountCurrency: v })}
                      >
                        <SelectTrigger className="h-9 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CURRENCIES.map((c) => (
                            <SelectItem key={c} value={c}>{c}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Starting Balance</label>
                      <Input
                        type="number"
                        min="0"
                        value={setupDraft.accountBalance}
                        onChange={(e) => updateDraft({ accountBalance: e.target.value })}
                        className="h-9 text-xs font-mono"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {setupStep === 3 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Primary Trading Session</label>
                <Select
                  value={setupDraft.defaultSession}
                  onValueChange={(v) => updateDraft({ defaultSession: v as typeof setupDraft.defaultSession })}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SESSIONS.map((s) => (
                      <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  Pre-selected when logging new trades.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Default Risk per Trade (%)</label>
                <Input
                  type="number"
                  min="0.1"
                  max="10"
                  step="0.1"
                  value={setupDraft.defaultRiskPct}
                  onChange={(e) => updateDraft({ defaultRiskPct: e.target.value })}
                  className="h-9 text-xs font-mono"
                />
                <p className="text-[11px] text-muted-foreground">
                  Used by the Risk Calculator &amp; trade form.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Max Trades / Day (Optional)</label>
                <Input
                  type="number"
                  min="1"
                  value={setupDraft.maxTradesPerDay}
                  onChange={(e) => updateDraft({ maxTradesPerDay: e.target.value })}
                  placeholder="Leave empty for no cap"
                  className="h-9 text-xs font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Daily Loss Guardrail % (Optional)</label>
                <Input
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={setupDraft.dailyLossLimitPct}
                  onChange={(e) => updateDraft({ dailyLossLimitPct: e.target.value })}
                  placeholder="e.g. 3.0"
                  className="h-9 text-xs font-mono"
                />
              </div>
            </div>
          )}

          {setupStep === 4 && (
            <div className="space-y-4">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between rounded-xl border border-border p-3.5 bg-background">
                  <div>
                    <div className="text-xs font-semibold text-foreground">
                      Daily Risk &amp; Drawdown Alerts
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Flag in-app warnings when daily risk limits approach threshold.
                    </div>
                  </div>
                  <Switch
                    checked={setupDraft.enableDailySummary}
                    onCheckedChange={(v) => updateDraft({ enableDailySummary: v })}
                  />
                </div>

                <div className="flex items-center justify-between rounded-xl border border-border p-3.5 bg-background">
                  <div>
                    <div className="text-xs font-semibold text-foreground">
                      Telegram Task &amp; Daily News Integration
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      You can connect your bot token anytime under Preferences → Telegram &amp; Calendar News Alerts.
                    </div>
                  </div>
                  <Switch
                    checked={setupDraft.telegramReminders}
                    onCheckedChange={(v) => updateDraft({ telegramReminders: v })}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-border bg-muted/30 p-3.5 space-y-2 text-xs">
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  Setup Summary
                </div>
                <div className="grid grid-cols-2 gap-y-1.5 gap-x-4 text-[11px]">
                  <span className="text-muted-foreground">Theme &amp; Density:</span>
                  <span className="font-medium capitalize">{setupDraft.theme} · {setupDraft.density}</span>
                  <span className="text-muted-foreground">Timezone:</span>
                  <span className="font-mono">{setupDraft.timezone}</span>
                  <span className="text-muted-foreground">Markets:</span>
                  <span className="font-mono truncate">
                    {setupDraft.selectedSymbols.slice(0, 5).join(", ")}
                    {setupDraft.selectedSymbols.length > 5 ? ` +${setupDraft.selectedSymbols.length - 5}` : ""}
                  </span>
                  <span className="text-muted-foreground">Default Session / Risk:</span>
                  <span className="font-mono">{setupDraft.defaultSession} · {setupDraft.defaultRiskPct}%</span>
                  <span className="text-muted-foreground">New Account:</span>
                  <span>
                    {setupDraft.createAccount && setupDraft.accountName.trim()
                      ? `${setupDraft.accountName.trim()} (${setupDraft.accountCurrency})`
                      : "Skipped / keep existing"}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="border-t border-border px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={setupStep === 0 || saving}
              onClick={prevSetupStep}
            >
              <ArrowLeft className="h-4 w-4 mr-1" /> Back
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={handleSkipWizard}
              className="text-muted-foreground"
            >
              Skip Setup
            </Button>
          </div>

          <div className="flex items-center gap-2">
            {!isLastStep ? (
              <Button type="button" size="sm" onClick={handleNextStep}>
                {setupStep === 2 && !setupDraft.createAccount ? "Skip / Continue" : "Continue"}
                <ArrowRight className="h-4 w-4 ml-1" />
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleFinish(false)}
                >
                  Save &amp; Go to Dashboard
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleFinish(true)}
                >
                  {saving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}
                  Save &amp; Start Tour
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
