"use client";

import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useMemo, useState, useEffect, useRef } from "react";
import { useNav } from "@/lib/nav-store";
import { usePersistedViewState } from "@/lib/view-state";
import { useAuth } from "@/lib/auth-store";
import { useFavorites } from "@/lib/favorites-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Plus,
  ChevronRight,
  ChevronLeft,
  ChevronsLeft,
  ChevronsRight,
  BookOpen,
  Search,
  X,
  Lock,
  Play,
  Loader2,
  Star,
  EyeOff,
  ChevronDown,
  Compass,
  AlertCircle,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  SlidersHorizontal,
  Send,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatSignedCents, formatR } from "@/lib/money";
import { hasUnverifiedEconomics } from "@/lib/instrument-bridge";
import {
  getTradeDisplayLifecycleAndOutcome,
  getTradeFinancialDisplay,
  type TradeOutcomeSelection,
} from "@/lib/trade-outcome";
import { dToNumber } from "@/lib/decimal";
import { CloseTradeModal } from "@/components/trade/close-trade-modal";
import { ExecuteTradeModal } from "@/components/trade/execute-trade-modal";
import { HistoricalRiskModal } from "@/components/trade/historical-risk-modal";
import { SavedFilterPresets, type FilterState } from "@/components/trades/saved-filter-presets";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { usePrivacyStore, maskSignedCents } from "@/lib/privacy-store";
import { resolveTradesLogTab, type TradesLogTab } from "@/lib/trades-log-tabs";
import { ObservationDetailDialog } from "@/components/no-trades/observation-detail-dialog";
import { TradeTelegramComposerDialog } from "@/components/telegram/trade-telegram-composer-dialog";
import { isSyntheticSampleTrade } from "@/lib/prop-firm-engine";
import { useAppTimezone } from "@/lib/use-app-timezone";
import { formatInstantInTimezone, getSessionLabel } from "@/lib/trading-session";

/* ------------------------------------------------------------------ */
/* Data fetching                                                       */
/* ------------------------------------------------------------------ */

interface TradeRow {
  id: string;
  instrumentSymbol: string;
  direction: "long" | "short";
  status: string;
  session: string | null;
  setupGrade: string | null;
  entryTime: string | null;
  exitTime: string | null;
  netPnlCents: number;
  actualR: string | null;
  plannedRR?: string | null;
  isDraft: boolean;
  accountId: string;
  strategyId: string | null;
  strategyVersionId?: string | null;
  strategy?: { id: string; name: string } | null;
  strategyVersion?: { id: string; versionLabel: string; strategyId?: string } | null;
  account?: { id: string; name: string; currency?: string | null } | null;
  planAdherenceJson: string | null;
  setupJson?: string | null;
  tagsJson?: string | null;
  notes?: string | null;
  isDemoSample?: boolean;
  sourceType?: string | null;
  externalPositionId?: string | null;
  executions?: Array<{ id?: string; kind: string; price?: string | number | null; quantity?: string | number | null }>;
}

interface TradesResponse {
  items: TradeRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

async function fetchTradesList(params: {
  page: number;
  pageSize: number;
  search: string;
  accountId: string;
  setupId: string;
  direction: string;
  outcome: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
}): Promise<TradesResponse> {
  const qs = new URLSearchParams({
    page: String(params.page),
    limit: String(params.pageSize),
    sortBy: params.sortBy || "entryTime",
    sortDir: params.sortDir || "desc",
  });
  if (params.search.trim()) qs.set("search", params.search.trim());
  if (params.accountId !== "all") qs.set("accountId", params.accountId);
  if (params.setupId !== "all") qs.set("strategyId", params.setupId);
  if (params.direction !== "all") qs.set("direction", params.direction);
  if (params.outcome !== "all") qs.set("outcome", params.outcome);

  const res = await fetch(`/api/trades?${qs.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to load trades");
  return res.json();
}

async function fetchAccounts(): Promise<{ items: any[] }> {
  const res = await fetch("/api/accounts", { cache: "no-store" });
  if (!res.ok) return { items: [] };
  const data = await res.json();
  const arr = (data as any)?.items ?? (data as any)?.accounts ?? (Array.isArray(data) ? data : []);
  return { items: Array.isArray(arr) ? arr : [] };
}

async function fetchStrategies(): Promise<{ items: any[] }> {
  const res = await fetch("/api/strategies", { cache: "no-store" });
  if (!res.ok) return { items: [] };
  const data = await res.json();
  const arr = (data as any)?.items ?? (data as any)?.strategies ?? (Array.isArray(data) ? data : []);
  return { items: Array.isArray(arr) ? arr : [] };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Parse planAdherenceJson → % of true ruleCompliance values (0–100). */
function adherencePct(planAdherenceJson: string | null | undefined): number | null {
  if (!planAdherenceJson) return null;
  try {
    const pa = JSON.parse(planAdherenceJson);
    if (pa && typeof pa.adherencePct === 'number') {
      return Math.round(pa.adherencePct);
    }
    if (pa && typeof pa.followedPlan === 'boolean') {
      return pa.followedPlan ? 100 : 0;
    }
    const rc = pa?.ruleCompliance;
    if (!rc || typeof rc !== "object") return null;
    const values = Object.values(rc);
    if (values.length === 0) return null;
    const truthy = values.filter((v) => v === true).length;
    return Math.round((truthy / values.length) * 100);
  } catch {
    return null;
  }
}

type OutcomeKey = "win" | "loss" | "breakeven" | "open";

/** Classify a trade's outcome from P&L + status (Draft/Open/Planned excluded from W/L/BE). */
function classifyOutcome(t: TradeRow): OutcomeKey {
  if (t.isDraft) return "open";
  if (t.status === "open") return "open";
  if (t.status === "planned") return "open";
  if (t.status === "cancelled" || hasUnverifiedEconomics(t)) return "open";
  if (t.netPnlCents > 0) return "win";
  if (t.netPnlCents < 0) return "loss";
  return "breakeven";
}

function outcomeBadgeStyle(outcome: TradeOutcomeSelection | "cancelled"): string {
  switch (outcome) {
    case "win":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30";
    case "loss":
      return "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30";
    case "breakeven":
      return "bg-slate-500/15 text-foreground border border-slate-500/30";
    case "partial":
      return "bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30";
    case "cancelled":
    case "pending":
    default:
      return "bg-muted/60 text-muted-foreground border border-border";
  }
}

/** Map a trade row to UI lifecycle & outcome labels. */
function statusLabel(t: TradeRow): {
  label: string;
  className: string;
  outcomeKey: TradeOutcomeSelection | "cancelled";
  outcomeLabel: string;
  outcomeClassName: string;
} {
  const display = getTradeDisplayLifecycleAndOutcome(t);
  let className = "bg-background text-muted-foreground border border-border";
  if (display.lifecycleKey === "planned") {
    className = "bg-primary/10 text-primary";
  } else if (display.lifecycleKey === "open") {
    className = "bg-warning/15 text-warning";
  } else if (display.lifecycleKey === "partial") {
    className = "bg-amber-500/10 text-amber-600 dark:text-amber-400";
  }
  return {
    label: display.lifecycleLabel,
    className,
    outcomeKey: display.outcomeKey,
    outcomeLabel: display.outcomeLabel,
    outcomeClassName: outcomeBadgeStyle(display.outcomeKey),
  };
}

function setupName(t: TradeRow): string | null {
  return t.strategy?.name ?? null;
}

/* ------------------------------------------------------------------ */
/* Main view                                                           */
/* ------------------------------------------------------------------ */

function getPageNumbers(currentPage: number, totalPages: number): (number | "...")[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  if (currentPage <= 4) {
    return [1, 2, 3, 4, 5, "...", totalPages];
  }
  if (currentPage >= totalPages - 3) {
    return [1, "...", totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, "...", currentPage - 1, currentPage, currentPage + 1, "...", totalPages];
}

export function TradesLogView() {
  const { navigate, params, setParams, selectedAccountId, setSelectedAccountId } = useNav();
  const { user } = useAuth();
  const { timezone: appTimezone } = useAppTimezone();

  const accountFilter = selectedAccountId || params.accountId || "all";
  function setAccountFilter(v: string) {
    setSelectedAccountId(v === "all" ? "" : v);
    setPage(1);
  }

  // Sync navigation params accountId if passed
  useEffect(() => {
    if (params.accountId && params.accountId !== selectedAccountId) {
      setSelectedAccountId(params.accountId);
    }
  }, [params.accountId, selectedAccountId, setSelectedAccountId]);
  const { isFavorite, toggleFavorite, favoriteCount } = useFavorites();
  const isPrivate = usePrivacyStore((s) => s.isPrivate);
  const [selectedObservation, setSelectedObservation] = useState<any | null>(null);
  const [observationModalOpen, setObservationModalOpen] = useState(false);

  const [logPersist, setLogPersist] = usePersistedViewState<{
    entryTab: TradesLogTab;
    setupFilter: string;
    directionFilter: string;
    outcomeFilter: string;
    search: string;
    page: number;
    pageSize: number;
    sortBy: string;
    sortDir: "asc" | "desc";
  }>("tradesLog:state", () => ({
    entryTab: resolveTradesLogTab(params),
    setupFilter: params.strategyId || "all",
    directionFilter: params.direction || "all",
    outcomeFilter: params.outcome || "all",
    search: params.search || params.symbol || "",
    page: params.page ? Math.max(1, Number(params.page) || 1) : 1,
    pageSize: 10,
    sortBy: "entryTime",
    sortDir: "desc",
  }));

  const entryTab = logPersist.entryTab;
  const setupFilter = logPersist.setupFilter;
  const directionFilter = logPersist.directionFilter;
  const outcomeFilter = logPersist.outcomeFilter;
  const search = logPersist.search;
  const page = logPersist.page;
  const pageSize = logPersist.pageSize;
  const sortBy = logPersist.sortBy;
  const sortDir = logPersist.sortDir;

  const setEntryTab = (v: TradesLogTab) => {
    setLogPersist((p) => ({ ...p, entryTab: v, page: 1 }));
    setParams({ tab: v });
  };
  const setSetupFilter = (v: string) => setLogPersist((p) => ({ ...p, setupFilter: v, page: 1 }));
  const setDirectionFilter = (v: string) => setLogPersist((p) => ({ ...p, directionFilter: v, page: 1 }));
  const setOutcomeFilter = (v: string) => setLogPersist((p) => ({ ...p, outcomeFilter: v, page: 1 }));
  const setSearch = (v: string) => setLogPersist((p) => ({ ...p, search: v }));
  const setPage = (v: number | ((prev: number) => number)) =>
    setLogPersist((p) => ({ ...p, page: typeof v === "function" ? v(p.page) : v }));
  const setPageSize = (v: number) => setLogPersist((p) => ({ ...p, pageSize: v, page: 1 }));
  const setSortBy = (v: string) => setLogPersist((p) => ({ ...p, sortBy: v }));
  const setSortDir = (v: "asc" | "desc" | ((prev: "asc" | "desc") => "asc" | "desc")) =>
    setLogPersist((p) => ({ ...p, sortDir: typeof v === "function" ? v(p.sortDir) : v }));

  const [debouncedSearch, setDebouncedSearch] = useState<string>(search);
  const [jumpPageInput, setJumpPageInput] = useState<string>("");
  const [closeTradeId, setCloseTradeId] = useState<string | null>(null);
  const [executeTradeId, setExecuteTradeId] = useState<string | null>(null);
  const [riskCorrectionTrade, setRiskCorrectionTrade] = useState<TradeRow | null>(null);
  const [telegramComposerTradeId, setTelegramComposerTradeId] = useState<string | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState<boolean>(false);

  function toggleSort(col: string) {
    if (sortBy === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(col);
      setSortDir("desc");
    }
    setPage(1);
  }

  // Debounce search input by 300ms without resetting restored page on mount
  const prevSearchRef = useRef<string>(search);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      if (prevSearchRef.current !== search) {
        prevSearchRef.current = search;
        setPage(1);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Sync state if navigation params update
  useEffect(() => {
    if (params.symbol && params.symbol !== search) {
      setSearch(params.symbol);
      setPage(1);
    }
    if (params.search && params.search !== search) {
      setSearch(params.search);
      setPage(1);
    }
    if (params.strategyId && params.strategyId !== setupFilter) {
      setSetupFilter(params.strategyId);
      setPage(1);
    }
    if (params.direction && params.direction !== directionFilter) {
      setDirectionFilter(params.direction);
      setPage(1);
    }
    if (params.outcome && params.outcome !== outcomeFilter) {
      setOutcomeFilter(params.outcome);
      setPage(1);
    }
    if (params.tab === "observations") {
      setEntryTab("observations");
      setPage(1);
    } else if (params.favorites === "1" || params.tab === "favorites") {
      setEntryTab("favorites");
      setPage(1);
    } else if (params.tab === "trades" || params.tab === "all") {
      setEntryTab("trades");
      setPage(1);
    }
  }, [params.symbol, params.search, params.strategyId, params.direction, params.outcome, params.favorites, params.tab]);

  const {
    data: tradesData,
    isLoading: tradesLoading,
    isFetching: tradesFetching,
  } = useQuery({
    queryKey: [
      "trades-log",
      page,
      pageSize,
      debouncedSearch,
      accountFilter,
      setupFilter,
      directionFilter,
      outcomeFilter,
      sortBy,
      sortDir,
    ],
    queryFn: () =>
      fetchTradesList({
        page,
        pageSize,
        search: debouncedSearch,
        accountId: accountFilter,
        setupId: setupFilter,
        direction: directionFilter,
        outcome: outcomeFilter,
        sortBy,
        sortDir,
      }),
    placeholderData: keepPreviousData,
  });

  const { data: noTradesData, isLoading: noTradesLoading } = useQuery({
    queryKey: [
      "no-trades-in-log",
      page,
      pageSize,
      debouncedSearch,
      accountFilter,
      setupFilter,
    ],
    queryFn: async () => {
      const qs = new URLSearchParams({
        page: "1",
        limit: "100",
        sortBy: "date",
        sortDir: "desc",
      });
      if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());
      if (accountFilter !== "all") qs.set("accountId", accountFilter);
      if (setupFilter !== "all") qs.set("strategyId", setupFilter);
      const res = await fetch(`/api/no-trades?${qs.toString()}`);
      if (!res.ok) return { items: [], total: 0 };
      return res.json();
    },
  });

  const { data: accountsData } = useQuery({
    queryKey: ["accounts", user?.id],
    queryFn: fetchAccounts,
    enabled: !!user?.id,
  });

  const { data: strategiesData } = useQuery({
    queryKey: ["strategies"],
    queryFn: fetchStrategies,
  });

  const trades: TradeRow[] = tradesData?.items ?? [];
  const totalTrades: number = tradesData?.total ?? 0;
  const observations: any[] = noTradesData?.items ?? [];
  const totalObservations: number = noTradesData?.total ?? 0;

  type UnifiedEntry =
    | { kind: "trade"; data: TradeRow; id: string; timestamp: number }
    | { kind: "observation"; data: any; id: string; timestamp: number };

  const allEntries: UnifiedEntry[] = useMemo(() => {
    const list: UnifiedEntry[] = [];
    if (entryTab === "trades" || entryTab === "favorites") {
      trades.forEach((t) => {
        if (entryTab === "favorites" && !isFavorite(t.id)) return;
        list.push({
          kind: "trade",
          data: t,
          id: t.id,
          timestamp: new Date(t.entryTime || (t as any).createdAt || 0).getTime(),
        });
      });
    } else if (entryTab === "observations") {
      observations.forEach((o) => {
        list.push({
          kind: "observation",
          data: o,
          id: o.id,
          timestamp: new Date(o.date || o.createdAt || 0).getTime(),
        });
      });
      return list.sort((a, b) => b.timestamp - a.timestamp);
    }
    return list;
  }, [trades, observations, entryTab, isFavorite]);

  const effectiveTotal =
    entryTab === "trades"
      ? totalTrades
      : entryTab === "observations"
        ? totalObservations
        : favoriteCount;

  const totalPages: number = Math.max(1, Math.ceil(effectiveTotal / pageSize));

  // Auto-correct page ONLY once settled data confirms page exceeds total pages
  useEffect(() => {
    if (!tradesLoading && !tradesFetching && tradesData && page > totalPages && totalPages >= 1) {
      setPage(totalPages);
    }
  }, [page, totalPages, tradesLoading, tradesFetching, tradesData]);

  const accounts: { id: string; name: string; broker?: string | null; accountType?: string | null; currency?: string }[] = useMemo(() => {
    if (Array.isArray(accountsData)) return accountsData;
    if (Array.isArray(accountsData?.items)) return accountsData.items;
    if (Array.isArray((accountsData as any)?.accounts)) return (accountsData as any).accounts;
    return [];
  }, [accountsData]);

  const strategies: { id: string; name: string }[] = useMemo(() => {
    if (Array.isArray(strategiesData)) return strategiesData;
    if (Array.isArray(strategiesData?.items)) return strategiesData.items;
    if (Array.isArray((strategiesData as any)?.strategies)) return (strategiesData as any).strategies;
    return [];
  }, [strategiesData]);

  const hasActiveFilters =
    accountFilter !== "all" ||
    setupFilter !== "all" ||
    directionFilter !== "all" ||
    outcomeFilter !== "all" ||
    search !== "";

  function clearFilters() {
    setAccountFilter("all");
    setSetupFilter("all");
    setDirectionFilter("all");
    setOutcomeFilter("all");
    setSearch("");
    setPage(1);
    if (params.propChallengeId || params.propChallengeName || params.propFirm || params.phase || params.accountId) {
      const nextParams = { ...params };
      delete nextParams.accountId;
      delete nextParams.propChallengeId;
      delete nextParams.propChallengeName;
      delete nextParams.propFirm;
      delete nextParams.phase;
      setParams(nextParams);
    }
  }

  function handleApplyPresetFilters(filters: FilterState) {
    if (filters.accountId !== undefined) setAccountFilter(filters.accountId);
    if (filters.setupId !== undefined) {
      setSetupFilter(filters.setupId);
      setPage(1);
    }
    if (filters.direction !== undefined) {
      setDirectionFilter(filters.direction);
      setPage(1);
    }
    if (filters.outcome !== undefined) {
      setOutcomeFilter(filters.outcome);
      setPage(1);
    }
    if (filters.search !== undefined) {
      setSearch(filters.search);
      setPage(1);
    }
  }

  const currentFilterState: FilterState = useMemo(() => ({
    accountId: accountFilter,
    setupId: setupFilter,
    direction: directionFilter,
    outcome: outcomeFilter,
    search,
  }), [accountFilter, setupFilter, directionFilter, outcomeFilter, search]);

  const availableAccountIds = useMemo(() => accounts.map((a) => a.id), [accounts]);
  const availableStrategyIds = useMemo(() => strategies.map((s) => s.id), [strategies]);

  const activeFilters = useMemo(() => {
    const list: { key: string; labelPrefix: string; label: string; onClear: () => void }[] = [];
    if (debouncedSearch) {
      list.push({
        key: "search",
        labelPrefix: "Search: ",
        label: `"${debouncedSearch}"`,
        onClear: () => setSearch(""),
      });
    }
    if (accountFilter !== "all") {
      const acc = accounts.find((a) => a.id === accountFilter);
      const isProp = Boolean(params.propChallengeId || params.propChallengeName || params.propFirm);
      const propLabel = isProp
        ? `${params.propFirm ? `${params.propFirm} — ` : ""}${params.propChallengeName || acc?.name || "Challenge"}${params.phase ? ` (${params.phase})` : ""}`
        : (acc ? acc.name : "Account");

      list.push({
        key: "account",
        labelPrefix: isProp ? "Prop Account: " : "Account: ",
        label: propLabel,
        onClear: () => {
          setAccountFilter("all");
          if (isProp) {
            const nextParams = { ...params };
            delete nextParams.accountId;
            delete nextParams.propChallengeId;
            delete nextParams.propChallengeName;
            delete nextParams.propFirm;
            delete nextParams.phase;
            setParams(nextParams);
          }
        },
      });
    }
    if (setupFilter !== "all") {
      const st = strategies.find((s) => s.id === setupFilter);
      list.push({
        key: "setup",
        labelPrefix: "Setup: ",
        label: st ? st.name : "Setup",
        onClear: () => {
          setSetupFilter("all");
          setPage(1);
        },
      });
    }
    if (directionFilter !== "all") {
      list.push({
        key: "direction",
        labelPrefix: "Direction: ",
        label: directionFilter.toUpperCase(),
        onClear: () => {
          setDirectionFilter("all");
          setPage(1);
        },
      });
    }
    if (outcomeFilter !== "all") {
      list.push({
        key: "outcome",
        labelPrefix: "Outcome: ",
        label: outcomeFilter.charAt(0).toUpperCase() + outcomeFilter.slice(1),
        onClear: () => {
          setOutcomeFilter("all");
          setPage(1);
        },
      });
    }
    return list;
  }, [debouncedSearch, accountFilter, setupFilter, directionFilter, outcomeFilter, accounts, strategies, params]);

  const activeFilterCount = activeFilters.length;

  const startTradeIndex = effectiveTotal === 0 ? 0 : (page - 1) * pageSize + 1;
  const endTradeIndex = Math.min(page * pageSize, effectiveTotal);

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-7xl w-full min-w-0 overflow-x-hidden">
      {/* Heading */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
        <h1 className="text-2xl font-bold text-foreground">Trades Log</h1>
        <div className="hidden sm:flex sm:ml-auto items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className="bg-primary text-primary-foreground font-semibold shadow-xs gap-1.5 cursor-pointer">
                <Plus className="h-4 w-4" />
                <span>New Entry</span>
                <ChevronDown className="h-3.5 w-3.5 opacity-80" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56 p-1.5 bg-card border-border shadow-lg">
              <DropdownMenuItem
                onClick={() => navigate("tradeNew")}
                className="cursor-pointer py-2"
              >
                <div className="h-7 w-7 rounded-md bg-primary/10 text-primary flex items-center justify-center mr-2.5 shrink-0">
                  <Plus className="h-4 w-4" />
                </div>
                <div className="flex items-center justify-between flex-1">
                  <span className="font-semibold text-xs">Log Executed Trade</span>
                  <kbd className="text-[10px] font-mono px-1 rounded bg-muted text-muted-foreground">N</kbd>
                </div>
              </DropdownMenuItem>

              <DropdownMenuItem
                onClick={() => useNav.getState().setNoTradeFormOpen(true)}
                className="cursor-pointer py-2"
              >
                <div className="h-7 w-7 rounded-md bg-amber-500/10 text-amber-500 flex items-center justify-center mr-2.5 shrink-0">
                  <EyeOff className="h-4 w-4" />
                </div>
                <div className="flex items-center justify-between flex-1">
                  <span className="font-semibold text-xs">Log No-Trade Observation</span>
                  <kbd className="text-[10px] font-mono px-1 rounded bg-muted text-muted-foreground">O</kbd>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Segment Tabs: Executed Trades (default), Observations, Favorites */}
      <div className="flex items-center gap-1.5 sm:gap-2 border-b border-border pb-2 overflow-x-auto no-scrollbar w-full min-w-0">
        <button
          type="button"
          onClick={() => {
            setEntryTab("trades");
            setPage(1);
          }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors shrink-0",
            entryTab === "trades"
              ? "bg-primary text-primary-foreground font-semibold shadow-xs"
              : "text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
        >
          <BookOpen className="h-3.5 w-3.5" />
          <span>Executed Trades</span>
          <span className="text-[10px] font-mono opacity-80">
            ({tradesLoading ? "—" : totalTrades})
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setEntryTab("observations");
            setPage(1);
          }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors shrink-0",
            entryTab === "observations"
              ? "bg-amber-500 text-white font-semibold shadow-xs"
              : "text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
        >
          <EyeOff className="h-3.5 w-3.5 text-amber-500" />
          <span>Observations</span>
          <span
            className={cn(
              "text-[10px] font-mono px-1.5 py-0.2 rounded-full",
              entryTab === "observations" ? "bg-white/20 text-white font-bold" : "bg-amber-500/15 text-amber-600 dark:text-amber-400 font-bold"
            )}
          >
            {noTradesLoading ? "—" : totalObservations}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setEntryTab("favorites");
            setPage(1);
          }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors shrink-0",
            entryTab === "favorites"
              ? "bg-amber-500 text-white font-semibold shadow-xs"
              : "text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
        >
          <Star className={cn("h-3.5 w-3.5", entryTab === "favorites" ? "fill-white text-white" : "text-amber-500 fill-amber-500/20")} />
          <span>Favorites</span>
          <span
            className={cn(
              "text-[10px] font-mono px-1.5 py-0.2 rounded-full",
              entryTab === "favorites" ? "bg-white/20 text-white font-bold" : "bg-amber-500/15 text-amber-600 dark:text-amber-400 font-bold"
            )}
          >
            {favoriteCount}
          </span>
        </button>
      </div>

      {/* Filter bar */}
      <div className="bg-card rounded-xl border border-border shadow-sm p-3 md:p-4 space-y-3 min-w-0 w-full">
        {/* Mobile Filter UI */}
        <div className="md:hidden space-y-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/70 z-10" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search symbol, notes, strategy..."
                className="h-9 w-full min-w-0 pl-9 pr-10 border-input rounded-lg bg-card text-xs sm:text-sm"
              />
              <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                {tradesFetching && (
                  <Loader2 className="h-3.5 w-3.5 text-primary animate-spin" />
                )}
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label="Clear search"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>

            <Sheet open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
              <SheetTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className={cn(
                    "h-9 px-3 gap-1.5 shrink-0 border-input",
                    activeFilterCount > 0 && "border-primary/60 bg-primary/10 text-primary font-medium"
                  )}
                >
                  <SlidersHorizontal className="h-4 w-4" />
                  <span className="text-xs">Filters</span>
                  {activeFilterCount > 0 && (
                    <Badge variant="default" className="h-4 px-1 text-[10px] min-w-[16px] flex items-center justify-center font-mono">
                      {activeFilterCount}
                    </Badge>
                  )}
                </Button>
              </SheetTrigger>
              <SheetContent side="bottom" className="max-h-[85vh] rounded-t-2xl p-4 overflow-y-auto">
                <SheetHeader className="pb-3 border-b border-border">
                  <div className="flex items-center justify-between">
                    <SheetTitle className="text-base font-semibold">Filter Trades &amp; Observations</SheetTitle>
                    {hasActiveFilters && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={clearFilters}
                        className="text-xs text-muted-foreground hover:text-foreground h-7 px-2"
                      >
                        Reset All
                      </Button>
                    )}
                  </div>
                </SheetHeader>
                <div className="py-4 space-y-4">
                  <SavedFilterPresets
                    targetView="tradesLog"
                    currentFilters={currentFilterState}
                    onApplyFilters={handleApplyPresetFilters}
                    availableAccountIds={availableAccountIds}
                    availableStrategyIds={availableStrategyIds}
                  />

                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">Account</label>
                      <Select value={accountFilter} onValueChange={setAccountFilter}>
                        <SelectTrigger className="h-9 w-full border-input rounded-lg">
                          <SelectValue placeholder="All Accounts" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Accounts ({accounts.length})</SelectItem>
                          {accounts.map((a) => {
                            const isDuplicateName = accounts.filter((other) => other.name === a.name).length > 1;
                            const secondary = isDuplicateName
                              ? ` (${a.broker || a.accountType || a.currency || a.id.slice(-4)})`
                              : "";
                            return (
                              <SelectItem key={a.id} value={a.id}>
                                {a.name}{secondary}
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">Setup / Strategy</label>
                      <Select
                        value={setupFilter}
                        onValueChange={(v) => {
                          setSetupFilter(v);
                          setPage(1);
                        }}
                      >
                        <SelectTrigger className="h-9 w-full border-input rounded-lg">
                          <SelectValue placeholder="All Setups" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Setups ({strategies.length})</SelectItem>
                          {strategies.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-muted-foreground">Direction</label>
                        <Select
                          value={directionFilter}
                          onValueChange={(v) => {
                            setDirectionFilter(v);
                            setPage(1);
                          }}
                        >
                          <SelectTrigger className="h-9 w-full border-input rounded-lg">
                            <SelectValue placeholder="All Directions" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All Directions</SelectItem>
                            <SelectItem value="long">Long</SelectItem>
                            <SelectItem value="short">Short</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-muted-foreground">Outcome</label>
                        <Select
                          value={outcomeFilter}
                          onValueChange={(v) => {
                            setOutcomeFilter(v);
                            setPage(1);
                          }}
                        >
                          <SelectTrigger className="h-9 w-full border-input rounded-lg">
                            <SelectValue placeholder="All Outcomes" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All Outcomes</SelectItem>
                            <SelectItem value="win">Win</SelectItem>
                            <SelectItem value="loss">Loss</SelectItem>
                            <SelectItem value="breakeven">Breakeven</SelectItem>
                            <SelectItem value="partial">Partially Closed</SelectItem>
                            <SelectItem value="pending">Pending</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="pt-3 border-t border-border">
                  <Button className="w-full" onClick={() => setMobileFiltersOpen(false)}>
                    Show Results ({effectiveTotal})
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
          </div>

          {/* Active Filter Chips */}
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {activeFilters.map((f) => (
                <Badge
                  key={f.key}
                  variant="secondary"
                  className="text-[11px] font-normal pl-2 pr-1 py-0.5 flex items-center gap-1 bg-muted/80 text-foreground border border-border"
                >
                  <span className="text-muted-foreground">{f.labelPrefix}</span>
                  <span className="font-medium">{f.label}</span>
                  <button
                    type="button"
                    onClick={f.onClear}
                    className="hover:text-foreground text-muted-foreground p-0.5 rounded-full"
                    aria-label={`Remove filter ${f.label}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
              <button
                type="button"
                onClick={clearFilters}
                className="text-[11px] text-muted-foreground hover:text-foreground underline ml-1"
              >
                Clear all
              </button>
            </div>
          )}
        </div>

        {/* Desktop Filter UI */}
        <div className="hidden md:block space-y-3">
          <SavedFilterPresets
            targetView="tradesLog"
            currentFilters={currentFilterState}
            onApplyFilters={handleApplyPresetFilters}
            availableAccountIds={availableAccountIds}
            availableStrategyIds={availableStrategyIds}
          />

          <div className="flex flex-col gap-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/70 z-10" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search symbol, notes, strategy, tags, account, direction, outcome..."
                className="h-9 pl-9 pr-14 border-input rounded-lg bg-card text-sm"
              />
              <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                {tradesFetching && (
                  <Loader2 className="h-3.5 w-3.5 text-primary animate-spin" />
                )}
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label="Clear search"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              <Select value={accountFilter} onValueChange={setAccountFilter}>
                <SelectTrigger className="h-9 w-full border-input rounded-lg">
                  <SelectValue placeholder="All Accounts" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Accounts ({accounts.length})</SelectItem>
                  {accounts.map((a) => {
                    const isDuplicateName = accounts.filter((other) => other.name === a.name).length > 1;
                    const secondary = isDuplicateName
                      ? ` (${a.broker || a.accountType || a.currency || a.id.slice(-4)})`
                      : "";
                    return (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}{secondary}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>

              <Select
                value={setupFilter}
                onValueChange={(v) => {
                  setSetupFilter(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-9 w-full border-input rounded-lg">
                  <SelectValue placeholder="All Setups" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Setups ({strategies.length})</SelectItem>
                  {strategies.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={directionFilter}
                onValueChange={(v) => {
                  setDirectionFilter(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-9 w-full border-input rounded-lg">
                  <SelectValue placeholder="All Directions" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Directions</SelectItem>
                  <SelectItem value="long">Long</SelectItem>
                  <SelectItem value="short">Short</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={outcomeFilter}
                onValueChange={(v) => {
                  setOutcomeFilter(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-9 w-full border-input rounded-lg">
                  <SelectValue placeholder="All Outcomes" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Outcomes</SelectItem>
                  <SelectItem value="win">Win</SelectItem>
                  <SelectItem value="loss">Loss</SelectItem>
                  <SelectItem value="breakeven">Breakeven</SelectItem>
                  <SelectItem value="partial">Partially Closed</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {/* Count + clear */}
        <div className="flex items-center justify-between mt-3 pt-3 border-t border-border">
          <div className="text-sm text-muted-foreground">
            {(entryTab === "observations" ? noTradesLoading : tradesLoading) ? (
              <span className="flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                <span>Loading entries...</span>
              </span>
            ) : (
              <p>
                Showing{" "}
                <span className="font-semibold text-foreground tabular-nums">{startTradeIndex}–{endTradeIndex}</span>{" "}
                of{" "}
                <span className="font-semibold text-foreground tabular-nums">{effectiveTotal}</span>{" "}
                {entryTab === "observations" ? "observations" : entryTab === "favorites" ? "favorites" : "executed trades"}
              </p>
            )}
          </div>
          {hasActiveFilters && (
            <button
              onClick={clearFilters}
              className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
            >
              <X className="h-3 w-3" /> Clear filters
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      {(entryTab === "observations" ? noTradesLoading : tradesLoading) ? (
        <Skeleton className="h-96 w-full rounded-xl" />
      ) : allEntries.length === 0 ? (
        entryTab === "favorites" ? (
          <div className="bg-card rounded-xl border border-border p-12 text-center space-y-3 shadow-xs">
            <div className="h-12 w-12 rounded-full bg-amber-500/10 text-amber-500 flex items-center justify-center mx-auto border border-amber-500/20">
              <Star className="h-6 w-6 fill-amber-500/30 text-amber-500" />
            </div>
            <h3 className="text-base font-semibold text-foreground">No Favorite Trades Bookmarked</h3>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              Click the star icon on any trade in the log to pin it here.
            </p>
            <Button variant="outline" size="sm" onClick={() => setEntryTab("trades")} className="mt-2">
              Browse Executed Trades
            </Button>
          </div>
        ) : entryTab === "observations" ? (
          <div className="bg-card rounded-xl border border-border p-12 text-center space-y-3 shadow-xs">
            <div className="h-12 w-12 rounded-full bg-amber-500/10 text-amber-500 flex items-center justify-center mx-auto border border-amber-500/20">
              <EyeOff className="h-6 w-6 text-amber-500" />
            </div>
            <h3 className="text-base font-semibold text-foreground">No Market Observations Recorded</h3>
            <Button variant="outline" size="sm" onClick={() => useNav.getState().setNoTradeFormOpen(true)} className="mt-2">
              <EyeOff className="h-3.5 w-3.5 mr-1.5" />
              Log First Observation
            </Button>
          </div>
        ) : (
          <EmptyTradesState
            hasAny={effectiveTotal > 0}
            onLogTrade={() => navigate("tradeNew")}
          />
        )
      ) : (
        <div className="space-y-4">
          <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden min-w-0 w-full max-w-full">
            {/* Mobile Card List */}
            <div className="sm:hidden divide-y divide-border min-w-0 w-full">
              {allEntries.map((entry) => {
                if (entry.kind === "observation") {
                  const o = entry.data;
                  const dateStr = o.date
                    ? new Date(o.date).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                      })
                    : "—";

                  return (
                    <div
                      key={entry.id}
                      onClick={() => {
                        setSelectedObservation(o);
                        setObservationModalOpen(true);
                      }}
                      className="p-3.5 hover:bg-muted/50 active:bg-muted/70 cursor-pointer transition-colors space-y-2 bg-amber-500/[0.02]"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <EyeOff className="h-4 w-4 text-amber-500 shrink-0" />
                          <span className="font-semibold text-base text-foreground">
                            {o.instrumentSymbol}
                          </span>
                          <Badge variant="outline" className="text-[9px] bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 font-mono">
                            OBSERVATION
                          </Badge>
                          {o.bias && (
                            <Badge
                              variant="outline"
                              className={cn(
                                "text-[9px] uppercase font-bold",
                                o.bias === "bullish" ? "text-profit" : o.bias === "bearish" ? "text-loss" : "text-muted-foreground"
                              )}
                            >
                              {o.bias}
                            </Badge>
                          )}
                        </div>
                        <div className="text-sm font-mono text-muted-foreground/50">
                          —
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <div className="flex items-center gap-1.5 truncate max-w-[210px]">
                          <span>{dateStr}</span>
                          <span>•</span>
                          <span className="truncate">{o.reasonCategory || "Observed"}</span>
                        </div>
                        <span className="text-[10px] text-primary font-medium">Details →</span>
                      </div>
                    </div>
                  );
                }

                const t = entry.data;
                const finDisplay = getTradeFinancialDisplay(t);
                const pnl = !finDisplay.pnlAvailable
                  ? {
                      text: finDisplay.isQualitativeOnly
                        ? "Unavailable"
                        : finDisplay.isUnverified
                          ? "Unverified"
                          : finDisplay.provenanceLevel === "pending"
                            ? "—"
                            : "Unavailable",
                      sign: 0 as const,
                      className: finDisplay.isUnverified || finDisplay.isQualitativeOnly
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-muted-foreground",
                    }
                  : maskSignedCents(formatSignedCents(t.netPnlCents), isPrivate);
                const st = statusLabel(t);
                const setup = setupName(t);
                const rNum = finDisplay.actualRAvailable && t.actualR ? dToNumber(t.actualR) : null;
                const isFav = isFavorite(t.id);
                const dateStr = t.entryTime
                  ? formatInstantInTimezone(t.entryTime, appTimezone, {
                      includeDate: true,
                      includeTime: false,
                      includeTz: false,
                    })
                  : "—";

                return (
                  <div
                    key={t.id}
                    onClick={() => {
                      useWorkspaceStore.getState().setLinkedTrade(t.id);
                      navigate("tradeDetail", { id: t.id });
                    }}
                    className="p-3.5 hover:bg-muted/50 active:bg-muted/70 cursor-pointer transition-colors space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavorite(t.id, t.instrumentSymbol);
                          }}
                          className="p-1 rounded-md text-muted-foreground hover:text-amber-400 transition-colors shrink-0"
                          title={isFav ? "Remove from Favorites" : "Add to Favorites"}
                        >
                          <Star className={cn("h-4 w-4", isFav ? "text-amber-400 fill-amber-400" : "text-muted-foreground/40")} />
                        </button>
                        <span className="font-semibold text-base text-foreground">
                          {t.instrumentSymbol}
                        </span>
                        <DirectionBadge direction={t.direction} />
                        <span
                          className={cn(
                            "inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium",
                            st.className,
                          )}
                        >
                          {st.label}
                        </span>
                        <span
                          className={cn(
                            "inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium",
                            st.outcomeClassName,
                          )}
                        >
                          {st.outcomeLabel}
                        </span>
                        {isSyntheticSampleTrade(t) && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/10 text-amber-500 border border-amber-500/30">
                            DEMO RECORD
                          </span>
                        )}
                        {(t.sourceType === "mt5" || t.sourceType === "mt5_sync") && (
                          <span
                            className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                            title={t.externalPositionId ? `MT5 Pos #${t.externalPositionId}` : "Synced from MetaTrader 5"}
                          >
                            MT5
                          </span>
                        )}
                        {(t.executions?.length ?? 0) > 2 && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-muted text-muted-foreground border border-border">
                            {t.executions!.length} fills
                          </span>
                        )}
                      </div>
                      <div
                        className={cn(
                          "text-base font-semibold tabular-nums text-right shrink-0 whitespace-nowrap",
                          pnl.sign < 0 ? "text-loss" : pnl.sign > 0 ? "text-profit" : "text-muted-foreground",
                        )}
                      >
                        {pnl.text}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <div className="flex items-center gap-1.5 truncate min-w-0">
                        <span>{dateStr}</span>
                        {t.session && (
                          <>
                            <span>•</span>
                            <span className="truncate">{getSessionLabel(t.session, true)}</span>
                          </>
                        )}
                        {setup && (
                          <>
                            <span>•</span>
                            <span className="truncate">{setup}</span>
                          </>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        {finDisplay.actualRAvailable ? (
                          <span
                            className={cn(
                              "tabular-nums font-semibold",
                              rNum != null && rNum > 0
                                ? "text-profit"
                                : rNum != null && rNum < 0
                                  ? "text-loss"
                                  : "text-muted-foreground",
                            )}
                            title="Actual R (Realized Net P&L ÷ Actual Initial Risk)"
                          >
                            {isPrivate ? "••••••" : formatR(t.actualR)}
                          </span>
                        ) : st.label === "Planned" && t.plannedRR ? (
                          <span
                            className="tabular-nums text-[11px] text-muted-foreground"
                            title="Planned R:R (not executed yet)"
                          >
                            Plan {formatR(t.plannedRR)}
                          </span>
                        ) : finDisplay.pnlAvailable && st.label === "Closed" && !finDisplay.isPartialRealized ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRiskCorrectionTrade(t);
                            }}
                            className="text-[11px] text-amber-600 dark:text-amber-400 hover:underline underline-offset-2 font-medium cursor-pointer"
                            title={
                              (finDisplay.actualRUnavailableReason ?? "Actual initial risk snapshot missing.") +
                              " Click to confirm stop or set historical initial risk."
                            }
                          >
                            R Unavailable · Set Risk
                          </button>
                        ) : (
                          <span
                            className="text-[11px] text-muted-foreground/80"
                            title={finDisplay.actualRUnavailableReason ?? "Actual R unavailable"}
                          >
                            R Unavailable
                          </span>
                        )}
                        {!t.isDraft && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate("tradeNew", { id: t.id });
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-background hover:bg-muted text-[10px] font-medium text-foreground"
                            title="Edit trade details & journal"
                          >
                            Edit
                          </button>
                        )}
                        {!t.isDraft && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setTelegramComposerTradeId(t.id);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-background hover:bg-muted text-[10px] font-medium text-primary"
                            title="Compose custom Telegram post"
                          >
                            <Send className="h-3 w-3" /> Telegram
                          </button>
                        )}
                        <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table View */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border">
                  <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="w-8 px-3 py-3 text-center"></th>
                    <th className="px-4 py-3 cursor-pointer select-none hover:text-foreground" onClick={() => toggleSort("entryTime")}>
                      <div className="inline-flex items-center gap-1">
                        Date
                        {sortBy === "entryTime" ? (
                          sortDir === "asc" ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                        ) : (
                          <ArrowUpDown className="h-2.5 w-2.5 opacity-40" />
                        )}
                      </div>
                    </th>
                    <th className="px-4 py-3 cursor-pointer select-none hover:text-foreground" onClick={() => toggleSort("instrumentSymbol")}>
                      <div className="inline-flex items-center gap-1">
                        Symbol
                        {sortBy === "instrumentSymbol" ? (
                          sortDir === "asc" ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                        ) : (
                          <ArrowUpDown className="h-2.5 w-2.5 opacity-40" />
                        )}
                      </div>
                    </th>
                    <th className="px-4 py-3">Type / Direction</th>
                    <th className="px-4 py-3 hidden md:table-cell">Setup</th>
                    <th className="px-4 py-3">Status / Reason</th>
                    <th className="px-4 py-3 text-right cursor-pointer select-none hover:text-foreground" onClick={() => toggleSort("netPnlCents")}>
                      <div className="inline-flex items-center justify-end gap-1 w-full">
                        P&amp;L
                        {sortBy === "netPnlCents" ? (
                          sortDir === "asc" ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                        ) : (
                          <ArrowUpDown className="h-2.5 w-2.5 opacity-40" />
                        )}
                      </div>
                    </th>
                    <th className="px-4 py-3 text-right hidden sm:table-cell">Actual R</th>
                    <th className="px-4 py-3 text-right hidden lg:table-cell">Adherence / Notes</th>
                    <th className="px-4 py-3 text-right"></th>
                  </tr>
                </thead>
                <tbody>
                  {allEntries.map((entry) => {
                    if (entry.kind === "observation") {
                      const o = entry.data;
                      return (
                        <tr
                          key={entry.id}
                          onClick={() => {
                            setSelectedObservation(o);
                            setObservationModalOpen(true);
                          }}
                          className="border-b border-border last:border-b-0 hover:bg-muted/50 cursor-pointer transition-colors bg-amber-500/[0.02]"
                        >
                          <td className="w-8 px-3 py-3 text-center">
                            <EyeOff className="h-4 w-4 text-amber-500/70 mx-auto" />
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap tabular-nums text-muted-foreground">
                            {o.date
                              ? new Date(o.date).toLocaleDateString("en-US", {
                                  month: "short",
                                  day: "numeric",
                                  year: "numeric",
                                })
                              : "—"}
                          </td>
                          <td className="px-4 py-3 font-semibold text-foreground whitespace-nowrap">
                            {o.instrumentSymbol}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="outline" className="text-[9px] bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 font-mono">
                                OBSERVATION
                              </Badge>
                              {o.bias && (
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    "text-[9px] uppercase font-bold",
                                    o.bias === "bullish" ? "text-profit border-profit/30" : o.bias === "bearish" ? "text-loss border-loss/30" : "text-muted-foreground"
                                  )}
                                >
                                  {o.bias}
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 hidden md:table-cell text-muted-foreground">
                            {o.strategy?.name ?? <span className="text-muted-foreground/70">—</span>}
                          </td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 truncate max-w-[130px]">
                              {o.reasonCategory || "Observed"}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-muted-foreground/40 font-mono">
                            —
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-muted-foreground/40 font-mono hidden sm:table-cell">
                            —
                          </td>
                          <td className="px-4 py-3 text-right text-muted-foreground truncate max-w-[160px] hidden lg:table-cell" title={o.conditionMissing || o.observation}>
                            {o.conditionMissing || o.observation || "—"}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground">
                              Details
                            </Button>
                          </td>
                        </tr>
                      );
                    }

                    const t = entry.data;
                    const finDisplay = getTradeFinancialDisplay(t);
                    const pnl = !finDisplay.pnlAvailable
                      ? {
                          text: finDisplay.isQualitativeOnly
                            ? "Unavailable"
                            : finDisplay.isUnverified
                              ? "Unverified"
                              : finDisplay.provenanceLevel === "pending"
                                ? "—"
                                : "Unavailable",
                          sign: 0 as const,
                          className: finDisplay.isUnverified || finDisplay.isQualitativeOnly
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-muted-foreground",
                        }
                      : maskSignedCents(formatSignedCents(t.netPnlCents), isPrivate);
                    const st = statusLabel(t);
                    const setup = setupName(t);
                    const adherence = adherencePct(t.planAdherenceJson);
                    const rNum = finDisplay.actualRAvailable && t.actualR ? dToNumber(t.actualR) : null;
                    const isFav = isFavorite(t.id);
                    return (
                      <tr
                        key={t.id}
                        data-trade-id={t.id}
                        onClick={() => {
                          useWorkspaceStore.getState().setLinkedTrade(t.id);
                          navigate("tradeDetail", { id: t.id });
                        }}
                        className="border-b border-border last:border-b-0 hover:bg-muted/50 cursor-pointer transition-colors"
                      >
                        <td className="w-8 px-3 py-3 text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFavorite(t.id, t.instrumentSymbol);
                            }}
                            className="p-1 rounded-md text-muted-foreground hover:text-amber-400 transition-colors"
                            title={isFav ? "Remove from Favorites" : "Add to Favorites"}
                          >
                            <Star className={cn("h-4 w-4", isFav ? "text-amber-400 fill-amber-400" : "text-muted-foreground/30 hover:text-muted-foreground")} />
                          </button>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap tabular-nums text-muted-foreground">
                          {t.entryTime
                            ? formatInstantInTimezone(t.entryTime, appTimezone, {
                                includeDate: true,
                                includeTime: false,
                                includeTz: false,
                              })
                            : "—"}
                        </td>
                        <td className="px-4 py-3 font-semibold text-foreground whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span>{t.instrumentSymbol}</span>
                            {isSyntheticSampleTrade(t) && (
                              <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-semibold bg-amber-500/10 text-amber-500 border border-amber-500/30">
                                DEMO
                              </span>
                            )}
                            {(t.sourceType === "mt5" || t.sourceType === "mt5_sync") && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                                title={t.externalPositionId ? `MT5 Pos #${t.externalPositionId}` : "Synced from MetaTrader 5"}
                              >
                                MT5
                              </span>
                            )}
                            {(t.executions?.length ?? 0) > 2 && (
                              <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-medium bg-muted text-muted-foreground border border-border">
                                {t.executions!.length} fills
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <DirectionBadge direction={t.direction} />
                        </td>
                        <td className="px-4 py-3 hidden md:table-cell text-muted-foreground">
                          {setup ?? <span className="text-muted-foreground/70">—</span>}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={cn(
                                "inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium",
                                st.className,
                              )}
                            >
                              {st.label}
                            </span>
                            <span
                              className={cn(
                                "inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium",
                                st.outcomeClassName,
                              )}
                            >
                              {st.outcomeLabel}
                            </span>
                          </div>
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3 text-right tabular-nums font-semibold whitespace-nowrap",
                            pnl.sign < 0 ? "text-loss" : pnl.sign > 0 ? "text-profit" : "text-muted-foreground",
                          )}
                        >
                          {pnl.text}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3 text-right tabular-nums whitespace-nowrap hidden sm:table-cell",
                            rNum == null
                              ? "text-muted-foreground/80"
                              : rNum > 0
                                ? "text-profit font-semibold"
                                : rNum < 0
                                  ? "text-loss font-semibold"
                                  : "text-muted-foreground font-medium",
                          )}
                          title={
                            finDisplay.actualRAvailable
                              ? "Actual R (Realized Net P&L ÷ Actual Initial Risk)"
                              : st.label === "Planned" && t.plannedRR
                                ? "Planned R:R (not executed yet)"
                                : finDisplay.actualRUnavailableReason ?? "Actual R unavailable"
                          }
                        >
                          {finDisplay.actualRAvailable ? (
                            isPrivate ? "••••••" : formatR(t.actualR)
                          ) : st.label === "Planned" && t.plannedRR ? (
                            <span className="text-[11px] text-muted-foreground">
                              Plan {formatR(t.plannedRR)}
                            </span>
                          ) : finDisplay.pnlAvailable && st.label === "Closed" && !finDisplay.isPartialRealized ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRiskCorrectionTrade(t);
                              }}
                              className="text-[11px] text-amber-600 dark:text-amber-400 hover:underline underline-offset-2 font-medium cursor-pointer"
                              title={
                                (finDisplay.actualRUnavailableReason ?? "Actual initial risk snapshot missing.") +
                                " Click to confirm stop or set historical initial risk."
                              }
                            >
                              R Unavailable · Set Risk
                            </button>
                          ) : (
                            <span className="text-[11px] text-muted-foreground/80">
                              R Unavailable
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-muted-foreground hidden lg:table-cell">
                          {adherence == null ? (
                            <span className="text-muted-foreground/70">—</span>
                          ) : (
                            <span
                              className={cn(
                                "font-medium",
                                adherence >= 80
                                  ? "text-profit"
                                  : adherence >= 50
                                    ? "text-warning"
                                    : "text-loss",
                              )}
                            >
                              {adherence}%
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {t.status === "planned" && !t.isDraft && (
                              <>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7 px-2 text-[11px] font-medium"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigate("tradeNew", { id: t.id });
                                  }}
                                >
                                  Edit Plan
                                </Button>
                                <Button
                                  variant="default"
                                  size="sm"
                                  className="h-7 px-2 text-[11px] font-medium"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExecuteTradeId(t.id);
                                  }}
                                >
                                  Start
                                </Button>
                              </>
                            )}
                            {(st.label === "Open" || st.label === "Partially Closed") && !t.isDraft && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-[11px] font-medium"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCloseTradeId(t.id);
                                }}
                              >
                                <Lock className="h-3 w-3" />
                                {st.label === "Partially Closed" ? "Close Rem." : "Close"}
                              </Button>
                            )}
                            {!t.isDraft && t.status !== "planned" && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-[11px] font-medium"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate("tradeNew", { id: t.id });
                                }}
                              >
                                Edit
                              </Button>
                            )}
                            {!t.isDraft && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-[11px] font-medium text-primary hover:bg-primary/10"
                                title="Publish to Telegram"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTelegramComposerTradeId(t.id);
                                }}
                              >
                                <Send className="h-3 w-3 mr-1" />
                                Telegram
                              </Button>
                            )}
                            <span className="inline-flex items-center text-muted-foreground/70">
                              <ChevronRight className="h-4 w-4" />
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Pagination & Range Footer */}
          <div className="bg-card rounded-xl border border-border p-3 md:p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-3 text-xs sm:text-sm text-muted-foreground w-full sm:w-auto justify-between sm:justify-start">
              <span>
                Showing{" "}
                <span className="font-semibold text-foreground tabular-nums">
                  {startTradeIndex}–{endTradeIndex}
                </span>{" "}
                of{" "}
                <span className="font-semibold text-foreground tabular-nums">{effectiveTotal}</span>{" "}
                {entryTab === "observations" ? "observations" : entryTab === "favorites" ? "favorites" : "trades"}
              </span>

              {/* Page size selector */}
              <div className="flex items-center gap-1.5 ml-2">
                <span className="hidden sm:inline text-xs">Per page:</span>
                <Select
                  value={String(pageSize)}
                  onValueChange={(v) => {
                    setPageSize(Number(v) || 25);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-8 w-[72px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="25">25</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                    <SelectItem value="100">100</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Page controls */}
            {totalPages > 1 && (
              <div className="flex items-center gap-1 flex-wrap justify-center">
                {/* First button */}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  onClick={() => setPage(1)}
                  disabled={page <= 1 || tradesFetching}
                  title="First page"
                >
                  <ChevronsLeft className="h-3.5 w-3.5 mr-1" />
                  First
                </Button>

                {/* Previous button */}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1 || tradesFetching}
                  title="Previous page"
                >
                  <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                  Prev
                </Button>

                {getPageNumbers(page, totalPages).map((pNum, idx) => {
                  if (pNum === "...") {
                    return (
                      <span key={`ellipsis-${idx}`} className="px-1 text-xs text-muted-foreground">
                        …
                      </span>
                    );
                  }
                  const isCurrent = pNum === page;
                  return (
                    <Button
                      key={pNum}
                      variant={isCurrent ? "default" : "outline"}
                      size="sm"
                      className={cn(
                        "h-8 min-w-[32px] px-2 text-xs tabular-nums",
                        isCurrent && "font-semibold shadow-xs",
                      )}
                      onClick={() => setPage(pNum as number)}
                      disabled={tradesFetching}
                    >
                      {pNum}
                    </Button>
                  );
                })}

                {/* Next button */}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages || tradesFetching}
                  title="Next page"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5 ml-1" />
                </Button>

                {/* Last button */}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  onClick={() => setPage(totalPages)}
                  disabled={page >= totalPages || tradesFetching}
                  title="Last page"
                >
                  Last
                  <ChevronsRight className="h-3.5 w-3.5 ml-1" />
                </Button>

                {/* Page X of Y badge */}
                <span className="text-xs text-muted-foreground font-mono px-1">
                  Page {page} of {totalPages}
                </span>

                {/* Jump to page */}
                <div className="flex items-center gap-1 ml-1 sm:ml-2">
                  <Input
                    type="number"
                    min={1}
                    max={totalPages}
                    placeholder="#"
                    value={jumpPageInput}
                    onChange={(e) => setJumpPageInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        const target = Number(jumpPageInput);
                        if (target >= 1 && target <= totalPages) {
                          setPage(target);
                          setJumpPageInput("");
                        }
                      }
                    }}
                    className="h-8 w-14 text-xs tabular-nums text-center px-1"
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-xs"
                    onClick={() => {
                      const target = Number(jumpPageInput);
                      if (target >= 1 && target <= totalPages) {
                        setPage(target);
                        setJumpPageInput("");
                      }
                    }}
                    disabled={!jumpPageInput || Number(jumpPageInput) < 1 || Number(jumpPageInput) > totalPages}
                  >
                    Go
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Observation Detail Modal */}
      <ObservationDetailDialog
        observation={selectedObservation}
        open={observationModalOpen}
        onOpenChange={setObservationModalOpen}
      />

      {/* Close Trade Modal */}
      <CloseTradeModal
        tradeId={closeTradeId}
        onClose={() => setCloseTradeId(null)}
      />

      {/* Execute Trade Modal */}
      <ExecuteTradeModal
        tradeId={executeTradeId}
        onClose={() => setExecuteTradeId(null)}
      />

      {/* Historical Initial Risk & Actual R Correction Modal */}
      {riskCorrectionTrade && (
        <HistoricalRiskModal
          open={Boolean(riskCorrectionTrade)}
          onOpenChange={(open) => {
            if (!open) setRiskCorrectionTrade(null);
          }}
          trade={riskCorrectionTrade}
        />
      )}

      {/* Custom Per-Trade Telegram Post Composer */}
      <TradeTelegramComposerDialog
        tradeId={telegramComposerTradeId}
        onClose={() => setTelegramComposerTradeId(null)}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Direction badge                                                     */
/* ------------------------------------------------------------------ */

function DirectionBadge({ direction }: { direction: "long" | "short" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold",
        direction === "long"
          ? "bg-profit/15 text-profit"
          : "bg-loss/15 text-loss",
      )}
    >
      {direction === "long" ? "Long" : "Short"}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Empty state                                                         */
/* ------------------------------------------------------------------ */

function EmptyTradesState({
  hasAny,
  onLogTrade,
}: {
  hasAny: boolean;
  onLogTrade: () => void;
}) {
  return (
    <div className="bg-card rounded-xl border border-border shadow-sm p-10 text-center">
      <BookOpen className="h-8 w-8 mx-auto text-slate-300 mb-3" />
      <h3 className="font-semibold text-foreground">
        {hasAny ? "No trades found matching criteria" : "No trades logged yet"}
      </h3>
      {hasAny && (
        <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
          Try adjusting your filters, or log a new trade.
        </p>
      )}
      <Button onClick={onLogTrade} className="mt-4">
        <Plus className="h-4 w-4" /> Log Trade
      </Button>
    </div>
  );
}
