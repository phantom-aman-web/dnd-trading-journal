"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Link2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Unlink2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatSignedCents, formatPrice } from "@/lib/money";
import { formatInstantInTimezone } from "@/lib/trading-session";
import { useAppTimezone } from "@/lib/use-app-timezone";
import { useNav } from "@/lib/nav-store";
import { usePersistedViewState } from "@/lib/view-state";

export function mt5StatusBadge(status: string): {
  label: string;
  className: string;
} {
  switch (status) {
    case "up_to_date":
      return { label: "Up to date", className: "bg-profit/15 text-profit border-profit/30" };
    case "connected":
      return { label: "Connected", className: "bg-profit/15 text-profit border-profit/30" };
    case "synchronizing":
      return { label: "Synchronizing", className: "bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30" };
    case "backfill_in_progress":
      return { label: "Backfill Running", className: "bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30" };
    case "pairing_required":
      return { label: "Mapping Required", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30" };
    case "wrong_account":
      return { label: "Wrong Account Paused", className: "bg-loss/15 text-loss border-loss/30" };
    case "auth_expired":
      return { label: "Auth Expired / Revoked", className: "bg-loss/15 text-loss border-loss/30" };
    case "upload_failed":
      return { label: "Upload Failed", className: "bg-loss/15 text-loss border-loss/30" };
    case "error":
      return { label: "Attention Required", className: "bg-loss/15 text-loss border-loss/30" };
    case "mt5_disconnected":
      return { label: "MT5 Disconnected", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30" };
    case "connector_offline":
      return { label: "Connector Offline", className: "bg-muted text-muted-foreground border-border" };
    case "data_stale":
      return { label: "Data Stale", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30" };
    case "sync_paused":
      return { label: "Sync Paused", className: "bg-muted text-muted-foreground border-border" };
    default:
      return { label: status.replace(/_/g, " "), className: "bg-muted text-muted-foreground border-border" };
  }
}

export async function fetchMt5Overview() {
  const res = await fetch("/api/mt5/overview", { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to load MT5 integration status");
  return res.json();
}

export function Mt5WorkspacePanel({
  compact = false,
  onOpenWizard,
  forcedTab,
}: {
  compact?: boolean;
  onOpenWizard?: () => void;
  forcedTab?: "positions" | "pending" | "matches" | "symbols" | "history";
}) {
  const qc = useQueryClient();
  const { timezone } = useAppTimezone();
  const { navigate } = useNav();
  const [symbolMappings, setSymbolMappings] = useState<Record<string, string>>({});
  const [storedTab, setStoredTab] = usePersistedViewState<string>("mt5:workspaceTab", "positions");

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["mt5-overview"],
    queryFn: fetchMt5Overview,
    refetchInterval: (query) => {
      const d = query.state.data as any;
      const hasActive = Array.isArray(d?.connections) && d.connections.some((c: any) => !c.syncPaused && c.effectiveStatus !== "auth_expired");
      return hasActive ? 5000 : false;
    },
    staleTime: 0,
  });

  const actionMutation = useMutation({
    mutationFn: async (payload: Record<string, any>) => {
      const res = await fetch("/api/mt5/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "MT5 action failed");
      return json;
    },
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ["mt5-overview"] });
      qc.invalidateQueries({ queryKey: ["trades"] });
      qc.invalidateQueries({ queryKey: ["trades-log"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["prop-challenges"] });
      if (vars.action === "resolve_manual_match") {
        toast.success(vars.decision === "link" ? "Linked existing manual trade cleanly (notes & strategy preserved)." : "Marked MT5 position separate from manual entry.");
      } else if (vars.action === "map_symbol") {
        toast.success("Broker symbol mapping saved.");
      }
    },
    onError: (err: any) => toast.error(err?.message || "Action failed"),
  });

  const connections: any[] = data?.connections ?? [];
  const livePositions: any[] = data?.livePositions ?? [];
  const pendingOrders: any[] = data?.pendingOrders ?? [];
  const matchCandidates: any[] = data?.matchCandidates ?? [];
  const symbolSpecs: any[] = data?.symbolSpecs ?? [];
  const backfillRuns: any[] = data?.backfillRuns ?? [];
  const unmappedSpecs = symbolSpecs.filter((s) => s.mappingConfidence === "unmapped");

  if (isLoading) {
    return null;
  }

  if (connections.length === 0 && compact) {
    return null;
  }

  const defaultTab =
    matchCandidates.length > 0
      ? "matches"
      : livePositions.length > 0
        ? "positions"
        : pendingOrders.length > 0
          ? "pending"
          : unmappedSpecs.length > 0
            ? "symbols"
            : "positions";

  return (
    <Card className="border-border shadow-sm overflow-hidden">
      <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-muted/20 border-b border-border/60">
        <div className="min-w-0">
          <CardTitle className="text-base flex items-center gap-2 flex-wrap">
            <Activity className="h-4 w-4 text-primary" />
            <span>MetaTrader 5 Live Feed &amp; Reconciliation</span>
            <Badge variant="outline" className="text-[10px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 gap-1">
              <ShieldCheck className="h-3 w-3" /> Read-Only
            </Badge>
          </CardTitle>
          <CardDescription className="text-xs mt-0.5">
            {connections.length} terminal connection(s) · {livePositions.length} open position(s) · {pendingOrders.length} pending order(s)
            {matchCandidates.length > 0 ? ` · ${matchCandidates.length} manual match(es) need review` : ""}
            {unmappedSpecs.length > 0 ? ` · ${unmappedSpecs.length} unmapped symbol(s)` : ""}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching}
            className="h-8 text-xs gap-1.5"
          >
            {isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Refresh
          </Button>
          {onOpenWizard ? (
            <Button size="sm" onClick={onOpenWizard} className="h-8 text-xs gap-1.5">
              Connect MT5 Terminal
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate("settings", { tab: "mt5" })}
              className="h-8 text-xs gap-1.5"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              MT5 Settings &amp; Setup
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="pt-4">
        <Tabs value={forcedTab ?? (storedTab || defaultTab)} onValueChange={setStoredTab} className="w-full">
          {!forcedTab && (
            <TabsList className="flex flex-wrap h-auto w-full justify-start p-1 gap-1">
              <TabsTrigger value="positions" className="text-xs px-3 py-1.5">
                Live Positions ({livePositions.length})
              </TabsTrigger>
              <TabsTrigger value="pending" className="text-xs px-3 py-1.5">
                Pending Orders ({pendingOrders.length})
              </TabsTrigger>
              <TabsTrigger value="matches" className="text-xs px-3 py-1.5">
                Manual Match Review {matchCandidates.length > 0 ? `(${matchCandidates.length})` : ""}
              </TabsTrigger>
              <TabsTrigger value="symbols" className="text-xs px-3 py-1.5">
                Symbol Specs {unmappedSpecs.length > 0 ? `(${unmappedSpecs.length} unmapped)` : `(${symbolSpecs.length})`}
              </TabsTrigger>
              <TabsTrigger value="history" className="text-xs px-3 py-1.5">
                Sync &amp; Backfill ({backfillRuns.length})
              </TabsTrigger>
            </TabsList>
          )}

          {/* LIVE OPEN POSITIONS */}
          <TabsContent value="positions" className="mt-4">
            {livePositions.length === 0 ? (
              <div className="p-6 text-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                No active open positions reported by connected MT5 terminals.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50 text-[11px] uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left">Symbol / Account</th>
                      <th className="px-3 py-2 text-left">Side</th>
                      <th className="px-3 py-2 text-right">Volume</th>
                      <th className="px-3 py-2 text-right">Entry / Current</th>
                      <th className="px-3 py-2 text-right">SL / TP</th>
                      <th className="px-3 py-2 text-right">Floating P&amp;L</th>
                      <th className="px-3 py-2 text-left">Initial Risk</th>
                      <th className="px-3 py-2 text-right">Opened</th>
                    </tr>
                  </thead>
                  <tbody>
                    {livePositions.map((p: any) => {
                      const conn = connections.find((c) => c.id === p.connectionId);
                      const currency = conn?.currency || "USD";
                      const floatFmt = formatSignedCents(p.floatingPnlCents || 0, currency);
                      return (
                        <tr key={p.id} className="border-t border-border hover:bg-muted/30">
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-foreground">{p.symbol}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {conn?.account?.name || `#${conn?.accountLogin || p.positionId}`} · Pos #{p.positionId}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge variant="outline" className={cn("text-[10px] uppercase", p.direction === "long" ? "text-profit border-profit/30" : "text-loss border-loss/30")}>
                              {p.direction}
                            </Badge>
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {p.volumeCurrent}
                            {p.volumeInitial && p.volumeInitial !== p.volumeCurrent ? (
                              <div className="text-[10px] text-muted-foreground">init {p.volumeInitial}</div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            <div>{formatPrice(p.openPrice, 5)}</div>
                            <div className="text-[11px] text-muted-foreground">{formatPrice(p.currentPrice, 5)}</div>
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            <div>SL: {p.stopLoss ? formatPrice(p.stopLoss, 5) : "—"}</div>
                            <div className="text-[11px] text-muted-foreground">TP: {p.takeProfit ? formatPrice(p.takeProfit, 5) : "—"}</div>
                          </td>
                          <td className={cn("px-3 py-2.5 text-right font-semibold tabular-nums", floatFmt.sign >= 0 ? "text-profit" : "text-loss")}>
                            {floatFmt.text}
                          </td>
                          <td className="px-3 py-2.5">
                            {p.initialStopLossObserved ? (
                              <Badge variant="outline" className="text-[10px] bg-profit/10 text-profit border-profit/30">
                                {p.initialStopEvidence === "exact_event" ? "Captured (Exact)" : "Observed"}: {p.initialStopLossObserved}
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-600 border-amber-500/30">
                                Unobserved (R Unavailable)
                              </Badge>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                            {formatInstantInTimezone(p.openTimeUtc, timezone)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          {/* PENDING ORDERS */}
          <TabsContent value="pending" className="mt-4 space-y-3">
            <div className="p-2.5 rounded-lg bg-muted/40 border border-border text-[11px] text-muted-foreground flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span>Pending limit/stop orders remain separate from executed trades and do not affect P&amp;L, win rate, or realized Prop Challenge metrics until filled.</span>
            </div>
            {pendingOrders.length === 0 ? (
              <div className="p-6 text-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                No active pending orders on connected MT5 terminals.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50 text-[11px] uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left">Ticket / Account</th>
                      <th className="px-3 py-2 text-left">Order Type</th>
                      <th className="px-3 py-2 text-right">Volume</th>
                      <th className="px-3 py-2 text-right">Entry Price</th>
                      <th className="px-3 py-2 text-right">SL / TP</th>
                      <th className="px-3 py-2 text-left">Status</th>
                      <th className="px-3 py-2 text-right">Placed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendingOrders.map((o: any) => {
                      const conn = connections.find((c) => c.id === o.connectionId);
                      return (
                        <tr key={o.id} className="border-t border-border">
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-foreground">{o.symbol}</div>
                            <div className="text-[11px] text-muted-foreground">#{o.orderTicket} · {conn?.account?.name || `#${conn?.accountLogin}`}</div>
                          </td>
                          <td className="px-3 py-2.5 uppercase font-medium">
                            {o.orderType.replace(/_/g, " ")}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {o.volumeCurrent} / {o.volumeInitial}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{formatPrice(o.priceOpen, 5)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            <div>SL: {o.stopLoss ? formatPrice(o.stopLoss, 5) : "—"}</div>
                            <div className="text-[11px] text-muted-foreground">TP: {o.takeProfit ? formatPrice(o.takeProfit, 5) : "—"}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge variant="outline" className="text-[10px] capitalize">{o.state}</Badge>
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                            {formatInstantInTimezone(o.timeSetupUtc, timezone)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          {/* MANUAL MATCH REVIEW */}
          <TabsContent value="matches" className="mt-4 space-y-3">
            {matchCandidates.length === 0 ? (
              <div className="p-6 text-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                No ambiguous manual-to-MT5 trade matches awaiting confirmation.
              </div>
            ) : (
              matchCandidates.map((m: any) => (
                <div key={m.id} className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/[0.04] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                      <span className="text-sm font-semibold break-words">
                        Possible Duplicate: {m.trade?.instrumentSymbol} ({m.trade?.direction}) vs MT5 Position #{m.positionId}
                      </span>
                      <Badge variant="outline" className="text-[10px]">
                        Confidence {Math.round((m.confidenceScore || 0.7) * 100)}%
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Button
                        size="sm"
                        onClick={() => actionMutation.mutate({ action: "resolve_manual_match", linkId: m.id, decision: "link" })}
                        disabled={actionMutation.isPending}
                        className="h-7 text-xs gap-1"
                      >
                        <Link2 className="h-3 w-3" /> Link &amp; Keep Journal
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => actionMutation.mutate({ action: "resolve_manual_match", linkId: m.id, decision: "keep_separate" })}
                        disabled={actionMutation.isPending}
                        className="h-7 text-xs gap-1"
                      >
                        <Unlink2 className="h-3 w-3" /> Keep Separate
                      </Button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-background/60 p-3 rounded-lg border border-border/60">
                    <div className="min-w-0">
                      <div className="font-semibold text-foreground mb-1">Existing Manual AlphaPips Trade</div>
                      <div>Entry: {m.evidence?.manualEntryPrice || "—"} · Qty: {m.evidence?.manualQty || "—"}</div>
                      <div className="text-muted-foreground truncate">Notes: {m.trade?.notes || "None"}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="font-semibold text-foreground mb-1">Incoming MT5 Execution (#{m.connection?.accountLogin})</div>
                      <div>Entry: {m.evidence?.mt5EntryPrice || "—"} · Qty: {m.evidence?.mt5Qty || "—"}</div>
                      <div className="text-muted-foreground break-words">Time delta: {m.evidence?.timeDiffSec ?? "?"}s · Linking preserves all notes, tags, strategy &amp; media.</div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </TabsContent>

          {/* SYMBOL SPECS & MAPPING */}
          <TabsContent value="symbols" className="mt-4">
            {symbolSpecs.length === 0 ? (
              <div className="p-6 text-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                No broker instrument specifications ingested yet.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50 text-[11px] uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left">Broker Symbol / Terminal</th>
                      <th className="px-3 py-2 text-right">Contract Size</th>
                      <th className="px-3 py-2 text-right">Tick Size / Currency</th>
                      <th className="px-3 py-2 text-left">Confidence</th>
                      <th className="px-3 py-2 text-left">Canonical AlphaPips Mapping</th>
                    </tr>
                  </thead>
                  <tbody>
                    {symbolSpecs.map((s: any) => (
                      <tr key={s.id} className="border-t border-border">
                        <td className="px-3 py-2.5 font-semibold">
                          <div>{s.brokerSymbol}</div>
                          <div className="text-[11px] font-normal text-muted-foreground">
                            {s.description || "MT5 Instrument"}
                            {s.connection ? ` · ${s.connection.brokerCompany} #${s.connection.accountLogin}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{s.contractSize}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {s.tickSize} · {s.profitCurrency || "—"}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[10px]",
                              s.mappingConfidence === "unmapped"
                                ? "bg-amber-500/15 text-amber-600 border-amber-500/30"
                                : "bg-profit/10 text-profit border-profit/30",
                            )}
                          >
                            {s.mappingConfidence.replace(/_/g, " ")}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <Input
                              value={symbolMappings[s.id] ?? s.canonicalSymbol ?? ""}
                              onChange={(e) => setSymbolMappings((prev) => ({ ...prev, [s.id]: e.target.value }))}
                              placeholder="e.g. XAUUSD"
                              className="h-7 w-28 text-xs uppercase"
                            />
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                actionMutation.mutate({
                                  action: "map_symbol",
                                  specId: s.id,
                                  canonicalSymbol: symbolMappings[s.id] ?? s.canonicalSymbol ?? "",
                                })
                              }
                              disabled={!(symbolMappings[s.id] ?? s.canonicalSymbol) || actionMutation.isPending}
                              className="h-7 text-[11px]"
                            >
                              Save Map
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          {/* BACKFILL & DIAGNOSTICS */}
          <TabsContent value="history" className="mt-4 space-y-3">
            {backfillRuns.length === 0 ? (
              <div className="p-6 text-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                No historical backfill jobs recorded yet.
              </div>
            ) : (
              <div className="space-y-2">
                {backfillRuns.map((run: any) => (
                  <div key={run.id} className="p-3 rounded-lg border border-border bg-card flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold flex items-center gap-2 flex-wrap">
                        <span className="uppercase">{run.rangePreset} Backfill</span>
                        <Badge variant="outline" className="text-[10px]">{run.status.replace(/_/g, " ")}</Badge>
                      </div>
                      <div className="text-muted-foreground mt-0.5 break-words">
                        Windows {run.windowsCompleted}/{run.windowsTotal} · Discovered {run.recordsDiscovered} · Trades reconstructed {run.tradesReconstructed} · Skipped {run.recordsSkipped} · Duplicates {run.possibleDuplicates}
                      </div>
                      {Array.isArray(run.gaps) && run.gaps.length > 0 && (
                        <div className="text-amber-600 dark:text-amber-400 mt-1 text-[11px] flex items-start gap-1">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                          <span className="break-words">Gap flagged: {run.gaps[0].reason} ({run.gaps[0].fromUtc.slice(0, 16)} → {run.gaps[0].toUtc.slice(0, 16)})</span>
                        </div>
                      )}
                    </div>
                    <div className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                      Started {formatInstantInTimezone(run.startedAt, timezone)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

/**
 * Background watcher mounted in AppShell when a user is signed in.
 * Polls `/api/mt5/overview` every 5s when MT5 devices/connections exist and
 * automatically invalidates dependent account, trade, dashboard, analytics,
 * calendar, floating widget, and Prop Challenge queries whenever broker
 * timestamps, balances, open positions, orders, or backfills advance.
 */
export function Mt5LiveSyncWatcher({ enabled = true }: { enabled?: boolean }) {
  const qc = useQueryClient();
  const prevSigRef = useRef<string | null>(null);

  const { data } = useQuery({
    queryKey: ["mt5-overview"],
    queryFn: fetchMt5Overview,
    enabled,
    refetchInterval: (q) => {
      if (!enabled) return false;
      const d = q.state.data as any;
      const hasAny =
        (Array.isArray(d?.devices) && d.devices.length > 0) ||
        (Array.isArray(d?.connections) && d.connections.length > 0);
      return hasAny ? 5000 : false;
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    staleTime: 4_000,
  });

  useEffect(() => {
    if (!data) return;
    const conns = Array.isArray(data.connections) ? data.connections : [];
    const backfills = Array.isArray(data.backfillRuns) ? data.backfillRuns : [];
    const sig = JSON.stringify({
      c: conns.map((c: any) => [
        c.id,
        c.effectiveStatus,
        c.connectionStatus,
        c.identityStatus,
        c.accountId,
        c.lastBalanceCents,
        c.lastEquityCents,
        c.lastFloatingPnlCents,
        c.lastSuccessfulUploadAt,
        c.lastPositionSyncAt,
        c.lastPendingOrderSyncAt,
        c.lastDealSyncAt,
        c.lastPropReconcileAt,
        c.lastAccountSyncAt,
        c.lastUploadError,
      ]),
      pos: Array.isArray(data.openPositions) ? data.openPositions.length : 0,
      ord: Array.isArray(data.pendingOrders) ? data.pendingOrders.length : 0,
      bf: backfills.map((b: any) => [b.id, b.status, b.tradesReconstructed]),
    });

    if (prevSigRef.current === null) {
      prevSigRef.current = sig;
      return;
    }
    if (prevSigRef.current !== sig) {
      prevSigRef.current = sig;
      const keys = [
        ["background-operations"],
        ["accounts"],
        ["trading-accounts"],
        ["trades"],
        ["trades-log"],
        ["trade"],
        ["dashboard"],
        ["dashboard-recent-trades"],
        ["dashboard-today-loss"],
        ["analytics"],
        ["analytics-behavioral-dashboard"],
        ["calendar"],
        ["day-detail-trades"],
        ["prop-challenges"],
        ["prop-challenge"],
        ["prop-challenge-reconcile-preview"],
        ["prop-challenges-daily-limit"],
        ["accounts-daily-limit"],
        ["prop-challenges-monitor"],
        ["accounts-monitor"],
        ["drawdown-monitor-fallback"],
      ];
      for (const queryKey of keys) {
        qc.invalidateQueries({ queryKey, refetchType: "active" });
      }
    }
  }, [data, qc]);

  return null;
}
