"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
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
import { Plus, PencilLine, Trash2, Wallet, Loader2, AlertTriangle, ShieldAlert, Trophy, Archive, Activity } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatSignedCents } from "@/lib/money";
import { formatInstantInTimezone } from "@/lib/trading-session";
import { useAppTimezone } from "@/lib/use-app-timezone";
import { normalizeTradeOutcome } from "@/lib/financial-engine";
import { isSyntheticSampleTrade } from "@/lib/prop-firm-engine";
import { aggregateAccountsByCurrency, type CurrencyGroupSummary } from "@/lib/accounts-currency";
import { PrivacyMask } from "@/components/common/privacy-mask";
import { useNavStore } from "@/lib/nav-store";
import { useAuth } from "@/lib/auth-store";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Mt5WorkspacePanel, mt5StatusBadge } from "@/components/mt5/mt5-workspace-panel";
import {
  generateTempId,
  optimisticInsert,
  optimisticUpdate,
  optimisticDelete,
  reconcileTempId,
  rollbackOptimisticInsert,
  notifyOptimisticFailure,
} from "@/lib/optimistic";

/* ------------------------------------------------------------------ */
/* Types & constants                                                   */
/* ------------------------------------------------------------------ */

interface TradingAccount {
  id: string;
  name: string;
  broker?: string | null;
  accountType: string;
  currency: string;
  startingBalanceCents: number;
  currentBalanceCents: number;
  consistencyRate?: number | null;
  dailyLossLimitPct?: number | null;
  maxDrawdownPct?: number | null;
  isDefault: boolean;
  createdAt: string;
}

interface TradeRow {
  id: string;
  accountId: string;
  netPnlCents: number;
  isDraft: boolean;
  status: string;
  entryTime?: string | null;
  exitTime?: string | null;
}

const ACCOUNT_TYPES = [
  { value: "personal", label: "Personal" },
  { value: "prop", label: "Prop Firm" },
  { value: "funded", label: "Funded" },
  { value: "demo", label: "Demo" },
  { value: "backtest", label: "Backtest" },
  { value: "other", label: "Other" },
];

const ACCOUNT_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  ACCOUNT_TYPES.map((t) => [t.value, t.label]),
);

const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD"];

/** Reference-site badge styling per account type. */
function typeBadgeClasses(type: string): string {
  switch (type) {
    case "personal":
      return "bg-primary/15 text-primary";
    case "prop":
      return "bg-purple-500/15 text-purple-700 dark:text-purple-300";
    case "funded":
      return "bg-profit/15 text-profit";
    case "demo":
      return "bg-background text-muted-foreground";
    case "backtest":
      return "bg-warning/15 text-warning";
    default:
      return "bg-background text-muted-foreground";
  }
}

/* ------------------------------------------------------------------ */
/* Data fetching                                                       */
/* ------------------------------------------------------------------ */

async function fetchAccounts(): Promise<TradingAccount[]> {
  const res = await fetch("/api/accounts", { cache: "no-store" });
  if (!res.ok) return [];
  const data = await res.json();
  const arr = (data as any)?.items ?? (data as any)?.accounts ?? (Array.isArray(data) ? data : []);
  return Array.isArray(arr) ? arr : [];
}

async function fetchTrades(): Promise<TradeRow[]> {
  const all: TradeRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({ limit: "200", sortBy: "entryTime", sortDir: "desc" });
    if (cursor) params.set("cursor", cursor);
    const res = await fetch(`/api/trades?${params.toString()}`, { cache: "no-store" });
    if (!res.ok) break;
    const data = await res.json();
    const arr = (data as any)?.items ?? (data as any)?.trades ?? (Array.isArray(data) ? data : []);
    if (!Array.isArray(arr) || arr.length === 0) break;
    all.push(...arr);
    const nextCursor = (data as any)?.nextCursor ?? null;
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return all;
}

/* ------------------------------------------------------------------ */
/* Main view                                                           */
/* ------------------------------------------------------------------ */

export function AccountsView() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { user } = useAuth();
  const { timezone } = useAppTimezone();
  const navigate = useNavStore((s) => s.navigate);
  const selectedAccountId = useNavStore((s) => s.selectedAccountId);
  const setSelectedAccountId = useNavStore((s) => s.setSelectedAccountId);
  const { data: accountsData, isLoading } = useQuery({
    queryKey: ["accounts", user?.id],
    queryFn: fetchAccounts,
    enabled: !!user?.id,
  });
  const { data: tradesData } = useQuery({
    queryKey: ["trades", { log: true }],
    queryFn: fetchTrades,
  });
  const { data: propChallengesData = [] } = useQuery({
    queryKey: ["prop-challenges"],
    queryFn: async () => {
      const res = await fetch("/api/prop-challenges", { cache: "no-store" });
      if (!res.ok) return [];
      const json = await res.json();
      return json.items ?? [];
    },
  });
  const { data: mt5Overview } = useQuery({
    queryKey: ["mt5-overview"],
    queryFn: async () => {
      const res = await fetch("/api/mt5/overview", { cache: "no-store" });
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!user?.id,
    refetchInterval: 15000,
  });
  const mt5ConnectionByAccountId = useMemo(() => {
    const map = new Map<string, any>();
    const list: any[] = Array.isArray(mt5Overview?.connections) ? mt5Overview.connections : [];
    for (const c of list) {
      if (c.accountId && !map.has(c.accountId)) {
        map.set(c.accountId, c);
      }
    }
    return map;
  }, [mt5Overview]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<TradingAccount | null>(null);

  const accounts: TradingAccount[] = Array.isArray(accountsData) ? accountsData : ((accountsData as any)?.items ?? (Array.isArray((accountsData as any)?.accounts) ? (accountsData as any).accounts : []));
  const trades: TradeRow[] = Array.isArray(tradesData) ? tradesData : ((tradesData as any)?.items ?? (Array.isArray((tradesData as any)?.trades) ? (tradesData as any).trades : []));
  const propChallenges: any[] = useMemo(() => {
    if (Array.isArray(propChallengesData)) return propChallengesData;
    if (Array.isArray((propChallengesData as any)?.items)) return (propChallengesData as any).items;
    if (Array.isArray((propChallengesData as any)?.challenges)) return (propChallengesData as any).challenges;
    return [];
  }, [propChallengesData]);

  // Group realized trades by account and compute per-account stats (excluding open/draft/planned/synthetic).
  const statsByAccount = useMemo(() => {
    const map = new Map<
      string,
      { count: number; wins: number; losses: number; pnlCents: number }
    >();
    for (const t of trades) {
      if (isSyntheticSampleTrade(t as any)) continue;
      const norm = normalizeTradeOutcome({
        status: t.status,
        netPnlCents: t.netPnlCents,
        isDraft: t.isDraft,
      });
      if (norm.status !== "closed" && norm.status !== "partial") continue;
      const s = map.get(t.accountId) ?? { count: 0, wins: 0, losses: 0, pnlCents: 0 };
      s.count += 1;
      s.pnlCents += t.netPnlCents;
      if (norm.outcome === "win" || norm.outcome === "partial_win") s.wins += 1;
      else if (norm.outcome === "loss" || norm.outcome === "partial_loss") s.losses += 1;
      map.set(t.accountId, s);
    }
    return map;
  }, [trades]);

  // Filter state for currencies when multi-currency is active
  const [currencyFilter, setCurrencyFilter] = useState<string>("ALL");

  // Currency-safe aggregate summary across accounts (D-017)
  const portfolioSummary = useMemo(() => {
    return aggregateAccountsByCurrency(accounts, statsByAccount);
  }, [accounts, statsByAccount]);

  // Accounts to display based on currency filter
  const displayedAccounts = useMemo(() => {
    if (currencyFilter === "ALL") return accounts;
    return accounts.filter((a) => (a.currency || "USD").toUpperCase() === currencyFilter);
  }, [accounts, currencyFilter]);

  // Selected currency group summary
  const activeCurrencyGroup: CurrencyGroupSummary | null = useMemo(() => {
    if (currencyFilter === "ALL") return portfolioSummary.groups[0] ?? null;
    return portfolioSummary.groupsByCurrency[currencyFilter] ?? null;
  }, [portfolioSummary, currencyFilter]);

  function openCreate() {
    setEditing(null);
    setDialogOpen(true);
  }
  function openEdit(a: TradingAccount) {
    setEditing(a);
    setDialogOpen(true);
  }

  if (isLoading) {
    return (
      <div className="p-4 md:p-6 space-y-4 max-w-6xl">
        <Skeleton className="h-10 w-48" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-56 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-6xl">
      {/* Heading */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <h1 className="text-2xl font-bold text-foreground">Accounts</h1>
        <div className="sm:ml-auto flex items-center gap-2 flex-wrap">
          <Button variant="outline" onClick={() => navigate("settings", { tab: "mt5" })} className="gap-1.5 text-xs h-9">
            <Activity className="h-4 w-4 text-emerald-500" /> MT5 Connections
          </Button>
          <Button variant="outline" onClick={() => navigate("archived")} className="gap-1.5 text-xs h-9">
            <Archive className="h-4 w-4 text-muted-foreground" /> Archived Accounts
          </Button>
          <Button onClick={openCreate} className="gap-1.5 text-xs h-9">
            <Plus className="h-4 w-4" /> Add Account
          </Button>
        </div>
      </div>

      {/* Multi-Currency Filter & Grouped Aggregates (D-017) */}
      {accounts.length > 0 && (
        <div className="space-y-3">
          {portfolioSummary.isMultiCurrency && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-lg border border-border/80 bg-muted/40 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">Currency Filter</span>
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                <button
                  type="button"
                  onClick={() => setCurrencyFilter("ALL")}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer",
                    currencyFilter === "ALL"
                      ? "bg-primary text-primary-foreground"
                      : "bg-card border border-border text-foreground hover:bg-muted"
                  )}
                >
                  All Currencies ({accounts.length})
                </button>
                {portfolioSummary.currencies.map((curr) => (
                  <button
                    key={curr}
                    type="button"
                    onClick={() => setCurrencyFilter(curr)}
                    className={cn(
                      "px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer",
                      currencyFilter === curr
                        ? "bg-primary text-primary-foreground"
                        : "bg-card border border-border text-foreground hover:bg-muted"
                    )}
                  >
                    {curr} ({portfolioSummary.groupsByCurrency[curr]?.accountsCount ?? 0})
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Aggregate summary cards */}
          {portfolioSummary.isMultiCurrency && currencyFilter === "ALL" ? (
            /* Multi-currency grouped summary breakdown */
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {portfolioSummary.groups.map((group) => {
                  const bal = formatSignedCents(group.totalBalanceCents, group.currency);
                  const pnl = formatSignedCents(group.pnlCents, group.currency);
                  return (
                    <div
                      key={group.currency}
                      className="p-4 rounded-xl border border-border bg-card shadow-xs space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-primary/10 text-primary uppercase">
                          {group.currency} Portfolio ({group.accountsCount} {group.accountsCount === 1 ? "account" : "accounts"})
                        </span>
                        <span className="text-xs text-muted-foreground font-mono">
                          {group.tradesCount} tr · {group.winRate != null ? `${group.winRate}% WR` : "—"}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 pt-1 border-t border-border/50">
                        <div>
                          <div className="text-[10px] font-mono uppercase text-muted-foreground">Total Balance</div>
                          <div className="text-base font-bold font-mono text-foreground">
                            <PrivacyMask value={bal.text} />
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] font-mono uppercase text-muted-foreground">Realized P&amp;L</div>
                          <div
                            className={cn(
                              "text-base font-bold font-mono",
                              group.pnlCents > 0
                                ? "text-profit"
                                : group.pnlCents < 0
                                  ? "text-loss"
                                  : "text-foreground"
                            )}
                          >
                            <PrivacyMask value={pnl.text} />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Portfolio-wide Non-monetary Metrics Strip */}
              <div className="grid grid-cols-3 gap-3">
                <SummaryStat
                  label="Total Active Accounts"
                  value={String(portfolioSummary.totalAccountsCount)}
                  valueClass="text-foreground"
                />
                <SummaryStat
                  label="Total Executed Trades"
                  value={String(portfolioSummary.totalTradesCount)}
                  valueClass="text-foreground"
                />
                <SummaryStat
                  label="Portfolio Win Rate"
                  value={portfolioSummary.overallWinRate == null ? "—" : `${portfolioSummary.overallWinRate}%`}
                  valueClass="text-foreground"
                />
              </div>
            </div>
          ) : (
            /* Single-currency summary or filtered single-currency view */
            activeCurrencyGroup && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <SummaryStat
                  label={portfolioSummary.isMultiCurrency ? `Total ${activeCurrencyGroup.currency} Balance` : "Total Balance"}
                  value={formatSignedCents(activeCurrencyGroup.totalBalanceCents, activeCurrencyGroup.currency).text}
                  valueClass="text-foreground"
                />
                <SummaryStat
                  label={portfolioSummary.isMultiCurrency ? `Total ${activeCurrencyGroup.currency} P&L` : "Total P&L"}
                  value={formatSignedCents(activeCurrencyGroup.pnlCents, activeCurrencyGroup.currency).text}
                  valueClass={
                    activeCurrencyGroup.pnlCents > 0
                      ? "text-profit"
                      : activeCurrencyGroup.pnlCents < 0
                        ? "text-loss"
                        : "text-foreground"
                  }
                />
                <SummaryStat
                  label="Total Trades"
                  value={String(activeCurrencyGroup.tradesCount)}
                  valueClass="text-foreground"
                />
                <SummaryStat
                  label="Win Rate"
                  value={activeCurrencyGroup.winRate == null ? "—" : `${activeCurrencyGroup.winRate}%`}
                  valueClass="text-foreground"
                />
              </div>
            )
          )}
        </div>
      )}

      {/* Empty state */}
      {accounts.length === 0 ? (
        <div className="bg-card rounded-xl border border-border shadow-sm p-10 text-center">
          <Wallet className="h-8 w-8 mx-auto text-slate-300 mb-3" />
          <h3 className="font-semibold text-foreground">No accounts yet</h3>
          <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
            Add your first trading account to start logging trades and tracking performance.
          </p>
          <Button onClick={openCreate} className="mt-4">
            <Plus className="h-4 w-4" /> Add Account
          </Button>
        </div>
      ) : displayedAccounts.length === 0 ? (
        <div className="bg-card rounded-xl border border-border shadow-sm p-8 text-center space-y-3">
          <h3 className="font-semibold text-foreground">No accounts denominated in {currencyFilter}</h3>
          <Button variant="outline" size="sm" onClick={() => setCurrencyFilter("ALL")}>
            Show All Accounts
          </Button>
        </div>
      ) : (
        /* Account cards grid */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {displayedAccounts.map((a) => {
            const stats = statsByAccount.get(a.id);
            const tradesCount = stats?.count ?? 0;
            const closed = stats ? stats.wins + stats.losses : 0;
            const winRate = closed > 0 ? Math.round((stats!.wins / closed) * 100) : null;
            const pnlCents = stats?.pnlCents ?? 0;
            const pnl = formatSignedCents(pnlCents, a.currency ?? "USD");
            const mt5Conn = mt5ConnectionByAccountId.get(a.id);
            const nonTradingCents = mt5Conn?.reconciliationSummary?.nonTradingDepositsWithdrawalsCents ?? 0;
            const balance = formatSignedCents(a.startingBalanceCents + pnlCents + nonTradingCents, a.currency ?? "USD");

            // Daily loss & drawdown tracking
            const accountTrades = trades.filter((t) => t.accountId === a.id);
            const todayStr = new Date().toISOString().slice(0, 10);
            const todayTrades = accountTrades.filter(
              (t) =>
                (t.exitTime && t.exitTime.slice(0, 10) === todayStr) ||
                (t.entryTime && t.entryTime.slice(0, 10) === todayStr),
            );
            const todayPnlCents = todayTrades.reduce((s, t) => s + t.netPnlCents, 0);
            const todayLossPct =
              a.startingBalanceCents > 0 && todayPnlCents < 0
                ? (Math.abs(todayPnlCents) / a.startingBalanceCents) * 100
                : 0;

            const currentDDPct =
              a.startingBalanceCents > 0 && pnlCents < 0
                ? (Math.abs(pnlCents) / a.startingBalanceCents) * 100
                : 0;

            const isDailyLossBreached =
              a.dailyLossLimitPct != null && todayLossPct >= a.dailyLossLimitPct;
            const isDailyLossWarning =
              a.dailyLossLimitPct != null &&
              !isDailyLossBreached &&
              todayLossPct >= a.dailyLossLimitPct * 0.8;

            const isDDBreached =
              a.maxDrawdownPct != null && currentDDPct >= a.maxDrawdownPct;
            const isDDWarning =
              a.maxDrawdownPct != null &&
              !isDDBreached &&
              currentDDPct >= a.maxDrawdownPct * 0.8;

            return (
              <div
                key={a.id}
                className={cn(
                  "bg-card rounded-xl border p-5 shadow-sm flex flex-col gap-3 transition-colors min-w-0",
                  isDailyLossBreached || isDDBreached
                    ? "border-rose-500/40 bg-rose-500/[0.02]"
                    : isDailyLossWarning || isDDWarning
                      ? "border-amber-500/40 bg-amber-500/[0.02]"
                      : "border-border",
                )}
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span
                        className={cn(
                          "inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide",
                          typeBadgeClasses(a.accountType),
                        )}
                      >
                        {ACCOUNT_TYPE_LABELS[a.accountType] ?? a.accountType}
                      </span>
                      {a.isDefault && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-primary text-primary-foreground">
                          Default
                        </span>
                      )}
                      {(() => {
                        const linkedChallenge = propChallenges.find(
                          (c: any) => c.accountId === a.id || c.account?.id === a.id
                        );
                        if (linkedChallenge) {
                          return (
                            <button
                              type="button"
                              onClick={() => navigate("propChallenges")}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 hover:bg-amber-500/20 transition-colors"
                              title="View linked prop challenge"
                            >
                              <Trophy className="h-3 w-3" />
                              <span>{linkedChallenge.propFirm} · {linkedChallenge.stage}</span>
                            </button>
                          );
                        }
                        if (a.accountType === "prop" || a.accountType === "funded") {
                          return (
                            <button
                              type="button"
                              onClick={() => navigate("propChallenges")}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] text-muted-foreground border border-dashed border-border hover:border-primary hover:text-primary transition-colors"
                              title="Connect prop firm challenge tracker"
                            >
                              <Plus className="h-2.5 w-2.5" /> Track Challenge
                            </button>
                          );
                        }
                        return null;
                      })()}
                    </div>
                    <h3 className="font-bold text-foreground truncate">{a.name}</h3>
                    <p className="text-xs text-muted-foreground truncate">
                      {a.broker ? a.broker : <span className="italic">No broker</span>}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => openEdit(a)}
                      className="p-1.5 rounded text-muted-foreground/70 hover:text-foreground hover:bg-background transition-colors"
                      aria-label="Edit account"
                    >
                      <PencilLine className="h-4 w-4" />
                    </button>
                    <button
                      onClick={async () => {
                        const message =
                          tradesCount > 0
                            ? `Delete "${a.name}" and all ${tradesCount} trade${tradesCount === 1 ? "" : "s"} linked to it? This action cannot be undone.`
                            : `Delete "${a.name}"? This action cannot be undone.`;

                        const ok = await confirm({
                          title: "Delete Trading Account",
                          description: message,
                          confirmText: "Delete Account",
                          cancelText: "Cancel",
                          variant: "destructive",
                        });
                        if (!ok) return;

                        // Optimistic deletion
                        const prevAccounts = qc.getQueryData(["accounts", user?.id]);
                        qc.setQueryData(["accounts", user?.id], (old: any) =>
                          optimisticDelete(old, a.id)
                        );
                        if (selectedAccountId === a.id) {
                          setSelectedAccountId("");
                        }
                        toast.success(
                          tradesCount > 0
                            ? `Account and ${tradesCount} linked trade${tradesCount === 1 ? "" : "s"} deleted.`
                            : "Account deleted."
                        );

                        try {
                          const url = `/api/accounts/${a.id}${tradesCount > 0 ? "?cascade=true" : ""}`;
                          const res = await fetch(url, { method: "DELETE" });
                          if (!res.ok) {
                            const d = await res.json().catch(() => null);
                            throw new Error(d?.error ?? "Failed to delete account.");
                          }
                          await Promise.all([
                            qc.invalidateQueries({ queryKey: ["accounts"] }),
                            qc.invalidateQueries({ queryKey: ["trades"] }),
                            qc.invalidateQueries({ queryKey: ["dashboard"] }),
                            qc.invalidateQueries({ queryKey: ["analytics"] }),
                            qc.invalidateQueries({ queryKey: ["calendar"] }),
                            qc.invalidateQueries({ queryKey: ["prop-challenges"] }),
                          ]);
                        } catch (err: any) {
                          if (prevAccounts) {
                            qc.setQueryData(["accounts", user?.id], prevAccounts);
                          }
                          notifyOptimisticFailure(err, "Failed to delete account.");
                        }
                      }}
                      className="p-1.5 rounded text-muted-foreground/70 hover:text-loss hover:bg-background transition-colors"
                      aria-label="Delete account"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Balance + P&L */}
                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">
                      Balance
                    </div>
                    <div className="text-2xl font-bold text-foreground tabular-nums">
                      <PrivacyMask value={balance.text} />
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">
                      P&amp;L
                    </div>
                    <div
                      className={cn(
                        "text-sm font-semibold tabular-nums",
                        pnl.sign < 0 ? "text-loss" : pnl.sign > 0 ? "text-profit" : "text-muted-foreground",
                      )}
                    >
                      <PrivacyMask value={pnl.text} />
                    </div>
                  </div>
                </div>

                {/* Risk Limit Alerts */}
                {(isDailyLossBreached || isDailyLossWarning || isDDBreached || isDDWarning) && (
                  <div className="space-y-1.5 pt-1">
                    {isDailyLossBreached && (
                      <div className="flex items-center gap-1.5 p-2 rounded-md bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 font-medium">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>Daily Loss Limit Breached: {todayLossPct.toFixed(1)}% / {a.dailyLossLimitPct}%</span>
                      </div>
                    )}
                    {isDailyLossWarning && (
                      <div className="flex items-center gap-1.5 p-2 rounded-md bg-amber-500/10 border border-amber-500/20 text-xs text-amber-600 dark:text-amber-400 font-medium">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>Near Daily Loss Limit: {todayLossPct.toFixed(1)}% / {a.dailyLossLimitPct}%</span>
                      </div>
                    )}
                    {isDDBreached && (
                      <div className="flex items-center gap-1.5 p-2 rounded-md bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 font-medium">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        <span>Max Drawdown Limit Breached: {currentDDPct.toFixed(1)}% / {a.maxDrawdownPct}%</span>
                      </div>
                    )}
                    {isDDWarning && (
                      <div className="flex items-center gap-1.5 p-2 rounded-md bg-amber-500/10 border border-amber-500/20 text-xs text-amber-600 dark:text-amber-400 font-medium">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        <span>Near Max Drawdown: {currentDDPct.toFixed(1)}% / {a.maxDrawdownPct}%</span>
                      </div>
                    )}
                  </div>
                )}

                {/* MT5 Connected Broker Telemetry */}
                {mt5Conn && (() => {
                  const badge = mt5StatusBadge(mt5Conn.effectiveStatus);
                  const recon = mt5Conn.reconciliationSummary;
                  const diffCents: number | null = recon?.reconciliationDiffCents ?? null;
                  return (
                    <div className="p-2.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground truncate">
                          MT5 #{mt5Conn.accountLogin} · {mt5Conn.brokerCompany}
                        </span>
                        <Badge variant="outline" className={cn("text-[10px] shrink-0", badge.className)}>
                          {badge.label}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground flex-wrap">
                        <span>Completeness {mt5Conn.completeness?.scorePct ?? 0}%</span>
                        <div className="flex items-center gap-2 tabular-nums">
                          {recon?.brokerBalanceCents != null && (
                            <span>
                              Broker Bal {formatSignedCents(recon.brokerBalanceCents, a.currency ?? "USD").text}
                            </span>
                          )}
                          {recon?.brokerEquityCents != null && (
                            <span>
                              Eq {formatSignedCents(recon.brokerEquityCents, a.currency ?? "USD").text}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="text-[11px] flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                        <span>Last Sync</span>
                        <span className="tabular-nums text-foreground">
                          {mt5Conn.freshness?.lastSuccessfulUploadAt || mt5Conn.lastSuccessfulUploadAt
                            ? formatInstantInTimezone(
                                mt5Conn.freshness?.lastSuccessfulUploadAt ?? mt5Conn.lastSuccessfulUploadAt,
                                timezone,
                              )
                            : "Awaiting first upload"}
                        </span>
                      </div>
                      {(mt5Conn.lastUploadError ||
                        (mt5Conn.effectiveStatus !== "up_to_date" &&
                          Array.isArray(mt5Conn.completeness?.reasons) &&
                          mt5Conn.completeness.reasons.length > 0)) && (
                        <div className="text-[10px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1">
                          {mt5Conn.lastUploadError || mt5Conn.completeness.reasons[0]}
                        </div>
                      )}
                      {diffCents != null && (
                        <div className="text-[11px] flex flex-wrap items-center justify-between gap-2">
                          <span className="text-muted-foreground">Ledger reconciliation</span>
                          <span
                            className={cn(
                              "font-semibold tabular-nums",
                              Math.abs(diffCents) <= 2
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-amber-600 dark:text-amber-400",
                            )}
                          >
                            {Math.abs(diffCents) <= 2
                              ? "Exact match"
                              : `Diff ${formatSignedCents(diffCents, a.currency ?? "USD").text}`}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Stats row */}
                <div className="grid grid-cols-3 gap-2 pt-3 border-t border-border">
                  <StatCell label="Trades" value={String(tradesCount)} />
                  <StatCell
                    label="Win Rate"
                    value={winRate == null ? "—" : `${winRate}%`}
                  />
                  <StatCell
                    label="Consistency"
                    value={
                      a.consistencyRate == null
                        ? "—"
                        : `${Math.round(a.consistencyRate)}%`
                    }
                  />
                </div>

                {/* Risk limits (optional) */}
                {(a.dailyLossLimitPct != null || a.maxDrawdownPct != null) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 text-[11px] text-muted-foreground border-t border-border/50">
                    {a.dailyLossLimitPct != null && (
                      <span>
                        Daily limit:{" "}
                        <span className="font-medium text-loss tabular-nums">
                          {a.dailyLossLimitPct}%
                        </span>
                      </span>
                    )}
                    {a.maxDrawdownPct != null && (
                      <span>
                        Max DD limit:{" "}
                        <span className="font-medium text-loss tabular-nums">
                          {a.maxDrawdownPct}%
                        </span>
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Performance detail section */}
      {accounts.length > 0 && (
        <div className="bg-card rounded-xl border border-border shadow-sm p-5 min-w-0 overflow-hidden">
          <h2 className="font-semibold text-foreground mb-3">Performance Detail</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2">Account</th>
                  <th className="px-3 py-2 text-right">Balance</th>
                  <th className="px-3 py-2 text-right">Starting</th>
                  <th className="px-3 py-2 text-right">P&amp;L</th>
                  <th className="px-3 py-2 text-right">Trades</th>
                  <th className="px-3 py-2 text-right">Win Rate</th>
                  <th className="px-3 py-2 text-right hidden md:table-cell">Consistency</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => {
                  const stats = statsByAccount.get(a.id);
                  const tradesCount = stats?.count ?? 0;
                  const closed = stats ? stats.wins + stats.losses : 0;
                  const winRate = closed > 0 ? Math.round((stats!.wins / closed) * 100) : null;
                  const pnlCents = stats?.pnlCents ?? 0;
                  const pnl = formatSignedCents(pnlCents, a.currency ?? "USD");
                  const mt5ConnRow = mt5ConnectionByAccountId.get(a.id);
                  const nonTradingCents = mt5ConnRow?.reconciliationSummary?.nonTradingDepositsWithdrawalsCents ?? 0;
                  const bal = formatSignedCents(a.startingBalanceCents + pnlCents + nonTradingCents, a.currency ?? "USD");
                  const start = formatSignedCents(a.startingBalanceCents, a.currency ?? "USD");
                  return (
                    <tr key={a.id} className="border-b border-border last:border-b-0">
                      <td className="px-3 py-2">
                        <div className="font-medium text-foreground truncate max-w-[200px]">
                          {a.name}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{a.currency}</div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-foreground">
                        <PrivacyMask value={bal.text} />
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        <PrivacyMask value={start.text} />
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2 text-right tabular-nums font-medium",
                          pnl.sign < 0 ? "text-loss" : pnl.sign > 0 ? "text-profit" : "text-muted-foreground",
                        )}
                      >
                        <PrivacyMask value={pnl.text} />
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-foreground">
                        {tradesCount}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-foreground">
                        {winRate == null ? "—" : `${winRate}%`}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-foreground hidden md:table-cell">
                        {a.consistencyRate == null ? "—" : `${Math.round(a.consistencyRate)}%`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MT5 Live Positions, Orders, Match Review & Diagnostics */}
      <Mt5WorkspacePanel compact />

      {/* Account create / edit dialog (controlled, triggerless) */}
      <AccountDialog
        open={dialogOpen}
        onOpenChange={(o) => {
          setDialogOpen(o);
          if (!o) setEditing(null);
        }}
        account={editing}
        onSaved={() => {
          setDialogOpen(false);
          setEditing(null);
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Small presentational helpers                                        */
/* ------------------------------------------------------------------ */

function SummaryStat({
  label,
  value,
  valueClass,
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="bg-card rounded-xl border border-border shadow-sm p-4">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">
        {label}
      </div>
      <div className={cn("text-lg font-bold tabular-nums mt-1", valueClass)}>
        {value}
      </div>
    </div>
  );
}

function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">
        {label}
      </div>
      <div className="text-sm font-semibold text-foreground tabular-nums mt-0.5">
        {value}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Account create / edit dialog                                        */
/* ------------------------------------------------------------------ */

interface AccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When provided, the dialog acts as an Edit dialog for this account. */
  account?: TradingAccount | null;
  onSaved: () => void;
}

function AccountDialog({
  open,
  onOpenChange,
  account,
  onSaved,
}: AccountDialogProps) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isEdit = !!account;

  const [name, setName] = useState("");
  const [broker, setBroker] = useState("");
  const [accountType, setAccountType] = useState("personal");
  const [currency, setCurrency] = useState("USD");
  const [balance, setBalance] = useState("10000");
  const [consistencyRate, setConsistencyRate] = useState("");
  const [dailyLossLimitPct, setDailyLossLimitPct] = useState("");
  const [maxDrawdownPct, setMaxDrawdownPct] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [loading, setLoading] = useState(false);
  const [seeded, setSeeded] = useState(false);

  // Seed from the account prop whenever the dialog opens (so edits on
  // different rows stay fresh and create mode starts clean).
  useEffect(() => {
    if (!open) {
      setSeeded(false);
      return;
    }
    if (seeded) return;
    setName(account?.name ?? "");
    setBroker(account?.broker ?? "");
    setAccountType(account?.accountType ?? "personal");
    setCurrency(account?.currency ?? "USD");
    setBalance(
      account
        ? (account.startingBalanceCents / 100).toFixed(2)
        : "10000",
    );
    setConsistencyRate(
      account?.consistencyRate != null ? String(account.consistencyRate) : "",
    );
    setDailyLossLimitPct(
      account?.dailyLossLimitPct != null ? String(account.dailyLossLimitPct) : "",
    );
    setMaxDrawdownPct(
      account?.maxDrawdownPct != null ? String(account.maxDrawdownPct) : "",
    );
    setIsDefault(account?.isDefault ?? false);
    setSeeded(true);
  }, [open, account, seeded]);

  async function submit() {
    if (!name.trim()) {
      toast.error("Account name is required");
      return;
    }
    const balanceNum = Number(balance);
    if (!Number.isFinite(balanceNum)) {
      toast.error("Initial balance must be a valid number");
      return;
    }
    setLoading(true);
    const startingBalanceCents = Math.round(balanceNum * 100);
    const payload: Record<string, unknown> = {
      name: name.trim(),
      broker: broker.trim() || null,
      accountType,
      currency,
      consistencyRate: consistencyRate === "" ? null : Number(consistencyRate),
      dailyLossLimitPct: dailyLossLimitPct === "" ? null : Number(dailyLossLimitPct),
      maxDrawdownPct: maxDrawdownPct === "" ? null : Number(maxDrawdownPct),
      isDefault,
      startingBalanceCents,
    };

    const prevAccounts = qc.getQueryData(["accounts", user?.id]);
    const tempId = generateTempId("account");
    const optimisticAccount: TradingAccount = {
      id: isEdit ? account!.id : tempId,
      name: name.trim(),
      broker: broker.trim() || null,
      accountType,
      currency,
      consistencyRate: consistencyRate === "" ? null : Number(consistencyRate),
      dailyLossLimitPct: dailyLossLimitPct === "" ? null : Number(dailyLossLimitPct),
      maxDrawdownPct: maxDrawdownPct === "" ? null : Number(maxDrawdownPct),
      isDefault,
      startingBalanceCents,
      currentBalanceCents: isEdit ? (account?.currentBalanceCents ?? startingBalanceCents) : startingBalanceCents,
      createdAt: isEdit ? (account?.createdAt || new Date().toISOString()) : new Date().toISOString(),
    };

    if (isEdit) {
      qc.setQueriesData({ queryKey: ["accounts"] }, (old: any) =>
        optimisticUpdate(old, account!.id, optimisticAccount)
      );
      toast.success("Account updated.");
    } else {
      qc.setQueriesData({ queryKey: ["accounts"] }, (old: any) =>
        optimisticInsert(old, optimisticAccount)
      );
      toast.success("Account created.");
    }

    onSaved();

    (async () => {
      try {
        const res = isEdit
          ? await fetch(`/api/accounts/${account!.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            })
          : await fetch("/api/accounts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });

        if (!res.ok) {
          const d = await res.json().catch(() => null);
          throw new Error(d?.error ?? `Failed to ${isEdit ? "update" : "create"} account.`);
        }

        const serverData = await res.json();
        if (!isEdit && serverData?.id) {
          qc.setQueriesData({ queryKey: ["accounts"] }, (old: any) =>
            reconcileTempId(old, tempId, serverData)
          );
        }
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["accounts"] }),
          qc.invalidateQueries({ queryKey: ["trades"] }),
          qc.invalidateQueries({ queryKey: ["prop-challenges"] }),
        ]);
      } catch (err: any) {
        if (!isEdit) {
          rollbackOptimisticInsert(qc, ["accounts"], tempId);
        } else if (prevAccounts) {
          qc.setQueriesData({ queryKey: ["accounts"] }, prevAccounts);
        }
        notifyOptimisticFailure(err, `Failed to ${isEdit ? "update" : "create"} account.`);
      } finally {
        setLoading(false);
      }
    })();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto scroll-thin">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Account" : "New Account"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-foreground text-sm font-medium">
              Account Name <span className="text-loss">*</span>
            </Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. FTMO 100k, Primary"
              className="border-input"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-foreground text-sm font-medium">Broker or Firm</Label>
              <Input
                value={broker}
                onChange={(e) => setBroker(e.target.value)}
                placeholder="FTMO"
                className="border-input"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-foreground text-sm font-medium">Account Type</Label>
              <Select value={accountType} onValueChange={setAccountType}>
                <SelectTrigger className="border-input">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACCOUNT_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-foreground text-sm font-medium">Currency</Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger className="border-input">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CURRENCIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-foreground text-sm font-medium">
                Initial Balance <span className="text-loss">*</span>
              </Label>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={balance}
                onChange={(e) => setBalance(e.target.value)}
                className="border-input tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label className="text-foreground text-sm font-medium">Consistency Rate %</Label>
              <Input
                type="number"
                min="0"
                step="0.1"
                value={consistencyRate}
                onChange={(e) => setConsistencyRate(e.target.value)}
                placeholder="—"
                className="border-input tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-foreground text-sm font-medium">Daily Loss Limit %</Label>
              <Input
                type="number"
                min="0"
                step="0.1"
                value={dailyLossLimitPct}
                onChange={(e) => setDailyLossLimitPct(e.target.value)}
                placeholder="—"
                className="border-input tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-foreground text-sm font-medium">Max Drawdown %</Label>
              <Input
                type="number"
                min="0"
                step="0.1"
                value={maxDrawdownPct}
                onChange={(e) => setMaxDrawdownPct(e.target.value)}
                placeholder="—"
                className="border-input tabular-nums"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 rounded-lg border border-border p-3 cursor-pointer hover:bg-muted/50">
            <Checkbox
              checked={isDefault}
              onCheckedChange={(v) => setIsDefault(v === true)}
            />
            <span className="text-sm font-medium text-foreground">Default account</span>
          </label>

          <Button onClick={submit} disabled={loading} className="w-full">
            {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            {loading ? "Saving…" : isEdit ? "Save Changes" : "Create Account"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
