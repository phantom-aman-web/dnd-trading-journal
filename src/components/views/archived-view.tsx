"use client";

import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { notifyOptimisticFailure } from "@/lib/optimistic";
import { Card } from "@/components/ui/card";
import { ActionButton } from "@/components/ui/action-button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { formatSignedCents } from "@/lib/money";
import { useNav } from "@/lib/nav-store";
import { usePersistedViewState } from "@/lib/view-state";
import {
  Archive,
  RotateCcw,
  Trash2,
  TrendingUp,
  TrendingDown,
  Layers,
  Wallet,
  EyeOff,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export function ArchivedView() {
  const queryClient = useQueryClient();
  const { navigate } = useNav();
  const [activeTab, setActiveTab] = usePersistedViewState<string>("archived:tab", "trades");

  const { data, isLoading } = useQuery({
    queryKey: ["archived-records"],
    queryFn: async () => {
      const res = await fetch("/api/archive", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load archived records");
      return res.json();
    },
  });

  const restoreMutation = useMutation({
    mutationFn: async ({ entityType, id }: { entityType: "trade" | "account" | "strategy" | "noTrade"; id: string }) => {
      const res = await fetch("/api/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityType, id, action: "restore" }),
      });
      if (!res.ok) throw new Error("Failed to restore record");
      return res.json();
    },
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ["archived-records"] });
      const previous = queryClient.getQueryData(["archived-records"]);
      queryClient.setQueryData(["archived-records"], (old: any) => {
        if (!old) return old;
        const field =
          vars.entityType === "trade"
            ? "trades"
            : vars.entityType === "account"
              ? "accounts"
              : vars.entityType === "strategy"
                ? "strategies"
                : "noTrades";
        const nextList = Array.isArray(old[field])
          ? old[field].filter((it: any) => it.id !== vars.id)
          : [];
        return {
          ...old,
          [field]: nextList,
          totalArchived: Math.max(0, (old.totalArchived ?? 0) - 1),
        };
      });
      return { previous };
    },
    onSuccess: (_, vars) => {
      toast.success(`${vars.entityType.toUpperCase()} restored to active workspace.`);
      queryClient.invalidateQueries({ queryKey: ["archived-records"] });
      queryClient.invalidateQueries({ queryKey: ["trades"] });
      queryClient.invalidateQueries({ queryKey: ["trades-log"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["strategies"] });
      queryClient.invalidateQueries({ queryKey: ["no-trades"] });
    },
    onError: (err: any, _vars, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(["archived-records"], ctx.previous);
      }
      notifyOptimisticFailure(err, "Failed to restore record");
    },
  });

  const trades: any[] = data?.trades || [];
  const accounts: any[] = data?.accounts || [];
  const strategies: any[] = data?.strategies || [];
  const noTrades: any[] = data?.noTrades || [];
  const totalArchived = data?.totalArchived || 0;

  const [searchQuery, setSearchQuery] = usePersistedViewState<string>("archived:search", "");

  const filteredTrades = useMemo(() => {
    if (!searchQuery.trim()) return trades;
    const q = searchQuery.toLowerCase().trim();
    return trades.filter(
      (t) =>
        t.instrumentSymbol?.toLowerCase().includes(q) ||
        t.direction?.toLowerCase().includes(q) ||
        t.account?.name?.toLowerCase().includes(q) ||
        t.strategy?.name?.toLowerCase().includes(q)
    );
  }, [trades, searchQuery]);

  const filteredAccounts = useMemo(() => {
    if (!searchQuery.trim()) return accounts;
    const q = searchQuery.toLowerCase().trim();
    return accounts.filter(
      (a) =>
        a.name?.toLowerCase().includes(q) ||
        a.broker?.toLowerCase().includes(q) ||
        a.accountType?.toLowerCase().includes(q)
    );
  }, [accounts, searchQuery]);

  const filteredStrategies = useMemo(() => {
    if (!searchQuery.trim()) return strategies;
    const q = searchQuery.toLowerCase().trim();
    return strategies.filter(
      (s) =>
        s.name?.toLowerCase().includes(q) ||
        s.description?.toLowerCase().includes(q) ||
        s.market?.toLowerCase().includes(q)
    );
  }, [strategies, searchQuery]);

  const filteredNoTrades = useMemo(() => {
    if (!searchQuery.trim()) return noTrades;
    const q = searchQuery.toLowerCase().trim();
    return noTrades.filter(
      (n) =>
        n.instrumentSymbol?.toLowerCase().includes(q) ||
        n.reason?.toLowerCase().includes(q) ||
        n.observation?.toLowerCase().includes(q)
    );
  }, [noTrades, searchQuery]);

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-2xl font-bold font-jakarta text-foreground">Archived Records</h1>
          <Badge variant="outline" className="border-border text-muted-foreground font-mono text-xs">
            {totalArchived} Archived Items
          </Badge>
        </div>
      </div>

      {/* Search Input Bar */}
      <div className="relative">
        <Search className="h-4 w-4 absolute left-3 top-2.5 text-muted-foreground" />
        <Input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter archived records by symbol, setup, account, reason..."
          className="h-9 pl-9 text-xs"
        />
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="bg-muted/60 p-1 border border-border rounded-lg flex flex-wrap h-auto w-full justify-start gap-1">
          <TabsTrigger value="trades" className="text-xs gap-1.5">
            <TrendingUp className="h-3.5 w-3.5" /> Archived Trades ({filteredTrades.length})
          </TabsTrigger>
          <TabsTrigger value="accounts" className="text-xs gap-1.5">
            <Wallet className="h-3.5 w-3.5" /> Archived Accounts ({filteredAccounts.length})
          </TabsTrigger>
          <TabsTrigger value="strategies" className="text-xs gap-1.5">
            <Layers className="h-3.5 w-3.5" /> Archived Setups ({filteredStrategies.length})
          </TabsTrigger>
          <TabsTrigger value="noTrades" className="text-xs gap-1.5">
            <EyeOff className="h-3.5 w-3.5" /> Archived Observations ({filteredNoTrades.length})
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Archived Trades */}
        <TabsContent value="trades" className="mt-0 space-y-3">
          <Card className="bg-card border border-border rounded-xl shadow-xs overflow-hidden">
            {isLoading ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-14 w-full rounded-lg" />
                ))}
              </div>
            ) : filteredTrades.length === 0 ? (
              <EmptyArchiveState label={searchQuery ? "No matching archived trades found." : "No archived trades."} />
            ) : (
              <div className="divide-y divide-border/60">
                {filteredTrades.map((t) => {
                  const pnl = formatSignedCents(t.netPnlCents);
                  return (
                    <div
                      key={t.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/30 transition-colors"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold font-mono text-sm text-foreground">
                            {t.instrumentSymbol}
                          </span>
                          <Badge variant="outline" className="text-[10px] uppercase font-semibold">
                            {t.direction}
                          </Badge>
                          <Badge variant="secondary" className="text-[10px] capitalize">
                            {t.status}
                          </Badge>
                          <span className="text-xs text-muted-foreground font-mono">
                            {t.entryTime ? new Date(t.entryTime).toLocaleDateString() : "—"}
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground truncate">
                          Account: {t.account?.name || "Default"} · Setup: {t.strategy?.name || "Discretionary"}
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <div
                          className={cn(
                            "text-sm font-bold font-mono text-right",
                            pnl.sign > 0 ? "text-profit" : pnl.sign < 0 ? "text-loss" : "text-muted-foreground"
                          )}
                        >
                          {pnl.text}
                        </div>
                        <ActionButton
                          variant="outline"
                          size="sm"
                          pending={restoreMutation.isPending && restoreMutation.variables?.id === t.id}
                          disabled={restoreMutation.isPending}
                          pendingLabel="Restoring…"
                          icon={<RotateCcw className="h-3 w-3" />}
                          onClick={() => restoreMutation.mutate({ entityType: "trade", id: t.id })}
                          className="text-xs h-7 gap-1"
                        >
                          <span>Restore</span>
                        </ActionButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </TabsContent>

        {/* Tab 2: Archived Accounts */}
        <TabsContent value="accounts" className="mt-0 space-y-3">
          <Card className="bg-card border border-border rounded-xl shadow-xs overflow-hidden">
            {isLoading ? (
              <div className="p-6 space-y-3">
                <Skeleton className="h-16 w-full" />
              </div>
            ) : filteredAccounts.length === 0 ? (
              <EmptyArchiveState label={searchQuery ? "No matching archived accounts found." : "No archived accounts."} />
            ) : (
              <div className="divide-y divide-border/60">
                {filteredAccounts.map((acc) => (
                  <div
                    key={acc.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/30 transition-colors"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm text-foreground break-words">{acc.name}</span>
                        <Badge variant="secondary" className="text-[10px] uppercase">
                          {acc.accountType}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {acc.currency}
                        </Badge>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {acc._count?.trades || 0} trades
                      </div>
                    </div>

                    <ActionButton
                      variant="outline"
                      size="sm"
                      pending={restoreMutation.isPending && restoreMutation.variables?.id === acc.id}
                      disabled={restoreMutation.isPending}
                      pendingLabel="Restoring…"
                      icon={<RotateCcw className="h-3 w-3" />}
                      onClick={() => restoreMutation.mutate({ entityType: "account", id: acc.id })}
                      className="text-xs h-7 gap-1 shrink-0 self-start sm:self-auto"
                    >
                      <span>Restore Account</span>
                    </ActionButton>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>

        {/* Tab 3: Archived Strategies */}
        <TabsContent value="strategies" className="mt-0 space-y-3">
          <Card className="bg-card border border-border rounded-xl shadow-xs overflow-hidden">
            {isLoading ? (
              <div className="p-6 space-y-3">
                <Skeleton className="h-16 w-full" />
              </div>
            ) : filteredStrategies.length === 0 ? (
              <EmptyArchiveState label={searchQuery ? "No matching archived setups found." : "No archived setups."} />
            ) : (
              <div className="divide-y divide-border/60">
                {filteredStrategies.map((strat) => (
                  <div
                    key={strat.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/30 transition-colors"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm text-foreground break-words">{strat.name}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {strat._count?.versions || 1} Versions
                        </Badge>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {strat._count?.trades || 0} trades
                      </div>
                    </div>

                    <ActionButton
                      variant="outline"
                      size="sm"
                      pending={restoreMutation.isPending && restoreMutation.variables?.id === strat.id}
                      disabled={restoreMutation.isPending}
                      pendingLabel="Restoring…"
                      icon={<RotateCcw className="h-3 w-3" />}
                      onClick={() => restoreMutation.mutate({ entityType: "strategy", id: strat.id })}
                      className="text-xs h-7 gap-1 shrink-0 self-start sm:self-auto"
                    >
                      <span>Restore Setup</span>
                    </ActionButton>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>

        {/* Tab 4: Archived Observations */}
        <TabsContent value="noTrades" className="mt-0 space-y-3">
          <Card className="bg-card border border-border rounded-xl shadow-xs overflow-hidden">
            {isLoading ? (
              <div className="p-6 space-y-3">
                <Skeleton className="h-16 w-full" />
              </div>
            ) : filteredNoTrades.length === 0 ? (
              <EmptyArchiveState label={searchQuery ? "No matching archived observations found." : "No archived market observations."} />
            ) : (
              <div className="divide-y divide-border/60">
                {filteredNoTrades.map((obs) => (
                  <div
                    key={obs.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/30 transition-colors"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold font-mono text-sm text-foreground">
                          {obs.instrumentSymbol}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {obs.reasonCategory}
                        </Badge>
                        <span className="text-xs text-muted-foreground font-mono">
                          {obs.date ? new Date(obs.date).toLocaleDateString() : "—"}
                        </span>
                      </div>
                      {obs.observation && (
                        <p className="text-xs text-muted-foreground line-clamp-1">{obs.observation}</p>
                      )}
                    </div>

                    <ActionButton
                      variant="outline"
                      size="sm"
                      pending={restoreMutation.isPending && restoreMutation.variables?.id === obs.id}
                      disabled={restoreMutation.isPending}
                      pendingLabel="Restoring…"
                      icon={<RotateCcw className="h-3 w-3" />}
                      onClick={() => restoreMutation.mutate({ entityType: "noTrade", id: obs.id })}
                      className="text-xs h-7 gap-1 shrink-0 self-start sm:self-auto"
                    >
                      <span>Restore Observation</span>
                    </ActionButton>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function EmptyArchiveState({ label }: { label: string }) {
  return (
    <div className="p-10 text-center space-y-2">
      <Archive className="h-6 w-6 text-muted-foreground mx-auto" />
      <div className="text-xs font-semibold text-foreground">{label}</div>
    </div>
  );
}
