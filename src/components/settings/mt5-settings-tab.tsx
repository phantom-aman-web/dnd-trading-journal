"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  KeyRound,
  Link2,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatSignedCents } from "@/lib/money";
import { formatInstantInTimezone } from "@/lib/trading-session";
import { useAppTimezone } from "@/lib/use-app-timezone";
import {
  fetchMt5Overview,
  mt5StatusBadge,
  Mt5WorkspacePanel,
} from "@/components/mt5/mt5-workspace-panel";

export function Mt5SettingsTab() {
  const qc = useQueryClient();
  const { timezone } = useAppTimezone();

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["mt5-overview"],
    queryFn: fetchMt5Overview,
    refetchInterval: (q) => {
      const d = q.state.data as any;
      const hasAny =
        (Array.isArray(d?.devices) && d.devices.length > 0) ||
        (Array.isArray(d?.connections) && d.connections.length > 0);
      return hasAny ? 5000 : false;
    },
    staleTime: 0,
  });

  const { data: strategiesData } = useQuery({
    queryKey: ["strategies"],
    queryFn: async () => {
      const res = await fetch("/api/strategies", { cache: "no-store" });
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json?.items) ? json.items : Array.isArray(json) ? json : [];
    },
  });

  // Guided 6-step Wizard State
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);
  const [pairingLabel, setPairingLabel] = useState("Windows Trading Workstation");
  const [generatedCode, setGeneratedCode] = useState<{
    pairingCode: string;
    expiresAt: string;
  } | null>(null);
  const [simBrokerCompany, setSimBrokerCompany] = useState("Maven Markets Ltd");
  const [simServerName, setSimServerName] = useState("Maven-Live01");
  const [simLogin, setSimLogin] = useState("5510042");
  const [wizardConnId, setWizardConnId] = useState<string>("");
  const [wizardAccountId, setWizardAccountId] = useState<string>("");
  const [wizardBackfillRange, setWizardBackfillRange] = useState("90d");
  const [wizardAutoCreate, setWizardAutoCreate] = useState(true);
  const [wizardImportPending, setWizardImportPending] = useState(true);
  const [wizardSyncPositions, setWizardSyncPositions] = useState(true);
  const [wizardDefaultStrategyId, setWizardDefaultStrategyId] = useState<string>("__none");
  const [wizardBackfillResult, setWizardBackfillResult] = useState<any>(null);

  // Per-connection mapping / switch resolution modal
  const [mappingModal, setMappingModal] = useState<{
    connectionId: string;
    confirmAccountSwitch: boolean;
    accountId: string;
  } | null>(null);

  // Rotated token reveal modal (shown once)
  const [rotatedTokenModal, setRotatedTokenModal] = useState<{
    deviceId: string;
    deviceToken: string;
    tokenPrefix: string;
  } | null>(null);

  const devices: any[] = data?.devices ?? [];
  const connections: any[] = data?.connections ?? [];
  const accounts: any[] = data?.accounts ?? [];
  const strategies: any[] = Array.isArray(strategiesData) ? strategiesData : [];
  const simulationAllowed = Boolean(data?.simulationAllowed);
  const isSimulatedConn = (conn: any) => {
    if (!conn) return false;
    const dev = devices.find((d: any) => d.id === conn.deviceId);
    return (
      Boolean(dev?.osVersion && String(dev.osVersion).includes("Simulated")) ||
      String(conn.terminalPath || "").includes("Simulated")
    );
  };

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["mt5-overview"] });
    qc.invalidateQueries({ queryKey: ["accounts"] });
    qc.invalidateQueries({ queryKey: ["trades"] });
    qc.invalidateQueries({ queryKey: ["trades-log"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"] });
    qc.invalidateQueries({ queryKey: ["prop-challenges"] });
  };

  const generateCodeMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/mt5/pairing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: pairingLabel }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to generate pairing code");
      return json;
    },
    onSuccess: (res) => {
      setGeneratedCode({ pairingCode: res.pairingCode, expiresAt: res.expiresAt });
      toast.success("Single-use pairing code generated (expires in 10 minutes).");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const deviceMutation = useMutation({
    mutationFn: async (params: { id: string; body: Record<string, any> }) => {
      const res = await fetch(`/api/mt5/devices/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params.body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed updating MT5 device/connection");
      return json;
    },
    onSuccess: (res, vars) => {
      invalidateAll();
      if (vars.body.action === "rotate_token" && res.deviceToken) {
        setRotatedTokenModal({
          deviceId: vars.id,
          deviceToken: res.deviceToken,
          tokenPrefix: res.tokenPrefix,
        });
        toast.success("Device token rotated.");
      } else if (vars.body.action === "revoke") {
        toast.success("Device token revoked immediately.");
      } else if (vars.body.action === "confirm_mapping") {
        setMappingModal(null);
        toast.success("MT5 account binding confirmed.");
      } else {
        toast.success("MT5 synchronization settings updated.");
      }
    },
    onError: (e: any) => toast.error(e.message),
  });

  const overviewActionMutation = useMutation({
    mutationFn: async (body: Record<string, any>) => {
      const res = await fetch("/api/mt5/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "MT5 action failed");
      return json;
    },
    onSuccess: () => invalidateAll(),
    onError: (e: any) => toast.error(e.message),
  });

  const handleOpenWizard = () => {
    setWizardStep(1);
    setGeneratedCode(null);
    setWizardConnId("");
    setWizardAccountId(accounts[0]?.id || "");
    setWizardBackfillResult(null);
    setWizardOpen(true);
  };

  const handleSimPairInWizard = async () => {
    const res = await overviewActionMutation.mutateAsync({
      action: "run_simulation",
      scenario: "pair_terminal",
      terminalLabel: pairingLabel,
      brokerCompany: simBrokerCompany,
      serverName: simServerName,
      accountLogin: simLogin,
    });
    if (res.connectionId) {
      setWizardConnId(res.connectionId);
      toast.success(`Simulated MT5 terminal #${simLogin} connected cleanly.`);
      setWizardStep(4);
    }
  };

  const handleWizardConfirmMapping = async () => {
    const targetConnId = wizardConnId || connections.find((c) => c.identityStatus === "pending_mapping")?.id || connections[0]?.id;
    if (!targetConnId || !wizardAccountId) {
      toast.error("Select both a detected MT5 terminal and an AlphaPips trading account.");
      return;
    }
    await deviceMutation.mutateAsync({
      id: targetConnId,
      body: { action: "confirm_mapping", accountId: wizardAccountId },
    });
    setWizardConnId(targetConnId);
    setWizardStep(5);
  };

  const handleWizardSavePrefsAndBackfill = async () => {
    if (wizardConnId) {
      await deviceMutation.mutateAsync({
        id: wizardConnId,
        body: {
          action: "update_connection",
          autoCreateTrades: wizardAutoCreate,
          importPendingOrders: wizardImportPending,
          syncLivePositions: wizardSyncPositions,
          backfillRange: wizardBackfillRange,
          defaultStrategyId: wizardDefaultStrategyId === "__none" ? null : wizardDefaultStrategyId,
        },
      });
      const targetConn = connections.find((c: any) => c.id === wizardConnId);
      if (simulationAllowed && isSimulatedConn(targetConn)) {
        const selectedAcc = accounts.find((a: any) => a.id === wizardAccountId);
        const simRes = await overviewActionMutation.mutateAsync({
          action: "run_simulation",
          scenario: "backfill_history",
          connectionId: wizardConnId,
          startingBalanceCents: selectedAcc?.startingBalanceCents ?? 500000,
        });
        setWizardBackfillResult(simRes?.ack || simRes);
      } else {
        await overviewActionMutation.mutateAsync({
          action: "trigger_backfill",
          connectionId: wizardConnId,
          rangePreset: wizardBackfillRange,
        });
        setWizardBackfillResult({ queued: true, range: wizardBackfillRange });
      }
    }
    setWizardStep(6);
  };

  if (isLoading) {
    return <div className="p-8 text-center text-xs text-muted-foreground">Loading MetaTrader 5 integration status...</div>;
  }

  return (
    <div className="space-y-6">
      {/* Strictly Read-Only Boundary Banner */}
      <Card className="border-emerald-500/30 bg-emerald-500/[0.04]">
        <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-foreground flex items-center gap-2 flex-wrap">
                <span>MetaTrader 5 Native Integration — Strictly Read-Only</span>
                <Badge variant="outline" className="text-[10px] border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                  Zero Order Execution
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Attaches directly to your already logged-in Windows MT5 terminals via MetaQuotes&apos; official Python library.
                AlphaPips never asks for your broker master password, never sends <code>order_send()</code> trading commands, and keeps your personal notes, strategy tags, and screenshots untouched.
              </p>
            </div>
          </div>
          <Button onClick={handleOpenWizard} size="sm" className="shrink-0 gap-1.5 h-9">
            <Plus className="h-4 w-4" /> Connect New Terminal
          </Button>
        </CardContent>
      </Card>

      {/* Connected Terminal Workers & Health */}
      <Card>
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Connected MT5 Accounts &amp; Terminal Health</CardTitle>
            <CardDescription className="text-xs">
              Each MT5 terminal runs as an isolated worker verified against compound broker + server + login identity.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={() => refetch()} className="h-8 text-xs gap-1.5 self-start">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh Status
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {connections.length === 0 ? (
            <div className="p-6 rounded-xl border border-dashed border-border text-center space-y-3">
              <Terminal className="h-8 w-8 mx-auto text-muted-foreground/60" />
              <div className="text-sm font-semibold">No MetaTrader 5 terminals paired yet</div>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Click <strong>Connect New Terminal</strong> to pair the free Windows AlphaPips MT5 Connector with one or more prop firm or live MT5 terminals.
              </p>
              <Button onClick={handleOpenWizard} size="sm" className="gap-1.5">
                <Plus className="h-3.5 w-3.5" /> Launch Connection Wizard
              </Button>
            </div>
          ) : (
            connections.map((c: any) => {
              const badge = mt5StatusBadge(c.effectiveStatus);
              const rec = c.reconciliationSummary || {};
              const balFmt =
                rec.brokerBalanceCents != null
                  ? formatSignedCents(rec.brokerBalanceCents, c.currency)
                  : { text: "—" };
              const eqFmt =
                rec.brokerEquityCents != null
                  ? formatSignedCents(rec.brokerEquityCents, c.currency)
                  : { text: "—" };
              const ledgerFmt = formatSignedCents(rec.derivedLedgerBalanceCents ?? 0, c.currency);
              const diffFmt =
                rec.reconciliationDiffCents != null
                  ? formatSignedCents(rec.reconciliationDiffCents, c.currency)
                  : null;

              return (
                <div key={c.id} className="p-4 rounded-xl border border-border bg-card space-y-3">
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm text-foreground">
                          {c.brokerCompany} · #{c.accountLogin}
                        </span>
                        <Badge variant="outline" className={cn("text-[10px] font-semibold", badge.className)}>
                          {badge.label}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] uppercase">
                          {c.marginMode} · {c.currency} {c.leverage ? `· 1:${c.leverage}` : ""}
                        </Badge>
                        {c.completeness && (
                          <Badge variant="secondary" className="text-[10px]">
                            Completeness: {c.completeness.scorePct}%
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Server: <strong>{c.serverName}</strong> · Linked Account:{" "}
                        <strong>{c.account ? c.account.name : "Unmapped — Select AlphaPips Account"}</strong>
                        {c.account?.propChallenges?.length > 0 && (
                          <span> · Challenge: <strong>{c.account.propChallenges[0].name}</strong></span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted-foreground space-y-1.5">
                        <div>
                          Terminal: <code>{c.terminalPath}</code> · Queue: {c.queuedRecordsCount} pending ({c.retryingRecordsCount} retrying)
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-x-3 gap-y-1 text-[10px] pt-1 border-t border-border/50">
                          <div>Heartbeat: <strong className="text-foreground">{c.freshness?.lastHeartbeatAt ? formatInstantInTimezone(c.freshness.lastHeartbeatAt, timezone) : "Never"}</strong></div>
                          <div>Terminal Poll: <strong className="text-foreground">{c.freshness?.lastTerminalPollAt ? formatInstantInTimezone(c.freshness.lastTerminalPollAt, timezone) : "Never"}</strong></div>
                          <div>Account Snap: <strong className="text-foreground">{c.freshness?.lastAccountSyncAt ? formatInstantInTimezone(c.freshness.lastAccountSyncAt, timezone) : "Never"}</strong></div>
                          <div>Positions: <strong className="text-foreground">{c.freshness?.lastPositionSyncAt ? formatInstantInTimezone(c.freshness.lastPositionSyncAt, timezone) : "Never"}</strong></div>
                          <div>Pending Orders: <strong className="text-foreground">{c.freshness?.lastPendingOrderSyncAt ? formatInstantInTimezone(c.freshness.lastPendingOrderSyncAt, timezone) : "Never"}</strong></div>
                          <div>Order History: <strong className="text-foreground">{c.freshness?.lastOrderHistorySyncAt ? formatInstantInTimezone(c.freshness.lastOrderHistorySyncAt, timezone) : "Never"}</strong></div>
                          <div>Deals: <strong className="text-foreground">{c.freshness?.lastDealSyncAt ? formatInstantInTimezone(c.freshness.lastDealSyncAt, timezone) : "Never"}</strong></div>
                          <div>Ingestion ACK: <strong className="text-foreground">{c.freshness?.lastSuccessfulUploadAt ? formatInstantInTimezone(c.freshness.lastSuccessfulUploadAt, timezone) : "Awaiting first upload"}</strong></div>
                          <div>Prop Recalc: <strong className="text-foreground">{c.freshness?.lastPropReconcileAt ? formatInstantInTimezone(c.freshness.lastPropReconcileAt, timezone) : "Pending"}</strong></div>
                        </div>
                        {c.lastUploadError && (
                          <div className="p-1.5 rounded bg-loss/10 border border-loss/25 text-loss text-[10px]">
                            Last Upload Error: {c.lastUploadError}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {!c.accountId || c.effectiveStatus === "wrong_account" ? (
                        <Button
                          size="sm"
                          variant={c.effectiveStatus === "wrong_account" ? "destructive" : "default"}
                          onClick={() =>
                            setMappingModal({
                              connectionId: c.id,
                              confirmAccountSwitch: c.effectiveStatus === "wrong_account",
                              accountId: c.accountId || accounts[0]?.id || "",
                            })
                          }
                          className="h-7 text-xs gap-1"
                        >
                          <Link2 className="h-3 w-3" />
                          {c.effectiveStatus === "wrong_account" ? "Confirm Switched Account" : "Map Account"}
                        </Button>
                      ) : null}

                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          deviceMutation.mutate({
                            id: c.id,
                            body: { action: "update_connection", syncPaused: !c.syncPaused },
                          })
                        }
                        className="h-7 text-xs gap-1"
                      >
                        {c.syncPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                        {c.syncPaused ? "Resume" : "Pause"}
                      </Button>

                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          overviewActionMutation.mutate({
                            action: "trigger_backfill",
                            connectionId: c.id,
                            rangePreset: c.backfillRange || "90d",
                          })
                        }
                        className="h-7 text-xs gap-1"
                      >
                        <RefreshCw className="h-3 w-3" /> Backfill ({c.backfillRange})
                      </Button>

                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          deviceMutation.mutate({
                            id: c.id,
                            body: { action: "disconnect_terminal" },
                          })
                        }
                        className="h-7 text-xs text-loss hover:text-loss"
                      >
                        Disconnect
                      </Button>
                    </div>
                  </div>

                  {/* Account Switch Warning */}
                  {c.effectiveStatus === "wrong_account" && (
                    <div className="p-3 rounded-lg bg-loss/10 border border-loss/30 text-xs text-loss flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <div>
                        <strong>Account Identity Changed:</strong> MT5 reported account{" "}
                        <code>#{c.detectedMismatch?.incomingIdentity?.accountLogin}</code> instead of bound account{" "}
                        <code>#{c.accountLogin}</code>. Synchronization is paused automatically to protect your ledger.
                      </div>
                    </div>
                  )}

                  {/* Stale / Error Banner */}
                  {c.completeness?.staleReasons?.length > 0 && c.effectiveStatus !== "wrong_account" && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-700 dark:text-amber-300">
                      {c.completeness.staleReasons.join(" · ")}
                    </div>
                  )}

                  {/* Broker vs Ledger Financial Reconciliation Row */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-border/60 text-xs">
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">Broker Balance</div>
                      <div className="font-semibold tabular-nums">{balFmt.text}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">Broker Equity</div>
                      <div className="font-semibold tabular-nums">{eqFmt.text}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">AlphaPips Ledger Bal</div>
                      <div className="font-semibold tabular-nums">{ledgerFmt.text}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">Reconciliation Diff</div>
                      <div className={cn("font-semibold tabular-nums", diffFmt && rec.reconciliationDiffCents !== 0 ? "text-amber-600" : "text-profit")}>
                        {diffFmt ? (rec.reconciliationDiffCents === 0 ? "Reconciled ($0.00)" : diffFmt.text) : "Pending Snapshot"}
                      </div>
                    </div>
                  </div>

                  {/* Data Completeness Breakdown */}
                  {Array.isArray(c.completeness?.breakdown) && (
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-2 pt-2 border-t border-border/50 text-[11px]">
                      {c.completeness.breakdown.map((b: any) => (
                        <div key={b.key} className="p-2 rounded bg-muted/30 border border-border/40">
                          <div className="flex items-center justify-between font-medium">
                            <span>{b.label}</span>
                            <span className={cn(b.status === "complete" ? "text-profit" : b.status === "partial" ? "text-amber-600" : "text-muted-foreground")}>
                              {b.earnedPct}/{b.weightPct}%
                            </span>
                          </div>
                          <div className="text-[10px] text-muted-foreground truncate mt-0.5" title={b.detail}>
                            {b.detail}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Local Test DB / Chrome QA Simulation Controls (only for simulated fixture devices) */}
                  {simulationAllowed && c.accountId && isSimulatedConn(c) && (
                    <div className="pt-2 border-t border-dashed border-border/60 flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-mono uppercase text-muted-foreground mr-1">
                        Sim Lab (Test DB Only):
                      </span>
                      {[
                        { label: "Live + Partial Close", scenario: "pending_to_open_partial_close" },
                        { label: "Full Close + SL", scenario: "full_close_with_sl_history" },
                        { label: "Downtime Gap", scenario: "simulate_downtime_and_recover" },
                        { label: "Manual Match Conflict", scenario: "simulate_manual_conflict" },
                        { label: "Account Switch Alert", scenario: "simulate_account_switch" },
                      ].map((item) => (
                        <Button
                          key={item.scenario}
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={overviewActionMutation.isPending}
                          onClick={async () => {
                            await overviewActionMutation.mutateAsync({
                              action: "run_simulation",
                              scenario: item.scenario,
                              connectionId: c.id,
                              startingBalanceCents: c.account?.startingBalanceCents ?? 500000,
                            });
                            toast.success(`Simulated: ${item.label}`);
                          }}
                          className="h-6 px-2 text-[10px]"
                        >
                          {item.label}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Registered Connector Devices & Token Lifecycle */}
      {devices.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Connector Devices &amp; Scoped Credentials</CardTitle>
            <CardDescription className="text-xs">
              Restricted read-only tokens sealed via Windows DPAPI on your workstation.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {devices.map((d: any) => (
              <div key={d.id} className="p-3 rounded-lg border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-semibold flex items-center gap-2">
                    <span>{d.name}</span>
                    <Badge variant="outline" className="text-[10px] uppercase">{d.status}</Badge>
                    <span className="text-[11px] font-mono text-muted-foreground">{d.tokenPrefix}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    Connector v{d.connectorVersion} · Last Heartbeat:{" "}
                    {d.lastHeartbeatAt ? formatInstantInTimezone(d.lastHeartbeatAt, timezone) : "Never"}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={d.status === "revoked" || deviceMutation.isPending}
                    onClick={() => deviceMutation.mutate({ id: d.id, body: { action: "rotate_token" } })}
                    className="h-7 text-xs gap-1"
                  >
                    <KeyRound className="h-3 w-3" /> Rotate Token
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={d.status === "revoked" || deviceMutation.isPending}
                    onClick={() => deviceMutation.mutate({ id: d.id, body: { action: "revoke" } })}
                    className="h-7 text-xs text-loss hover:text-loss gap-1"
                  >
                    <Trash2 className="h-3 w-3" /> Revoke
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Shared Live Workspace Tabs (Positions, Pending Orders, Manual Matches, Symbol Mapping, Backfills) */}
      <Mt5WorkspacePanel onOpenWizard={handleOpenWizard} />

      {/* 6-Step Connection Wizard Dialog */}
      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" />
              <span>Connect MetaTrader 5 Terminal (Step {wizardStep} / 6)</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Free native Windows Python connector · Zero broker password storage · Read-only sync.
            </DialogDescription>
          </DialogHeader>

          {wizardStep === 1 && (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2">
                <Shield className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Read-Only Security Guarantee:</strong> AlphaPips MT5 Connector retrieves positions, orders, deals, equity snapshots, and symbol specs only. It never calls <code>order_send()</code> or alters positions.
                </div>
              </div>
              <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-1.5">
                <div className="font-semibold text-foreground">Windows Connector Package Location</div>
                <p className="text-muted-foreground">Run the bundled Windows GUI app (auto-starts continuous sync right after pairing) or run from source on Python 3.10–3.14:</p>
                <pre className="p-2 rounded bg-background border border-border overflow-x-auto text-[11px]">
{`connectors\\alphapips-mt5\\dist\\AlphaPipsMT5Connector\\AlphaPipsMT5Connector.exe

# Or from source:
cd connectors\\alphapips-mt5
pip install -r requirements.txt
launch_connector.bat`}
                </pre>
              </div>
              <DialogFooter>
                <Button onClick={() => setWizardStep(2)} size="sm">Next: Launch MT5 Terminal</Button>
              </DialogFooter>
            </div>
          )}

          {wizardStep === 2 && (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-1.5">
                <div className="font-semibold">Prepare your MT5 session</div>
                <ul className="list-disc pl-4 space-y-1 text-muted-foreground">
                  <li>Open MetaTrader 5 on Windows and log into your prop firm / broker account as normal.</li>
                  <li>No broker password is ever entered into AlphaPips — investor/read-only logins also work cleanly.</li>
                  <li>For multiple prop terminals (e.g., Maven + Neo Nova), run the connector once to auto-discover every installed terminal path cleanly.</li>
                </ul>
              </div>
              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => setWizardStep(1)}>Back</Button>
                <Button size="sm" onClick={() => setWizardStep(3)}>Next: Generate Pairing Code</Button>
              </DialogFooter>
            </div>
          )}

          {wizardStep === 3 && (
            <div className="space-y-3 text-xs">
              <div className="space-y-1.5">
                <Label className="text-xs">Workstation / Device Label</Label>
                <Input value={pairingLabel} onChange={(e) => setPairingLabel(e.target.value)} className="h-8 text-xs" />
              </div>

              {!generatedCode ? (
                <Button
                  size="sm"
                  onClick={() => generateCodeMutation.mutate()}
                  disabled={generateCodeMutation.isPending}
                  className="w-full gap-1.5"
                >
                  {generateCodeMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                  Generate Single-Use Pairing Code
                </Button>
              ) : (
                <div className="p-3 rounded-lg border border-primary/40 bg-primary/5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Single-Use Code (expires in 10 min):</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs gap-1"
                      onClick={() => {
                        navigator.clipboard?.writeText(generatedCode.pairingCode);
                        toast.success("Pairing code copied");
                      }}
                    >
                      <Copy className="h-3 w-3" /> Copy
                    </Button>
                  </div>
                  <div className="text-base font-mono font-bold tracking-wider text-primary">
                    {generatedCode.pairingCode}
                  </div>
                  <pre className="p-2 rounded bg-background border border-border overflow-x-auto text-[11px]">
{`python -m alphapips_mt5.cli pair --backend-url ${typeof window !== "undefined" ? window.location.origin : "https://your-alphapips-url"} --code ${generatedCode.pairingCode}`}
                  </pre>
                </div>
              )}

              {simulationAllowed && (
                <div className="p-3 rounded-lg border border-dashed border-border space-y-2">
                  <div className="font-semibold text-[11px]">Local Test / Chrome E2E Synthetic MT5 Adapter</div>
                  <div className="grid grid-cols-3 gap-2">
                    <Input value={simBrokerCompany} onChange={(e) => setSimBrokerCompany(e.target.value)} placeholder="Broker" className="h-7 text-xs" />
                    <Input value={simServerName} onChange={(e) => setSimServerName(e.target.value)} placeholder="Server" className="h-7 text-xs" />
                    <Input value={simLogin} onChange={(e) => setSimLogin(e.target.value)} placeholder="Login" className="h-7 text-xs" />
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={handleSimPairInWizard}
                    disabled={overviewActionMutation.isPending}
                    className="w-full h-8 text-xs gap-1.5"
                  >
                    {overviewActionMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Terminal className="h-3.5 w-3.5" />}
                    Simulate Windows Connector Pair
                  </Button>
                </div>
              )}

              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => setWizardStep(2)}>Back</Button>
                <Button size="sm" onClick={async () => { await refetch(); setWizardStep(4); }}>
                  Next: Confirm Account Mapping
                </Button>
              </DialogFooter>
            </div>
          )}

          {wizardStep === 4 && (
            <div className="space-y-3 text-xs">
              <div className="space-y-1.5">
                <Label className="text-xs">Detected MT5 Terminal</Label>
                <Select
                  value={wizardConnId || connections[0]?.id || ""}
                  onValueChange={setWizardConnId}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Select paired terminal..." />
                  </SelectTrigger>
                  <SelectContent>
                    {connections.map((c: any) => (
                      <SelectItem key={c.id} value={c.id} className="text-xs">
                        {c.brokerCompany} · #{c.accountLogin} ({c.serverName} · {c.currency})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Link to AlphaPips Trading Account</Label>
                <Select value={wizardAccountId} onValueChange={setWizardAccountId}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Choose account..." />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((a: any) => (
                      <SelectItem key={a.id} value={a.id} className="text-xs">
                        {a.name} ({a.currency} · {a.accountType})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => setWizardStep(3)}>Back</Button>
                <Button size="sm" onClick={handleWizardConfirmMapping} disabled={deviceMutation.isPending}>
                  Confirm Account Mapping
                </Button>
              </DialogFooter>
            </div>
          )}

          {wizardStep === 5 && (
            <div className="space-y-3 text-xs">
              <div className="space-y-1.5">
                <Label className="text-xs">Initial History Import Range</Label>
                <Select value={wizardBackfillRange} onValueChange={setWizardBackfillRange}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="30d" className="text-xs">Last 30 Days</SelectItem>
                    <SelectItem value="90d" className="text-xs">Last 90 Days (Recommended)</SelectItem>
                    <SelectItem value="180d" className="text-xs">Last 180 Days</SelectItem>
                    <SelectItem value="365d" className="text-xs">Last Year</SelectItem>
                    <SelectItem value="all" className="text-xs">All Available MT5 History</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={wizardAutoCreate} onCheckedChange={(v) => setWizardAutoCreate(Boolean(v))} />
                  <span>Automatically reconstruct AlphaPips trades from MT5 fills</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={wizardImportPending} onCheckedChange={(v) => setWizardImportPending(Boolean(v))} />
                  <span>Track active MT5 pending orders cleanly outside P&amp;L</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={wizardSyncPositions} onCheckedChange={(v) => setWizardSyncPositions(Boolean(v))} />
                  <span>Stream live open positions &amp; intraday equity snapshots for Prop Challenge monitoring</span>
                </label>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Default Strategy for Auto-Imported Trades (Optional)</Label>
                <Select value={wizardDefaultStrategyId} onValueChange={setWizardDefaultStrategyId}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none" className="text-xs">Leave blank — categorize manually later</SelectItem>
                    {strategies.map((s: any) => (
                      <SelectItem key={s.id} value={s.id} className="text-xs">{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => setWizardStep(4)}>Back</Button>
                <Button
                  size="sm"
                  onClick={handleWizardSavePrefsAndBackfill}
                  disabled={deviceMutation.isPending || overviewActionMutation.isPending}
                >
                  Save &amp; Start Sync
                </Button>
              </DialogFooter>
            </div>
          )}

          {wizardStep === 6 && (
            <div className="space-y-3 text-xs">
              <div className="p-4 rounded-xl border border-profit/40 bg-profit/10 space-y-2">
                <div className="flex items-center gap-2 font-semibold text-profit">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>MetaTrader 5 Account Connected</span>
                </div>
                {wizardBackfillResult && wizardBackfillResult.acknowledgedCount != null ? (
                  <p className="text-foreground">
                    Initial backfill complete: processed {wizardBackfillResult.acknowledgedCount} records, reconstructed{" "}
                    {wizardBackfillResult.positionsReconstructed} position(s) ({wizardBackfillResult.tradesCreated} new trades,{" "}
                    {wizardBackfillResult.propChallengesReconciled} Prop Challenge(s) reconciled).
                  </p>
                ) : (
                  <p className="text-foreground">
                    Your account mapping and backfill configuration are saved. If running the desktop app, continuous read-only sync and automatic initial backfill start automatically; for CLI use run <code>alphapips-mt5-cli sync-all</code> (or <code>python -m alphapips_mt5.cli sync-all</code>).
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button size="sm" onClick={() => setWizardOpen(false)}>Done</Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Account Switch / Mapping Modal */}
      <Dialog open={Boolean(mappingModal)} onOpenChange={(o) => !o && setMappingModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">
              {mappingModal?.confirmAccountSwitch ? "Confirm Switched MT5 Account" : "Map MT5 Account"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <Label className="text-xs">AlphaPips Trading Account</Label>
            <Select
              value={mappingModal?.accountId || ""}
              onValueChange={(val) =>
                setMappingModal((prev) => (prev ? { ...prev, accountId: val } : prev))
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="Choose account..." />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((a: any) => (
                  <SelectItem key={a.id} value={a.id} className="text-xs">
                    {a.name} ({a.currency})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setMappingModal(null)}>Cancel</Button>
            <Button
              size="sm"
              disabled={!mappingModal?.accountId || deviceMutation.isPending}
              onClick={() => {
                if (!mappingModal) return;
                deviceMutation.mutate({
                  id: mappingModal.connectionId,
                  body: {
                    action: "confirm_mapping",
                    accountId: mappingModal.accountId,
                    confirmAccountSwitch: mappingModal.confirmAccountSwitch,
                  },
                });
              }}
            >
              Confirm Binding
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* One-time Rotated Token Reveal */}
      <Dialog open={Boolean(rotatedTokenModal)} onOpenChange={(o) => !o && setRotatedTokenModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">New Scoped Device Token (Shown Once)</DialogTitle>
            <DialogDescription className="text-xs">
              Update your Windows connector with this rotated token. Never share it publicly.
            </DialogDescription>
          </DialogHeader>
          <div className="p-3 rounded bg-muted font-mono text-xs break-all select-all">
            {rotatedTokenModal?.deviceToken}
          </div>
          <DialogFooter>
            <Button
              size="sm"
              onClick={() => {
                if (rotatedTokenModal) {
                  navigator.clipboard?.writeText(rotatedTokenModal.deviceToken);
                  toast.success("Token copied");
                }
                setRotatedTokenModal(null);
              }}
            >
              Copy &amp; Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
