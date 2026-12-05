"use client";

/**
 * TradeFormView — 5-step wizard trade form.
 *
 * Steps (tabs):
 *   1. Trade Info        — account, strategy, symbol, direction, status,
 *                          date/time, session, timeframe, news impact,
 *                          thesis, evidence uploads, advanced (ICT setup,
 *                          psychology, behavior flags, tags).
 *   2. Setup Checklist   — items extracted from the selected strategy's
 *                          rulesJson, each with checkbox + REQUIRED badge,
 *                          live adherence %, immutable-snapshot note.
 *   3. Risk & Sizing     — planned entry/stop/target (required), lot size,
 *                          risk %, auto-calculated stop distance, R:R,
 *                          risk amount, planned profit.
 *   4. Partial Exits     — add/remove named exit levels; weighted exit
 *                          price + total R derived from planned stop/entry.
 *   5. Review & Save     — summary cards + Save as Draft / Save Trade.
 *
 * Defensive fetching (fetchAccounts / fetchStrategies) returns plain arrays
 * regardless of whether the API wraps its response in `{ items: [...] }` or
 * returns a bare array. Query keys include accountId so per-account
 * invalidation works as expected.
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNav } from "@/lib/nav-store";
import { calculatePlanAdherence, calculatePositionSize, calculateTradeMetrics, type ExecutionFill } from "@/lib/financial-engine";
import {
  assessInstrumentEconomics,
  parseInitialRiskSnapshot,
  resolveQuoteToAccountConversion,
  toInstrumentEconomics,
  type InitialRiskSnapshot,
} from "@/lib/instrument-bridge";
import { convertCurrency, getInstrumentQuoteCurrency } from "@/lib/instrument-catalog";
import { formatSignedCents } from "@/lib/money";
import { Decimal } from "decimal.js";
import {
  evaluateChecklist,
  parseAnswers,
  extractChecklist,
  type ChecklistItem,
  type ChecklistAnswerValue,
  type GradingThresholds,
  DEFAULT_GRADING_THRESHOLDS,
} from "@/lib/checklist-evaluation";
import { extractCustomFields, type StrategyCustomField } from "@/lib/strategy-custom-fields";
import { NEWS_EVENTS, getNewsEventLabel } from "@/lib/news-events";
import {
  TIMEFRAMES as MEDIA_TIMEFRAMES,
  TIMEFRAME_GROUPS,
  getTimeframeGroup,
  getTimeframeLabel,
} from "@/lib/timeframes";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/ui/action-button";
import { useBackgroundOpsStore } from "@/lib/background-ops-store";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { FieldLabel } from "@/components/common/field-label";
import { ImageAnnotator, type ImageAnnotation } from "@/components/common/image-annotator";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Image as ImageIcon,
  AlertTriangle,
  Lock,
  X,
  CheckCircle2,
  Zap,
  TrendingUp,
  TrendingDown,
  ListChecks,
  Send,
} from "lucide-react";
import {
  generateTempId,
  optimisticInsert,
  optimisticUpdate,
  reconcileTempId,
  rollbackOptimisticInsert,
  notifyOptimisticFailure,
} from "@/lib/optimistic";
import { InstrumentSelector } from "@/components/common/instrument-selector";
import {
  findInstrument,
  normalizeSymbol,
  resolveInstrument,
  unitLabel,
  distanceInUnits,
  type InstrumentDef,
} from "@/lib/instrument-catalog";
import {
  TelegramPostComposer,
  type TelegramPostDraftValue,
  type ComposerMediaItem,
} from "@/components/telegram/telegram-post-composer";
import type { FormatterTradeInput } from "@/lib/telegram/formatter";
import { TradeOutcomeSelector } from "@/components/trade/trade-outcome-selector";
import {
  checkOutcomeConflict,
  computePositionExposure,
  formatOutcomeLabel,
  getTradeDisplayLifecycleAndOutcome,
  inferOutcomeFromPnlCents,
  parseStoredOutcomeMetadata,
  type TradeOutcomeSelection,
  type TradeResultEntryMode,
} from "@/lib/trade-outcome";
import { parseTradeProvenance } from "@/lib/instrument-bridge";
import { useAppTimezone } from "@/lib/use-app-timezone";
import {
  CANONICAL_SESSIONS,
  classifyTradingSession,
  formatInstantInTimezone,
  formatTimezoneDisplayLabel,
  getSessionLabel,
  getZonedDateTimeParts,
  zonedDateTimeToUtc,
} from "@/lib/trading-session";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const DRAFT_KEY_PREFIX = "alphapips-trade-draft";
function getDraftKey(uid?: string, tradeId?: string | null) {
  if (tradeId) {
    return `${DRAFT_KEY_PREFIX}-${uid || "local"}-edit-${tradeId}`;
  }
  return `${DRAFT_KEY_PREFIX}-${uid || "local"}-new`;
}

const SESSIONS = CANONICAL_SESSIONS;

const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1D"] as const;

const STATUSES = [
  { value: "draft", label: "Draft" },
  { value: "open", label: "Open" },
  { value: "partial", label: "Partially Closed" },
  { value: "closed", label: "Closed" },
  { value: "planned", label: "Planned" },
  { value: "cancelled", label: "Cancelled" },
] as const;

const PSYCH_BEFORE = [
  "calm", "confident", "hesitant", "fearful", "FOMO",
  "impatient", "distracted", "excited", "tired", "focused",
];
const PSYCH_AFTER = [
  "satisfied", "frustrated", "regret", "relief",
  "overconfident", "disappointed", "calm", "confused", "angry",
];
const BEHAVIOR_FLAGS = [
  "entered_early", "broke_rules", "moved_stop", "moved_target",
  "exited_early", "revenge_trade", "overtraded", "increased_size",
  "chased_price", "ignored_plan",
];

const ACCEPTED_MEDIA =
  "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime";

const STEP_ORDER = ["trade-info", "checklist", "risk", "exits", "review"] as const;
type StepKey = (typeof STEP_ORDER)[number];

const STEP_META: Record<StepKey, { index: number; label: string; short: string }> = {
  "trade-info": { index: 1, label: "Trade Details", short: "Details" },
  "checklist": { index: 2, label: "Strategy & Checklist", short: "Strategy" },
  "risk": { index: 3, label: "Risk & Sizing", short: "Sizing" },
  "exits": { index: 4, label: "Partial Exits", short: "Exits" },
  "review": { index: 5, label: "Confirm & Save", short: "Confirm" },
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

async function fetchMe() {
  const res = await fetch("/api/me", { cache: "no-store" });
  if (!res.ok) return null;
  return res.json();
}

/** Fetch the user's accounts as a plain array (defensive). Returns [] on
 *  any error or unexpected shape. */
async function fetchAccounts(accountId?: string) {
  try {
    const qs = new URLSearchParams({ ...(accountId ? { accountId } : {}) }).toString();
    const url = `/api/accounts${qs ? `?${qs}` : ""}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return [];
    const data = await res.json();
    const arr = data?.items ?? data?.accounts ?? (Array.isArray(data) ? data : []);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/** Fetch the user's strategies as a plain array (defensive). Returns [] on
 *  any error or unexpected shape. */
async function fetchStrategies() {
  try {
    const res = await fetch("/api/strategies", { cache: "no-store" });
    if (!res.ok) return [];
    const data = await res.json();
    const arr = data?.items ?? data?.strategies ?? (Array.isArray(data) ? data : []);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function safeJsonParse(json: string | null | undefined | any, fallback: any): any {
  if (!json) return fallback;
  if (typeof json === "object") return json;
  try { return JSON.parse(json); } catch { return fallback; }
}

/** Format a numeric price with the given decimal precision (default 5,
 *  matching the historical forex-major behaviour). Returns "—" when the
 *  value is missing or non-finite. Pass the selected instrument's
 *  `pricePrecision` to render prices with the right number of decimals
 *  (e.g. 2 for gold, 1 for indices, 0 for YM). */
function fmtPrice(
  value: number | string | null | undefined,
  precision: number = 5,
): string {
  if (value == null || value === "") return "—";
  const n = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(n)) return "—";
  const p =
    Number.isFinite(precision) && precision >= 0 && precision <= 8
      ? Math.round(precision)
      : 5;
  return n.toFixed(p);
}

/** Format a money amount given a dollars-number (NOT cents). */
function fmtMoney(dollars: number | null | undefined, currency = "USD"): string {
  if (dollars == null || !Number.isFinite(dollars)) return "—";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(dollars);
  } catch {
    return `$${dollars.toFixed(2)}`;
  }
}

/** Generate a short random id for client-side list items. */
function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

function isClosedResultMode(status: string, mode: TradeResultEntryMode): TradeResultEntryMode {
  return status === "closed" ? mode : "executions";
}

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

export function TradeFormView() {
  const { params, navigate } = useNav();
  const hasNavHydrated = useNav((s) => s._hasHydrated);
  const confirm = useConfirm();
  const qc = useQueryClient();
  const editingId = params.id;
  const { timezone: appTimezone, isLoading: timezoneLoading } = useAppTimezone();

  /* ---------- Fetch metadata ---------- */
  const { data: meta } = useQuery({ queryKey: ["me"], queryFn: fetchMe });
  const { data: accountsData } = useQuery({
    queryKey: ["accounts-form", meta?.user?.id ?? "anon"],
    queryFn: () => fetchAccounts(),
  });
  const { data: strategiesData } = useQuery({
    queryKey: ["strategies-form"],
    queryFn: fetchStrategies,
  });

  // Defensive: pick arrays whether the API returns a bare array or an
  // `{ items: [...] }` envelope. Falls back to /api/me lists too.
  const accounts: any[] = (Array.isArray(accountsData)
    ? accountsData
    : Array.isArray((accountsData as any)?.items)
      ? (accountsData as any).items
      : Array.isArray(meta?.accounts)
        ? meta.accounts
        : []) as any[];
  const strategies: any[] = (Array.isArray(strategiesData)
    ? strategiesData
    : Array.isArray((strategiesData as any)?.items)
      ? (strategiesData as any).items
      : Array.isArray(meta?.strategies)
        ? meta.strategies
        : []) as any[];
  const tags: any[] = Array.isArray(meta?.tags)
    ? meta.tags
    : Array.isArray((meta as any)?.tags?.items)
      ? (meta as any).tags.items
      : [];

  /* ---------- Existing trade (edit mode) ---------- */
  const {
    data: existing,
    isLoading: isExistingLoading,
    isError: isExistingError,
    error: existingError,
    refetch: refetchExisting,
  } = useQuery({
    queryKey: ["trade", editingId],
    queryFn: async () => {
      const res = await fetch(`/api/trades/${editingId}`, { cache: "no-store" });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `Failed to load trade details (HTTP ${res.status})`);
      }
      return res.json();
    },
    enabled: !!editingId,
    retry: 1,
    staleTime: 0,
  });

  const { data: telegramSettingsData } = useQuery({
    queryKey: ["telegram-settings"],
    queryFn: async () => {
      const res = await fetch("/api/telegram/settings", { cache: "no-store" });
      if (!res.ok) return null;
      return res.json();
    },
  });

  const { data: existingTelegramPostData } = useQuery({
    queryKey: ["telegram-trade-post", editingId],
    queryFn: async () => {
      const res = await fetch(`/api/telegram/trade-post?tradeId=${editingId}`, { cache: "no-store" });
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!editingId,
  });

  const tgConnectedAndVerified = Boolean(
    telegramSettingsData?.connection?.channelConfigured &&
      telegramSettingsData?.connection?.channelVerified,
  );
  const tgChannelTitle: string | null = telegramSettingsData?.connection?.channelTitle ?? null;
  const tgAutoPublishDefault = Boolean(
    telegramSettingsData?.publishing?.enabled &&
      telegramSettingsData?.connection?.canPublishTrades,
  );

  // Respect saved/default auto-publish preference only for fresh unsaved trades unless user toggled manually.
  useEffect(() => {
    if (editingId) return;
    if (telegramToggleTouchedRef.current) return;
    if (tgAutoPublishDefault) {
      setPublishToTelegram(true);
    }
  }, [editingId, tgAutoPublishDefault]);

  // Hydrate existing saved/draft Telegram post when editing a trade.
  useEffect(() => {
    const saved = existingTelegramPostData?.post;
    if (!editingId || !saved) return;
    if (telegramToggleTouchedRef.current) return;
    const savedIds = Array.isArray(saved.selectedMediaIds) ? saved.selectedMediaIds : [];
    for (const mid of savedIds) knownUploadedMediaIdsRef.current.add(mid);
    setTelegramPost({
      messageText: typeof saved.messageText === "string" ? saved.messageText : "",
      parseMode: saved.parseMode === "HTML" ? "HTML" : "plain",
      selectedMediaIds: savedIds,
      templateId: typeof saved.templateId === "string" ? saved.templateId : null,
    });
  }, [editingId, existingTelegramPostData]);

  /* ---------- Form state ---------- */
  const today = new Date();
  const initialZonedParts = getZonedDateTimeParts(today, appTimezone) ?? {
    dateStr: today.toISOString().slice(0, 10),
    timeStr: today.toTimeString().slice(0, 5),
  };
  const initialAutoSession = classifyTradingSession(today).session ?? "ny_am";
  const [form, setForm] = useState<any>({
    accountId: "",
    strategyId: "",
    instrumentSymbol: "",
    direction: "long",
    status: "open",
    outcome: "pending" as TradeOutcomeSelection,
    tradeDate: initialZonedParts.dateStr,
    tradeTime: initialZonedParts.timeStr,
    exitDate: "",
    exitTime: "",
    session: initialAutoSession,
    sessionMode: "auto" as "auto" | "manual",
    dstDisambiguation: "earlier" as "earlier" | "later",
    timeframe: "5m",
    newsEvent: "none",
    thesisWhy: "",
    checklistAnswers: {} as Record<string, ChecklistAnswerValue>,
    plannedEntryPrice: "",
    plannedStopPrice: "",
    plannedTargetPrice: "",
    lotSize: "1",
    riskPct: "0.5",
    // Exit price for P&L calculation — decoupled from plannedTargetPrice
    // so stops, partials, and manual exits never silently submit TP.
    actualExitPrice: "",
    // Plan adherence: did the trader follow the plan?
    followedPlan: true,
    actualEntryPrice: "",
    initialStopPrice: "",
    actualStopPrice: "",
    lockedInitialRiskSnapshot: null as InitialRiskSnapshot | null,
    actualTargetPrice: "",
    actualLotSize: "",
    resultMode: "executions" as TradeResultEntryMode,
    manualPnlAmount: "",
    manualPnlCurrency: "",
    manualPnlKind: "net" as "net" | "gross",
    actualEntryFills: [] as Array<{
      id: string;
      price: string;
      quantity: string;
      timestamp?: string;
      externalTicket?: string;
      externalOrderTicket?: string;
      commissionCents?: number;
      swapCents?: number;
      feeCents?: number;
      profitCents?: number;
    }>,
    actualExitFills: [] as Array<{
      id: string;
      price: string;
      quantity: string;
      timestamp?: string;
      externalTicket?: string;
      externalOrderTicket?: string;
      commissionCents?: number;
      swapCents?: number;
      feeCents?: number;
      profitCents?: number;
    }>,
    fees: "",
    commission: "",
    swap: "",
    slippage: "",
    partialExits: [] as Array<{ id: string; name: string; price: string }>,
    behaviorFlags: [] as string[],
    tags: [] as string[],
    notes: "",
    lessons: "",
    psychBefore: { moodTags: [], confidence: 3, energy: 3, impact: "moderate" },
    psychAfter: { moodTags: [], confidence: 3, energy: 3, impact: "moderate" },
    setup: {
      htfContext: { weeklyBias: "bullish", dailyBias: "bullish" },
      liquidity: [],
      structure: [],
      entryModel: "FVG",
      session: "ny_am",
      timeframe: "5m",
    },
    thesis: {
      narrative: "",
      liquidityTarget: "",
      confirms: [],
      invalidates: [],
      target: "",
      earlyExit: "",
    },
    uploadedMedia: [] as any[],
    isDraft: false,
  });

  const [entryMode, setEntryMode] = useState<"quick" | "advanced">(editingId ? "advanced" : "quick");
  const [activeStep, setActiveStep] = useState<StepKey>("trade-info");
  const [allowBrokerOverride, setAllowBrokerOverride] = useState(false);

  useEffect(() => {
    if (editingId) {
      setEntryMode("advanced");
      setActiveStep("trade-info");
    }
    setAllowBrokerOverride(false);
    hydratedExistingKeyRef.current = null;
  }, [editingId]);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveErrorMsg, setSaveErrorMsg] = useState<string | null>(null);
  const submitLockRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const outcomeManualRef = useRef(false);
  const dateTimeTouchedRef = useRef(false);
  const hydratedTimezoneRef = useRef<string | null>(null);
  const [publishToTelegram, setPublishToTelegram] = useState(false);
  const [telegramPost, setTelegramPost] = useState<TelegramPostDraftValue>({
    messageText: "",
    parseMode: "plain",
    selectedMediaIds: [],
    templateId: null,
  });
  const telegramToggleTouchedRef = useRef(false);
  const knownUploadedMediaIdsRef = useRef<Set<string>>(new Set());
  const quickMediaInputRef = useRef<HTMLInputElement>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [autosaveState, setAutosaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [restoredDraftInfo, setRestoredDraftInfo] = useState<{ timestamp?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initialAutosaveSkipRef = useRef(true);
  const [deletedMediaIds, setDeletedMediaIds] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");

  function addTag(tagToAdd?: string) {
    const val = (tagToAdd ?? tagInput).trim();
    if (!val) return;
    if (!(form.tags ?? []).includes(val)) {
      setForm((f: any) => ({ ...f, tags: [...(f.tags ?? []), val] }));
    }
    if (!tagToAdd) setTagInput("");
  }

  function removeTag(tagToRemove: string) {
    setForm((f: any) => ({
      ...f,
      tags: (f.tags ?? []).filter((t: string) => t !== tagToRemove),
    }));
  }

  // Instant real-time financial metrics preview (strictly separating Planned Risk vs Realized P&L)
  const toOptionalCents = (val: string | number | null | undefined): number => {
    const n = typeof val === "number" ? val : parseFloat(String(val ?? ""));
    return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) : 0;
  };

  const quickMetrics = useMemo(() => {
    if (!form.instrumentSymbol) return null;
    const isPlannedSetup = form.status === "planned";
    const isPartialTrade = form.status === "partial";
    const isClosedTrade = form.status === "closed";
    const effQuickEntry = form.actualEntryPrice || form.plannedEntryPrice;
    const effQuickQty = form.actualLotSize || form.lotSize || "1";
    const validExitLegs = (Array.isArray(form.actualExitFills) ? form.actualExitFills : []).filter(
      (x: any) => x.price !== "" && x.quantity !== "" && Number(x.price) > 0 && Number(x.quantity) > 0,
    );

    const instr = resolveInstrument(form.instrumentSymbol);
    const assessment = assessInstrumentEconomics(instr);
    const quickAccountCurrency =
      accounts.find((a: any) => a.id === form.accountId)?.currency ?? "USD";

    const feesCents = toOptionalCents(form.fees);
    const commissionCents = toOptionalCents(form.commission);
    const swapCents = toOptionalCents(form.swap);
    const slippageCents = toOptionalCents(form.slippage);
    const totalCostsCents = feesCents + commissionCents + swapCents + slippageCents;

    // Level 3: Manual P&L preview
    if (isClosedTrade && form.resultMode === "manual_pnl") {
      const manualNum = parseFloat(String(form.manualPnlAmount ?? "").trim());
      const manualCurr = (form.manualPnlCurrency || quickAccountCurrency).trim().toUpperCase();
      const fxManual = resolveQuoteToAccountConversion(manualCurr, quickAccountCurrency);
      if (!Number.isFinite(manualNum)) {
        return {
          previewStatus: "unavailable" as const,
          accountCurrency: quickAccountCurrency,
          fxRateSource: fxManual.rateSource,
          fxRateEffectiveDate: fxManual.rateEffectiveDate,
          economicsStatus: "user_entered" as const,
          hasRealizedPnl: false,
          metrics: null,
        };
      }
      if (fxManual.rateSource === "unavailable" || fxManual.conversionRate == null) {
        return {
          previewStatus: "unavailable" as const,
          accountCurrency: quickAccountCurrency,
          fxRateSource: fxManual.rateSource,
          fxRateEffectiveDate: fxManual.rateEffectiveDate,
          economicsStatus: "unresolved" as const,
          hasRealizedPnl: false,
          metrics: null,
        };
      }
      const rawCents = Math.round(manualNum * 100);
      const acctRaw =
        manualCurr === quickAccountCurrency
          ? rawCents
          : Math.round(rawCents * fxManual.conversionRate);
      const netAcctCents =
        form.manualPnlKind === "gross" ? acctRaw - totalCostsCents : acctRaw;
      const isEstFx = fxManual.rateSource === "benchmark" && !fxManual.isLiveBrokerFeed;
      return {
        previewStatus: isEstFx ? ("estimated" as const) : ("verified" as const),
        accountCurrency: quickAccountCurrency,
        fxRateSource: fxManual.rateSource,
        fxRateEffectiveDate: fxManual.rateEffectiveDate,
        economicsStatus: "user_entered" as const,
        hasRealizedPnl: true,
        metrics: {
          convertedNetPnlCents: netAcctCents,
          netPnlNativeCents: netAcctCents,
          actualR: null,
        } as any,
      };
    }

    // Level 4: Qualitative Only (never fabricates realized P&L)
    if (isClosedTrade && form.resultMode === "qualitative_only") {
      return {
        previewStatus: "qualitative_only" as const,
        accountCurrency: quickAccountCurrency,
        fxRateSource: "identity" as const,
        fxRateEffectiveDate: null,
        economicsStatus: "qualitative_only" as const,
        hasRealizedPnl: false,
        metrics: null,
      };
    }

    // For Planned Setups or Open/Closed Execution trades: require entry price to compute preview
    if (!effQuickEntry) return null;

    const validEntryLegs = (Array.isArray(form.actualEntryFills) ? form.actualEntryFills : []).filter(
      (x: any) => x.price !== "" && x.quantity !== "" && Number(x.price) > 0 && Number(x.quantity) > 0,
    );
    const fills: ExecutionFill[] = isPlannedSetup
      ? []
      : !allowBrokerOverride && validEntryLegs.length > 0
        ? validEntryLegs.map((leg: any) => ({
            kind: "entry" as const,
            price: String(leg.price),
            quantity: String(leg.quantity),
          }))
        : [{ kind: "entry", price: effQuickEntry, quantity: effQuickQty }];

    if (!isPlannedSetup && (isClosedTrade || isPartialTrade)) {
      if (validExitLegs.length > 0) {
        for (const leg of validExitLegs) {
          fills.push({ kind: "exit", price: String(leg.price), quantity: String(leg.quantity) });
        }
      } else if (form.actualExitPrice) {
        const entryQtyNum = parseFloat(effQuickQty || "1") || 1;
        const exitQty = isPartialTrade ? String(Math.max(0.01, entryQtyNum * 0.5)) : effQuickQty;
        fills.push({ kind: "exit", price: form.actualExitPrice, quantity: exitQty });
      }
    }

    const hasExitInFills = fills.some((f) => f.kind === "exit");
    if ((isClosedTrade || isPartialTrade) && !hasExitInFills) {
      return null;
    }

    try {
      const economics = toInstrumentEconomics(instr, quickAccountCurrency);
      const fx = resolveQuoteToAccountConversion(
        economics.quoteCurrency,
        quickAccountCurrency,
      );
      if (assessment.isUnresolved || fx.rateSource === "unavailable") {
        return {
          previewStatus: "unavailable" as const,
          accountCurrency: quickAccountCurrency,
          fxRateSource: fx.rateSource,
          fxRateEffectiveDate: fx.rateEffectiveDate,
          economicsStatus: assessment.status,
          hasRealizedPnl: false,
          metrics: null,
        };
      }
      const effectiveInitialStopForCalc =
        form.lockedInitialRiskSnapshot?.initialStopPrice ||
        form.initialStopPrice ||
        null;
      const metrics = calculateTradeMetrics({
        direction: form.direction,
        instrument: economics,
        accountCurrency: quickAccountCurrency,
        plannedEntryPrice: form.plannedEntryPrice || null,
        plannedStopPrice: form.plannedStopPrice || null,
        plannedTargetPrice: form.plannedTargetPrice || null,
        plannedQuantity: form.lotSize || effQuickQty,
        actualStopPrice: effectiveInitialStopForCalc,
        requireActualStopForR: true,
        fills,
        feesCents,
        commissionCents,
        swapCents,
        slippageCents,
        conversionRate: fx.conversionRate,
        conversionDirection: fx.conversionDirection,
      });
      const previewStatus =
        assessment.isEstimatedDefault || fx.rateSource === "benchmark"
          ? ("estimated" as const)
          : ("verified" as const);
      return {
        previewStatus,
        accountCurrency: quickAccountCurrency,
        fxRateSource: fx.rateSource,
        fxRateEffectiveDate: fx.rateEffectiveDate,
        economicsStatus: assessment.status,
        hasRealizedPnl: hasExitInFills,
        metrics,
      };
    } catch {
      return null;
    }
  }, [
    accounts,
    form.accountId,
    form.plannedEntryPrice,
    form.actualEntryPrice,
    form.actualEntryFills,
    form.actualExitPrice,
    form.actualExitFills,
    allowBrokerOverride,
    form.actualLotSize,
    form.initialStopPrice,
    form.actualStopPrice,
    form.lockedInitialRiskSnapshot,
    form.plannedTargetPrice,
    form.instrumentSymbol,
    form.status,
    form.direction,
    form.lotSize,
    form.plannedStopPrice,
    form.fees,
    form.commission,
    form.swap,
    form.slippage,
    form.resultMode,
    form.manualPnlAmount,
    form.manualPnlCurrency,
    form.manualPnlKind,
  ]);
  // Per-upload File + XHR refs, keyed by each placeholder's tempId. Keeping
  // these in a ref Map (not React state) means progress ticks don't trigger
  // re-renders of the File objects, and Cancel can abort the in-flight XHR
  // while Retry can re-send the stored File without the user re-selecting it.
  const fileRefs = useRef<
    Map<string, { file: File; xhr: XMLHttpRequest | null }>
  >(new Map());

  /* ---------- Strategy detail (versions + rulesJson) ---------- */
  const { data: strategyDetail } = useQuery({
    queryKey: ["strategy-for-form", form.strategyId],
    queryFn: async () => {
      if (!form.strategyId) return null;
      const res = await fetch(`/api/strategies/${form.strategyId}`, { cache: "no-store" });
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!form.strategyId,
  });

  const selectedStrategyVersion = useMemo(() => {
    const versions: any[] = strategyDetail?.versions ?? [];
    if (versions.length === 0) return null;
    if (form.strategyVersionId) {
      return (
        versions.find((v: any) => v.id === form.strategyVersionId) ?? versions[0]
      );
    }
    return versions[0];
  }, [strategyDetail, form.strategyVersionId]);

  const checklistItems: ChecklistItem[] = useMemo(
    () => extractChecklist(selectedStrategyVersion?.rulesJson),
    [selectedStrategyVersion?.rulesJson],
  );

  const strategyCustomFields: StrategyCustomField[] = useMemo(
    () => extractCustomFields(selectedStrategyVersion?.rulesJson, !!form.strategyId),
    [selectedStrategyVersion?.rulesJson, form.strategyId],
  );

  const checklistThresholds: GradingThresholds | null = useMemo(() => {
    if (!selectedStrategyVersion?.rulesJson) return DEFAULT_GRADING_THRESHOLDS;
    try {
      const parsed = JSON.parse(selectedStrategyVersion.rulesJson);
      if (parsed?.gradingThresholds && typeof parsed.gradingThresholds === "object") {
        return { ...DEFAULT_GRADING_THRESHOLDS, ...parsed.gradingThresholds };
      }
    } catch {
      // fall through
    }
    return DEFAULT_GRADING_THRESHOLDS;
  }, [selectedStrategyVersion?.rulesJson]);

  const evaluation = useMemo(
    () =>
      evaluateChecklist(
        checklistItems,
        (form.checklistAnswers ?? {}) as Record<string, ChecklistAnswerValue>,
        checklistThresholds,
      ),
    [checklistItems, form.checklistAnswers, checklistThresholds],
  );

  /* ---------- Instrument catalog lookup ---------- */
  // Resolve the selected symbol against the static instrument catalog so
  // the form can drive price-precision formatting, unit labels (pips /
  // points / ticks), and the per-instrument risk preview without an API
  // roundtrip. Falls back to a synthetic `custom` def for unknown symbols
  // so the form always has a usable InstrumentDef.
  const selectedInstrument: InstrumentDef = useMemo(
    () => resolveInstrument(form.instrumentSymbol),
    [form.instrumentSymbol],
  );
  const isKnownInstrument = !!findInstrument(form.instrumentSymbol);
  const pricePrecision = selectedInstrument.pricePrecision;
  const unitWord = unitLabel(selectedInstrument.market);

  /* ---------- Timezone & Automatic Session Classification ---------- */
  const zonedEntryResult = useMemo(
    () =>
      zonedDateTimeToUtc(
        form.tradeDate || "",
        form.tradeTime || "09:00",
        appTimezone,
        form.dstDisambiguation === "later" ? "later" : "earlier",
      ),
    [form.tradeDate, form.tradeTime, appTimezone, form.dstDisambiguation],
  );

  const activeTimezoneLabel = useMemo(
    () => formatTimezoneDisplayLabel(appTimezone, zonedEntryResult.instant ?? new Date()),
    [appTimezone, zonedEntryResult.instant],
  );

  const sessionClassification = useMemo(() => {
    if (!zonedEntryResult.instant) return null;
    return classifyTradingSession(zonedEntryResult.instant, {
      market: selectedInstrument?.market ?? null,
    });
  }, [zonedEntryResult.instant, selectedInstrument?.market]);

  // Once appTimezone resolves for a fresh unsaved trade (or when appTimezone changes without user editing),
  // reflect the current instant or re-project the existing instant into the configured timezone.
  useEffect(() => {
    if (editingId || timezoneLoading) return;
    if (dateTimeTouchedRef.current) return;
    if (hydratedTimezoneRef.current === appTimezone) return;
    hydratedTimezoneRef.current = appTimezone;
    const parts = getZonedDateTimeParts(new Date(), appTimezone);
    if (!parts) return;
    setForm((f: any) => ({
      ...f,
      tradeDate: parts.dateStr,
      tradeTime: parts.timeStr,
    }));
  }, [editingId, timezoneLoading, appTimezone]);

  // Automatically recalculate trading session whenever timestamp or market changes in auto mode
  useEffect(() => {
    if (form.sessionMode !== "auto") return;
    if (!sessionClassification) return;
    const targetSession = sessionClassification.session ?? "";
    if (form.session !== targetSession || form.setup?.session !== targetSession) {
      setForm((f: any) => ({
        ...f,
        session: targetSession,
        setup: { ...(f.setup || {}), session: targetSession },
      }));
    }
  }, [form.sessionMode, sessionClassification, form.session, form.setup?.session]);

  /* ---------- Effects: defaults, edits, drafts ---------- */

  // Default account (first or marked-isDefault) once /api/me resolves.
  useEffect(() => {
    if (form.accountId) return;
    if (accounts.length === 0) return;
    const def = accounts.find((a: any) => a.isDefault) ?? accounts[0];
    if (def) setForm((f: any) => ({ ...f, accountId: def.id }));
  }, [accounts, form.accountId]);

  // Reset checklist answers + versionId when strategy changes (new trades).
  // When editing, skipStrategyResetRef prevents the load effect's restored
  // values from being clobbered on the very next strategy-change tick.
  const skipStrategyResetRef = useRef(false);
  const hydratedExistingKeyRef = useRef<string | null>(null);
  const lastStrategyIdForResetRef = useRef<string>(form.strategyId);
  useEffect(() => {
    if (lastStrategyIdForResetRef.current === form.strategyId) {
      skipStrategyResetRef.current = false;
      return;
    }
    lastStrategyIdForResetRef.current = form.strategyId;
    if (skipStrategyResetRef.current) {
      skipStrategyResetRef.current = false;
      return;
    }
    setForm((f: any) => ({
      ...f,
      checklistAnswers: {},
      strategyVersionId: "",
    }));
  }, [form.strategyId]);

  // Default the strategy version to the latest (`versions[0]`) when the
  // detail loads and no version is currently selected.
  useEffect(() => {
    if (!strategyDetail) return;
    const versions: any[] = strategyDetail.versions ?? [];
    if (versions.length === 0) return;
    const matches = versions.some((v: any) => v.id === form.strategyVersionId);
    if (!matches) {
      setForm((f: any) => ({ ...f, strategyVersionId: versions[0].id }));
    }
  }, [strategyDetail, form.strategyVersionId]);

  // Load existing trade for editing.
  useEffect(() => {
    if (!existing) return;
    const nextHydrateKey = `${existing.id}:${existing.updatedAt ?? ""}:${appTimezone}`;
    if ((existing.strategyId ?? "") !== form.strategyId) {
      skipStrategyResetRef.current = true;
    }

    const evals = Array.isArray(existing.checklistEvaluations)
      ? [...existing.checklistEvaluations].sort(
          (a: any, b: any) =>
            new Date(b.evaluatedAt).getTime() - new Date(a.evaluatedAt).getTime(),
        )
      : [];
    const latestEval = evals[0];
    const restoredAnswers = latestEval?.rawAnswersJson
      ? parseAnswers(latestEval.rawAnswersJson)
      : {};

    const parsedSetup = safeJsonParse(existing.setupJson, {});
    const setup = {
      htfContext: { weeklyBias: "bullish", dailyBias: "bullish" },
      liquidity: [],
      structure: [],
      entryModel: "FVG",
      session: existing.session ?? "ny_am",
      timeframe: "5m",
      ...(parsedSetup && typeof parsedSetup === "object" ? parsedSetup : {}),
    };

    const entryTime = existing.entryTime
      ? new Date(existing.entryTime)
      : setup?.plannedTime
        ? new Date(setup.plannedTime)
        : null;
    const zonedExistingParts =
      entryTime && !isNaN(entryTime.getTime())
        ? getZonedDateTimeParts(entryTime, appTimezone)
        : null;
    const exitTimeDate = existing.exitTime ? new Date(existing.exitTime) : null;
    const zonedExitParts =
      exitTimeDate && !isNaN(exitTimeDate.getTime())
        ? getZonedDateTimeParts(exitTimeDate, appTimezone)
        : null;
    const resolvedMarket = existing.market ?? resolveInstrument(existing.instrumentSymbol).market;
    const autoClassifiedExisting =
      entryTime && !isNaN(entryTime.getTime())
        ? classifyTradingSession(entryTime, { market: resolvedMarket }).session
        : null;
    const storedModeFlag = (setup as any)?._sessionMode;
    const restoredSessionMode: "auto" | "manual" =
      storedModeFlag === "manual"
        ? "manual"
        : storedModeFlag === "auto"
          ? "auto"
          : existing.session && autoClassifiedExisting && existing.session !== autoClassifiedExisting
            ? "manual"
            : "auto";
    const thesis = safeJsonParse(existing.thesisJson, {
      narrative: "",
      liquidityTarget: "",
      confirms: [],
      invalidates: [],
      target: "",
      earlyExit: "",
      why: existing.notes ?? "",
    });

    const lifecycleDisplay = getTradeDisplayLifecycleAndOutcome(existing);
    const storedOutcomeMeta = parseStoredOutcomeMetadata(existing.setupJson);
    const prov = parseTradeProvenance(existing);
    const existingExecs = Array.isArray(existing.executions) ? existing.executions : [];
    const mapFill = (e: any, prefix: string, idx: number) => ({
      id: e.id || `${prefix}_${idx}`,
      price: String(e.price ?? ""),
      quantity: String(e.quantity ?? ""),
      timestamp: e.timestamp ? String(e.timestamp) : undefined,
      externalTicket: e.externalTicket ? String(e.externalTicket) : undefined,
      externalOrderTicket: e.externalOrderTicket ? String(e.externalOrderTicket) : undefined,
      commissionCents: typeof e.commissionCents === "number" ? e.commissionCents : undefined,
      swapCents: typeof e.swapCents === "number" ? e.swapCents : undefined,
      feeCents: typeof e.feeCents === "number" ? e.feeCents : undefined,
      profitCents: typeof e.profitCents === "number" ? e.profitCents : undefined,
    });
    const entryLegs = existingExecs
      .filter((e: any) => e.kind === "entry")
      .map((e: any, idx: number) => mapFill(e, "entry", idx));
    const exitLegs = existingExecs
      .filter((e: any) => e.kind === "exit")
      .map((e: any, idx: number) => mapFill(e, "exit", idx));
    const storedPlanAdherence = safeJsonParse(existing.planAdherenceJson, {});
    const restoredEntryQtyNum = entryLegs.reduce(
      (sum: number, e: any) => sum + (parseFloat(String(e.quantity ?? "0")) || 0),
      0,
    );
    const restoredEntryQty =
      restoredEntryQtyNum > 0
        ? String(Number(restoredEntryQtyNum.toFixed(4)))
        : "";
    const restoredEntryAvg = (() => {
      if (existing.entryPriceAvg) return String(existing.entryPriceAvg);
      if (storedPlanAdherence.actualEntryPrice) return String(storedPlanAdherence.actualEntryPrice);
      const totalQ = entryLegs.reduce((s: number, e: any) => s + (parseFloat(e.quantity) || 0), 0);
      if (totalQ > 0) {
        const w = entryLegs.reduce(
          (s: number, e: any) => s + (parseFloat(e.price) || 0) * (parseFloat(e.quantity) || 0),
          0,
        );
        return String(w / totalQ);
      }
      return entryLegs[0]?.price ?? "";
    })();
    const restoredExitAvg = (() => {
      if (existing.exitPriceAvg) return String(existing.exitPriceAvg);
      const totalQ = exitLegs.reduce((s: number, e: any) => s + (parseFloat(e.quantity) || 0), 0);
      if (totalQ > 0) {
        const w = exitLegs.reduce(
          (s: number, e: any) => s + (parseFloat(e.price) || 0) * (parseFloat(e.quantity) || 0),
          0,
        );
        return String(w / totalQ);
      }
      return exitLegs[0]?.price ?? "";
    })();
    const restoredPlannedQty =
      (typeof setup?.plannedQuantity === "string" && setup.plannedQuantity.trim() !== ""
        ? setup.plannedQuantity
        : null) ??
      existing.positionSize ??
      restoredEntryQty ??
      "1";
    const restoredActualQty =
      storedPlanAdherence.actualLotSize ||
      setup?._initialRiskSnapshot?.actualQuantity ||
      restoredEntryQty ||
      existing.positionSize ||
      "";
    const restoredMode: TradeResultEntryMode =
      storedOutcomeMeta?.resultMode ??
      (prov.economics?.economicsStatus === "qualitative_only"
        ? "qualitative_only"
        : prov.economics?.economicsStatus === "user_entered"
          ? "manual_pnl"
          : "executions");
    outcomeManualRef.current = true;

    const restoredTags: string[] = safeJsonParse(existing.tagsJson, []);
    const restoredBehaviorFlags: string[] = safeJsonParse(existing.behaviorFlagsJson, []);
    const restoredNotes = existing.notes ?? "";
    const restoredLessons = existing.lessons ?? "";
    if (
      hydratedExistingKeyRef.current !== existing.id &&
      (Boolean(restoredNotes.trim()) ||
        Boolean(restoredLessons.trim()) ||
        restoredTags.length > 0 ||
        restoredBehaviorFlags.length > 0 ||
        (setup?.customFields && Object.keys(setup.customFields).length > 0))
    ) {
      setAdvancedOpen(true);
    }
    hydratedExistingKeyRef.current = nextHydrateKey;

    setForm((f: any) => ({
      ...f,
      accountId: existing.accountId,
      instrumentSymbol: existing.instrumentSymbol,
      direction: existing.direction,
      status: lifecycleDisplay.lifecycleKey,
      outcome: lifecycleDisplay.outcomeKey === "cancelled" ? "pending" : lifecycleDisplay.outcomeKey,
      resultMode: restoredMode,
      manualPnlAmount:
        restoredMode === "manual_pnl" && existing.netPnlCents != null
          ? (existing.netPnlCents / 100).toFixed(2)
          : "",
      manualPnlCurrency: prov.economics?.manualPnlSourceCurrency ?? "",
      manualPnlKind: prov.economics?.manualPnlKind ?? "net",
      tradeDate: zonedExistingParts ? zonedExistingParts.dateStr : f.tradeDate,
      tradeTime: zonedExistingParts ? zonedExistingParts.timeStr : f.tradeTime,
      exitDate: zonedExitParts ? zonedExitParts.dateStr : "",
      exitTime: zonedExitParts ? zonedExitParts.timeStr : "",
      session:
        restoredSessionMode === "auto" && autoClassifiedExisting !== undefined
          ? (autoClassifiedExisting ?? existing.session ?? "")
          : (existing.session ?? ""),
      sessionMode: restoredSessionMode,
      dstDisambiguation: "earlier",
      timeframe: setup?.timeframe ?? "5m",
      newsEvent: (existing as any).newsEvent ?? "none",
      thesisWhy: thesis?.why ?? "",
      strategyId: existing.strategyId ?? "",
      strategyVersionId: existing.strategyVersionId ?? "",
      checklistAnswers: restoredAnswers,
      plannedEntryPrice: existing.plannedEntryPrice ?? "",
      plannedStopPrice: existing.plannedStopPrice ?? "",
      plannedTargetPrice: existing.plannedTargetPrice ?? "",
      lotSize: restoredPlannedQty,
      // Restore actual entry, initial stop snapshot, trailing/active stop, exit fills, and costs independently from planned levels.
      actualEntryPrice: restoredEntryAvg,
      initialStopPrice: parseInitialRiskSnapshot(existing.setupJson)?.initialStopPrice ?? "",
      actualStopPrice:
        setup?.activeStopPrice ??
        existing?.mt5LivePosition?.stopLoss ??
        setup?._mt5Meta?.brokerCurrentStopLoss ??
        storedPlanAdherence.actualStopPrice ??
        "",
      lockedInitialRiskSnapshot: parseInitialRiskSnapshot(existing.setupJson),
      actualExitPrice: restoredExitAvg,
      actualEntryFills: entryLegs,
      actualExitFills: exitLegs,
      fees: existing.feesCents ? (existing.feesCents / 100).toFixed(2) : "",
      commission: existing.commissionCents ? (existing.commissionCents / 100).toFixed(2) : "",
      swap: existing.swapCents ? (existing.swapCents / 100).toFixed(2) : "",
      slippage: existing.slippageCents ? (existing.slippageCents / 100).toFixed(2) : "",
      riskPct: existing.plannedRiskPct
        ? (() => {
            if (existing.riskAmountCents && existing.accountBalanceCents && existing.accountBalanceCents > 0) {
              const calc = (existing.riskAmountCents / existing.accountBalanceCents) * 100;
              return calc.toFixed(4).replace(/\.?0+$/, "");
            }
            const n = Number(existing.plannedRiskPct);
            if (!Number.isFinite(n) || n <= 0) return "0.5";
            if (n <= 0.20) {
              return (n * 100).toFixed(4).replace(/\.?0+$/, "");
            }
            return n.toFixed(4).replace(/\.?0+$/, "");
          })()
        : "0.5",
      partialExits: (() => {
        // Prefer the TradeTarget rows returned by the server (Fix #3 —
        // persisted partial exits). Map them back into the form's
        // {id, name, price} shape.
        const targets = Array.isArray(existing.targets) ? existing.targets : [];
        if (targets.length > 0) {
          return targets.map((t: any, idx: number) => ({
            id: t.id || `tp_${idx}`,
            name: t.label || `TP${idx + 1}`,
            price: t.price ?? "",
            quantityPct: t.quantityPct && t.quantityPct !== "0" ? t.quantityPct : "",
          }));
        }
        // Fallback: legacy trades that stored partial exits inline.
        const inline = Array.isArray(existing.partialExits) ? existing.partialExits : [];
        return inline;
      })(),
      behaviorFlags: restoredBehaviorFlags,
      tags: restoredTags,
      notes: restoredNotes,
      lessons: restoredLessons,
      psychBefore: safeJsonParse(existing.psychBeforeJson, f.psychBefore),
      psychAfter: safeJsonParse(existing.psychAfterJson, f.psychAfter),
      // Load plan adherence from the stored JSON blob; never hide actuals on executed/MT5 trades
      followedPlan:
        existing.sourceType === "mt5" || existing.sourceType === "mt5_sync" || existingExecs.length > 0
          ? storedPlanAdherence.followedPlan === true
          : storedPlanAdherence.followedPlan !== false &&
            !setup?.activeStopPrice &&
            !(restoredActualQty && restoredActualQty !== restoredPlannedQty),
      actualTargetPrice:
        storedPlanAdherence.actualTargetPrice ||
        setup?._mt5Meta?.brokerTakeProfit ||
        existing?.mt5LivePosition?.takeProfit ||
        "",
      actualLotSize: restoredActualQty,
      setup,
      thesis,
      uploadedMedia: [],
      isDraft: existing.isDraft ?? false,
    }));

    // Fetch signed URLs for existing media in parallel (Fix 3 — N+1 query).
    if (existing.media?.length > 0) {
      Promise.all(
        existing.media.map(async (m: any) => {
          try {
            const res = await fetch(`/api/media/${m.id}`);
            if (res.ok) {
              const detail = await res.json();
              // Deserialize the MediaAnnotation rows back into the
              // ImageAnnotation shape the ImageAnnotator expects
              // ({ id, kind, x1, y1, x2, y2, text?, color }). The API stores
              // each row as { id, mediaId, kind, payloadJson }. The payload
              // is the geometry + style JSON written by either this form or
              // the trade-detail ImageViewer.
              const annotations: ImageAnnotation[] = (detail.annotations ?? [])
                .map((row: any): ImageAnnotation | null => {
                  let p: any = {};
                  try { p = row.payloadJson ? JSON.parse(row.payloadJson) : {}; } catch {}
                  if (!row.kind || typeof p.x1 !== "number") return null;
                  return {
                    id: row.id,
                    kind: row.kind,
                    x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2,
                    text: typeof p.text === "string" ? p.text : undefined,
                    color: typeof p.color === "string" ? p.color : "#EF4444",
                  };
                })
                .filter((a: ImageAnnotation | null): a is ImageAnnotation => a !== null);
              return {
                ...m,
                url: detail.url,
                caption: detail.caption ?? m.caption ?? "",
                timeframe: detail.timeframe ?? m.timeframe ?? "",
                annotations,
              };
            }
          } catch {
            // ignore
          }
          return m;
        }),
      ).then((mediaWithUrls) => {
        setForm((f: any) => ({ ...f, uploadedMedia: mediaWithUrls }));
      });
    }
  }, [existing, appTimezone]);

  // Deep-link pre-fills: ?date=YYYY-MM-DD (from calendar), or sizing parameters from Risk Calculator
  useEffect(() => {
    if (editingId) return;
    const hasParams =
      params.date ||
      params.symbol ||
      params.direction ||
      params.entry ||
      params.stop ||
      params.target ||
      params.size ||
      params.accountId ||
      params.plannedRiskCents ||
      params.plannedRiskPct;
    if (!hasParams) return;

    setForm((f: any) => {
      const next = { ...f };
      if (params.date) {
        next.tradeDate = params.date;
        if (!next.tradeTime) next.tradeTime = "09:00";
      }
      if (params.symbol) {
        next.instrumentSymbol = params.symbol.toUpperCase();
      }
      if (params.direction === "long" || params.direction === "short") {
        next.direction = params.direction;
      }
      if (params.entry) {
        next.plannedEntryPrice = params.entry;
      }
      if (params.stop) {
        next.plannedStopPrice = params.stop;
      }
      if (params.target) {
        next.plannedTargetPrice = params.target;
      }
      if (params.size) {
        next.lotSize = params.size;
      }
      if (params.accountId) {
        next.accountId = params.accountId;
      }
      if (params.plannedRiskCents) {
        const val = parseInt(params.plannedRiskCents, 10);
        if (!isNaN(val) && val > 0) next.plannedRiskAmountCents = val;
      }
      if (params.plannedRiskPct) {
        next.riskPct = params.plannedRiskPct;
        next.plannedRiskPercent = params.plannedRiskPct;
      }
      return next;
    });
  }, [
    params.date,
    params.symbol,
    params.direction,
    params.entry,
    params.stop,
    params.target,
    params.size,
    params.accountId,
    params.plannedRiskCents,
    params.plannedRiskPct,
    editingId,
  ]);

  // Autosave draft (new trades only).
  useEffect(() => {
    if (!hasNavHydrated || editingId) return;
    if (initialAutosaveSkipRef.current) {
      initialAutosaveSkipRef.current = false;
      return;
    }
    setAutosaveState("saving");
    const t = setTimeout(() => {
      try {
        const payload = {
          ...form,
          entryMode,
          activeStep,
          publishToTelegram,
          telegramPost,
          _savedAt: new Date().toISOString(),
        };
        const key = getDraftKey(meta?.user?.id, editingId);
        localStorage.setItem(key, JSON.stringify(payload));
        setAutosaveState("saved");
        setLastSavedAt(new Date());
      } catch {
        setAutosaveState("error");
      }
    }, 600);
    return () => clearTimeout(t);
  }, [form, entryMode, activeStep, publishToTelegram, telegramPost, editingId, meta?.user?.id]);

  // Restore draft on mount (new trades only).
  useEffect(() => {
    if (!hasNavHydrated || editingId) return;
    const key = getDraftKey(meta?.user?.id, editingId);
    let saved = localStorage.getItem(key);
    if (!saved) {
      // Backward compatibility with legacy draft keys
      const legacyUserKey = `${DRAFT_KEY_PREFIX}-${meta?.user?.id || "local"}`;
      saved = localStorage.getItem(legacyUserKey) || localStorage.getItem("dnd-trade-draft-5step");
    }
    if (!saved) return;
    try {
      const parsed = JSON.parse(saved);
      // Any media that was mid-upload when the page closed can't be resumed
      if (Array.isArray(parsed.uploadedMedia)) {
        parsed.uploadedMedia = parsed.uploadedMedia.map((m: any) =>
          m?.status === "uploading" ? { ...m, status: "failed" } : m,
        );
      }
      setForm((f: any) => ({ ...f, ...parsed }));
      if (parsed.entryMode === "quick" || parsed.entryMode === "advanced") {
        setEntryMode(parsed.entryMode);
      }
      if (parsed.activeStep) {
        setActiveStep(parsed.activeStep);
      }
      if (typeof parsed.publishToTelegram === "boolean") {
        telegramToggleTouchedRef.current = true;
        setPublishToTelegram(parsed.publishToTelegram);
      }
      if (parsed.telegramPost && typeof parsed.telegramPost === "object") {
        const restoredMedia = Array.isArray(parsed.telegramPost.selectedMediaIds)
          ? parsed.telegramPost.selectedMediaIds.filter((x: unknown): x is string => typeof x === "string")
          : [];
        for (const mid of restoredMedia) knownUploadedMediaIdsRef.current.add(mid);
        setTelegramPost({
          messageText: typeof parsed.telegramPost.messageText === "string" ? parsed.telegramPost.messageText : "",
          parseMode: parsed.telegramPost.parseMode === "HTML" ? "HTML" : "plain",
          selectedMediaIds: restoredMedia,
          templateId: typeof parsed.telegramPost.templateId === "string" ? parsed.telegramPost.templateId : null,
        });
      }
      const timeStr = parsed._savedAt
        ? new Date(parsed._savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : undefined;
      setRestoredDraftInfo({ timestamp: timeStr });
      if (parsed._savedAt) {
        setLastSavedAt(new Date(parsed._savedAt));
        setAutosaveState("saved");
      }
    } catch {
      // ignore
    }
  }, [editingId, meta?.user?.id]);

  function discardDraft() {
    try {
      const key = getDraftKey(meta?.user?.id, editingId);
      localStorage.removeItem(key);
      const legacyUserKey = `${DRAFT_KEY_PREFIX}-${meta?.user?.id || "local"}`;
      localStorage.removeItem(legacyUserKey);
      localStorage.removeItem("dnd-trade-draft-5step");
    } catch {}
    setRestoredDraftInfo(null);
    setLastSavedAt(null);
    setAutosaveState("idle");
    telegramToggleTouchedRef.current = false;
    setPublishToTelegram(tgAutoPublishDefault);
    knownUploadedMediaIdsRef.current = new Set();
    setTelegramPost({
      messageText: "",
      parseMode: "plain",
      selectedMediaIds: [],
      templateId: null,
    });
    const curToday = new Date();
    const curZoned = getZonedDateTimeParts(curToday, appTimezone) ?? {
      dateStr: curToday.toISOString().slice(0, 10),
      timeStr: curToday.toTimeString().slice(0, 5),
    };
    const curAutoSession = classifyTradingSession(curToday).session ?? "ny_am";
    dateTimeTouchedRef.current = false;
    const defaultAcc = accounts.find((a: any) => a.isDefault) ?? accounts[0];
    setForm({
      accountId: defaultAcc?.id ?? "",
      strategyId: "",
      instrumentSymbol: "",
      direction: "long",
      status: "open",
      outcome: "pending",
      tradeDate: curZoned.dateStr,
      tradeTime: curZoned.timeStr,
      exitDate: "",
      exitTime: "",
      session: curAutoSession,
      sessionMode: "auto",
      dstDisambiguation: "earlier",
      timeframe: "5m",
      newsEvent: "none",
      thesisWhy: "",
      checklistAnswers: {},
      plannedEntryPrice: "",
      plannedStopPrice: "",
      plannedTargetPrice: "",
      lotSize: "1",
      riskPct: "0.5",
      actualExitPrice: "",
      actualEntryFills: [],
      actualExitFills: [],
      followedPlan: true,
      actualEntryPrice: "",
      actualStopPrice: "",
      actualTargetPrice: "",
      actualLotSize: "",
      partialExits: [],
      behaviorFlags: [],
      tags: [],
      notes: "",
      lessons: "",
      psychBefore: { moodTags: [], confidence: 3, energy: 3, impact: "moderate" },
      psychAfter: { moodTags: [], confidence: 3, energy: 3, impact: "moderate" },
      setup: {
        htfContext: { weeklyBias: "bullish", dailyBias: "bullish" },
        liquidity: [],
        structure: [],
        entryModel: "FVG",
        session: "ny_am",
        timeframe: "5m",
      },
      thesis: {
        narrative: "",
        liquidityTarget: "",
        confirms: [],
        invalidates: [],
        target: "",
        earlyExit: "",
      },
      uploadedMedia: [],
      isDraft: false,
    });
    toast.success("Draft discarded. Started fresh trade.");
  }

  // Warn before navigating away while media uploads are in-flight. The
  // uploads use XHR (not service workers / background sync), so closing or
  // refreshing the tab would abort them and the placeholder items would
  // never complete.
  useEffect(() => {
    const hasUploading = form.uploadedMedia?.some(
      (m: any) => m.status === "uploading",
    );
    if (!hasUploading) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [form.uploadedMedia]);

  /* ---------- Field helpers ---------- */

  function setField(path: string, value: any) {
    idempotencyKeyRef.current = null;
    if (saveStatus === "error") {
      setSaveStatus("idle");
      setSaveErrorMsg(null);
    }
    if (path === "outcome") {
      outcomeManualRef.current = true;
    } else if (path === "status") {
      outcomeManualRef.current = false;
    } else if (path === "tradeDate" || path === "tradeTime") {
      dateTimeTouchedRef.current = true;
    }
    setForm((f: any) => {
      const next = { ...f };
      const parts = path.split(".");
      let cur: any = next;
      for (let i = 0; i < parts.length - 1; i++) {
        cur[parts[i]] = { ...cur[parts[i]] };
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = value;
      if (path === "session") {
        next.sessionMode = "manual";
        next.setup = { ...(next.setup || {}), session: value };
      }
      if ((path === "lotSize" || path === "actualLotSize") && next.status === "closed") {
        const nextEffQty = String(next.actualLotSize || next.lotSize || "").trim();
        if (nextEffQty !== "") {
          if (Array.isArray(next.actualExitFills) && next.actualExitFills.length === 1) {
            next.actualExitFills = [{ ...next.actualExitFills[0], quantity: nextEffQty }];
          }
          if (Array.isArray(next.actualEntryFills) && next.actualEntryFills.length === 1) {
            next.actualEntryFills = [{ ...next.actualEntryFills[0], quantity: nextEffQty }];
          }
        }
      }
      if (path === "status") {
        if (value === "open" || value === "planned" || value === "partial" || value === "draft" || value === "cancelled") {
          next.outcome = "pending";
        } else if (value === "closed") {
          const curPnl =
            quickMetrics?.hasRealizedPnl
              ? (quickMetrics?.metrics?.convertedNetPnlCents ?? quickMetrics?.metrics?.netPnlNativeCents)
              : null;
          next.outcome = curPnl != null ? inferOutcomeFromPnlCents(curPnl) : (next.outcome === "pending" || next.outcome === "partial" ? "win" : next.outcome);
        }
      }
      return next;
    });
  }

  // Keep inferred outcome updated on closed execution/manual trades when exit/entry prices change and user hasn't manually overridden outcome
  useEffect(() => {
    if (outcomeManualRef.current) return;
    if (form.status !== "closed") return;
    if (form.resultMode === "qualitative_only") return;
    if (!quickMetrics?.hasRealizedPnl) return;
    const curPnl = quickMetrics?.metrics?.convertedNetPnlCents ?? quickMetrics?.metrics?.netPnlNativeCents;
    if (curPnl != null) {
      const inferred = inferOutcomeFromPnlCents(curPnl);
      if (form.outcome !== inferred) {
        setForm((f: any) => ({ ...f, outcome: inferred }));
      }
    }
  }, [form.status, form.resultMode, quickMetrics, form.outcome]);

  function toggleArrayField(path: string, value: string) {
    setForm((f: any) => {
      const next = { ...f };
      const parts = path.split(".");
      let cur: any = next;
      for (let i = 0; i < parts.length - 1; i++) {
        cur[parts[i]] = { ...cur[parts[i]] };
        cur = cur[parts[i]];
      }
      const key = parts[parts.length - 1];
      const arr = Array.isArray(cur[key]) ? [...cur[key]] : [];
      const idx = arr.indexOf(value);
      if (idx >= 0) arr.splice(idx, 1);
      else arr.push(value);
      cur[key] = arr;
      return next;
    });
  }

  function updateChecklistAnswer(itemId: string, checked: boolean) {
    setForm((f: any) => {
      const cur = f.checklistAnswers?.[itemId] ?? { checked: false };
      const nextAnswers = {
        ...f.checklistAnswers,
        [itemId]: { ...cur, checked },
      };
      // Drop note when unchecked so storage stays clean.
      if (!checked && nextAnswers[itemId].note) {
        delete nextAnswers[itemId].note;
      }
      return { ...f, checklistAnswers: nextAnswers };
    });
  }

  /* ---------- File upload (non-blocking, concurrent, with progress) ----------
   *
   * Each selected file is added to `form.uploadedMedia` immediately as a
   * placeholder with `status: "uploading"` and a per-item `progress` (0-100).
   * Uploads run concurrently via XMLHttpRequest so progress events fire per
   * file without blocking the form (the old implementation awaited each
   * upload in a sequential for-loop). The File + XHR for each tempId live in
   * the `fileRefs` ref Map (not state), so Cancel can abort and Retry can
   * re-send without storing heavy File objects in React state.
   */

  function handleFileUpload(files: FileList | File[]) {
    const fileList = Array.from(files);
    for (const file of fileList) {
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      // Detect kind from MIME type so the form immediately knows whether to
      // render an <img> (annotation-able) or a <video controls> element.
      const clientKind = file.type.startsWith("video/") ? "video" : "image";
      const mediaItem: any = {
        tempId,
        filename: file.name,
        originalName: file.name,
        kind: clientKind,
        status: "uploading",
        progress: 0,
        fileSize: file.size,
        annotations: [],
        caption: "",
        timeframe: "",
      };
      // Add the placeholder immediately so the user sees progress right
      // away, then kick off the upload in the background (non-blocking).
      setForm((f: any) => ({
        ...f,
        uploadedMedia: [...(f.uploadedMedia ?? []), mediaItem],
      }));
      uploadFile(file, tempId);
    }
  }

  function uploadFile(file: File, tempId: string) {
    const formData = new FormData();
    formData.append("file", file);
    if (editingId) formData.append("tradeId", editingId);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/media");
    fileRefs.current.set(tempId, { file, xhr });

    // Real upload progress — only XMLHttpRequest exposes this; fetch()
    // ReadableStream request bodies don't have progress events yet.
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const progress = Math.round((e.loaded / e.total) * 100);
        setForm((f: any) => ({
          ...f,
          uploadedMedia: f.uploadedMedia.map((m: any) =>
            m.tempId === tempId ? { ...m, progress } : m,
          ),
        }));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText);
          // Fetch the signed URL so the preview can render immediately.
          fetch(`/api/media/${data.id}`)
            .then((r) => r.json())
            .then((detail) => {
              setForm((f: any) => ({
                ...f,
                uploadedMedia: f.uploadedMedia.map((m: any) =>
                  m.tempId === tempId
                    ? {
                        ...m,
                        ...data,
                        id: data.id,
                        url: detail.url,
                        status: "uploaded",
                        progress: 100,
                      }
                    : m,
                ),
              }));
            })
            .catch(() => {
              // Signed-URL fetch failed — still mark uploaded with raw data.
              setForm((f: any) => ({
                ...f,
                uploadedMedia: f.uploadedMedia.map((m: any) =>
                  m.tempId === tempId
                    ? {
                        ...m,
                        ...data,
                        id: data.id,
                        status: "uploaded",
                        progress: 100,
                      }
                    : m,
                ),
              }));
            });
          // Upload finished — drop the File/XHR ref (Retry not needed).
          fileRefs.current.delete(tempId);
          toast.success(`${file.name} uploaded.`);
        } catch {
          markUploadFailed(tempId, file.name);
        }
      } else {
        // Surface the server's error message when present (e.g. "File too
        // large. Max 20 MB.").
        let msg = `Failed to upload ${file.name}`;
        try {
          const err = JSON.parse(xhr.responseText);
          if (err?.error) msg = err.error;
        } catch {}
        markUploadFailed(tempId, file.name, msg);
      }
    };

    xhr.onerror = () => markUploadFailed(tempId, file.name);
    // onabort is fired when cancelUpload calls xhr.abort(); cancelUpload
    // already removes the item from state and clears the ref, so this is
    // a no-op kept for completeness.
    xhr.onabort = () => {};

    xhr.send(formData);
  }

  function markUploadFailed(tempId: string, filename: string, msg?: string) {
    setForm((f: any) => ({
      ...f,
      uploadedMedia: f.uploadedMedia.map((m: any) =>
        m.tempId === tempId ? { ...m, status: "failed" } : m,
      ),
    }));
    // Keep the File in the ref (clear the xhr) so Retry can re-send it.
    const entry = fileRefs.current.get(tempId);
    if (entry) fileRefs.current.set(tempId, { file: entry.file, xhr: null });
    toast.error(msg ?? `Failed to upload ${filename}`);
  }

  function cancelUpload(tempId: string) {
    const entry = fileRefs.current.get(tempId);
    if (entry?.xhr) {
      try { entry.xhr.abort(); } catch {}
    }
    fileRefs.current.delete(tempId);
    setForm((f: any) => ({
      ...f,
      uploadedMedia: f.uploadedMedia.filter((m: any) => m.tempId !== tempId),
    }));
  }

  function retryUpload(tempId: string) {
    const entry = fileRefs.current.get(tempId);
    if (!entry?.file) {
      toast.error("This file is no longer available to retry. Please re-select it.");
      return;
    }
    setForm((f: any) => ({
      ...f,
      uploadedMedia: f.uploadedMedia.map((m: any) =>
        m.tempId === tempId ? { ...m, status: "uploading", progress: 0 } : m,
      ),
    }));
    uploadFile(entry.file, tempId);
  }

  function removeMedia(idx: number, item?: any) {
    const target = item ?? form.uploadedMedia[idx];
    if (target?.id) {
      setDeletedMediaIds((prev) => [...prev, target.id]);
    }
    setForm((f: any) => ({
      ...f,
      uploadedMedia: f.uploadedMedia.filter((m: any, i: number) => {
        if (target?.id) return m.id !== target.id;
        if (target?.tempId) return m.tempId !== target.tempId;
        return i !== idx;
      }),
    }));
  }

  function setMediaCaption(idx: number, caption: string) {
    setForm((f: any) => ({
      ...f,
      uploadedMedia: f.uploadedMedia.map((m: any, i: number) =>
        i === idx ? { ...m, caption } : m,
      ),
    }));
  }

  function setMediaTimeframe(idx: number, timeframe: string) {
    setForm((f: any) => ({
      ...f,
      uploadedMedia: f.uploadedMedia.map((m: any, i: number) =>
        i === idx ? { ...m, timeframe } : m,
      ),
    }));
  }

  function setMediaAnnotations(idx: number, annotations: ImageAnnotation[]) {
    setForm((f: any) => ({
      ...f,
      uploadedMedia: f.uploadedMedia.map((m: any, i: number) =>
        i === idx ? { ...m, annotations } : m,
      ),
    }));
  }

  /* ---------- Partial exits ---------- */

  function addExit() {
    setForm((f: any) => ({
      ...f,
      partialExits: [
        ...f.partialExits,
        { id: uid(), name: `TP${f.partialExits.length + 1}`, price: "", quantityPct: "" },
      ],
    }));
  }

  function updateExit(id: string, field: "name" | "price" | "quantityPct", value: string) {
    setForm((f: any) => ({
      ...f,
      partialExits: f.partialExits.map((e: any) =>
        e.id === id ? { ...e, [field]: value } : e,
      ),
    }));
  }

  function removeExit(id: string) {
    setForm((f: any) => ({
      ...f,
      partialExits: f.partialExits.filter((e: any) => e.id !== id),
    }));
  }

  /* ---------- Risk & sizing calculations ---------- */

  const account = accounts.find((a: any) => a.id === form.accountId);
  const accountCurrency = account?.currency ?? "USD";
  const balanceCents = account?.currentBalanceCents ?? account?.startingBalanceCents ?? 0;

  const effEntry = form.actualEntryPrice || form.plannedEntryPrice;
  const effStop = form.actualStopPrice || form.plannedStopPrice;
  const effTarget = form.followedPlan ? form.plannedTargetPrice : (form.actualTargetPrice || form.plannedTargetPrice);
  const effLot = form.actualLotSize || form.lotSize;

  const entryNum = Number(effEntry);
  const stopNum = Number(effStop);
  const targetNum = Number(effTarget);
  const lotNum = Number(effLot);
  const hasLot = Number.isFinite(lotNum) && lotNum > 0;
  const riskPctNum = Number(form.riskPct);

  const plannedEntryNum = Number(form.plannedEntryPrice);
  const plannedStopNum = Number(form.plannedStopPrice);
  const hasPlannedEntry = Number.isFinite(plannedEntryNum) && plannedEntryNum > 0 && form.plannedEntryPrice !== "";
  const hasPlannedStop = Number.isFinite(plannedStopNum) && plannedStopNum > 0 && form.plannedStopPrice !== "";

  const hasEntry = Number.isFinite(entryNum) && entryNum > 0 && effEntry !== "";
  const hasStop = Number.isFinite(stopNum) && stopNum > 0 && effStop !== "";
  const hasTarget = Number.isFinite(targetNum) && targetNum > 0 && effTarget !== "";
  const actualExitNum = Number(form.actualExitPrice);
  const hasActualExit = Number.isFinite(actualExitNum) && actualExitNum > 0 && form.actualExitPrice !== "";
  const validActualExitLegs = (Array.isArray(form.actualExitFills) ? form.actualExitFills : []).filter(
    (x: any) => x.price !== "" && x.quantity !== "" && Number(x.price) > 0 && Number(x.quantity) > 0,
  );
  const hasAnyActualExit = hasActualExit || validActualExitLegs.length > 0;
  const isQualitativeMode = form.status === "closed" && form.resultMode === "qualitative_only";
  const isManualPnlMode = form.status === "closed" && form.resultMode === "manual_pnl";
  const hasManualPnlInput =
    form.manualPnlAmount !== "" && Number.isFinite(Number(form.manualPnlAmount));
  const effectiveHasTarget =
    hasTarget ||
    form.status === "planned" ||
    form.status === "open" ||
    form.status === "cancelled" ||
    isQualitativeMode ||
    isManualPnlMode ||
    ((form.status === "closed" || form.status === "partial") && hasAnyActualExit);

  const isMt5SyncedEditMode = Boolean(
    editingId && existing && (existing.sourceType === "mt5" || existing.sourceType === "mt5_sync"),
  );
  const validActualEntryLegs = (Array.isArray(form.actualEntryFills) ? form.actualEntryFills : []).filter(
    (x: any) => x.price !== "" && x.quantity !== "" && Number(x.price) > 0 && Number(x.quantity) > 0,
  );
  const liveExposure = useMemo(() => {
    const qty = effLot || "1";
    const fills: Array<{ kind: string; price?: string; quantity?: string }> = [];
    if (form.status !== "planned" && form.status !== "cancelled" && hasEntry) {
      if (validActualEntryLegs.length > 0 && (!isMt5SyncedEditMode || !allowBrokerOverride)) {
        for (const leg of validActualEntryLegs) {
          fills.push({ kind: "entry", price: leg.price, quantity: leg.quantity });
        }
      } else {
        fills.push({ kind: "entry", price: effEntry, quantity: qty });
      }
      if (validActualExitLegs.length > 0) {
        for (const leg of validActualExitLegs) {
          fills.push({ kind: "exit", price: leg.price, quantity: leg.quantity });
        }
      } else if (hasActualExit && (form.status === "closed" || form.status === "partial")) {
        const exitQty =
          form.status === "partial"
            ? String(Math.max(0.01, (parseFloat(qty) || 1) * 0.5))
            : qty;
        fills.push({ kind: "exit", price: form.actualExitPrice, quantity: exitQty });
      }
    }
    return computePositionExposure(fills, qty);
  }, [
    form.status,
    form.actualExitPrice,
    validActualEntryLegs,
    validActualExitLegs,
    hasEntry,
    effEntry,
    effLot,
    hasActualExit,
    isMt5SyncedEditMode,
    allowBrokerOverride,
  ]);

  const plannedTargetNum = Number(form.plannedTargetPrice);
  const hasPlannedTarget =
    Number.isFinite(plannedTargetNum) && plannedTargetNum > 0 && form.plannedTargetPrice !== "";
  const plannedLotNum = Number(form.lotSize);
  const hasPlannedLot = Number.isFinite(plannedLotNum) && plannedLotNum > 0;
  const hasPlannedPlanPair = hasPlannedEntry && hasPlannedStop;
  const plannedStopDistance = hasPlannedPlanPair ? Math.abs(plannedEntryNum - plannedStopNum) : null;

  // Planned sizing / risk preview uses Planned levels & Planned size (falling back to entry only before planned levels exist).
  const stopDistance = hasPlannedPlanPair
    ? plannedStopDistance
    : hasEntry && hasStop
      ? Math.abs(entryNum - stopNum)
      : null;
  const riskLotNum = hasPlannedPlanPair && hasPlannedLot ? plannedLotNum : lotNum;
  const hasRiskLot = hasPlannedPlanPair ? hasPlannedLot : hasLot;

  const initialStopNum = Number(form.initialStopPrice);
  const hasInvalidPlannedStop = hasPlannedPlanPair && Math.abs(plannedEntryNum - plannedStopNum) <= 0;
  const hasInvalidInitialStop =
    !form.lockedInitialRiskSnapshot &&
    form.initialStopPrice !== "" &&
    Number.isFinite(initialStopNum) &&
    hasEntry &&
    Math.abs(entryNum - initialStopNum) <= 0;
  const hasInvalidStopDistance = hasInvalidPlannedStop || hasInvalidInitialStop;

  const canSubmitForm = (() => {
    if (!form.instrumentSymbol) return false;
    if (isMt5SyncedEditMode && !allowBrokerOverride) return Boolean(form.accountId);
    if (form.status === "cancelled") return true;
    if (form.status === "planned") {
      return hasPlannedEntry && hasPlannedStop && Math.abs(plannedEntryNum - plannedStopNum) > 0;
    }
    if (form.status === "closed") {
      if (isQualitativeMode) return form.outcome === "win" || form.outcome === "loss" || form.outcome === "breakeven";
      if (isManualPnlMode) return hasManualPnlInput;
      return hasEntry && hasAnyActualExit && hasLot && !liveExposure.isOverClosed;
    }
    if (form.status === "partial") {
      return hasEntry && hasAnyActualExit && hasLot && !liveExposure.isOverClosed;
    }
    // open
    return hasEntry && hasLot && !liveExposure.isOverClosed;
  })();

  // Risk per unit / reward per unit (per 1 planned lot).
  const riskPerUnit = stopDistance;
  const rewardPerUnit = hasPlannedPlanPair
    ? (hasPlannedTarget ? Math.abs(plannedTargetNum - plannedEntryNum) : null)
    : (hasEntry && hasTarget ? Math.abs(targetNum - entryNum) : null);

  // Planned R:R = reward / risk (1.0 = breakeven, 2.0 = 2R for 1R).
  const plannedRR =
    riskPerUnit && rewardPerUnit && riskPerUnit > 0
      ? rewardPerUnit / riskPerUnit
      : null;

  // Risk amount ($) = balance * (riskPct / 100).
  const riskAmountDollars =
    Number.isFinite(riskPctNum) && balanceCents > 0
      ? (balanceCents / 100) * (riskPctNum / 100)
      : null;

  // Planned profit ($) = riskAmount * RR (if RR is known).
  const plannedProfitDollars =
    riskAmountDollars != null && plannedRR != null
      ? riskAmountDollars * plannedRR
      : null;

  /* ---------- Instrument-aware risk preview (spec §1, §9) ---------- */
  // AUTHORITATIVE formula (matches FinancialEngine):
  //   riskCents = stopDistance × quantity(lots) × pointValueCents
  //   riskDollars = riskCents / 100
  //
  // CRITICAL: pointValueCents is ALREADY the full per-lot economic multiplier
  // (e.g., XAUUSD: $100/lot = 10000 cents). Do NOT multiply by contractSize
  // again — that would double-count (the 100x bug).
  //
  // This is a "temporary presentation value" per spec §1 — the server
  // recomputes authoritatively on save.
  const stopDistanceUnits = stopDistance != null
    ? distanceInUnits(stopDistance, selectedInstrument.pipSize)
    : 0;
  const pointValueCents = selectedInstrument?.pointValueCents ?? 0;
  const instrumentRiskCents =
    stopDistance != null && hasRiskLot && pointValueCents > 0
      ? Math.round(stopDistance * riskLotNum * pointValueCents)
      : 0;
  const instrumentRiskDollars = instrumentRiskCents / 100;
  const plannedRiskPreviewCents =
    quickMetrics?.metrics?.convertedRiskAmountCents ??
    quickMetrics?.metrics?.plannedRiskAmountCents ??
    (instrumentRiskCents > 0 ? instrumentRiskCents : null);
  const actualInitialRiskPreviewCents =
    form.lockedInitialRiskSnapshot?.initialRiskAccountCents ??
    quickMetrics?.metrics?.convertedActualInitialRiskCents ??
    quickMetrics?.metrics?.actualInitialRiskNativeCents ??
    null;
  // Planned profit = stopDistance × qty × pointValueCents × plannedRR
  const plannedProfitCents =
    instrumentRiskCents > 0 && plannedRR != null
      ? Math.round(instrumentRiskCents * plannedRR)
      : 0;
  const plannedProfitDollarsPreview = plannedProfitCents / 100;
  // Risk utilization = instrumentRisk / riskBudget
  const riskUtilizationPct =
    riskAmountDollars != null && instrumentRiskDollars > 0
      ? instrumentRiskDollars / riskAmountDollars
      : null;

  /* ---------- Partial exits calculations ---------- */

  const validExits = form.partialExits.filter(
    (e: any) => e.price !== "" && Number.isFinite(Number(e.price)),
  );
  const weightedExitPrice = (() => {
    if (validExits.length === 0) return null;
    const weightedEntries = validExits.map((e: any) => ({
      price: Number(e.price),
      weight: Number(e.quantityPct ?? e.quantity ?? 0),
    }));
    const totalWeight = weightedEntries.reduce(
      (s: number, e: { weight: number }) => s + (Number.isFinite(e.weight) && e.weight > 0 ? e.weight : 0),
      0,
    );
    if (totalWeight > 0) {
      return (
        weightedEntries.reduce(
          (s: number, e: { price: number; weight: number }) =>
            s + (Number.isFinite(e.weight) && e.weight > 0 ? e.price * e.weight : 0),
          0,
        ) / totalWeight
      );
    }
    return validExits.reduce((sum: number, e: any) => sum + Number(e.price), 0) / validExits.length;
  })();
  const totalRExits =
    weightedExitPrice != null && riskPerUnit != null && riskPerUnit > 0
      ? form.direction === "long"
        ? (weightedExitPrice - entryNum) / riskPerUnit
        : (entryNum - weightedExitPrice) / riskPerUnit
      : null;

  /* ---------- Evidence grouping (by chart timeframe) ---------- */

  // Bucket each uploaded media item into a timeframe group so the user can
  // see at a glance whether their HTF context, execution chart, and entry
  // trigger are all captured. Items with no timeframe selected land in an
  // "Unassigned" bucket first to nudge the user toward picking one.
  const groupedMedia = useMemo(() => {
    const items: Array<{ m: any; i: number }> = (form.uploadedMedia ?? []).map(
      (m: any, i: number) => ({ m, i }),
    );
    const buckets: Record<string, Array<{ m: any; i: number }>> = {};
    for (const entry of items) {
      const g = entry.m.timeframe ? getTimeframeGroup(entry.m.timeframe) : null;
      const key = g ?? "__unassigned";
      if (!buckets[key]) buckets[key] = [];
      buckets[key].push(entry);
    }
    const ordered: Array<{ group: string; items: Array<{ m: any; i: number }> }> = [];
    if (buckets["__unassigned"]) {
      ordered.push({ group: "Unassigned", items: buckets["__unassigned"] });
    }
    for (const g of TIMEFRAME_GROUPS) {
      if (buckets[g]) ordered.push({ group: g, items: buckets[g] });
    }
    // Any leftover custom groups (shouldn't normally happen, but defensive).
    for (const key of Object.keys(buckets)) {
      if (key === "__unassigned") continue;
      if (TIMEFRAME_GROUPS.includes(key)) continue;
      ordered.push({ group: key, items: buckets[key] });
    }
    return ordered;
  }, [form.uploadedMedia]);


  /* ---------- Plan Adherence Preview ---------- */
  const planAdherencePreview = useMemo(() => {
    const actEntry = form.actualEntryPrice || form.plannedEntryPrice;
    const actExit = form.actualExitPrice || "";
    const actQty = form.followedPlan ? form.lotSize : (form.actualLotSize || form.lotSize);
    
    // Preview actualR strictly from actual entry + explicit/locked initial stop (never Planned Stop).
    const previewInitialStop =
      form.lockedInitialRiskSnapshot?.initialStopPrice || form.initialStopPrice || null;
    let actualR: any = null;
    if (actEntry && actExit && previewInitialStop) {
       const riskDist = Math.abs(Number(actEntry) - Number(previewInitialStop));
       if (riskDist > 0) {
         const pnlDist = form.direction === "long"
           ? Number(actExit) - Number(actEntry)
           : Number(actEntry) - Number(actExit);
         actualR = pnlDist / riskDist;
       }
    }
    
    return calculatePlanAdherence({
      session: form.session,
      plannedSession: form.setup.session,
      plannedEntryPrice: form.plannedEntryPrice,
      plannedStopPrice: form.plannedStopPrice,
      plannedTargetPrice: form.plannedTargetPrice,
      plannedRiskPct: Number.isFinite(riskPctNum) && riskPctNum > 0
        ? (riskPctNum / 100).toFixed(8).replace(/\.?0+$/, "")
        : null,
      entryPriceAvg: actEntry,
      exitPriceAvg: actExit,
      actualR,
      riskAmountCents: riskAmountDollars != null ? riskAmountDollars * 100 : null,
      accountBalanceCents: balanceCents,
    });
  }, [form, riskAmountDollars, balanceCents]);

  /* ---------- Live Telegram Composer Model & Media Sync ---------- */
  const composerFormatterInput = useMemo<FormatterTradeInput>(() => {
    const selectedStrategy = strategies.find((s: any) => s.id === form.strategyId);
    const isClosedStatus = form.status === "closed";
    const entryIso = zonedEntryResult.iso;
    return {
      instrumentSymbol: normalizeSymbol(form.instrumentSymbol || "SYMBOL"),
      direction: form.direction,
      status: form.status,
      market: selectedInstrument?.market ?? null,
      session: form.session,
      timeframe: form.timeframe,
      entryPriceAvg: effEntry || null,
      exitPriceAvg: isClosedStatus ? effTarget || null : null,
      plannedEntryPrice: form.plannedEntryPrice || null,
      plannedStopPrice: form.plannedStopPrice || null,
      plannedTargetPrice: form.plannedTargetPrice || null,
      plannedRiskPct: form.riskPct || null,
      plannedRiskAmountCents: riskAmountDollars != null ? Math.round(riskAmountDollars * 100) : null,
      plannedRR: plannedRR != null ? plannedRR.toFixed(2) : null,
      actualR: isClosedStatus && quickMetrics?.previewStatus === "verified"
        ? (quickMetrics.metrics?.actualR ??
            (planAdherencePreview?.actualRR != null ? String(Number(planAdherencePreview.actualRR).toFixed(2)) : null))
        : null,
      netPnlCents: isClosedStatus && quickMetrics?.previewStatus === "verified"
        ? (quickMetrics.metrics?.convertedNetPnlCents ?? quickMetrics.metrics?.netPnlNativeCents ?? null)
        : null,
      positionSize: effLot || null,
      accountName: account?.name ?? null,
      accountCurrency,
      strategyName: selectedStrategy?.name ?? null,
      setupGrade: form.strategyId && checklistItems.length > 0 ? evaluation.grade : null,
      setupScore: form.strategyId && checklistItems.length > 0 ? String(evaluation.score) : null,
      entryTime: entryIso,
      exitTime: isClosedStatus ? entryIso : null,
      notes: form.notes || null,
      lessons: form.lessons || null,
      tags: Array.isArray(form.tags) ? form.tags : [],
    };
  }, [
    strategies,
    form.strategyId,
    form.status,
    form.tradeDate,
    form.tradeTime,
    form.instrumentSymbol,
    form.direction,
    form.session,
    form.timeframe,
    form.plannedEntryPrice,
    form.plannedStopPrice,
    form.plannedTargetPrice,
    form.riskPct,
    form.notes,
    form.lessons,
    form.tags,
    form.checklistAnswers,
    selectedInstrument,
    effEntry,
    effTarget,
    effLot,
    riskAmountDollars,
    plannedRR,
    planAdherencePreview,
    quickMetrics,
    account,
    accountCurrency,
    checklistItems,
    evaluation,
  ]);

  const composerAvailableMedia = useMemo<ComposerMediaItem[]>(() => {
    const items = (form.uploadedMedia || []).filter((m: any) => m?.id && m?.status !== "failed");
    return items.map((m: any) => ({
      id: String(m.id),
      filename: String(m.filename || "Screenshot"),
      category: m.category || m.stage || null,
      timeframe: m.timeframe || null,
      caption: m.caption || null,
      previewUrl: m.url || undefined,
      uploading: m.status === "uploading",
    }));
  }, [form.uploadedMedia]);

  // Automatically include newly uploaded screenshots in Telegram post selection unless user explicitly excluded them.
  useEffect(() => {
    const validIds = composerAvailableMedia.map((m) => m.id);
    if (validIds.length === 0) return;

    const validSet = new Set(validIds);
    const newlyUploaded = validIds.filter((id) => !knownUploadedMediaIdsRef.current.has(id));
    for (const id of validIds) knownUploadedMediaIdsRef.current.add(id);

    setTelegramPost((prev) => {
      const pruned = prev.selectedMediaIds.filter((id) => validSet.has(id));
      const nextIds = newlyUploaded.length > 0 ? [...pruned, ...newlyUploaded.filter((id) => !pruned.includes(id))] : pruned;
      if (
        nextIds.length === prev.selectedMediaIds.length &&
        nextIds.every((id, idx) => id === prev.selectedMediaIds[idx])
      ) {
        return prev;
      }
      return { ...prev, selectedMediaIds: nextIds };
    });
  }, [composerAvailableMedia]);

  function renderTelegramPublishSection() {
    return (
      <div className="rounded-lg border border-border bg-card/80 p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
              <Send className="h-4 w-4" />
            </div>
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="publish-telegram-toggle"
                  className="text-sm font-semibold text-foreground cursor-pointer"
                >
                  Post this trade to Telegram
                </label>
                {tgConnectedAndVerified ? (
                  <Badge variant="outline" className="text-[11px]">
                    {tgChannelTitle ? tgChannelTitle : "Channel verified"}
                  </Badge>
                ) : (
                  <Badge variant="secondary" className="text-[11px]">
                    No channel verified
                  </Badge>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={quickMediaInputRef}
              type="file"
              accept={ACCEPTED_MEDIA}
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) handleFileUpload(e.target.files);
                e.target.value = "";
              }}
            />
            {publishToTelegram && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs gap-1.5"
                onClick={() => quickMediaInputRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                Attach Image
              </Button>
            )}
            <Switch
              id="publish-telegram-toggle"
              checked={publishToTelegram}
              onCheckedChange={(checked) => {
                telegramToggleTouchedRef.current = true;
                setPublishToTelegram(checked);
              }}
            />
          </div>
        </div>

        {publishToTelegram && (
          <div className="pt-2 border-t border-border/70">
            <TelegramPostComposer
              value={telegramPost}
              onChange={setTelegramPost}
              formatterInput={composerFormatterInput}
              availableMedia={composerAvailableMedia}
              integrationConnected={tgConnectedAndVerified}
              channelTitle={tgChannelTitle}
              onOpenTelegramSettings={() => navigate("settings", { tab: "telegram" })}
            />
          </div>
        )}
      </div>
    );
  }

  /* ---------- Submit ---------- */

  async function submit(asDraft: boolean = false, navigateTarget?: "tradesLog" | "tradeDetail") {
    if (submitLockRef.current) return;

    if (!form.accountId) {
      toast.error("Please select an account.");
      setActiveStep("trade-info");
      setTimeout(
        () => document.getElementById("field-account")?.scrollIntoView({ behavior: "smooth", block: "center" }),
        80,
      );
      return;
    }
    if (!form.instrumentSymbol) {
      toast.error("Please enter a symbol / pair.");
      setActiveStep("trade-info");
      setTimeout(
        () => document.getElementById("field-symbol")?.scrollIntoView({ behavior: "smooth", block: "center" }),
        80,
      );
      return;
    }
    if (!asDraft && !canSubmitForm) {
      const msg =
        form.status === "planned"
          ? "Planned Setup requires Instrument, Planned Entry, and Planned Stop-Loss."
          : form.status === "closed" && isQualitativeMode
            ? "Select Win, Loss, or Breakeven for this completed trade."
            : form.status === "closed" && isManualPnlMode
              ? "Enter a valid realized P&L amount."
              : liveExposure.isOverClosed
                ? "Exit quantity exceeds entered position quantity."
                : form.status === "closed" || form.status === "partial"
                  ? "Actual Entry, Quantity, and Actual Exit Price are required (or choose Qualitative Only / Manual P&L)."
                  : "Actual Entry Price and Quantity are required for an Open trade.";
      toast.error(msg);
      setActiveStep("risk");
      return;
    }

    const isEconomicsTrustedForPreview =
      quickMetrics?.previewStatus !== "unavailable" &&
      quickMetrics?.previewStatus !== "qualitative_only" &&
      quickMetrics?.economicsStatus !== "estimated_default" &&
      quickMetrics?.economicsStatus !== "unresolved";
    const isEstimatedPreview =
      quickMetrics?.previewStatus === "estimated" ||
      quickMetrics?.fxRateSource === "benchmark";

    const effectiveLifecycle = asDraft
      ? "draft"
      : liveExposure.isPartiallyClosed && (form.status === "open" || form.status === "partial")
        ? "partial"
        : liveExposure.isFullyClosed && (form.status === "partial")
          ? "closed"
          : form.status;
    const quickRealizedCents =
      quickMetrics?.hasRealizedPnl
        ? (quickMetrics?.metrics?.convertedNetPnlCents ?? quickMetrics?.metrics?.netPnlNativeCents ?? null)
        : null;
    const outcomeCheck = checkOutcomeConflict({
      lifecycle: effectiveLifecycle,
      selectedOutcome: asDraft ? "pending" : form.outcome,
      hasRealizedPnl:
        !asDraft &&
        effectiveLifecycle === "closed" &&
        !isQualitativeMode &&
        quickRealizedCents != null,
      realizedNetPnlCents: quickRealizedCents,
      economicsTrusted: isEconomicsTrustedForPreview,
      isEstimated: isEstimatedPreview,
      isQualitativeOnly: isQualitativeMode,
      provenanceLabel: isManualPnlMode ? "User-Entered Realized P&L" : "Verified Execution Calculation",
      currencyCode: accountCurrency,
      isPartialExit: !asDraft && effectiveLifecycle === "partial",
    });
    const isLockedMt5JournalSave = isMt5SyncedEditMode && !allowBrokerOverride;
    if (!asDraft && !isLockedMt5JournalSave && !outcomeCheck.valid && outcomeCheck.error) {
      toast.error(outcomeCheck.error);
      setSaveStatus("error");
      setSaveErrorMsg(outcomeCheck.error);
      setActiveStep("trade-info");
      return;
    }

    if (!asDraft && !zonedEntryResult.ok) {
      const errMsg = zonedEntryResult.message || "Invalid trade date/time in configured timezone.";
      toast.error(errMsg);
      setSaveStatus("error");
      setSaveErrorMsg(errMsg);
      setActiveStep("trade-info");
      return;
    }

    submitLockRef.current = true;
    setSaving(true);
    setSaveStatus("saving");
    setSaveErrorMsg(null);

    if (!editingId && !idempotencyKeyRef.current) {
      idempotencyKeyRef.current = `trade_${uid()}_${Date.now()}`;
    }

    const isPlanned = effectiveLifecycle === "planned" && !asDraft;
    const isCancelledSubmit = effectiveLifecycle === "cancelled" && !asDraft;
    const isPartial = effectiveLifecycle === "partial" && !asDraft;
    const tempId = !editingId ? generateTempId("trade") : null;
    const prevTradeDetail = editingId ? qc.getQueryData(["trade", editingId]) : null;
    const prevTradesCaches = qc.getQueriesData({ queryKey: ["trades"] });
    const prevTradesLogCaches = qc.getQueriesData({ queryKey: ["trades-log"] });
    const prevRecentCaches = qc.getQueriesData({ queryKey: ["dashboard-recent-trades"] });

    try {
      const entryDateTime = zonedEntryResult.instant ?? new Date();
      const entryPrice = form.actualEntryPrice || form.plannedEntryPrice;
      const entryQty = form.actualLotSize || form.lotSize || "1";

      const executions: any[] = [];
      if (!isPlanned && !isCancelledSubmit && !asDraft && !isQualitativeMode && entryPrice) {
        executions.push({
          kind: "entry",
          price: String(entryPrice),
          quantity: String(entryQty),
          timestamp: entryDateTime.toISOString(),
        });
      }

      const preservedExistingExit =
        editingId && existing?.exitTime && !isNaN(new Date(existing.exitTime).getTime())
          ? new Date(existing.exitTime)
          : null;
      const explicitExitZoned =
        form.exitDate
          ? zonedDateTimeToUtc(
              form.exitDate,
              form.exitTime || "09:00",
              appTimezone,
              form.dstDisambiguation === "later" ? "later" : "earlier",
            )
          : null;
      const customExitDateTime =
        explicitExitZoned?.ok && explicitExitZoned.instant ? explicitExitZoned.instant : null;
      let exitDateTime: Date | null = null;
      if (!isPlanned && !isCancelledSubmit && !asDraft && !isQualitativeMode && !isManualPnlMode) {
        if (validActualExitLegs.length > 0 && (effectiveLifecycle === "closed" || isPartial || form.status === "open")) {
          exitDateTime = customExitDateTime ?? preservedExistingExit ?? entryDateTime;
          for (const leg of validActualExitLegs) {
            executions.push({
              kind: "exit",
              price: String(leg.price),
              quantity: String(leg.quantity),
              timestamp: leg.timestamp || exitDateTime.toISOString(),
            });
          }
        } else if ((effectiveLifecycle === "closed" || isPartial) && form.actualExitPrice) {
          exitDateTime = customExitDateTime ?? preservedExistingExit ?? entryDateTime;
          const exitQtyNum = parseFloat(String(entryQty)) || 1;
          const exitQuantity = isPartial ? String(Math.max(0.01, exitQtyNum * 0.5)) : String(entryQty);
          executions.push({
            kind: "exit",
            price: String(form.actualExitPrice),
            quantity: exitQuantity,
            timestamp: exitDateTime.toISOString(),
          });
        }
      }

      const telegramRequestId = !asDraft && publishToTelegram ? uid() + "-" + Date.now() : undefined;
      const shouldSendCustomPost =
        Boolean(telegramPost.messageText.trim()) ||
        telegramPost.selectedMediaIds.length > 0 ||
        Boolean(telegramPost.templateId);

      const manualAmountNum = parseFloat(String(form.manualPnlAmount ?? "").trim());
      const manualAmountCents = Number.isFinite(manualAmountNum) ? Math.round(manualAmountNum * 100) : null;

      const isMt5SyncedEdit = Boolean(
        editingId && (existing?.sourceType === "mt5" || existing?.sourceType === "mt5_sync"),
      );
      const canSendBrokerFacts = !isMt5SyncedEdit || allowBrokerOverride;
      const payload: any = {
        publishToTelegram: asDraft ? false : publishToTelegram,
        ...(telegramRequestId ? { telegramRequestId } : {}),
        ...(publishToTelegram || (asDraft && shouldSendCustomPost)
          ? {
              telegramPost: {
                messageText: telegramPost.messageText,
                parseMode: telegramPost.parseMode,
                selectedMediaIds: telegramPost.selectedMediaIds,
                templateId: telegramPost.templateId,
              },
            }
          : {}),
        ...(isMt5SyncedEdit && allowBrokerOverride ? { allowBrokerFactOverride: true } : {}),
        ...(canSendBrokerFacts
          ? {
              accountId: form.accountId,
              instrumentSymbol: normalizeSymbol(form.instrumentSymbol),
              market: selectedInstrument.market ?? "custom",
              direction: form.direction,
              status: asDraft ? "open" : effectiveLifecycle,
              outcome: asDraft ? "pending" : (isPartial ? "pending" : form.outcome),
              resultMode: isClosedResultMode(form.status, form.resultMode),
              ...(isManualPnlMode && manualAmountCents != null
                ? {
                    ...(form.manualPnlKind === "gross"
                      ? { manualGrossPnlCents: manualAmountCents }
                      : { manualNetPnlCents: manualAmountCents }),
                    manualPnlCurrency: (form.manualPnlCurrency || accountCurrency).trim().toUpperCase(),
                    manualPnlKind: form.manualPnlKind,
                    manualCostsIncluded: form.manualPnlKind !== "gross",
                  }
                : {}),
              positionSize: isPlanned ? form.lotSize : (form.actualLotSize || form.lotSize),
              executions: isPlanned ? [] : executions,
              feesCents: toOptionalCents(form.fees),
              commissionCents: toOptionalCents(form.commission),
              swapCents: toOptionalCents(form.swap),
              slippageCents: toOptionalCents(form.slippage),
              entryTime: isPlanned ? null : entryDateTime.toISOString(),
              exitTime: exitDateTime ? exitDateTime.toISOString() : null,
            }
          : {}),
        plannedQuantity: form.lotSize || null,
        initialStopPrice: form.lockedInitialRiskSnapshot
          ? undefined
          : (form.initialStopPrice || null),
        actualStopPrice: form.actualStopPrice || form.initialStopPrice || null,
        trailingStopPrice: form.actualStopPrice || null,
        session: form.session || null,
        newsEvent: form.newsEvent ?? "none",
        strategyId: form.strategyId || null,
        strategyVersionId: form.strategyId
          ? (form.strategyVersionId || selectedStrategyVersion?.id || null)
          : null,
        checklistVersionId: null,
        checklistAnswers:
          form.strategyId && (form.strategyVersionId || selectedStrategyVersion?.id)
            ? form.checklistAnswers
            : null,
        setupGrade:
          form.strategyId && checklistItems.length > 0 ? evaluation.grade : null,
        setupScore:
          form.strategyId && checklistItems.length > 0 ? String(evaluation.score) : null,
        tags: form.tags,
        plannedEntryPrice: form.plannedEntryPrice || null,
        plannedStopPrice: form.plannedStopPrice || null,
        plannedTargetPrice: form.plannedTargetPrice || null,
        plannedRiskPct: Number.isFinite(riskPctNum) && riskPctNum > 0
          ? (riskPctNum / 100).toFixed(8).replace(/\.?0+$/, "")
          : null,
        tradingTimezone: appTimezone,
        setup: {
          ...form.setup,
          session: form.session || null,
          timeframe: form.timeframe,
          _sessionMode: form.sessionMode,
          ...(isPlanned
            ? {
                plannedTime: entryDateTime.toISOString(),
                plannedTimezone: appTimezone,
                plannedSession: form.session || null,
              }
            : {
                _actualExecutionSession: form.session || null,
              }),
        },
        thesis: {
          ...form.thesis,
          why: form.thesisWhy,
        },
        notes: form.notes || null,
        lessons: form.lessons || null,
        psychBefore: form.psychBefore,
        psychAfter: form.psychAfter,
        behaviorFlags: form.behaviorFlags,
        partialExits: form.partialExits,
        planAdherence: {
          followedPlan: form.followedPlan,
          ...(form.followedPlan ? {} : {
            actualEntryPrice: form.actualEntryPrice || null,
            actualStopPrice: form.actualStopPrice || null,
            actualExitPrice: form.actualExitPrice || null,
            actualTargetPrice: form.actualTargetPrice || null,
            actualLotSize: form.actualLotSize || null,
          }),
        },
        isDraft: asDraft,
      };

      const mediaIds = (form.uploadedMedia || [])
        .filter((m: any) => m.id && m.status !== "failed")
        .map((m: any) => m.id);

      const payloadWithMedia = {
        ...payload,
        mediaIds,
      };

      // Build rich optimistic preview object matching TradesLog/Dashboard shape
      const selectedAccObj = accounts.find((a: any) => a.id === form.accountId);
      const selectedStratObj = strategies.find((s: any) => s.id === form.strategyId);
      const optimisticRow = isMt5SyncedEdit && existing
        ? {
            ...existing,
            ...payloadWithMedia,
            setupJson: existing.setupJson,
            netPnlCents: existing.netPnlCents,
            grossPnlCents: existing.grossPnlCents,
            actualR: existing.actualR,
            status: existing.status,
            entryTime: existing.entryTime,
            exitTime: existing.exitTime,
            executions: existing.executions,
            mt5BrokerLinks: existing.mt5BrokerLinks,
            account: selectedAccObj ? { id: selectedAccObj.id, name: selectedAccObj.name } : existing.account,
            strategy: selectedStratObj ? { id: selectedStratObj.id, name: selectedStratObj.name } : null,
            updatedAt: new Date().toISOString(),
            _isProvisional: true,
          }
        : {
            ...payloadWithMedia,
            id: tempId ?? editingId,
            userId: meta?.user?.id || "local",
            status: asDraft
              ? "draft"
              : form.status === "open"
                ? "open"
                : form.status,
            // Never fabricate realized financial results before server confirmation
            netPnlCents: 0,
            actualR: null,
            account: selectedAccObj ? { id: selectedAccObj.id, name: selectedAccObj.name } : null,
            strategy: selectedStratObj ? { id: selectedStratObj.id, name: selectedStratObj.name } : null,
            setupJson: JSON.stringify({
              ...(payload.setup || {}),
              _outcomeSelection: {
                selectedOutcome: asDraft ? "pending" : (isPartial ? "pending" : form.outcome),
                source: "user",
                resultMode: isClosedResultMode(form.status, form.resultMode),
                ...(isQualitativeMode ? { isQualitativeOnly: true } : {}),
                ...(isEstimatedPreview ? { isEstimatedResult: true } : {}),
              },
            }),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            _isProvisional: true,
          };

      if (!editingId && tempId) {
        qc.setQueriesData({ queryKey: ["trades"] }, (old: any) => optimisticInsert(old, optimisticRow));
        qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) => optimisticInsert(old, optimisticRow));
        qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) => optimisticInsert(old, optimisticRow));
      } else if (editingId) {
        qc.setQueriesData({ queryKey: ["trades"] }, (old: any) => optimisticUpdate(old, editingId, optimisticRow));
        qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) => optimisticUpdate(old, editingId, optimisticRow));
        qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) => optimisticUpdate(old, editingId, optimisticRow));
        qc.setQueryData(["trade", editingId], (old: any) => (old ? { ...old, ...optimisticRow } : old));
      }

      // Offline handling (explicit offline queue)
      if (typeof window !== "undefined" && !navigator.onLine && !editingId) {
        const { offlineSyncEngine } = await import("@/lib/offline-sync-engine");
        await offlineSyncEngine.queueCreateTrade(payloadWithMedia);
        setSaveStatus("saved");
        toast.success("Saved offline — will sync automatically when online.");
        setSaving(false);
        submitLockRef.current = false;
        navigate("tradesLog");
        return;
      }

      const url = editingId ? `/api/trades/${editingId}` : "/api/trades";
      const method = editingId ? "PATCH" : "POST";
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (!editingId && idempotencyKeyRef.current) {
        headers["X-Idempotency-Key"] = idempotencyKeyRef.current;
      }

      const res = await fetch(url, {
        method,
        headers,
        body: JSON.stringify(payloadWithMedia),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.id) {
        throw new Error(data?.error ?? "Failed to save trade to server.");
      }

      // Server confirmed persistence: reconcile optimistic tempId -> real server ID & seed TradeDetail cache immediately
      const persistedId = editingId || data.id;
      if (tempId && data?.id) {
        qc.setQueriesData({ queryKey: ["trades"] }, (old: any) => reconcileTempId(old, tempId, data.id, data));
        qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) => reconcileTempId(old, tempId, data.id, data));
        qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) => reconcileTempId(old, tempId, data.id, data));
      } else if (editingId) {
        qc.setQueriesData({ queryKey: ["trades"] }, (old: any) => optimisticUpdate(old, editingId, data));
        qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) => optimisticUpdate(old, editingId, data));
        qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) => optimisticUpdate(old, editingId, data));
      }
      qc.setQueryData(["trade", persistedId], data);

      // Delete explicitly removed media & sync watchlist/media metadata in background
      if (deletedMediaIds.length > 0) {
        Promise.allSettled(
          deletedMediaIds.map((delId) => fetch(`/api/media/${delId}`, { method: "DELETE" })),
        ).catch(() => {});
      }
      if (params?.watchlistId && persistedId) {
        fetch(`/api/watchlist-outcomes/${params.watchlistId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ convertedTradeId: persistedId, status: "triggered" }),
        }).catch(() => {});
      }
      if (form.uploadedMedia?.length > 0 && persistedId) {
        Promise.allSettled(
          form.uploadedMedia
            .filter((m: any) => m.id && m.status !== "failed")
            .map(async (m: any) => {
              const patchBody: any = { tradeId: persistedId };
              if (m.caption !== undefined && m.caption !== null) patchBody.caption = m.caption;
              if (m.timeframe) patchBody.timeframe = m.timeframe;
              await fetch(`/api/media/${m.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(patchBody),
              }).catch(() => {});

              if (Array.isArray(m.annotations) && m.annotations.length > 0) {
                await fetch(`/api/media/${m.id}`, {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "setAnnotations",
                    annotations: m.annotations.map((a: ImageAnnotation) => ({
                      kind: a.kind,
                      payload: { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, text: a.text, color: a.color },
                    })),
                  }),
                }).catch(() => {});
              }
            }),
        ).catch(() => {});
      }

      // Clear local draft & idempotency key only AFTER authoritative server confirmation
      try {
        const draftKey = getDraftKey(meta?.user?.id, editingId);
        localStorage.removeItem(draftKey);
        const legacyUserKey = `${DRAFT_KEY_PREFIX}-${meta?.user?.id || "local"}`;
        localStorage.removeItem(legacyUserKey);
        localStorage.removeItem("dnd-trade-draft-5step");
      } catch {}
      idempotencyKeyRef.current = null;
      setDeletedMediaIds([]);
      setSaveStatus("saved");
      setSaving(false);
      submitLockRef.current = false;

      if (publishToTelegram && !asDraft) {
        const tgStatus = data?.telegramStatus;
        if (tgStatus?.status === "published") {
          toast.success(tgStatus.message || "Trade saved and published to Telegram.");
        } else if (tgStatus?.status === "queued") {
          toast.success(tgStatus.message || "Trade saved and Telegram post queued.");
        } else if (
          tgStatus?.status === "not_connected" ||
          tgStatus?.status === "partial_failed" ||
          tgStatus?.status === "failed"
        ) {
          toast.warning(tgStatus.message || "Trade saved, but Telegram delivery needs attention.");
        } else if (tgStatus?.status === "skipped_empty") {
          toast.success("Trade saved (no Telegram content or screenshots selected).");
        } else {
          toast.success("Trade saved.");
        }
      } else {
        toast.success(asDraft ? "Draft saved." : "Trade saved.");
      }

      // Track challenge & dashboard reconciliation gently in Global Operations Center
      let reconOpId: string | null = null;
      if (!asDraft && payloadWithMedia.accountId && (form.status === "closed" || isPartial)) {
        reconOpId = useBackgroundOpsStore.getState().startOp({
          kind: "prop_reconcile",
          label: `Updating metrics & challenge status (${form.instrumentSymbol})`,
          detail: "Syncing Dashboard, Analytics & Prop rules…",
          dedupeKey: `trade_recon_${persistedId}`,
          targetView: "tradeDetail",
          targetParams: { id: persistedId },
        }).id;
      }

      // Trigger non-blocking background invalidation cleanly (active views immediately, inactive marked stale)
      Promise.all([
        qc.invalidateQueries({ queryKey: ["trade", persistedId], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["trades"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["analytics"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["strategies"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["strategy"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["calendar"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["prop-challenges"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["prop-challenge"], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["telegram-trade-post", persistedId], refetchType: "active" }),
        qc.invalidateQueries({ queryKey: ["me"] }),
      ])
        .then(() => {
          if (reconOpId) useBackgroundOpsStore.getState().completeOp(reconOpId, "Updated");
        })
        .catch(() => {
          if (reconOpId) useBackgroundOpsStore.getState().completeOp(reconOpId, "Updated");
        });

      const dest = navigateTarget ?? (editingId ? "tradeDetail" : "tradesLog");
      if (dest === "tradeDetail") {
        navigate("tradeDetail", { id: persistedId });
      } else {
        navigate("tradesLog");
      }
    } catch (err: any) {
      // Server failed or rejected: rollback ONLY the optimistic cache inserts/updates, keep user form data intact!
      for (const [k, v] of prevTradesCaches) qc.setQueryData(k, v);
      for (const [k, v] of prevTradesLogCaches) qc.setQueryData(k, v);
      for (const [k, v] of prevRecentCaches) qc.setQueryData(k, v);
      if (editingId && prevTradeDetail) {
        qc.setQueryData(["trade", editingId], prevTradeDetail);
      }
      const msg = err?.message ?? "Failed to save trade — please check your input or connection and retry.";
      setSaveStatus("error");
      setSaveErrorMsg(msg);
      setSaving(false);
      submitLockRef.current = false;
      notifyOptimisticFailure(err, msg);
    }
  }

  /* ---------- Step navigation ---------- */

  function goPrev() {
    const idx = STEP_ORDER.indexOf(activeStep);
    if (idx > 0) setActiveStep(STEP_ORDER[idx - 1]);
  }
  function goNext() {
    const idx = STEP_ORDER.indexOf(activeStep);
    if (idx < STEP_ORDER.length - 1) setActiveStep(STEP_ORDER[idx + 1]);
  }

  const reqAdherenceDisplayPct = evaluation.requiredAdherencePct;
  const confluenceDisplayPct = evaluation.confluenceScorePct;
  const isMt5SyncedRecord = Boolean(
    editingId && existing && (existing.sourceType === "mt5" || existing.sourceType === "mt5_sync"),
  );
  const brokerFactsLocked = isMt5SyncedRecord && !allowBrokerOverride;
  const mt5MetaView = (existing?.setupJson ? safeJsonParse(existing.setupJson, {}) : {})?._mt5Meta ?? null;

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */

  if (editingId && isExistingLoading && !existing) {
    return (
      <div className="p-4 md:p-6 max-w-4xl mx-auto space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate("tradesLog")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Skeleton className="h-8 w-44 rounded-lg" />
        </div>
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    );
  }

  if (editingId && (isExistingError || (!isExistingLoading && !existing))) {
    return (
      <div className="p-4 md:p-6 max-w-4xl mx-auto space-y-4">
        <Button variant="ghost" size="sm" onClick={() => navigate("tradesLog")} className="gap-1.5">
          <ArrowLeft className="h-4 w-4" /> Back to Trades Log
        </Button>
        <Card className="p-6 border-loss/30 bg-loss/5 space-y-3">
          <div className="flex items-center gap-2 text-loss font-semibold text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Unable to load trade for editing</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {(existingError as any)?.message || "The requested trade could not be loaded."}
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => refetchExisting()}>
              Retry
            </Button>
            <Button size="sm" variant="ghost" onClick={() => navigate("tradesLog")}>
              Return to Log
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto space-y-4">
      {/* Header & Mode Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate("tradesLog")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-semibold tracking-tight">
                {editingId ? "Edit Trade" : "New Trade"}
              </h1>
              {!editingId && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-mono">
                  {autosaveState === "saving" && (
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Autosaving...
                    </span>
                  )}
                  {autosaveState === "saved" && lastSavedAt && (
                    <span className="flex items-center gap-1 text-emerald-500/90 dark:text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" />
                      Saved {lastSavedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  )}
                  {autosaveState === "error" && (
                    <span className="flex items-center gap-1 text-destructive font-semibold">
                      <AlertTriangle className="h-3 w-3" />
                      Save failed
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mode Selector (New Trades only) */}
        {!editingId && (
          <div className="flex items-center bg-muted/60 p-1 rounded-lg border border-border shrink-0 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setEntryMode("quick")}
              className={cn(
                "px-3 py-1.5 text-xs font-medium rounded-md transition-all flex items-center gap-1.5",
                entryMode === "quick"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Zap className="h-3.5 w-3.5 text-amber-500" />
              Quick Entry
            </button>
            <button
              type="button"
              onClick={() => setEntryMode("advanced")}
              className={cn(
                "px-3 py-1.5 text-xs font-medium rounded-md transition-all flex items-center gap-1.5",
                entryMode === "advanced"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ListChecks className="h-3.5 w-3.5 text-primary" />
              Advanced Wizard
            </button>
          </div>
        )}
      </div>

      {/* Restored Draft Banner */}
      {restoredDraftInfo && !editingId && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-400 p-3">
          {/* Desktop Layout */}
          <div className="hidden sm:flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <RotateCcw className="h-4 w-4 shrink-0" />
              <span>
                Restored an unsaved trade draft {restoredDraftInfo.timestamp ? `saved at ${restoredDraftInfo.timestamp}` : ""}.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="default"
                size="sm"
                className="h-7 text-xs bg-amber-600 hover:bg-amber-700 text-white font-medium"
                onClick={() => setRestoredDraftInfo(null)}
                title="Keep restored draft and continue"
              >
                Resume Draft
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs bg-background hover:bg-muted"
                onClick={async () => {
                  const ok = await confirm({
                    title: "Discard Draft",
                    description: "Are you sure you want to discard this unsaved draft and start fresh? All draft progress will be cleared.",
                    confirmText: "Discard Draft",
                    cancelText: "Keep Draft",
                    variant: "destructive",
                  });
                  if (ok) {
                    discardDraft();
                  }
                }}
              >
                Discard &amp; Start Fresh
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0"
                onClick={() => setRestoredDraftInfo(null)}
                title="Dismiss notice"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          {/* Mobile Layout */}
          <div className="sm:hidden flex flex-col gap-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <RotateCcw className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <span className="font-medium text-foreground leading-snug">
                  Restored an unsaved trade draft {restoredDraftInfo.timestamp ? `saved at ${restoredDraftInfo.timestamp}` : ""}.
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => setRestoredDraftInfo(null)}
                title="Dismiss notice"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Button
                type="button"
                variant="default"
                size="sm"
                className="flex-1 h-8 text-xs bg-amber-600 hover:bg-amber-700 text-white font-medium"
                onClick={() => setRestoredDraftInfo(null)}
              >
                Resume Draft
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex-1 h-8 text-xs bg-background hover:bg-muted"
                onClick={async () => {
                  const ok = await confirm({
                    title: "Discard Draft",
                    description: "Are you sure you want to discard this unsaved draft and start fresh? All draft progress will be cleared.",
                    confirmText: "Discard Draft",
                    cancelText: "Keep Draft",
                    variant: "destructive",
                  });
                  if (ok) {
                    discardDraft();
                  }
                }}
              >
                Discard &amp; Start Fresh
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* QUICK ENTRY VIEW */}
      {entryMode === "quick" && !editingId ? (
        <Card className="p-4 md:p-6 space-y-5 bg-background border border-border rounded-xl">
          {/* Header + Live Financial Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
            <div className="flex items-center gap-2 flex-wrap">
              <Badge variant="outline" className="text-xs uppercase font-mono tracking-wider">Quick Log</Badge>
              <span className="text-[11px] text-muted-foreground">
                {form.status === "planned"
                  ? "Workflow 1 · Planned Setup (Not Executed)"
                  : form.status === "open" || form.status === "partial"
                    ? liveExposure.isPartiallyClosed || form.status === "partial"
                      ? "Workflow 2 · Partially Closed (Outcome Pending)"
                      : "Workflow 2 · Open Position (Outcome Pending)"
                    : form.status === "cancelled"
                      ? "Cancelled Setup"
                      : "Workflow 3 · Completed Historical Trade"}
              </span>
            </div>
            {form.status === "planned" && (
              <div className="flex items-center gap-2 text-xs font-mono">
                <span className="text-muted-foreground">Planned R:R:</span>
                <span className="font-semibold">{plannedRR != null ? `${plannedRR.toFixed(2)}R` : "—"}</span>
                <span className="text-muted-foreground">· Realized P&amp;L: Unavailable</span>
              </div>
            )}
            {form.status === "closed" && isQualitativeMode && (
              <div className="flex items-center gap-2 text-xs font-mono">
                <span className="text-muted-foreground">Realized P&amp;L:</span>
                <span className="font-semibold text-amber-600 dark:text-amber-400">
                  Unavailable (Qualitative Only · User Recorded)
                </span>
              </div>
            )}
            {form.status !== "planned" && !(form.status === "closed" && isQualitativeMode) && quickMetrics && (
              <div className="flex items-center gap-2 text-sm font-mono">
                <span className="text-xs text-muted-foreground">
                  {form.status === "partial" || liveExposure.isPartiallyClosed
                    ? "Partial Realized P&L:"
                    : quickMetrics.previewStatus === "estimated"
                      ? "Est. Net P&L (Estimated):"
                      : "Realized Net P&L:"}
                </span>
                {quickMetrics.previewStatus === "unavailable" || !quickMetrics.metrics ? (
                  <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
                    Unavailable (unresolved economics/FX)
                  </span>
                ) : (
                  (() => {
                    const cents =
                      quickMetrics.metrics.convertedNetPnlCents ??
                      quickMetrics.metrics.netPnlNativeCents;
                    return (
                      <>
                        <span
                          className={cn(
                            "font-bold",
                            cents > 0
                              ? "text-emerald-500"
                              : cents < 0
                              ? "text-rose-500"
                              : "text-muted-foreground",
                          )}
                        >
                          {quickMetrics.previewStatus === "estimated" ? "~" : ""}
                          {formatSignedCents(cents, quickMetrics.accountCurrency).text}
                        </span>
                        {quickMetrics.previewStatus === "estimated" && (
                          <span className="text-[10px] text-amber-600 dark:text-amber-400">
                            ({quickMetrics.fxRateSource === "benchmark"
                              ? `Benchmark FX ${quickMetrics.fxRateEffectiveDate ?? ""}`
                              : "Unverified $1/pt"})
                          </span>
                        )}
                      </>
                    );
                  })()
                )}
              </div>
            )}
          </div>

          {/* Workflow Selector (Part 2: 3 Distinct Trade-Recording Workflows) */}
          <div className="space-y-2">
            <Label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              1. Recording Workflow *
            </Label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                {
                  key: "planned",
                  title: "Planned Setup",
                  desc: "Pre-entry idea · no market fills",
                  active: form.status === "planned",
                  onSelect: () => {
                    setField("status", "planned");
                    setField("actualExitFills", []);
                    setField("actualExitPrice", "");
                  },
                },
                {
                  key: "open",
                  title: "Open Trade",
                  desc: "Active or partially closed position",
                  active: form.status === "open" || form.status === "partial",
                  onSelect: () => setField("status", liveExposure.isPartiallyClosed ? "partial" : "open"),
                },
                {
                  key: "closed",
                  title: "Completed Trade",
                  desc: "Historical or fully closed trade",
                  active: form.status === "closed",
                  onSelect: () => setField("status", "closed"),
                },
              ].map((wf) => (
                <button
                  key={wf.key}
                  type="button"
                  onClick={wf.onSelect}
                  className={cn(
                    "p-2.5 rounded-lg border text-left transition-all cursor-pointer",
                    wf.active
                      ? "border-primary bg-primary/10 shadow-xs"
                      : "border-border bg-muted/20 hover:bg-muted/40",
                  )}
                >
                  <div className="text-xs font-semibold text-foreground">{wf.title}</div>
                  <div className="text-[11px] text-muted-foreground">{wf.desc}</div>
                </button>
              ))}
            </div>
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => setField("status", form.status === "cancelled" ? "planned" : "cancelled")}
                className={cn(
                  "text-[11px] underline cursor-pointer",
                  form.status === "cancelled" ? "text-foreground font-semibold" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {form.status === "cancelled" ? "Cancelled Setup (click to switch back)" : "Mark as Cancelled Setup"}
              </button>
            </div>
          </div>

          {/* Section A: Trade Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1.5 min-w-0">
              <Label className="text-xs font-medium">Trading Account *</Label>
              <Select value={form.accountId} onValueChange={(v) => setField("accountId", v)}>
                <SelectTrigger className="h-9 w-full min-w-0 [&>span]:truncate overflow-hidden">
                  <SelectValue placeholder="Select Account" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a: any) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5 sm:col-span-2 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <Label className="text-xs font-medium shrink-0">Instrument *</Label>
                <div className="flex flex-wrap items-center gap-1">
                  {["XAUUSD", "EURUSD", "NAS100", "NQ", "BTCUSD"].map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => setField("instrumentSymbol", sym)}
                      className={cn(
                        "text-[10px] px-2 py-0.5 rounded border transition-colors",
                        form.instrumentSymbol === sym
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-muted text-muted-foreground border-border hover:bg-muted/80",
                      )}
                    >
                      {sym}
                    </button>
                  ))}
                </div>
              </div>
              <Input
                value={form.instrumentSymbol}
                onChange={(e) => setField("instrumentSymbol", e.target.value.toUpperCase())}
                placeholder="e.g. XAUUSD, EURUSD, NQ, BTCUSD"
                className="h-9 font-mono uppercase"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Direction *</Label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setField("direction", "long")}
                  className={cn(
                    "h-9 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 border transition-all",
                    form.direction === "long"
                      ? "bg-emerald-500/15 text-emerald-500 border-emerald-500/30 shadow-sm"
                      : "bg-muted/40 text-muted-foreground border-border hover:bg-muted",
                  )}
                >
                  <TrendingUp className="h-3.5 w-3.5" />
                  LONG
                </button>
                <button
                  type="button"
                  onClick={() => setField("direction", "short")}
                  className={cn(
                    "h-9 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 border transition-all",
                    form.direction === "short"
                      ? "bg-rose-500/15 text-rose-500 border-rose-500/30 shadow-sm"
                      : "bg-muted/40 text-muted-foreground border-border hover:bg-muted",
                  )}
                >
                  <TrendingDown className="h-3.5 w-3.5" />
                  SHORT
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Strategy / Setup</Label>
              <Select
                value={form.strategyId || "none"}
                onValueChange={(v) => setField("strategyId", v === "none" ? "" : v)}
              >
                <SelectTrigger className="h-9 w-full min-w-0 [&>span]:truncate overflow-hidden">
                  <SelectValue placeholder="Optional" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No Strategy</SelectItem>
                  {strategies.map((s: any) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2 sm:col-span-2 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-medium">
                  {form.status === "planned" ? "Planned Time" : "Trade Time"} —{" "}
                  <span className="font-mono text-primary">{activeTimezoneLabel}</span>
                </Label>
                {sessionClassification?.nyTimeLabel && (
                  <span className="text-[10px] font-mono text-muted-foreground">
                    NY Market: {sessionClassification.nyTimeLabel}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Date</Label>
                  <Input
                    type="date"
                    value={form.tradeDate}
                    onChange={(e) => setField("tradeDate", e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Time</Label>
                  <Input
                    type="time"
                    value={form.tradeTime}
                    onChange={(e) => setField("tradeTime", e.target.value)}
                    className="h-9"
                  />
                </div>
              </div>
              {zonedEntryResult.status === "nonexistent" && (
                <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-600 dark:text-rose-400">
                  {zonedEntryResult.message}
                </div>
              )}
              {zonedEntryResult.status === "ambiguous" && zonedEntryResult.candidates.length > 1 && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-700 dark:text-amber-300 space-y-1.5">
                  <div>{zonedEntryResult.message}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {zonedEntryResult.candidates.map((cand, idx) => {
                      const val = idx === 0 ? "earlier" : "later";
                      const active = form.dstDisambiguation === val;
                      return (
                        <button
                          key={cand.iso}
                          type="button"
                          onClick={() => setField("dstDisambiguation", val)}
                          className={cn(
                            "px-2 py-1 rounded border text-[10px] font-medium cursor-pointer",
                            active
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

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-1.5">
                <Label className="text-xs font-medium">
                  {form.status === "planned" ? "Planned Session" : "Session"}
                </Label>
                <div className="flex items-center gap-1">
                  {form.sessionMode === "manual" ? (
                    <>
                      <Badge variant="outline" className="text-[10px] h-5 px-1.5 border-amber-500/40 text-amber-600 dark:text-amber-400">
                        Manual override
                      </Badge>
                      <button
                        type="button"
                        onClick={() => setField("sessionMode", "auto")}
                        className="text-[10px] underline text-primary hover:text-primary/80 cursor-pointer"
                      >
                        Reset to Auto
                      </button>
                    </>
                  ) : (
                    <Badge variant="secondary" className="text-[10px] h-5 px-1.5 font-normal">
                      {sessionClassification?.applicable ? "Auto-detected" : "24/7 Market"}
                    </Badge>
                  )}
                </div>
              </div>
              <Select
                value={form.session || "__none"}
                onValueChange={(v) => setField("session", v === "__none" ? "" : v)}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="No session" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">No session (24/7 / Unspecified)</SelectItem>
                  {SESSIONS.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {sessionClassification && (
                <p className="text-[10px] text-muted-foreground">
                  {sessionClassification.applicable
                    ? `${sessionClassification.overlapNote ?? sessionClassification.label} (${sessionClassification.nyTimeLabel})`
                    : sessionClassification.reason}
                </p>
              )}
            </div>
          </div>

          {/* Section B: Trade Plan (Explicitly Separated from Executions) */}
          <div className="rounded-lg border border-border bg-muted/15 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-foreground">
                  Trade Plan <span className="font-normal text-muted-foreground">(Planned Before Entry)</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Planned levels calculate planned risk/R:R only — never treated as actual fills or Win/Loss.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {plannedRiskPreviewCents != null && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    Planned Risk {fmtMoney(plannedRiskPreviewCents / 100, accountCurrency)}
                  </Badge>
                )}
                {plannedRR != null && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    Planned R:R {plannedRR.toFixed(2)}R
                  </Badge>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="space-y-1">
                <Label className="text-xs font-medium">
                  Planned Entry {form.status === "planned" ? "*" : ""}
                </Label>
                <Input
                  type="number"
                  step="any"
                  value={form.plannedEntryPrice}
                  onChange={(e) => setField("plannedEntryPrice", e.target.value)}
                  placeholder="e.g. 1.10000"
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-medium">
                  Planned SL {form.status === "planned" ? "*" : ""}
                </Label>
                <Input
                  type="number"
                  step="any"
                  value={form.plannedStopPrice}
                  onChange={(e) => setField("plannedStopPrice", e.target.value)}
                  placeholder="e.g. 1.09500"
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-medium">Planned TP</Label>
                <Input
                  type="number"
                  step="any"
                  value={form.plannedTargetPrice}
                  onChange={(e) => setField("plannedTargetPrice", e.target.value)}
                  placeholder="e.g. 1.11000"
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-medium">Planned Size</Label>
                <Input
                  type="number"
                  step="any"
                  value={form.lotSize}
                  onChange={(e) => setField("lotSize", e.target.value)}
                  placeholder="e.g. 1.0"
                  className="h-9 font-mono"
                />
              </div>
            </div>
          </div>

          {/* Section C: Actual Execution & Financial Result (Open / Completed Workflows) */}
          {form.status !== "planned" && form.status !== "cancelled" && (
            <div className="rounded-lg border border-border bg-card p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-foreground">
                    Actual Execution &amp; Settlement <span className="font-normal text-muted-foreground">(Market Activity)</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {form.status === "closed"
                      ? "Record actual fills, enter realized monetary P&L directly, or classify qualitatively without inventing dollars."
                      : "Enter actual entry fill and any partial exit fills already completed."}
                  </p>
                </div>

                {form.status !== "closed" && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    Actual Initial Risk{" "}
                    {actualInitialRiskPreviewCents != null
                      ? fmtMoney(actualInitialRiskPreviewCents / 100, accountCurrency)
                      : "Unavailable"}
                  </Badge>
                )}
                {form.status === "closed" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="font-mono text-[11px]">
                      Actual Initial Risk{" "}
                      {actualInitialRiskPreviewCents != null
                        ? fmtMoney(actualInitialRiskPreviewCents / 100, accountCurrency)
                        : "Unavailable"}
                    </Badge>
                    <Badge
                      variant="outline"
                      className={cn(
                        "font-mono text-[11px]",
                        quickMetrics?.metrics?.actualR != null && Number(quickMetrics.metrics.actualR) > 0
                          ? "text-profit border-profit/40"
                          : quickMetrics?.metrics?.actualR != null && Number(quickMetrics.metrics.actualR) < 0
                            ? "text-loss border-loss/40"
                            : "text-muted-foreground",
                      )}
                      title={
                        quickMetrics?.metrics?.actualR != null
                          ? "Realized Net P&L ÷ Actual Initial Risk"
                          : "Record Actual Entry, Qty, and Initial Protective Stop to compute Actual R"
                      }
                    >
                      Actual R{" "}
                      {quickMetrics?.metrics?.actualR != null
                        ? `${Number(quickMetrics.metrics.actualR) > 0 ? "+" : ""}${Number(quickMetrics.metrics.actualR).toFixed(2)}R`
                        : "Unavailable"}
                    </Badge>
                    <div className="flex items-center bg-muted/60 p-0.5 rounded-md border border-border">
                      {[
                        { k: "executions" as const, label: "Execution Fills" },
                        { k: "manual_pnl" as const, label: "Manual P&L" },
                        { k: "qualitative_only" as const, label: "Qualitative Only" },
                      ].map((rm) => (
                        <button
                          key={rm.k}
                          type="button"
                          onClick={() => setField("resultMode", rm.k)}
                          className={cn(
                            "px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer",
                            form.resultMode === rm.k
                              ? "bg-background text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {rm.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {form.status === "closed" && isQualitativeMode ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300 space-y-1">
                  <div className="font-semibold">Qualitative Historical Result (Level 4)</div>
                  <p className="text-[11px]">
                    Records Lifecycle = <strong>Closed</strong> and Outcome = <strong>{formatOutcomeLabel(form.outcome)} (User Recorded)</strong> while keeping Realized P&amp;L and Actual R <strong>Unavailable</strong> (never $0.00 and never inferred from Planned TP).
                  </p>
                </div>
              ) : form.status === "closed" && isManualPnlMode ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs font-medium">Realized P&amp;L Amount *</Label>
                      <Input
                        type="number"
                        step="0.01"
                        value={form.manualPnlAmount}
                        onChange={(e) => setField("manualPnlAmount", e.target.value)}
                        placeholder="e.g. -500.00 or 750.00"
                        className="h-9 font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs font-medium">Currency</Label>
                      <Input
                        value={form.manualPnlCurrency}
                        onChange={(e) => setField("manualPnlCurrency", e.target.value.toUpperCase())}
                        placeholder={accountCurrency}
                        className="h-9 font-mono uppercase"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs font-medium">Amount Type</Label>
                      <Select
                        value={form.manualPnlKind}
                        onValueChange={(v) => setField("manualPnlKind", v)}
                      >
                        <SelectTrigger className="h-9">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="net">Net P&amp;L (costs included)</SelectItem>
                          <SelectItem value="gross">Gross P&amp;L (deduct costs)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 border-t border-border/60">
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">Actual Entry (for Actual R)</Label>
                      <Input
                        type="number"
                        step="any"
                        value={form.actualEntryPrice}
                        onChange={(e) => setField("actualEntryPrice", e.target.value)}
                        placeholder={form.plannedEntryPrice || "Optional"}
                        className="h-8 font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">Executed Qty (for Actual R)</Label>
                      <Input
                        type="number"
                        step="any"
                        value={form.actualLotSize || form.lotSize}
                        onChange={(e) => setField("actualLotSize", e.target.value)}
                        placeholder={form.lotSize || "1.0"}
                        className="h-8 font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <Label className="text-[11px] text-muted-foreground">Initial Stop (for Actual R)</Label>
                        {!form.lockedInitialRiskSnapshot && form.plannedStopPrice && (
                          <button
                            type="button"
                            onClick={() => setField("initialStopPrice", form.plannedStopPrice)}
                            className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            = Plan
                          </button>
                        )}
                      </div>
                      <Input
                        type="number"
                        step="any"
                        value={form.initialStopPrice || form.actualStopPrice}
                        onChange={(e) => {
                          setField("initialStopPrice", e.target.value);
                          setField("actualStopPrice", e.target.value);
                        }}
                        placeholder="Needed for Actual R"
                        className={cn(
                          "h-8 font-mono text-xs",
                          !form.lockedInitialRiskSnapshot &&
                            !form.initialStopPrice &&
                            !form.actualStopPrice &&
                            "border-amber-500/50 focus-visible:ring-amber-500/40",
                        )}
                      />
                      {!form.lockedInitialRiskSnapshot && !form.initialStopPrice && !form.actualStopPrice && (
                        <p className="text-[10px] text-amber-700 dark:text-amber-300 leading-snug">
                          Actual R will save as Unavailable unless Initial Stop is set
                          {form.plannedStopPrice ? (
                            <>
                              {" · "}
                              <button
                                type="button"
                                onClick={() => setField("initialStopPrice", form.plannedStopPrice)}
                                className="underline font-medium cursor-pointer"
                              >
                                Confirm Planned SL ({form.plannedStopPrice})
                              </button>
                            </>
                          ) : "."}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <Label className="text-xs font-medium">Actual Entry *</Label>
                        {form.plannedEntryPrice && (
                          <button
                            type="button"
                            onClick={() => setField("actualEntryPrice", form.plannedEntryPrice)}
                            className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            = Plan
                          </button>
                        )}
                      </div>
                      <Input
                        type="number"
                        step="any"
                        value={form.actualEntryPrice}
                        onChange={(e) => setField("actualEntryPrice", e.target.value)}
                        placeholder={form.plannedEntryPrice || "e.g. 1.10000"}
                        className="h-9 font-mono"
                      />
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs font-medium">Executed Qty *</Label>
                      <Input
                        type="number"
                        step="any"
                        value={form.actualLotSize || form.lotSize}
                        onChange={(e) => setField("actualLotSize", e.target.value)}
                        placeholder={form.lotSize || "1.0"}
                        className="h-9 font-mono"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <Label className="text-xs font-medium">
                          {form.lockedInitialRiskSnapshot ? "Active / Trailed SL" : "Initial Protective Stop"}
                        </Label>
                        {!form.lockedInitialRiskSnapshot && form.plannedStopPrice && (
                          <button
                            type="button"
                            onClick={() => setField("initialStopPrice", form.plannedStopPrice)}
                            className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            = Plan
                          </button>
                        )}
                      </div>
                      {form.lockedInitialRiskSnapshot ? (
                        <>
                          <Input
                            type="number"
                            step="any"
                            value={form.actualStopPrice}
                            onChange={(e) => setField("actualStopPrice", e.target.value)}
                            placeholder={`Current SL (Initial locked: ${form.lockedInitialRiskSnapshot.initialStopPrice})`}
                            className="h-9 font-mono"
                          />
                          <p className="text-[10px] text-muted-foreground">
                            Initial Stop locked at {form.lockedInitialRiskSnapshot.initialStopPrice} (immutable initial risk{" "}
                            {formatSignedCents(
                              -form.lockedInitialRiskSnapshot.initialRiskAccountCents,
                              form.lockedInitialRiskSnapshot.accountCurrency,
                            ).text}
                            )
                          </p>
                        </>
                      ) : (
                        <>
                          <Input
                            type="number"
                            step="any"
                            value={form.initialStopPrice || form.actualStopPrice}
                            onChange={(e) => {
                              setField("initialStopPrice", e.target.value);
                              setField("actualStopPrice", e.target.value);
                            }}
                            placeholder="Needed for Actual Risk & R"
                            className={cn(
                              "h-9 font-mono",
                              !form.initialStopPrice &&
                                !form.actualStopPrice &&
                                "border-amber-500/50 focus-visible:ring-amber-500/40",
                            )}
                          />
                          {!form.initialStopPrice && !form.actualStopPrice && (
                            <p className="text-[10px] text-amber-700 dark:text-amber-300 leading-snug">
                              Actual R will save as Unavailable unless Initial Stop is confirmed
                              {form.plannedStopPrice ? (
                                <>
                                  {" · "}
                                  <button
                                    type="button"
                                    onClick={() => setField("initialStopPrice", form.plannedStopPrice)}
                                    className="underline font-medium cursor-pointer"
                                  >
                                    Use Planned SL ({form.plannedStopPrice})
                                  </button>
                                </>
                              ) : "."}
                            </p>
                          )}
                        </>
                      )}
                    </div>

                    {(form.status === "closed" || form.status === "partial") && validActualExitLegs.length === 0 && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <Label className="text-xs font-medium">
                            {form.status === "partial" ? "Partial Exit Price *" : "Actual Exit Price *"}
                          </Label>
                          <div className="flex items-center gap-1">
                            {(form.actualStopPrice || form.initialStopPrice || form.plannedStopPrice) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setField(
                                    "actualExitPrice",
                                    form.actualStopPrice || form.initialStopPrice || form.plannedStopPrice,
                                  )
                                }
                                className="text-[10px] px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 cursor-pointer"
                              >
                                At SL
                              </button>
                            )}
                            {(form.actualEntryPrice || form.plannedEntryPrice) && (
                              <button
                                type="button"
                                onClick={() => setField("actualExitPrice", form.actualEntryPrice || form.plannedEntryPrice)}
                                className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted text-muted-foreground cursor-pointer"
                              >
                                At BE
                              </button>
                            )}
                            {form.plannedTargetPrice && (
                              <button
                                type="button"
                                onClick={() => setField("actualExitPrice", form.plannedTargetPrice)}
                                className="text-[10px] px-1.5 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 cursor-pointer"
                              >
                                At TP
                              </button>
                            )}
                          </div>
                        </div>
                        <Input
                          type="number"
                          step="any"
                          value={form.actualExitPrice}
                          onChange={(e) => setField("actualExitPrice", e.target.value)}
                          placeholder="Actual exit fill price"
                          className="h-9 font-mono"
                        />
                      </div>
                    )}
                  </div>

                  {/* Multi-leg Partial / Split Exits */}
                  <div className="space-y-2 pt-1 border-t border-border/60">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {validActualExitLegs.length > 0
                          ? `Exit Fills (${liveExposure.closedQuantity} closed / ${liveExposure.initialQuantity} initial · ${liveExposure.remainingQuantity} remaining)`
                          : "Optional: Log split / partial exit fills"}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-[11px] px-2"
                        onClick={() => {
                          const nextLegs = [
                            ...(form.actualExitFills || []),
                            {
                              id: uid(),
                              price: form.actualExitPrice || "",
                              quantity:
                                (form.actualExitFills || []).length === 0 && form.status === "partial"
                                  ? String(Math.max(0.01, (parseFloat(effLot || "1") || 1) * 0.5))
                                  : "",
                            },
                          ];
                          setField("actualExitFills", nextLegs);
                        }}
                      >
                        <Plus className="h-3 w-3 mr-1" /> Add Exit Fill
                      </Button>
                    </div>
                    {(form.actualExitFills || []).length > 0 && (
                      <div className="space-y-1.5">
                        {(form.actualExitFills || []).map((leg: any, idx: number) => (
                          <div key={leg.id} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
                            <Input
                              type="number"
                              step="any"
                              placeholder={`Exit #${idx + 1} price`}
                              value={leg.price}
                              onChange={(e) => {
                                const updated = form.actualExitFills.map((l: any) =>
                                  l.id === leg.id ? { ...l, price: e.target.value } : l,
                                );
                                setField("actualExitFills", updated);
                              }}
                              className="h-8 text-xs font-mono"
                            />
                            <Input
                              type="number"
                              step="any"
                              placeholder="Quantity exited"
                              value={leg.quantity}
                              onChange={(e) => {
                                const updated = form.actualExitFills.map((l: any) =>
                                  l.id === leg.id ? { ...l, quantity: e.target.value } : l,
                                );
                                setField("actualExitFills", updated);
                              }}
                              className="h-8 text-xs font-mono"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-loss"
                              onClick={() =>
                                setField(
                                  "actualExitFills",
                                  form.actualExitFills.filter((l: any) => l.id !== leg.id),
                                )
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                        {liveExposure.isOverClosed && (
                          <p className="text-[11px] text-rose-500">
                            Total exit quantity ({liveExposure.closedQuantity}) exceeds initial quantity ({liveExposure.initialQuantity}).
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Costs row */}
              {!isQualitativeMode && (
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Commission ($)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={form.commission}
                      onChange={(e) => setField("commission", e.target.value)}
                      placeholder="0.00"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Swap ($)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={form.swap}
                      onChange={(e) => setField("swap", e.target.value)}
                      placeholder="0.00"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Fees ($)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={form.fees}
                      onChange={(e) => setField("fees", e.target.value)}
                      placeholder="0.00"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Section D: Trade Result / Outcome */}
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Trade Outcome *</Label>
            <TradeOutcomeSelector
              value={form.outcome}
              onChange={(val) => setField("outcome", val)}
              lifecycle={
                liveExposure.isPartiallyClosed && (form.status === "open" || form.status === "partial")
                  ? "partial"
                  : form.status
              }
              hasRealizedPnl={
                form.status === "closed" &&
                !isQualitativeMode &&
                Boolean(quickMetrics?.hasRealizedPnl) &&
                (quickMetrics?.metrics?.convertedNetPnlCents ?? quickMetrics?.metrics?.netPnlNativeCents) != null
              }
              realizedNetPnlCents={
                quickMetrics?.metrics?.convertedNetPnlCents ??
                quickMetrics?.metrics?.netPnlNativeCents ??
                null
              }
              economicsTrusted={
                quickMetrics?.previewStatus !== "unavailable" &&
                quickMetrics?.economicsStatus !== "estimated_default" &&
                quickMetrics?.economicsStatus !== "unresolved"
              }
              isEstimated={
                quickMetrics?.previewStatus === "estimated" ||
                quickMetrics?.fxRateSource === "benchmark"
              }
              isQualitativeOnly={isQualitativeMode}
              resultMode={form.resultMode}
              currencyCode={accountCurrency}
              isPartialExit={
                form.status === "partial" ||
                (form.status === "open" && liveExposure.isPartiallyClosed)
              }
              onApplyCalculatedOutcome={(calcOut) => setField("outcome", calcOut)}
              onSwitchToQualitative={() => {
                setField("resultMode", "qualitative_only");
                setField("actualExitPrice", "");
                setField("actualExitFills", []);
                setField("manualPnlAmount", "");
              }}
              compact
            />
          </div>

          {/* Quick Notes */}
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Quick Notes / Trade Context</Label>
            <Textarea
              value={form.notes}
              onChange={(e) => setField("notes", e.target.value)}
              placeholder="What did you observe? Any key trade notes..."
              rows={2}
              className="resize-none text-sm"
            />
          </div>

          {renderTelegramPublishSection()}

          {saveStatus === "error" && saveErrorMsg && (
            <div className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 flex items-center justify-between gap-2 text-xs text-rose-600 dark:text-rose-400" role="alert">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="break-words">{saveErrorMsg}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => submit(false)}
                className="shrink-0 h-7 text-xs border-rose-500/30"
              >
                Retry Save
              </Button>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={async () => {
                  if (autosaveState === "saving" || form.instrumentSymbol || form.plannedEntryPrice) {
                    const ok = await confirm({
                      title: "Discard Trade Entry",
                      description: "Discard current trade entry and return to Trades Log?",
                      confirmText: "Discard & Exit",
                      cancelText: "Continue Editing",
                      variant: "destructive",
                    });
                    if (!ok) return;
                  }
                  navigate("tradesLog");
                }}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setEntryMode("advanced")}
                className="text-xs"
              >
                Continue in Advanced Mode →
              </Button>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => submit(true)}
                disabled={saving}
              >
                Save Draft
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => submit(false)}
                disabled={saving || !canSubmitForm || (hasInvalidStopDistance && !isQualitativeMode && !isManualPnlMode)}
                className="gap-1.5"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {saving ? "Saving..." : "Save Trade"}
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <>
          <Tabs value={activeStep} onValueChange={(v) => setActiveStep(v as StepKey)} className="w-full">
            {/* Mobile Step Header */}
            <div className="sm:hidden flex items-center justify-between p-2.5 rounded-lg border border-border bg-card/70 mb-3 shadow-xs">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex items-center justify-center w-7 h-7 rounded-full bg-primary/10 text-primary font-mono text-xs font-semibold shrink-0">
                  {STEP_META[activeStep]?.index ?? 1}
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider leading-none mb-0.5">
                    Step {STEP_META[activeStep]?.index ?? 1} of {STEP_ORDER.length}
                  </div>
                  <div className="text-sm font-medium text-foreground truncate leading-tight">
                    {STEP_META[activeStep]?.label ?? "Trade Details"}
                  </div>
                </div>
              </div>

              {/* Progress step indicators */}
              <div className="flex items-center gap-1 shrink-0">
                {STEP_ORDER.map((step, idx) => {
                  const isCurrent = step === activeStep;
                  const isPast = STEP_ORDER.indexOf(activeStep) > idx;
                  return (
                    <button
                      key={step}
                      type="button"
                      onClick={() => setActiveStep(step)}
                      className={`h-2 rounded-full transition-all ${
                        isCurrent
                          ? "w-5 bg-primary"
                          : isPast
                          ? "w-2.5 bg-primary/50"
                          : "w-2.5 bg-muted-foreground/30 hover:bg-muted-foreground/50"
                      }`}
                      aria-label={`Jump to Step ${idx + 1}: ${STEP_META[step].label}`}
                    />
                  );
                })}
              </div>
            </div>

            {/* Desktop Tabs List */}
            <TabsList className="hidden sm:flex w-full justify-start overflow-x-auto no-scrollbar h-auto">
              <TabsTrigger value="trade-info" className="text-sm px-3 py-1.5 whitespace-nowrap">
                1. Trade Details
              </TabsTrigger>
              <TabsTrigger value="checklist" className="text-sm px-3 py-1.5 whitespace-nowrap">
                2. Strategy &amp; Checklist
              </TabsTrigger>
              <TabsTrigger value="risk" className="text-sm px-3 py-1.5 whitespace-nowrap">
                3. Risk &amp; Sizing
              </TabsTrigger>
              <TabsTrigger value="exits" className="text-sm px-3 py-1.5 whitespace-nowrap">
                4. Partial Exits
              </TabsTrigger>
              <TabsTrigger value="review" className="text-sm px-3 py-1.5 whitespace-nowrap">
                5. Confirm &amp; Save
              </TabsTrigger>
            </TabsList>

        {/* ─────────────────────────────────────────────────────────── */}
        {/* STEP 1 — Trade Details                                       */}
        {/* ─────────────────────────────────────────────────────────── */}
        <TabsContent value="trade-info" className="space-y-4 mt-3">
          <Card className="p-4 md:p-6 space-y-4 bg-background">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg font-medium">Trade Details</h2>
                  {isMt5SyncedRecord && (
                    <Badge
                      variant="outline"
                      className="text-[10px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 gap-1"
                    >
                      <Lock className="h-3 w-3" />
                      MT5 Synced
                      {mt5MetaView?.accountLogin ? ` · #${mt5MetaView.accountLogin}` : ""}
                      {mt5MetaView?.positionId ? ` · Pos #${mt5MetaView.positionId}` : ""}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  <span className="text-loss">*</span> Required fields
                  {isMt5SyncedRecord && (
                    <span className="ml-2">
                      · {brokerFactsLocked ? "Broker fields locked; journal fields editable." : "Broker override unlocked (audited)."}
                    </span>
                  )}
                </p>
              </div>
              {isMt5SyncedRecord && (
                <Button
                  type="button"
                  size="sm"
                  variant={allowBrokerOverride ? "destructive" : "outline"}
                  className="h-7 text-[11px] shrink-0 gap-1 self-start sm:self-auto"
                  onClick={async () => {
                    if (!allowBrokerOverride) {
                      const ok = await confirm({
                        title: "Override Locked MT5 Broker Facts?",
                        description: "Broker executions and P&L are synchronized read-only from MT5. Unlock only if you need to manually correct a broker discrepancy.",
                        confirmText: "Unlock Broker Facts",
                        cancelText: "Keep Locked",
                        variant: "destructive",
                      });
                      if (!ok) return;
                      setAllowBrokerOverride(true);
                    } else {
                      setAllowBrokerOverride(false);
                    }
                  }}
                >
                  <Lock className="h-3 w-3" />
                  {allowBrokerOverride ? "Relock Broker Facts" : "Override Broker Facts (Audited)"}
                </Button>
              )}
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-2" id="field-account">
                <FieldLabel required>Trading Account</FieldLabel>
                <Select disabled={brokerFactsLocked} value={form.accountId || "__none"} onValueChange={(v) => setField("accountId", v === "__none" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Select an account" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">—</SelectItem>
                    {accounts.map((a: any) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name} ({a.currency})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <FieldLabel>Trading Setup</FieldLabel>
                <Select
                  value={form.strategyId || "__none"}
                  onValueChange={(v) => setField("strategyId", v === "__none" ? "" : v)}
                >
                  <SelectTrigger><SelectValue placeholder="No strategy" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">None</SelectItem>
                    {strategies.map((s: any) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2" id="field-symbol">
                <FieldLabel
                  required
                  hint="Search by symbol (EURUSD) or name (Euro / US Dollar). Symbols not in the catalog can be used as custom instruments."
                >
                  Symbol / Pair
                </FieldLabel>
                <InstrumentSelector
                  disabled={brokerFactsLocked}
                  value={form.instrumentSymbol}
                  onChange={(sym) => setField("instrumentSymbol", sym)}
                  placeholder="Select instrument…"
                />
                {/* Instrument metadata preview — helps the user confirm the
                    catalog hit and shows the spec that will drive price
                    precision / unit labels / risk calc downstream. */}
                {form.instrumentSymbol && (
                  <div className="flex items-center flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                    <Badge
                      variant="outline"
                      className="text-[10px] uppercase px-1.5 py-0"
                    >
                      {selectedInstrument.market}
                    </Badge>
                    {isKnownInstrument ? (
                      <>
                        <span className="truncate">
                          {selectedInstrument.displayName}
                        </span>
                        <span className="text-muted-foreground/60">·</span>
                        <span className="tnum">
                          {selectedInstrument.contractSize} units/lot
                        </span>
                        <span className="text-muted-foreground/60">·</span>
                        <span className="tnum">
                          {selectedInstrument.pipSize} pip
                        </span>
                        <span className="text-muted-foreground/60">·</span>
                        <span className="tnum">{pricePrecision} dp</span>
                      </>
                    ) : (
                      <span className="italic text-warning">
                        Unverified custom instrument — defaults ($1/pt, USD) are unverified; trade details save without finalized P&L/analytics until configured.
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <FieldLabel required>Direction</FieldLabel>
                <RadioGroup
                  disabled={brokerFactsLocked}
                  className="grid grid-cols-2 gap-2"
                  value={form.direction}
                  onValueChange={(v) => !brokerFactsLocked && setField("direction", v)}
                >
                  <label className={cn(
                    "flex items-center gap-2 px-3 py-2 rounded-md border cursor-pointer transition-colors",
                    form.direction === "long"
                      ? "border-profit bg-profit/10"
                      : "border-border hover:bg-muted/50",
                  )}>
                    <RadioGroupItem value="long" id="dir-long" />
                    <span className="text-sm font-medium">Long</span>
                  </label>
                  <label className={cn(
                    "flex items-center gap-2 px-3 py-2 rounded-md border cursor-pointer transition-colors",
                    form.direction === "short"
                      ? "border-loss bg-loss/10"
                      : "border-border hover:bg-muted/50",
                  )}>
                    <RadioGroupItem value="short" id="dir-short" />
                    <span className="text-sm font-medium">Short</span>
                  </label>
                </RadioGroup>
              </div>

              <div className="space-y-2">
                <FieldLabel required>Trade Status</FieldLabel>
                <Select disabled={brokerFactsLocked} value={form.status} onValueChange={(v) => setField("status", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {STATUSES.map((s) => (
                      <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2 sm:col-span-2">
                <FieldLabel required>Trade Outcome</FieldLabel>
                <div className={cn(brokerFactsLocked && "pointer-events-none opacity-80")}>
                <TradeOutcomeSelector
                  value={form.outcome}
                  onChange={(val) => !brokerFactsLocked && setField("outcome", val)}
                  lifecycle={form.status}
                  hasRealizedPnl={
                    form.status === "closed" &&
                    !isQualitativeMode &&
                    ((isMt5SyncedRecord && brokerFactsLocked && existing?.netPnlCents != null) ||
                      (Boolean(quickMetrics?.hasRealizedPnl) &&
                        (quickMetrics?.metrics?.convertedNetPnlCents ?? quickMetrics?.metrics?.netPnlNativeCents) != null))
                  }
                  realizedNetPnlCents={
                    isMt5SyncedRecord && brokerFactsLocked && existing?.netPnlCents != null
                      ? existing.netPnlCents
                      : (quickMetrics?.metrics?.convertedNetPnlCents ??
                          quickMetrics?.metrics?.netPnlNativeCents ??
                          null)
                  }
                  economicsTrusted={
                    (isMt5SyncedRecord && brokerFactsLocked && existing?.netPnlCents != null) ||
                    (quickMetrics?.previewStatus !== "unavailable" &&
                      quickMetrics?.economicsStatus !== "estimated_default" &&
                      quickMetrics?.economicsStatus !== "unresolved")
                  }
                  isEstimated={
                    isMt5SyncedRecord && brokerFactsLocked && existing?.netPnlCents != null
                      ? false
                      : (quickMetrics?.previewStatus === "estimated" ||
                          quickMetrics?.fxRateSource === "benchmark")
                  }
                  isQualitativeOnly={isQualitativeMode}
                  resultMode={form.resultMode}
                  currencyCode={accountCurrency}
                  isPartialExit={form.status === "partial"}
                  onApplyCalculatedOutcome={(calcOut) => setField("outcome", calcOut)}
                  onSwitchToQualitative={() => {
                    setField("resultMode", "qualitative_only");
                    setField("actualExitPrice", "");
                    setField("actualExitFills", []);
                    setField("manualPnlAmount", "");
                  }}
                />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-1.5">
                  <FieldLabel>{form.status === "planned" ? "Planned Session" : "Session"}</FieldLabel>
                  <div className="flex items-center gap-1">
                    {form.sessionMode === "manual" ? (
                      <>
                        <Badge variant="outline" className="text-[10px] h-5 px-1.5 border-amber-500/40 text-amber-600 dark:text-amber-400">
                          Manual override
                        </Badge>
                        <button
                          type="button"
                          onClick={() => setField("sessionMode", "auto")}
                          className="text-[10px] underline text-primary hover:text-primary/80 cursor-pointer"
                        >
                          Reset to Auto
                        </button>
                      </>
                    ) : (
                      <Badge variant="secondary" className="text-[10px] h-5 px-1.5 font-normal">
                        {sessionClassification?.applicable ? "Auto-detected" : "24/7 Market"}
                      </Badge>
                    )}
                  </div>
                </div>
                <Select
                  value={form.session || "__none"}
                  onValueChange={(v) => setField("session", v === "__none" ? "" : v)}
                >
                  <SelectTrigger><SelectValue placeholder="No session" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No session (24/7 / Unspecified)</SelectItem>
                    {SESSIONS.map((s) => (
                      <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {sessionClassification && (
                  <p className="text-[10px] text-muted-foreground">
                    {sessionClassification.applicable
                      ? `${sessionClassification.overlapNote ?? sessionClassification.label} (${sessionClassification.nyTimeLabel})`
                      : sessionClassification.reason}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <FieldLabel>Timeframe</FieldLabel>
                <Select value={form.timeframe} onValueChange={(v) => setField("timeframe", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {TIMEFRAMES.map((tf) => (
                      <SelectItem key={tf} value={tf}>{tf}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <FieldLabel>News Event</FieldLabel>
                <Select value={form.newsEvent ?? "none"} onValueChange={(v) => setField("newsEvent", v)}>
                  <SelectTrigger><SelectValue placeholder="Select a news event" /></SelectTrigger>
                  <SelectContent className="max-h-72">
                    {NEWS_EVENTS.map((n) => (
                      <SelectItem key={n.value} value={n.value}>{n.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2 sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <FieldLabel required>
                    {form.status === "planned" ? "Planned Time" : "Trade Time"} —{" "}
                    <span className="font-mono text-primary">{activeTimezoneLabel}</span>
                  </FieldLabel>
                  {sessionClassification?.nyTimeLabel && (
                    <span className="text-[10px] font-mono text-muted-foreground">
                      NY Market: {sessionClassification.nyTimeLabel}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Entry Date</Label>
                    <Input
                      disabled={brokerFactsLocked}
                      type="date"
                      value={form.tradeDate}
                      onChange={(e) => setField("tradeDate", e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Entry Time</Label>
                    <Input
                      disabled={brokerFactsLocked}
                      type="time"
                      value={form.tradeTime}
                      onChange={(e) => setField("tradeTime", e.target.value)}
                    />
                  </div>
                </div>
                {(form.status === "closed" || Boolean(form.exitDate)) && (
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">Exit Date</Label>
                      <Input
                        disabled={brokerFactsLocked}
                        type="date"
                        value={form.exitDate}
                        onChange={(e) => setField("exitDate", e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">Exit Time</Label>
                      <Input
                        disabled={brokerFactsLocked}
                        type="time"
                        value={form.exitTime}
                        onChange={(e) => setField("exitTime", e.target.value)}
                      />
                    </div>
                  </div>
                )}
                {zonedEntryResult.status === "nonexistent" && (
                  <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-600 dark:text-rose-400">
                    {zonedEntryResult.message}
                  </div>
                )}
                {zonedEntryResult.status === "ambiguous" && zonedEntryResult.candidates.length > 1 && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-700 dark:text-amber-300 space-y-1.5">
                    <div>{zonedEntryResult.message}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {zonedEntryResult.candidates.map((cand, idx) => {
                        const val = idx === 0 ? "earlier" : "later";
                        const active = form.dstDisambiguation === val;
                        return (
                          <button
                            key={cand.iso}
                            type="button"
                            onClick={() => setField("dstDisambiguation", val)}
                            className={cn(
                              "px-2 py-1 rounded border text-[10px] font-medium cursor-pointer",
                              active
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
            </div>

            <div className="space-y-2">
              <FieldLabel>Trade Thesis</FieldLabel>
              <Textarea
                value={form.thesisWhy}
                onChange={(e) => setField("thesisWhy", e.target.value)}
                rows={4}
                placeholder="Bias, structure, liquidity target, entry trigger…"
              />
            </div>
          </Card>

          {/* Trade Evidence — supports file upload, drag-drop, AND paste (Ctrl+V) */}
          <Card
            className="p-4 md:p-6 space-y-4 bg-background"
            onPaste={(e) => {
              const items = e.clipboardData?.items;
              if (!items) return;
              const files: File[] = [];
              for (let i = 0; i < items.length; i++) {
                const item = items[i];
                if (item.kind === "file") {
                  const file = item.getAsFile();
                  if (file) files.push(file);
                }
              }
              if (files.length > 0) {
                e.preventDefault();
                handleFileUpload(files);
              }
            }}
          >
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-lg font-medium">Trade Evidence</h2>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_MEDIA}
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) handleFileUpload(e.target.files);
                    e.target.value = "";
                  }}
                />
                <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
                  <Upload className="h-4 w-4" /> Upload
                </Button>
              </div>
            </div>

            {form.uploadedMedia.length === 0 && (
              <div
                onClick={() => fileInputRef.current?.click()}
                className="rounded-md border border-dashed border-border p-8 text-center cursor-pointer hover:bg-muted/30 transition-colors"
                role="button"
                tabIndex={0}
              >
                <ImageIcon className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                <p className="text-sm font-medium text-foreground">Tap or Click to Upload Evidence</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Take a photo, choose from library, or paste (Ctrl+V) screenshots.
                </p>
              </div>
            )}

            {form.uploadedMedia.length > 0 && (
              <div className="space-y-4 max-h-[28rem] overflow-y-auto pr-1">
                {groupedMedia.map(({ group, items }) => (
                  <div key={group} className="space-y-2">
                    <div className="flex items-center justify-between gap-2 sticky top-0 z-10 bg-background/95 backdrop-blur px-1 py-1 border-b border-border">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {group}
                      </h3>
                      <span className="text-[10px] text-muted-foreground tnum">
                        {items.length} {items.length === 1 ? "item" : "items"}
                      </span>
                    </div>
                    {items.map(({ m, i }) => {
                      const status: "uploading" | "uploaded" | "failed" =
                        m.status ?? "uploaded";

                      // ── Uploading: spinner + per-file progress bar + Cancel ──
                      if (status === "uploading") {
                        const pct = typeof m.progress === "number" ? m.progress : 0;
                        return (
                          <div
                            key={m.tempId ?? m.id ?? i}
                            className="rounded-lg border border-border overflow-hidden bg-background"
                          >
                            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/30">
                              <div className="min-w-0 flex items-center gap-2">
                                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground flex-shrink-0" />
                                <div className="min-w-0">
                                  <div className="text-xs font-medium truncate">
                                    {m.originalName ?? m.filename ?? `Media ${i + 1}`}
                                  </div>
                                  <div className="text-[10px] text-muted-foreground tnum">
                                    Uploading {pct}%
                                    {m.fileSize ? ` · ${(m.fileSize / 1024).toFixed(0)} KB` : ""}
                                  </div>
                                </div>
                              </div>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-muted-foreground hover:text-loss flex-shrink-0"
                                onClick={() => cancelUpload(m.tempId)}
                                aria-label="Cancel upload"
                              >
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                            <div className="p-3">
                              <div
                                className="h-1.5 bg-muted rounded-full overflow-hidden w-full"
                                role="progressbar"
                                aria-valuenow={pct}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-label={`Uploading ${m.originalName ?? m.filename ?? `Media ${i + 1}`}`}
                              >
                                <div
                                  style={{ width: `${pct}%` }}
                                  className="h-full bg-primary transition-all duration-150"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      }

                      // ── Failed: alert icon + Retry + Remove ──
                      if (status === "failed") {
                        return (
                          <div
                            key={m.tempId ?? m.id ?? i}
                            className="rounded-lg border border-loss/40 overflow-hidden bg-background"
                          >
                            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-loss/30 bg-loss/5">
                              <div className="min-w-0 flex items-center gap-2">
                                <AlertTriangle className="h-4 w-4 text-loss flex-shrink-0" />
                                <div className="min-w-0">
                                  <div className="text-xs font-medium truncate">
                                    {m.originalName ?? m.filename ?? `Media ${i + 1}`}
                                  </div>
                                  <div className="text-[10px] text-muted-foreground">
                                    Upload failed
                                    {m.fileSize ? ` · ${(m.fileSize / 1024).toFixed(0)} KB` : ""}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 flex-shrink-0">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 text-xs"
                                  onClick={() => retryUpload(m.tempId)}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" /> Retry
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="text-muted-foreground hover:text-loss"
                                  onClick={() => cancelUpload(m.tempId)}
                                  aria-label="Remove failed upload"
                                >
                                  <X className="h-4 w-4" />
                                </Button>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      // ── Uploaded: full preview + timeframe + caption + delete ──
                      return (
                        <div key={m.tempId ?? m.id ?? i} className="rounded-lg border border-border overflow-hidden bg-background">
                          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/30">
                            <div className="min-w-0">
                              <div className="text-xs font-medium truncate">{m.originalName ?? m.filename ?? `Media ${i + 1}`}</div>
                              <div className="text-[10px] text-muted-foreground">
                                {(m.kind ?? "image").toUpperCase()}
                                {m.sizeBytes ? ` · ${(m.sizeBytes / 1024).toFixed(0)} KB` : ""}
                              </div>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="text-muted-foreground hover:text-loss"
                              onClick={() => removeMedia(i, m)}
                              aria-label="Delete evidence"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>

                          {m.kind === "video" ? (
                            <video
                              src={m.url}
                              controls
                              className="w-full max-h-80 bg-black"
                            />
                          ) : (
                            <ImageAnnotator
                              src={m.url}
                              alt={m.originalName ?? `Evidence ${i + 1}`}
                              annotations={m.annotations ?? []}
                              onChange={(next) => setMediaAnnotations(i, next)}
                            />
                          )}

                          <div className="p-3 space-y-2">
                            <div className="grid sm:grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <Label className="text-xs text-muted-foreground">
                                  Timeframe {group === "Unassigned" && <span className="text-warning">*</span>}
                                </Label>
                                <Select
                                  value={m.timeframe ?? "__none"}
                                  onValueChange={(v) => setMediaTimeframe(i, v === "__none" ? "" : v)}
                                >
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Select timeframe" />
                                  </SelectTrigger>
                                  <SelectContent className="max-h-72">
                                    <SelectItem value="__none">— None —</SelectItem>
                                    {TIMEFRAME_GROUPS.map((g) => {
                                      const groupOptions = MEDIA_TIMEFRAMES.filter((t) => t.group === g);
                                      if (groupOptions.length === 0) return null;
                                      return (
                                        <SelectGroup key={g}>
                                          <SelectLabel className="text-[10px] uppercase tracking-wide text-muted-foreground">
                                            {g}
                                          </SelectLabel>
                                          {groupOptions.map((t) => (
                                            <SelectItem key={t.value} value={t.value}>
                                              {t.label}
                                            </SelectItem>
                                          ))}
                                        </SelectGroup>
                                      );
                                    })}
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs text-muted-foreground">
                                  Caption (optional)
                                </Label>
                                <Input
                                  value={m.caption ?? ""}
                                  onChange={(e) => setMediaCaption(i, e.target.value)}
                                  placeholder="What does this evidence show?"
                                  className="h-8 text-xs"
                                />
                              </div>
                            </div>
                            {m.timeframe && (
                              <p className="text-[10px] text-muted-foreground">
                                {getTimeframeLabel(m.timeframe)} · {getTimeframeGroup(m.timeframe)}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Advanced — collapsible */}
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <Card className="p-4 md:p-6 space-y-4 bg-background">
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex items-center justify-between w-full text-left"
                >
                  <div>
                    <h2 className="text-lg font-medium">Advanced</h2>
                    <p className="text-sm text-muted-foreground">
                      ICT setup, psychology, behavior flags, tags.
                    </p>
                  </div>
                  <ChevronDown
                    className={cn(
                      "h-5 w-5 text-muted-foreground transition-transform",
                      advancedOpen && "rotate-180",
                    )}
                  />
                </button>
              </CollapsibleTrigger>

              <CollapsibleContent className="space-y-4">
                {/* Strategy Custom Setup Fields */}
                <div className="rounded-md border border-border p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-medium">
                      {selectedStrategyVersion?.versionLabel
                        ? `${selectedStrategyVersion.versionLabel} Setup Parameters`
                        : "Setup Parameters"}
                    </h3>
                    <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-mono">
                      {strategyCustomFields.length} {strategyCustomFields.length === 1 ? "field" : "fields"}
                    </span>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-3">
                    {strategyCustomFields.map((field) => {
                      const val = form.setup?.customFields?.[field.id] ?? (
                        // Fallback mapping for legacy fields if customFields not populated
                        field.id === "weeklyBias"
                          ? form.setup?.htfContext?.weeklyBias
                          : field.id === "dailyBias"
                          ? form.setup?.htfContext?.dailyBias
                          : field.id === "liquidityTargets"
                          ? form.setup?.liquidity
                          : field.id === "marketStructure"
                          ? form.setup?.structure
                          : field.id === "entryModel"
                          ? form.setup?.entryModel
                          : ""
                      );

                      const updateVal = (newVal: any) => {
                        setForm((f: any) => {
                          const currentCustom = f.setup?.customFields ?? {};
                          const nextCustom = { ...currentCustom, [field.id]: newVal };
                          const nextSetup = { ...f.setup, customFields: nextCustom };

                          // Sync legacy keys for backward compatibility
                          if (field.id === "weeklyBias") {
                            nextSetup.htfContext = { ...(nextSetup.htfContext ?? {}), weeklyBias: newVal };
                          } else if (field.id === "dailyBias") {
                            nextSetup.htfContext = { ...(nextSetup.htfContext ?? {}), dailyBias: newVal };
                          } else if (field.id === "liquidityTargets") {
                            nextSetup.liquidity = newVal;
                          } else if (field.id === "marketStructure") {
                            nextSetup.structure = newVal;
                          } else if (field.id === "entryModel") {
                            nextSetup.entryModel = newVal;
                          }

                          return { ...f, setup: nextSetup };
                        });
                      };

                      if (field.type === "select") {
                        const opts = field.options && field.options.length > 0
                          ? field.options
                          : ["Bullish", "Bearish", "Neutral"];
                        return (
                          <div key={field.id} className="space-y-2">
                            <Label className="text-xs flex items-center gap-1">
                              {field.name}
                              {field.required && <span className="text-destructive">*</span>}
                            </Label>
                            <Select
                              value={typeof val === "string" ? val : ""}
                              onValueChange={updateVal}
                            >
                              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select..." /></SelectTrigger>
                              <SelectContent>
                                {opts.map((opt) => (
                                  <SelectItem key={opt} value={opt} className="text-xs">
                                    {opt}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {field.description && (
                              <p className="text-[10px] text-muted-foreground">{field.description}</p>
                            )}
                          </div>
                        );
                      }

                      if (field.type === "multiselect" || field.type === "tags") {
                        const opts = field.options && field.options.length > 0 ? field.options : [];
                        const currentArr = Array.isArray(val) ? val : (typeof val === "string" && val.length > 0 ? val.split(",").map((s: string) => s.trim()) : []);
                        const toggleOption = (opt: string) => {
                          const exists = currentArr.includes(opt);
                          const next = exists ? currentArr.filter((x: string) => x !== opt) : [...currentArr, opt];
                          updateVal(next);
                        };
                        return (
                          <div key={field.id} className="space-y-2 sm:col-span-2">
                            <Label className="text-xs flex items-center gap-1">
                              {field.name}
                              {field.required && <span className="text-destructive">*</span>}
                            </Label>
                            {opts.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5">
                                {opts.map((opt) => {
                                  const active = currentArr.includes(opt);
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() => toggleOption(opt)}
                                      className={cn(
                                        "px-2 py-0.5 rounded text-xs border transition-colors",
                                        active
                                          ? "bg-primary text-primary-foreground border-primary"
                                          : "border-border hover:bg-muted text-muted-foreground",
                                      )}
                                    >
                                      {opt}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <Input
                                value={currentArr.join(", ")}
                                onChange={(e) => {
                                  const tokens = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
                                  updateVal(tokens);
                                }}
                                placeholder="Enter comma-separated tags..."
                                className="h-8 text-xs"
                              />
                            )}
                            {field.description && (
                              <p className="text-[10px] text-muted-foreground">{field.description}</p>
                            )}
                          </div>
                        );
                      }

                      if (field.type === "boolean") {
                        return (
                          <div key={field.id} className="space-y-2 flex items-center justify-between border rounded p-2">
                            <div>
                              <Label className="text-xs flex items-center gap-1">
                                {field.name}
                                {field.required && <span className="text-destructive">*</span>}
                              </Label>
                              {field.description && (
                                <p className="text-[10px] text-muted-foreground">{field.description}</p>
                              )}
                            </div>
                            <input
                              type="checkbox"
                              checked={!!val}
                              onChange={(e) => updateVal(e.target.checked)}
                              className="rounded border-border accent-primary w-4 h-4"
                            />
                          </div>
                        );
                      }

                      if (field.type === "textarea") {
                        return (
                          <div key={field.id} className="space-y-2 sm:col-span-2">
                            <Label className="text-xs flex items-center gap-1">
                              {field.name}
                              {field.required && <span className="text-destructive">*</span>}
                            </Label>
                            <textarea
                              rows={2}
                              value={typeof val === "string" ? val : ""}
                              onChange={(e) => updateVal(e.target.value)}
                              placeholder={`Enter ${field.name.toLowerCase()}...`}
                              className="w-full text-xs rounded border border-border bg-background p-2 focus:outline-none focus:ring-1 focus:ring-ring"
                            />
                            {field.description && (
                              <p className="text-[10px] text-muted-foreground">{field.description}</p>
                            )}
                          </div>
                        );
                      }

                      return (
                        <div key={field.id} className="space-y-2">
                          <Label className="text-xs flex items-center gap-1">
                            {field.name}
                            {field.required && <span className="text-destructive">*</span>}
                          </Label>
                          <Input
                            type={field.type === "number" || field.type === "decimal" ? "number" : field.type === "date" ? "date" : "text"}
                            step={field.type === "decimal" ? "any" : undefined}
                            value={val ?? ""}
                            onChange={(e) => updateVal(field.type === "number" || field.type === "decimal" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)}
                            placeholder={`Enter ${field.name.toLowerCase()}...`}
                            className="h-8 text-xs"
                          />
                          {field.description && (
                            <p className="text-[10px] text-muted-foreground">{field.description}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Psychology — before */}
                <div className="rounded-md border border-border p-3 space-y-3">
                  <h3 className="text-sm font-medium">Psychology — Before</h3>
                  <div className="space-y-2">
                    <Label>Mood Before</Label>
                    <div className="flex flex-wrap gap-2">
                      {PSYCH_BEFORE.map((opt) => {
                        const active = (form.psychBefore.moodTags ?? []).includes(opt);
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => toggleArrayField("psychBefore.moodTags", opt)}
                            className={cn(
                              "px-2 py-1 rounded-md text-xs border transition-colors",
                              active
                                ? "bg-primary text-primary-foreground border-primary"
                                : "border-border hover:bg-muted",
                            )}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <Label>Confidence (1-5)</Label>
                      <Input
                        type="number"
                        min={1}
                        max={5}
                        value={form.psychBefore.confidence}
                        onChange={(e) => setField("psychBefore.confidence", Number(e.target.value))}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Energy (1-5)</Label>
                      <Input
                        type="number"
                        min={1}
                        max={5}
                        value={form.psychBefore.energy}
                        onChange={(e) => setField("psychBefore.energy", Number(e.target.value))}
                      />
                    </div>
                  </div>
                </div>

                {/* Psychology — after */}
                <div className="rounded-md border border-border p-3 space-y-3">
                  <h3 className="text-sm font-medium">Psychology — After</h3>
                  <div className="space-y-2">
                    <Label>Mood After</Label>
                    <div className="flex flex-wrap gap-2">
                      {PSYCH_AFTER.map((opt) => {
                        const active = (form.psychAfter.moodTags ?? []).includes(opt);
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => toggleArrayField("psychAfter.moodTags", opt)}
                            className={cn(
                              "px-2 py-1 rounded-md text-xs border transition-colors",
                              active
                                ? "bg-primary text-primary-foreground border-primary"
                                : "border-border hover:bg-muted",
                            )}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Behavior flags */}
                <div className="rounded-md border border-border p-3 space-y-3">
                  <h3 className="text-sm font-medium">Behavior Flags</h3>
                  <div className="flex flex-wrap gap-2">
                    {BEHAVIOR_FLAGS.map((opt) => {
                      const active = (form.behaviorFlags ?? []).includes(opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => toggleArrayField("behaviorFlags", opt)}
                          className={cn(
                            "px-2 py-1 rounded-md text-xs border transition-colors",
                            active
                              ? "bg-loss text-white border-loss"
                              : "border-border hover:bg-muted",
                          )}
                        >
                          {opt.replace(/_/g, " ")}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Tags */}
                <div className="rounded-md border border-border p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-medium">Tags</h3>
                    <span className="text-xs text-muted-foreground">
                      {(form.tags ?? []).length} active
                    </span>
                  </div>

                  {/* Active tag chips with remove button */}
                  {(form.tags ?? []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {(form.tags ?? []).map((t: string) => (
                        <Badge key={t} variant="secondary" className="gap-1.5 pr-1.5 py-1 text-xs">
                          <span>{t}</span>
                          <button
                            type="button"
                            onClick={() => removeTag(t)}
                            className="text-muted-foreground hover:text-foreground rounded-full"
                            aria-label={`Remove tag ${t}`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  )}

                  {/* Tag input to type new custom tags */}
                  <div className="flex gap-2">
                    <Input
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addTag();
                        }
                      }}
                      placeholder="Add tag (e.g. FOMC, A+, Re-entry)..."
                      className="h-8 text-xs max-w-xs"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() => addTag()}
                      disabled={!tagInput.trim()}
                    >
                      + Add
                    </Button>
                  </div>

                  {/* Configured tag suggestions if available */}
                  {tags.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <span className="text-[11px] text-muted-foreground">Configured tags:</span>
                      <div className="flex flex-wrap gap-1.5">
                        {tags.map((t: any) => {
                          const name = typeof t === "string" ? t : (t.name ?? t.label);
                          const active = (form.tags ?? []).includes(name);
                          return (
                            <button
                              key={typeof t === "string" ? t : t.id}
                              type="button"
                              onClick={() => (active ? removeTag(name) : addTag(name))}
                              className={cn(
                                "px-2 py-0.5 rounded-md text-xs border transition-colors",
                                active
                                  ? "bg-primary text-primary-foreground border-primary"
                                  : "border-border hover:bg-muted text-muted-foreground",
                              )}
                            >
                              {name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Notes / Lessons */}
                <div className="grid sm:grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Notes</Label>
                    <Textarea
                      value={form.notes}
                      onChange={(e) => setField("notes", e.target.value)}
                      rows={3}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Lessons</Label>
                    <Textarea
                      value={form.lessons}
                      onChange={(e) => setField("lessons", e.target.value)}
                      rows={3}
                    />
                  </div>
                </div>
              </CollapsibleContent>
            </Card>
          </Collapsible>
        </TabsContent>

        {/* ─────────────────────────────────────────────────────────── */}
        {/* ─────────────────────────────────────────────────────────── */}
        {/* STEP 2 — Strategy & Checklist                                 */}
        {/* ─────────────────────────────────────────────────────────── */}
        <TabsContent value="checklist" className="space-y-4 mt-3">
          <Card className="p-4 md:p-6 space-y-4 bg-background">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-lg font-medium flex items-center gap-2">
                Strategy &amp; Checklist
                <Sparkles className="h-4 w-4 text-primary" />
              </h2>
              {checklistItems.length > 0 && (
                <div className="text-right">
                  <div className={cn(
                    "text-2xl font-bold tnum",
                    evaluation.grade === "A+" || evaluation.grade === "A"
                      ? "text-profit"
                      : evaluation.grade === "B"
                        ? "text-warning"
                        : evaluation.grade === "C"
                          ? "text-muted-foreground"
                          : "text-loss",
                  )}>
                    {evaluation.grade}
                  </div>
                  <div className="text-xs text-muted-foreground tnum">
                    {(evaluation.score * 100).toFixed(1)}% score
                  </div>
                </div>
              )}
            </div>

            {/* Strategy & Version Selectors */}
            <div className="grid sm:grid-cols-2 gap-4 pb-2 border-b border-border">
              <div className="space-y-2">
                <FieldLabel>Selected Strategy</FieldLabel>
                <Select
                  value={form.strategyId || "__none"}
                  onValueChange={(v) => {
                    const sid = v === "__none" ? "" : v;
                    setField("strategyId", sid);
                    setField("strategyVersionId", "");
                  }}
                >
                  <SelectTrigger><SelectValue placeholder="No strategy selected" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No strategy (Discretionary)</SelectItem>
                    {strategies.map((s: any) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <FieldLabel>Strategy Version</FieldLabel>
                <Select
                  value={form.strategyVersionId || (selectedStrategyVersion?.id ?? "__none")}
                  onValueChange={(v) => setField("strategyVersionId", v === "__none" ? "" : v)}
                  disabled={!form.strategyId || (strategyDetail?.versions?.length ?? 0) === 0}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={!form.strategyId ? "Select a strategy first" : "Default Version"} />
                  </SelectTrigger>
                  <SelectContent>
                    {(strategyDetail?.versions ?? []).map((v: any) => (
                      <SelectItem key={v.id} value={v.id}>
                        v{v.versionLabel} {v.isCurrent ? "(Current Active)" : "(Historical)"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Strategy-Specific Custom Setup Parameters */}
            {form.strategyId && strategyCustomFields.length > 0 && (
              <div className="rounded-md border border-border p-4 space-y-3 bg-muted/20">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium">
                    {selectedStrategyVersion?.versionLabel
                      ? `v${selectedStrategyVersion.versionLabel} Setup Parameters`
                      : "Setup Parameters"}
                  </h3>
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-mono">
                    {strategyCustomFields.length} {strategyCustomFields.length === 1 ? "field" : "fields"}
                  </span>
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  {strategyCustomFields.map((field) => {
                    const val = form.setup?.customFields?.[field.id] ?? "";
                    const updateVal = (newVal: any) => {
                      setForm((f: any) => {
                        const currentCustom = f.setup?.customFields ?? {};
                        const nextCustom = { ...currentCustom, [field.id]: newVal };
                        const nextSetup = { ...f.setup, customFields: nextCustom };
                        return { ...f, setup: nextSetup };
                      });
                    };

                    if (field.type === "select") {
                      const opts = field.options && field.options.length > 0
                        ? field.options
                        : ["Bullish", "Bearish", "Neutral"];
                      return (
                        <div key={field.id} className="space-y-2">
                          <Label className="text-xs">{field.name}</Label>
                          <Select value={val || "__none"} onValueChange={(v) => updateVal(v === "__none" ? "" : v)}>
                            <SelectTrigger className="h-9 text-xs"><SelectValue placeholder={`Select ${field.name}`} /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none">—</SelectItem>
                              {opts.map((opt: string) => (
                                <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      );
                    }

                    if (field.type === "textarea") {
                      return (
                        <div key={field.id} className="space-y-2 sm:col-span-2">
                          <Label className="text-xs">{field.name}</Label>
                          <Textarea
                            value={val}
                            onChange={(e) => updateVal(e.target.value)}
                            placeholder={field.description || `Enter ${field.name}`}
                            className="min-h-[72px] text-xs resize-y"
                          />
                        </div>
                      );
                    }

                    if (field.type === "boolean") {
                      return (
                        <div key={field.id} className="flex items-center justify-between rounded-lg border border-border p-3">
                          <div className="space-y-0.5">
                            <Label className="text-xs cursor-pointer">{field.name}</Label>
                            {field.description && <p className="text-[11px] text-muted-foreground">{field.description}</p>}
                          </div>
                          <Switch
                            checked={Boolean(val)}
                            onCheckedChange={(checked) => updateVal(checked)}
                          />
                        </div>
                      );
                    }

                    if (field.type === "date") {
                      return (
                        <div key={field.id} className="space-y-2">
                          <Label className="text-xs">{field.name}</Label>
                          <Input
                            type="date"
                            value={val ? String(val).split("T")[0] : ""}
                            onChange={(e) => updateVal(e.target.value)}
                            className="h-9 text-xs font-mono"
                          />
                        </div>
                      );
                    }

                    if (field.type === "multiselect" || field.type === "tags") {
                      const selectedArr: string[] = Array.isArray(val) ? val : [];
                      const availableOpts = field.options && field.options.length > 0
                        ? field.options
                        : ["Setup", "Confirmation", "Trigger", "Invalidation"];
                      return (
                        <div key={field.id} className="space-y-2 sm:col-span-2">
                          <Label className="text-xs">{field.name}</Label>
                          <div className="flex flex-wrap gap-1.5 p-2 rounded-lg border border-border bg-muted/20">
                            {availableOpts.map((opt) => {
                              const isSelected = selectedArr.includes(opt);
                              return (
                                <Badge
                                  key={opt}
                                  variant={isSelected ? "default" : "outline"}
                                  className="cursor-pointer text-[11px] py-0.5 px-2 transition-all hover:opacity-80"
                                  onClick={() => {
                                    const next = isSelected
                                      ? selectedArr.filter((item) => item !== opt)
                                      : [...selectedArr, opt];
                                    updateVal(next);
                                  }}
                                >
                                  {opt}
                                </Badge>
                              );
                            })}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={field.id} className="space-y-2">
                        <Label className="text-xs">{field.name}</Label>
                        <Input
                          type={field.type === "number" || field.type === "decimal" ? "number" : "text"}
                          step={field.type === "decimal" ? "any" : undefined}
                          value={val}
                          onChange={(e) => updateVal(e.target.value)}
                          placeholder={field.description || `Enter ${field.name}`}
                          className="h-9 text-xs"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Immutable snapshot banner */}
            <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3">
              <Lock className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Immutable historical snapshot.</span>{" "}
                Checklist answers are stored once on save and never silently
                re-evaluated. Future edits to this strategy's rules will not
                change this trade's recorded grade.
              </p>
            </div>

            {checklistItems.length > 0 ? (
              <>
                {/* Adherence & Confluence summary */}
                <div className="space-y-2.5">
                  <div className="grid sm:grid-cols-2 gap-3 text-sm">
                    <div className="rounded-md border border-border bg-muted/20 p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground font-medium">Required Rule Adherence</span>
                        <span className="font-semibold tnum">
                          {reqAdherenceDisplayPct != null ? `${reqAdherenceDisplayPct}%` : "N/A"}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-muted overflow-hidden">
                        <div
                          className={cn(
                            "h-full rounded-full transition-all",
                            (reqAdherenceDisplayPct ?? 100) >= 100
                              ? "bg-profit"
                              : (reqAdherenceDisplayPct ?? 0) >= 60
                                ? "bg-warning"
                                : "bg-loss",
                          )}
                          style={{ width: `${reqAdherenceDisplayPct ?? 100}%` }}
                        />
                      </div>
                      <div className="text-[11px] text-muted-foreground tnum">
                        {evaluation.requiredCheckedCount}/{evaluation.requiredTotalCount} Required rules met
                      </div>
                    </div>

                    <div className="rounded-md border border-border bg-muted/20 p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground font-medium">Additional Confluence</span>
                        <span className="font-semibold tnum">
                          {confluenceDisplayPct != null ? `${confluenceDisplayPct}%` : "N/A"}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-muted overflow-hidden">
                        <div
                          className={cn(
                            "h-full rounded-full transition-all",
                            evaluation.confluenceBonusApplied ? "bg-primary" : "bg-muted-foreground/40",
                          )}
                          style={{ width: `${confluenceDisplayPct ?? 0}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground tnum">
                        <span>{evaluation.optionalCheckedCount}/{evaluation.optionalTotalCount} Confluence checked</span>
                        <span>
                          {evaluation.requiredItemsMissing && evaluation.optionalTotalCount > 0
                            ? "Locked until all required pass"
                            : evaluation.confluenceBonusApplied
                              ? "Bonus active"
                              : "Optional bonus"}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Items */}
                <div className="space-y-2 max-h-[28rem] overflow-y-auto pr-1">
                  {checklistItems.map((item) => {
                    const ans = form.checklistAnswers?.[item.id] ?? { checked: false };
                    return (
                      <label
                        key={item.id}
                        className={cn(
                          "flex items-center gap-3 p-3 rounded-md border cursor-pointer transition-colors",
                          ans.checked
                            ? "bg-profit/10 border-profit/30"
                            : "border-border hover:bg-muted/40",
                        )}
                      >
                        <Checkbox
                          checked={ans.checked}
                          onCheckedChange={(v) => updateChecklistAnswer(item.id, !!v)}
                        />
                        <span className={cn(
                          "text-sm flex-1",
                          ans.checked && "text-profit font-medium",
                        )}>
                          {item.text}
                        </span>
                        {item.required ? (
                          <Badge variant="destructive" className="text-[10px] uppercase">
                            Required
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px] uppercase">
                            Additional Confluence
                          </Badge>
                        )}
                        <span className="text-[10px] text-muted-foreground tnum">
                          ×{item.weight}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <p className="text-xs text-muted-foreground">
                  Required rules govern mandatory adherence (100% when all required rules pass). Missing any required rule caps the Setup Grade at C; Additional Confluence provides bonus score once all required rules are satisfied.
                </p>
              </>
            ) : (
              <div className="rounded-md border border-dashed border-border p-8 text-center">
                {form.strategyId ? (
                  <>
                    <AlertTriangle className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                    <p className="text-sm text-muted-foreground">
                      No setup checklist configured for this strategy version.
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Add rules with weights when creating or versioning the
                      strategy to enable setup-grade scoring.
                    </p>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                    <p className="text-sm text-muted-foreground">
                      Select a strategy in Step 1 to load its setup checklist.
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      The checklist is derived from the strategy's versioned
                      rules and stored as an immutable snapshot when the trade
                      is saved.
                    </p>
                  </>
                )}
              </div>
            )}
          </Card>
        </TabsContent>

        {/* ─────────────────────────────────────────────────────────── */}
        {/* STEP 3 — Risk & Sizing                                       */}
        {/* ─────────────────────────────────────────────────────────── */}
        <TabsContent value="risk" className="space-y-4 mt-3">
          <Card className="p-4 md:p-6 space-y-4 bg-background">
            <h2 className="text-lg font-medium">Risk &amp; Sizing</h2>

            <div className="grid sm:grid-cols-3 gap-4">
              <div className="space-y-2" id="field-entry">
                <FieldLabel required={!isMt5SyncedRecord || form.status === "planned"}>Planned Entry</FieldLabel>
                <Input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={form.plannedEntryPrice}
                  onChange={(e) => setField("plannedEntryPrice", e.target.value)}
                  placeholder={isMt5SyncedRecord ? "Optional pre-trade plan" : undefined}
                />
              </div>
              <div className="space-y-2" id="field-stop">
                <FieldLabel required={!isMt5SyncedRecord || form.status === "planned"}>Planned Stop</FieldLabel>
                <Input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={form.plannedStopPrice}
                  onChange={(e) => setField("plannedStopPrice", e.target.value)}
                  placeholder={isMt5SyncedRecord ? "Optional pre-trade plan" : undefined}
                />
              </div>
              <div className="space-y-2" id="field-target">
                <FieldLabel required={!isMt5SyncedRecord || form.status === "planned"}>Planned Target</FieldLabel>
                <Input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={form.plannedTargetPrice}
                  onChange={(e) => setField("plannedTargetPrice", e.target.value)}
                  placeholder={isMt5SyncedRecord ? "Optional pre-trade plan" : undefined}
                />
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <FieldLabel hint="Position size (e.g. 0.5 lots, 1 contract).">Lot Size</FieldLabel>
                
                <div className="flex gap-2">
                  <Input
                    type="number"
                    step="any"
                    inputMode="decimal"
                    value={form.lotSize}
                    onChange={(e) => setField("lotSize", e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      if (form.plannedEntryPrice && form.plannedStopPrice && riskAmountDollars != null && pointValueCents > 0) {
                        const economicsAssess = assessInstrumentEconomics(selectedInstrument);
                        const quoteCurrency = getInstrumentQuoteCurrency(selectedInstrument);
                        const fxResolution = resolveQuoteToAccountConversion(quoteCurrency, accountCurrency);
                        if (
                          economicsAssess.isEstimatedDefault ||
                          economicsAssess.isUnresolved ||
                          fxResolution.rateSource === "unavailable"
                        ) {
                          toast.warning(
                            fxResolution.rateSource === "unavailable"
                              ? `Sizing unavailable: FX conversion rate from ${quoteCurrency} to ${accountCurrency} is missing.`
                              : "Sizing unavailable: configure verified instrument economics rather than unverified $1/pt defaults.",
                          );
                          return;
                        }
                        const fx = convertCurrency(1, accountCurrency, quoteCurrency);
                        const economics = toInstrumentEconomics(selectedInstrument, accountCurrency);
                        const sizeRes = calculatePositionSize({
                          instrument: economics,
                          accountBalanceCents: balanceCents,
                          accountCurrency,
                          riskPct: (riskPctNum / 100).toString(),
                          entryPrice: form.plannedEntryPrice,
                          stopPrice: form.plannedStopPrice,
                          accountToQuoteRate: fx.isConversionNeeded ? fx.rate : 1,
                        });
                        if (sizeRes) {
                          if (sizeRes.minimumTradableExceedsBudget) {
                            toast.warning(
                              "Minimum tradable volume exceeds your risk budget. Increase budget or select a micro instrument."
                            );
                            setField("lotSize", "0");
                          } else if (sizeRes.roundedQuantity && sizeRes.roundedQuantity !== "0") {
                            setField("lotSize", sizeRes.roundedQuantity);
                            toast.success(`Position size auto-calculated: ${sizeRes.roundedQuantity} ${economics.quantityUnit || unitWord || "units"}`);
                          }
                        }
                      }
                    }}
                    title="Calculate size based on risk amount"
                  >
                    Auto
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                <FieldLabel hint="Risk percentage of account balance (e.g. 0.5 for 0.5%, 1.0 for 1.0%).">Risk % of Account</FieldLabel>
                <div className="space-y-1.5">
                  <Input
                    type="number"
                    step="0.05"
                    min="0.01"
                    max="100"
                    inputMode="decimal"
                    value={form.riskPct}
                    onChange={(e) => setField("riskPct", e.target.value)}
                  />
                  <div className="flex items-center gap-1.5">
                    {["0.25", "0.5", "1.0", "2.0"].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setField("riskPct", r)}
                        className={cn(
                          "px-2 py-0.5 rounded text-[11px] border transition-colors cursor-pointer",
                          form.riskPct === r
                            ? "bg-primary text-primary-foreground border-primary"
                            : "border-border hover:bg-muted text-muted-foreground",
                        )}
                      >
                        {r}%
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Auto-calculated panel */}
            <div className="rounded-md border border-border bg-muted/30 p-4">
              <h3 className="text-sm font-medium mb-3">Auto-calculated</h3>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <div className="text-xs text-muted-foreground">
                    Stop Distance
                    <span className="ml-1 text-muted-foreground/70">
                      ({unitWord})
                    </span>
                  </div>
                  <div className="text-base font-medium tnum">
                    {stopDistance != null
                      ? `${fmtPrice(stopDistance, pricePrecision)}`
                      : "—"}
                  </div>
                  {stopDistance != null && stopDistanceUnits > 0 && (
                    <div className="text-[10px] text-muted-foreground mt-0.5 tnum">
                      {stopDistanceUnits} {unitWord}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Planned R:R</div>
                  <div className={cn(
                    "text-base font-medium tnum",
                    plannedRR != null && plannedRR >= 2
                      ? "text-profit"
                      : plannedRR != null && plannedRR >= 1
                        ? "text-warning"
                        : "",
                  )}>
                    {plannedRR != null ? `${plannedRR.toFixed(2)}R` : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">
                    Risk Amount
                    <span className="ml-1 text-muted-foreground/70">({form.lotSize || 1} {unitWord === "pips" ? "lot" : "ctr"})</span>
                  </div>
                  <div className="text-base font-medium tnum text-loss">
                    {instrumentRiskDollars != null
                      ? fmtMoney(instrumentRiskDollars, accountCurrency)
                      : riskAmountDollars != null
                        ? fmtMoney(riskAmountDollars, accountCurrency)
                        : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Planned Profit</div>
                  <div className="text-base font-medium tnum text-profit">
                    {plannedProfitCents > 0
                      ? fmtMoney(plannedProfitDollarsPreview, accountCurrency)
                      : plannedProfitDollars != null
                        ? fmtMoney(plannedProfitDollars, accountCurrency)
                        : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">
                    Risk per trade
                    <span className="ml-1 text-muted-foreground/70">(preview)</span>
                  </div>
                  <div className="text-base font-medium tnum">
                    {instrumentRiskDollars > 0
                      ? fmtMoney(instrumentRiskDollars, accountCurrency)
                      : "—"}
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5 tnum">
                    stop × {form.lotSize || 1} {unitWord === "pips" ? "lot" : "ctr"} ×{" "}
                    ${(pointValueCents / 100).toFixed(2)}/{unitWord === "pips" ? "lot" : "ctr"}/$1 move
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Account Balance</div>
                  <div className="text-base font-medium tnum">
                    {balanceCents > 0
                      ? fmtMoney(balanceCents / 100, accountCurrency)
                      : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Lot × Risk</div>
                  <div className="text-base font-medium tnum">
                    {riskAmountDollars != null
                      ? fmtMoney(riskAmountDollars * lotNum, accountCurrency)
                      : "—"}
                  </div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mt-3">
                Risk Budget = Account Balance × Risk %. Risk per trade =
                stop distance × quantity × point value (per the authoritative
                FinancialEngine). Planned Profit = Risk per trade × Planned R:R.
                Stop Distance is |entry − stop| in price units. All values
                shown here are preview-only; the server recomputes
                authoritatively on save (spec §1).
              </p>
            </div>

            {/* Plan Adherence — did the trader follow the plan?
                When "Followed Plan": exit price = planned target (auto-set).
                When "Deviated": user enters actual entry, stop, exit, lot size.
                The exit price is used to build the exit execution → P&L, R, outcome. */}
            <div className="rounded-md border border-border bg-muted/30 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-medium">Plan Adherence &amp; Exit</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {form.followedPlan
                      ? "Exit price is set to your planned target. P&L, R-multiple, and outcome will be calculated from it."
                      : "Enter the actual values you used. P&L, R-multiple, and outcome will be calculated from your actual exit."}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setField("followedPlan", true);
                      // Auto-set exit price = planned target when following plan
                      if (form.plannedTargetPrice) {
                        setField("actualExitPrice", form.plannedTargetPrice);
                      }
                    }}
                    className={cn(
                      "px-3 py-1.5 rounded-md text-xs font-medium transition-colors",
                      form.followedPlan
                        ? "bg-profit text-white"
                        : "bg-background border border-border text-muted-foreground hover:bg-muted",
                    )}
                  >
                    Followed Plan
                  </button>
                  <button
                    type="button"
                    onClick={() => setField("followedPlan", false)}
                    className={cn(
                      "px-3 py-1.5 rounded-md text-xs font-medium transition-colors",
                      !form.followedPlan
                        ? "bg-loss text-white"
                        : "bg-background border border-border text-muted-foreground hover:bg-muted",
                    )}
                  >
                    Deviated
                  </button>
                </div>
              </div>

              {/* Plan Adherence Inputs */}
            {(form.status === "closed" || form.status === "partial" || form.status === "open" || !form.followedPlan || Boolean(form.lockedInitialRiskSnapshot)) && (
              <div className="space-y-3 pt-1">
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {(!form.followedPlan || Boolean(form.lockedInitialRiskSnapshot) || isMt5SyncedRecord || (existing?.executions?.length ?? 0) > 0) && (
                  <>
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Actual Entry</label>
                      <Input
                        disabled={brokerFactsLocked}
                        type="number"
                        step="any"
                        inputMode="decimal"
                        value={form.actualEntryPrice}
                        onChange={(e) => setField("actualEntryPrice", e.target.value)}
                        placeholder={form.plannedEntryPrice || "—"}
                        className="text-sm font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Actual Lot Size</label>
                      <Input
                        disabled={brokerFactsLocked}
                        type="number"
                        step="any"
                        inputMode="decimal"
                        value={form.actualLotSize}
                        onChange={(e) => setField("actualLotSize", e.target.value)}
                        placeholder={form.lotSize || "—"}
                        className="text-sm font-mono"
                      />
                    </div>
                  </>
                )}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <label className="text-xs text-muted-foreground">
                      {form.lockedInitialRiskSnapshot ? "Active / Trailed SL" : "Initial Protective Stop"}
                    </label>
                    {!form.lockedInitialRiskSnapshot && form.plannedStopPrice && (
                      <button
                        type="button"
                        onClick={() => setField("initialStopPrice", form.plannedStopPrice)}
                        className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        = Plan
                      </button>
                    )}
                  </div>
                  <Input
                    type="number"
                    step="any"
                    inputMode="decimal"
                    value={form.lockedInitialRiskSnapshot ? form.actualStopPrice : (form.initialStopPrice || form.actualStopPrice)}
                    onChange={(e) => {
                      if (!form.lockedInitialRiskSnapshot) {
                        setField("initialStopPrice", e.target.value);
                      }
                      setField("actualStopPrice", e.target.value);
                    }}
                    placeholder={
                      form.lockedInitialRiskSnapshot
                        ? `Locked initial: ${form.lockedInitialRiskSnapshot.initialStopPrice}`
                        : "Needed for Actual Risk & R"
                    }
                    className={cn(
                      "text-sm font-mono",
                      !form.lockedInitialRiskSnapshot &&
                        !form.initialStopPrice &&
                        !form.actualStopPrice &&
                        "border-amber-500/50 focus-visible:ring-amber-500/40",
                    )}
                  />
                  {!form.lockedInitialRiskSnapshot && !form.initialStopPrice && !form.actualStopPrice && (
                    <p className="text-[10px] text-amber-700 dark:text-amber-300 leading-snug">
                      Actual R will save as Unavailable until confirmed
                      {form.plannedStopPrice ? (
                        <>
                          {" · "}
                          <button
                            type="button"
                            onClick={() => setField("initialStopPrice", form.plannedStopPrice)}
                            className="underline font-medium cursor-pointer"
                          >
                            Use Planned SL ({form.plannedStopPrice})
                          </button>
                        </>
                      ) : "."}
                    </p>
                  )}
                  {form.lockedInitialRiskSnapshot && (
                    <p className="text-[10px] text-muted-foreground leading-snug">
                      Initial Risk SL locked: {form.lockedInitialRiskSnapshot.initialStopPrice}
                    </p>
                  )}
                </div>
                {(form.status === "closed" || form.status === "partial") && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <label className="text-xs text-muted-foreground">
                        {form.status === "partial" ? "Partial Exit Price *" : "Actual Exit Price *"}
                      </label>
                      {!brokerFactsLocked && (
                        <div className="flex items-center gap-1">
                          {form.plannedStopPrice && (
                            <button
                              type="button"
                              onClick={() => setField("actualExitPrice", form.plannedStopPrice)}
                              className="text-[10px] px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                            >
                              SL
                            </button>
                          )}
                          {form.plannedTargetPrice && (
                            <button
                              type="button"
                              onClick={() => setField("actualExitPrice", form.plannedTargetPrice)}
                              className="text-[10px] px-1.5 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            >
                              TP
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <Input
                      disabled={brokerFactsLocked}
                      type="number"
                      step="any"
                      inputMode="decimal"
                      value={form.actualExitPrice}
                      onChange={(e) => setField("actualExitPrice", e.target.value)}
                      placeholder="Enter actual exit price"
                      className="text-sm font-mono"
                    />
                  </div>
                )}
                {(form.actualTargetPrice || isMt5SyncedRecord || !form.followedPlan) && (
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">
                      {mt5MetaView?.brokerTakeProfit || existing?.mt5LivePosition?.takeProfit
                        ? "Broker Take Profit"
                        : "Actual Take Profit"}
                    </label>
                    <Input
                      disabled={brokerFactsLocked && Boolean(mt5MetaView?.brokerTakeProfit || existing?.mt5LivePosition?.takeProfit)}
                      type="number"
                      step="any"
                      inputMode="decimal"
                      value={form.actualTargetPrice}
                      onChange={(e) => setField("actualTargetPrice", e.target.value)}
                      placeholder={form.plannedTargetPrice || "—"}
                      className="text-sm font-mono"
                    />
                  </div>
                )}
              </div>

              {(isMt5SyncedRecord || form.commission || form.swap || form.fees) && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-border/60">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Commission</label>
                    <Input
                      disabled={brokerFactsLocked}
                      type="number"
                      step="0.01"
                      value={form.commission}
                      onChange={(e) => setField("commission", e.target.value)}
                      placeholder="0.00"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Swap</label>
                    <Input
                      disabled={brokerFactsLocked}
                      type="number"
                      step="0.01"
                      value={form.swap}
                      onChange={(e) => setField("swap", e.target.value)}
                      placeholder="0.00"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Fees</label>
                    <Input
                      disabled={brokerFactsLocked}
                      type="number"
                      step="0.01"
                      value={form.fees}
                      onChange={(e) => setField("fees", e.target.value)}
                      placeholder="0.00"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      {isMt5SyncedRecord ? "Broker Net P&L" : "Net P&L"}
                    </label>
                    <div className="h-8 px-2.5 rounded-md border border-border bg-background/80 flex items-center justify-between text-xs font-mono">
                      <span
                        className={cn(
                          "font-semibold",
                          (existing?.netPnlCents ?? 0) > 0
                            ? "text-profit"
                            : (existing?.netPnlCents ?? 0) < 0
                              ? "text-loss"
                              : "text-muted-foreground",
                        )}
                      >
                        {existing?.netPnlCents != null && form.status !== "open"
                          ? formatSignedCents(existing.netPnlCents, accountCurrency).text
                          : form.status === "open"
                            ? "Open"
                            : "—"}
                      </span>
                      {existing?.actualR && (
                        <span className="text-[10px] text-muted-foreground">{existing.actualR}R</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {((form.actualEntryFills?.length ?? 0) > 0 || (form.actualExitFills?.length ?? 0) > 0) && (
                <div className="rounded-md border border-border/70 bg-background/80 overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead className="bg-muted/50 text-[10px] uppercase text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-1.5 text-left">Execution</th>
                        <th className="px-2.5 py-1.5 text-right">Price</th>
                        <th className="px-2.5 py-1.5 text-right">Qty</th>
                        <th className="px-2.5 py-1.5 text-right">Costs</th>
                        <th className="px-2.5 py-1.5 text-right">P&amp;L</th>
                        <th className="px-2.5 py-1.5 text-left">Ticket</th>
                        <th className="px-2.5 py-1.5 text-right">Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        ...(form.actualEntryFills || []).map((ex: any, i: number) => ({
                          ...ex,
                          _displayKind:
                            (form.actualEntryFills?.length ?? 0) > 1
                              ? i === 0
                                ? "Entry"
                                : `Partial Entry #${i + 1}`
                              : "Entry",
                        })),
                        ...(form.actualExitFills || []).map((ex: any, i: number) => ({
                          ...ex,
                          _displayKind:
                            form.status === "partial" || (form.actualExitFills?.length ?? 0) > 1
                              ? `Partial Exit #${i + 1}`
                              : "Exit",
                        })),
                      ].map((ex: any, idx: number) => {
                        const legCosts =
                          (ex.commissionCents || 0) + (ex.swapCents || 0) + (ex.feeCents || 0);
                        return (
                          <tr key={ex.id || idx} className="border-t border-border/50">
                            <td className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                              {ex._displayKind}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono">{ex.price}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono">{ex.quantity}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono text-muted-foreground">
                              {legCosts !== 0 ? (legCosts / 100).toFixed(2) : "0.00"}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono">
                              {typeof ex.profitCents === "number" && ex.profitCents !== 0
                                ? formatSignedCents(ex.profitCents, accountCurrency).text
                                : "—"}
                            </td>
                            <td className="px-2.5 py-1.5 font-mono text-muted-foreground">
                              {ex.externalTicket || "—"}
                            </td>
                            <td className="px-2.5 py-1.5 text-right text-muted-foreground whitespace-nowrap">
                              {ex.timestamp ? formatInstantInTimezone(ex.timestamp, appTimezone) : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              </div>
            )}

              {/* Plan Adherence Live Preview */}
              {form.status === "closed" && (
                <div className="mt-4 border-t border-border pt-4">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Live Adherence Preview</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {planAdherencePreview.checks.map((check: any, idx: number) => (
                      <div key={idx} className="flex items-start gap-2 text-sm bg-background/50 p-2 rounded-md border border-border/50">
                        {check.passed === true ? (
                          <CheckCircle2 className="w-4 h-4 text-profit shrink-0 mt-0.5" />
                        ) : check.passed === false ? (
                          <X className="w-4 h-4 text-loss shrink-0 mt-0.5" />
                        ) : (
                          <div className="w-4 h-4 rounded-full border-2 border-muted-foreground/30 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <div className="font-medium text-foreground leading-tight">{check.label}</div>
                          <div className="text-xs text-muted-foreground leading-snug">{check.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </Card>
        </TabsContent>

        {/* ─────────────────────────────────────────────────────────── */}
        {/* STEP 4 — Partial Exits                                        */}
        {/* ─────────────────────────────────────────────────────────── */}
        <TabsContent value="exits" className="space-y-4 mt-3">
          <Card className="p-4 md:p-6 space-y-4 bg-background">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-lg font-medium">Partial Exits</h2>
              <Button variant="outline" onClick={addExit}>
                <Plus className="h-4 w-4" /> Add Exit Level
              </Button>
            </div>

            {form.partialExits.length === 0 && (
              <div className="rounded-md border border-dashed border-border p-8 text-center">
                <Plus className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                <p className="text-sm text-muted-foreground">No exit levels planned.</p>
                {(form.actualExitFills?.length ?? 0) > 1 && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Actual partial exit executions are shown in Step 3 → Plan Adherence &amp; Exit.
                  </p>
                )}
              </div>
            )}

            {form.partialExits.length > 0 && (
              <div className="space-y-3">
                {form.partialExits.map((exit: any) => (
                  <div
                    key={exit.id}
                    className="grid sm:grid-cols-[1fr_1fr_100px_auto] gap-3 items-end p-3 rounded-md border border-border bg-muted/20"
                  >
                    <div className="space-y-2">
                      <Label className="text-xs">Level Name</Label>
                      <Input
                        value={exit.name}
                        onChange={(e) => updateExit(exit.id, "name", e.target.value)}
                        placeholder="TP1, TP2, runner…"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label className="text-xs">Exit Price</Label>
                      <Input
                        type="number"
                        step="any"
                        inputMode="decimal"
                        value={exit.price}
                        onChange={(e) => updateExit(exit.id, "price", e.target.value)}
                        placeholder="0.00000"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label className="text-xs">Alloc %</Label>
                      <Input
                        type="number"
                        min="1"
                        max="100"
                        value={exit.quantityPct ?? ""}
                        onChange={(e) => updateExit(exit.id, "quantityPct", e.target.value)}
                        placeholder="50"
                      />
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-muted-foreground hover:text-loss"
                      onClick={() => removeExit(exit.id)}
                      aria-label="Remove exit level"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            {/* Calculated panel */}
            <div className="rounded-md border border-border bg-muted/30 p-4">
              <h3 className="text-sm font-medium mb-3">Calculated</h3>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <div className="text-xs text-muted-foreground">Weighted Exit Price</div>
                  <div className="text-base font-medium tnum">
                    {weightedExitPrice != null
                      ? fmtPrice(weightedExitPrice, pricePrecision)
                      : "—"}
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    Equal-weighted average of all valid exit prices.
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Total R (planned)</div>
                  <div className={cn(
                    "text-base font-medium tnum",
                    totalRExits != null && totalRExits >= 1
                      ? "text-profit"
                      : totalRExits != null && totalRExits > 0
                        ? "text-warning"
                        : totalRExits != null
                          ? "text-loss"
                          : "",
                  )}>
                    {totalRExits != null ? `${totalRExits.toFixed(2)}R` : "—"}
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    Derived from entry, stop, and the weighted exit price.
                  </div>
                </div>
              </div>
              {!hasEntry || !hasStop ? (
                <p className="text-xs text-warning mt-3 flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3" /> Enter a planned entry
                  and stop in Step 3 to compute Total R.
                </p>
              ) : null}
            </div>
          </Card>
        </TabsContent>

        {/* ─────────────────────────────────────────────────────────── */}
        {/* STEP 5 — Confirm & Save                                       */}
        {/* ─────────────────────────────────────────────────────────── */}
        <TabsContent value="review" className="space-y-4 mt-3">
          <Card className="p-4 md:p-6 space-y-4 bg-background">
            <h2 className="text-lg font-medium">Confirm &amp; Save</h2>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-md border border-border p-4 bg-background">
                <div className="text-xs text-muted-foreground mb-1">Symbol / Direction</div>
                <div className="text-base font-medium truncate">
                  {form.instrumentSymbol || "—"}
                </div>
                <Badge
                  variant="outline"
                  className={cn(
                    "mt-1",
                    form.direction === "long"
                      ? "border-profit text-profit"
                      : "border-loss text-loss",
                  )}
                >
                  {form.direction === "long" ? "Long" : "Short"}
                </Badge>
              </div>

              <div className="rounded-md border border-border p-4 bg-background">
                <div className="text-xs text-muted-foreground mb-1">Required Adherence</div>
                <div className="text-base font-medium tnum">
                  {checklistItems.length > 0
                    ? reqAdherenceDisplayPct != null
                      ? `${reqAdherenceDisplayPct}%`
                      : "N/A"
                    : "—"}
                </div>
                {checklistItems.length > 0 && (
                  <div className="text-[10px] text-muted-foreground mt-1">
                    {evaluation.requiredCheckedCount}/{evaluation.requiredTotalCount} req ·{" "}
                    Confluence {confluenceDisplayPct != null ? `${confluenceDisplayPct}%` : "N/A"} ·{" "}
                    <span className="font-medium">Grade {evaluation.grade}</span>
                  </div>
                )}
              </div>

              <div className="rounded-md border border-border p-4 bg-background">
                <div className="text-xs text-muted-foreground mb-1">Planned R:R</div>
                <div className={cn(
                  "text-base font-medium tnum",
                  plannedRR != null && plannedRR >= 2
                    ? "text-profit"
                    : plannedRR != null && plannedRR >= 1
                      ? "text-warning"
                      : "",
                )}>
                  {plannedRR != null ? `${plannedRR.toFixed(2)}R` : "—"}
                </div>
                <div className="text-[10px] text-muted-foreground mt-1">
                  Entry {fmtPrice(form.plannedEntryPrice, pricePrecision)} · Stop {fmtPrice(form.plannedStopPrice, pricePrecision)}
                </div>
              </div>

              <div className="rounded-md border border-border p-4 bg-background">
                <div className="text-xs text-muted-foreground mb-1">Setup / Status</div>
                <div className="text-base font-medium truncate">
                  {form.strategyId
                    ? (strategyDetail?.name ?? "Selected strategy")
                    : "—"}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  <Badge variant="outline" className="capitalize">
                    {form.status}
                  </Badge>
                  <Badge variant="secondary" className="capitalize">
                    {formatOutcomeLabel(form.outcome)}
                  </Badge>
                </div>
              </div>
            </div>

            {/* Summary detail */}
            <div className="rounded-md border border-border p-4 space-y-3">
              <h3 className="text-sm font-medium">Summary</h3>
              <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Account</dt>
                  <dd className="font-medium truncate">
                    {account ? `${account.name} (${account.currency})` : "—"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Session</dt>
                  <dd className="font-medium">
                    {getSessionLabel(form.session, false)}{" "}
                    <span className="text-xs text-muted-foreground">
                      ({form.sessionMode === "manual" ? "Manual" : "Auto"})
                    </span>
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Timeframe</dt>
                  <dd className="font-medium">{form.timeframe}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">News Event</dt>
                  <dd className="font-medium">{getNewsEventLabel(form.newsEvent ?? "none")}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Date / Time</dt>
                  <dd className="font-medium">
                    {form.tradeDate} {form.tradeTime} ({appTimezone})
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Account Balance</dt>
                  <dd className="font-medium tnum">
                    {balanceCents > 0 ? fmtMoney(balanceCents / 100, accountCurrency) : "—"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Planned Risk %</dt>
                  <dd className="font-medium tnum">
                    {Number(form.riskPct || 0).toFixed(2)}%
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Risk Budget</dt>
                  <dd className="font-medium tnum text-foreground">
                    {riskAmountDollars != null ? fmtMoney(riskAmountDollars, accountCurrency) : "—"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Position Size</dt>
                  <dd className="font-medium tnum">{form.lotSize} {selectedInstrument.market === "indices" || selectedInstrument.market === "futures" ? "contracts" : "lots"}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Expected Loss at Stop</dt>
                  <dd className="font-medium tnum text-loss">
                    {hasEntry && hasStop && instrumentRiskCents > 0
                      ? `-${fmtMoney(Math.abs(instrumentRiskDollars), accountCurrency)}`
                      : "—"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Potential Profit at Target</dt>
                  <dd className="font-medium tnum text-profit">
                    {plannedProfitCents > 0
                      ? `+${fmtMoney(plannedProfitDollarsPreview, accountCurrency)}`
                      : plannedProfitDollars != null
                        ? `+${fmtMoney(plannedProfitDollars, accountCurrency)}`
                        : "—"}
                  </dd>
                </div>
                {plannedRR != null && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Reward-to-Risk (R:R)</dt>
                    <dd className="font-medium tnum font-mono">
                      {plannedRR.toFixed(2)}R (1 : {plannedRR.toFixed(2)})
                    </dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Partial Exits</dt>
                  <dd className="font-medium tnum">
                    {form.partialExits.length}{" "}
                    {weightedExitPrice != null
                      ? `· avg ${fmtPrice(weightedExitPrice, pricePrecision)}`
                      : ""}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Evidence</dt>
                  <dd className="font-medium tnum">{form.uploadedMedia.length} files</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Behavior Flags</dt>
                  <dd className="font-medium">
                    {form.behaviorFlags.length === 0
                      ? "None"
                      : form.behaviorFlags.join(", ")}
                  </dd>
                </div>
              </dl>
            </div>

            {/* Inconsistent calculation safety warning */}
            {(stopDistance !== null && stopDistance <= 0) && (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Invalid financial parameters: Stop loss must be different from entry price. Trade cannot be confirmed.</span>
              </div>
            )}

            {/* Thesis preview */}
            {form.thesisWhy && (
              <div className="rounded-md border border-border p-4 space-y-1">
                <h3 className="text-sm font-medium">Thesis</h3>
                <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                  {form.thesisWhy}
                </p>
              </div>
            )}

            {renderTelegramPublishSection()}
          </Card>
        </TabsContent>
      </Tabs>

      {saveStatus === "error" && saveErrorMsg && (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 flex items-center justify-between gap-2 text-xs text-rose-600 dark:text-rose-400" role="alert">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="break-words">{saveErrorMsg}</span>
          </div>
          <ActionButton
            type="button"
            size="sm"
            variant="outline"
            pending={saving}
            pendingLabel="Retrying…"
            onClick={() => submit(false)}
            className="shrink-0 h-7 text-xs border-rose-500/30"
          >
            Retry Save
          </ActionButton>
        </div>
      )}

      {/* Navigation bar */}
      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] md:bottom-0 left-0 right-0 z-30 flex gap-2 justify-between items-center bg-background/95 backdrop-blur p-3 border-t border-border md:rounded-md md:border shadow-lg md:shadow-none">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={goPrev}
          disabled={activeStep === STEP_ORDER[0]}
          className="text-xs sm:text-sm h-9 px-3 shrink-0"
        >
          <ArrowLeft className="h-4 w-4 mr-1 shrink-0" />
          <span className="hidden xs:inline">Previous</span>
          <span className="xs:hidden">Back</span>
        </Button>
        {activeStep !== STEP_ORDER[STEP_ORDER.length - 1] ? (
          <Button
            type="button"
            size="sm"
            onClick={goNext}
            className="text-xs sm:text-sm h-9 px-3 shrink-0"
          >
            <span>Next</span>
            <ArrowRight className="h-4 w-4 ml-1 shrink-0" />
          </Button>
        ) : (
          <div className="flex items-center gap-2">
            <ActionButton
              type="button"
              variant="outline"
              size="sm"
              pending={saving}
              pendingLabel="Saving…"
              icon={<Save className="h-3.5 w-3.5 mr-1" />}
              onClick={() => submit(true)}
              className="text-xs sm:text-sm h-9 px-2.5 sm:px-3"
            >
              <span><span className="hidden sm:inline">Save </span>Draft</span>
            </ActionButton>
            <ActionButton
              type="button"
              size="sm"
              pending={saving}
              pendingLabel="Saving…"
              icon={<Sparkles className="h-3.5 w-3.5 mr-1" />}
              onClick={() => submit(false)}
              disabled={!canSubmitForm || (hasInvalidStopDistance && !isQualitativeMode && !isManualPnlMode)}
              className="bg-primary text-primary-foreground font-semibold text-xs sm:text-sm h-9 px-3"
            >
              <span>Save Trade</span>
            </ActionButton>
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}
