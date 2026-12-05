"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  Eye,
  KeyRound,
  Link2,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Trophy,
  Unlink2,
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
import { notifyOptimisticFailure } from "@/lib/optimistic";
import { useBackgroundOpsStore } from "@/lib/background-ops-store";
import { QUERY_KEYS } from "@/lib/query-policies";
import { useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import { formatSignedCents } from "@/lib/money";
import { formatInstantInTimezone } from "@/lib/trading-session";
import { useAppTimezone } from "@/lib/use-app-timezone";
import { useNav } from "@/lib/nav-store";
import { usePersistedViewState } from "@/lib/view-state";
import {
  fetchMt5Overview,
  mt5StatusBadge,
  Mt5WorkspacePanel,
} from "@/components/mt5/mt5-workspace-panel";
import { Mt5SyncPreferencesPanel } from "@/components/mt5/mt5-sync-preferences-panel";

export type Mt5SectionKey =
  | "overview"
  | "devices"
  | "accounts"
  | "positions"
  | "pending"
  | "trades"
  | "preferences"
  | "symbols"
  | "diagnostics";

const MT5_SECTIONS: Array<{ key: Mt5SectionKey; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "devices", label: "Connected Devices" },
  { key: "accounts", label: "Trading Accounts" },
  { key: "positions", label: "Live Positions" },
  { key: "pending", label: "Pending Orders" },
  { key: "trades", label: "Trade Sync" },
  { key: "preferences", label: "Sync Preferences" },
  { key: "symbols", label: "Symbol Specs" },
  { key: "diagnostics", label: "Activity & Diagnostics" },
];

export function Mt5SettingsTab() {
  const qc = useQueryClient();
  const { timezone } = useAppTimezone();
  const { user } = useAuth();
  const { params, setParams, navigate } = useNav();

  const [section, setSectionState] = usePersistedViewState<Mt5SectionKey>(
    "settings:mt5:section",
    (params.mt5Section as Mt5SectionKey) || "overview",
    { overrideValue: (params.mt5Section as Mt5SectionKey) || undefined },
  );
  const setSection = (next: Mt5SectionKey) => {
    setSectionState(next);
    setParams({ mt5Section: next });
  };
  const [prefsConnId, setPrefsConnId] = usePersistedViewState<string>("settings:mt5:prefsConnId", "");

  const { data, isLoading, refetch, isFetching } = useQuery({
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

  // Mapping / Switch / Label / Challenge / Inspect Modals
  const [mappingModal, setMappingModal] = useState<{
    connectionId: string;
    confirmAccountSwitch: boolean;
    accountId: string;
  } | null>(null);
  const [challengeModal, setChallengeModal] = useState<{
    connectionId: string;
    challengeId: string;
  } | null>(null);
  const [renameDeviceModal, setRenameDeviceModal] = useState<{
    deviceId: string;
    name: string;
  } | null>(null);
  const [renameAccountModal, setRenameAccountModal] = useState<{
    connectionId: string;
    label: string;
  } | null>(null);
  const [inspectDeviceModal, setInspectDeviceModal] = useState<any | null>(null);
  const [revokeDeviceModal, setRevokeDeviceModal] = useState<any | null>(null);
  const [unlinkModal, setUnlinkModal] = useState<any | null>(null);
  const [deleteDataModal, setDeleteDataModal] = useState<{
    conn: any;
    preview: any | null;
    loading: boolean;
    confirmPhrase: string;
    removeConnection: boolean;
  } | null>(null);
  const [rotatedTokenModal, setRotatedTokenModal] = useState<{
    deviceId: string;
    deviceToken: string;
    tokenPrefix: string;
  } | null>(null);

  const devices: any[] = data?.devices ?? [];
  const connections: any[] = data?.connections ?? [];
  const accounts: any[] = data?.accounts ?? [];
  const propChallenges: any[] = data?.propChallenges ?? [];
  const livePositions: any[] = data?.livePositions ?? [];
  const pendingOrders: any[] = data?.pendingOrders ?? [];
  const matchCandidates: any[] = data?.matchCandidates ?? [];
  const symbolSpecs: any[] = data?.symbolSpecs ?? [];
  const strategies: any[] = Array.isArray(strategiesData) ? strategiesData : [];
  const simulationAllowed = Boolean(data?.simulationAllowed);

  useEffect(() => {
    if (!prefsConnId && connections.length > 0) {
      setPrefsConnId(connections[0].id);
    }
  }, [prefsConnId, connections, setPrefsConnId]);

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
    qc.invalidateQueries({ queryKey: QUERY_KEYS.backgroundOps(user?.id) });
    qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "active" });
    qc.invalidateQueries({ queryKey: ["trades"], refetchType: "active" });
    qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "active" });
    qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "active" });
    qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "active" });
    qc.invalidateQueries({ queryKey: ["prop-challenges"], refetchType: "active" });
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
      toast.success("Pairing code generated (expires in 10 minutes).");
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
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["mt5-overview"] });
      const prevOverview = qc.getQueryData(["mt5-overview"]);
      const action = vars.body.action;
      // Class A low-risk reversible optimistic updates
      if (
        action === "rename_device" ||
        action === "pause_device" ||
        action === "resume_device" ||
        action === "update_connection"
      ) {
        qc.setQueryData(["mt5-overview"], (old: any) => {
          if (!old) return old;
          const next = { ...old };
          if (action === "rename_device" && Array.isArray(old.devices)) {
            next.devices = old.devices.map((d: any) =>
              d.id === vars.id ? { ...d, name: vars.body.name } : d,
            );
          } else if (action === "pause_device" || action === "resume_device") {
            const pause = action === "pause_device";
            if (Array.isArray(old.connections)) {
              next.connections = old.connections.map((c: any) =>
                c.deviceId === vars.id ? { ...c, syncPaused: pause } : c,
              );
            }
          } else if (action === "update_connection" && Array.isArray(old.connections)) {
            next.connections = old.connections.map((c: any) =>
              c.id === vars.id
                ? {
                    ...c,
                    ...(vars.body.accountLabel !== undefined ? { accountLabel: vars.body.accountLabel } : {}),
                    ...(vars.body.syncPaused !== undefined ? { syncPaused: vars.body.syncPaused } : {}),
                  }
                : c,
            );
          }
          return next;
        });
      }
      return { prevOverview };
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
        setRevokeDeviceModal(null);
        toast.success("Device revoked. Imported trade history was preserved.");
      } else if (vars.body.action === "rename_device") {
        setRenameDeviceModal(null);
        toast.success("Device renamed.");
      } else if (vars.body.action === "pause_device" || vars.body.action === "resume_device") {
        toast.success(vars.body.action === "pause_device" ? "Device sync paused." : "Device sync resumed.");
      } else if (vars.body.action === "unlink_account") {
        setUnlinkModal(null);
        toast.success("MT5 account unlinked cleanly (imported history preserved).");
      } else if (vars.body.action === "delete_imported_data") {
        setDeleteDataModal(null);
        toast.success("Imported MT5 data deleted cleanly.");
      } else if (vars.body.action === "assign_prop_challenge") {
        setChallengeModal(null);
        toast.success("Prop Challenge assigned and reconciled.");
      } else if (vars.body.action === "confirm_mapping") {
        setMappingModal(null);
        toast.success("MT5 account binding confirmed.");
      } else {
        setRenameAccountModal(null);
        toast.success("MT5 settings updated.");
      }
    },
    onError: (e: any, _vars, ctx: any) => {
      if (ctx?.prevOverview) {
        qc.setQueryData(["mt5-overview"], ctx.prevOverview);
      }
      notifyOptimisticFailure(e, "Failed updating MT5 settings.");
    },
  });

  const deleteDeviceEntryMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/mt5/devices/${id}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed deleting entry");
      return json;
    },
    onSuccess: () => {
      invalidateAll();
      toast.success("Revoked entry removed.");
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
    onMutate: (body) => {
      if (body.action === "trigger_backfill") {
        const started = useBackgroundOpsStore.getState().startOp({
          kind: "mt5_backfill",
          label: `MT5 Backfill (${String(body.rangePreset || "90d").toUpperCase()})`,
          status: "queued",
          detail: "Queued for MT5 terminal worker…",
          dedupeKey: `mt5_backfill_trigger_${body.connectionId}`,
          targetView: "settings",
          targetParams: { tab: "mt5", mt5Section: "diagnostics" },
        });
        return { opId: started.id };
      }
      return {};
    },
    onSuccess: (_res, body, ctx: any) => {
      if (ctx?.opId) {
        if (body.action === "trigger_backfill") {
          // Retire the temporary optimistic placeholder so the durable server Mt5BackfillRun
          // takes over cleanly in BackgroundOperationsPill without duplicate cards.
          useBackgroundOpsStore.getState().dismissOp(ctx.opId);
        } else {
          useBackgroundOpsStore.getState().completeOp(ctx.opId, "Completed");
        }
      }
      invalidateAll();
    },
    onError: (e: any, _body, ctx: any) => {
      if (ctx?.opId) {
        useBackgroundOpsStore.getState().failOp(ctx.opId, e?.message || "MT5 action failed");
      }
      toast.error(e.message);
    },
  });

  const openDeletePreviewModal = async (conn: any) => {
    setDeleteDataModal({
      conn,
      preview: null,
      loading: true,
      confirmPhrase: "",
      removeConnection: false,
    });
    try {
      const res = await fetch(`/api/mt5/devices/${conn.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview_delete_imported" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed loading preview");
      setDeleteDataModal((prev) =>
        prev ? { ...prev, preview: json.preview, loading: false } : prev,
      );
    } catch (e: any) {
      toast.error(e?.message || "Failed loading deletion impact preview");
      setDeleteDataModal(null);
    }
  };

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
      toast.success(`Simulated MT5 terminal #${simLogin} connected.`);
      setWizardStep(4);
    }
  };

  const handleWizardConfirmMapping = async () => {
    const targetConnId =
      wizardConnId || connections.find((c) => c.identityStatus === "pending_mapping")?.id || connections[0]?.id;
    if (!targetConnId || !wizardAccountId) {
      toast.error("Select both a detected MT5 terminal and an AlphaPips account.");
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

  const activeDevicesCount = useMemo(
    () => devices.filter((d) => d.status !== "revoked").length,
    [devices],
  );
  const unmappedSpecsCount = useMemo(
    () => symbolSpecs.filter((s) => s.mappingConfidence === "unmapped").length,
    [symbolSpecs],
  );
  const wrongAccountConns = useMemo(
    () => connections.filter((c) => c.effectiveStatus === "wrong_account"),
    [connections],
  );

  if (isLoading) {
    return <div className="p-8 text-center text-xs text-muted-foreground">Loading MetaTrader 5 status...</div>;
  }

  return (
    <div className="space-y-5">
      {/* Compact Read-Only Header Strip */}
      <Card className="border-emerald-500/30 bg-emerald-500/[0.04]">
        <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-foreground flex items-center gap-2 flex-wrap">
                <span>MetaTrader 5 Integration</span>
                <Badge variant="outline" className="text-[10px] border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                  Read-Only · Zero Order Execution
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground break-words">
                {activeDevicesCount} active device(s) · {connections.length} terminal account(s) · {livePositions.length} open position(s)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching} className="h-8 text-xs gap-1.5">
              {isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Refresh
            </Button>
            <Button onClick={handleOpenWizard} size="sm" className="h-8 text-xs gap-1.5">
              <Plus className="h-3.5 w-3.5" /> Connect Terminal
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Mobile Section Picker */}
      <div className="block sm:hidden">
        <Select value={section} onValueChange={(v) => setSection(v as Mt5SectionKey)}>
          <SelectTrigger className="w-full h-9 text-xs font-medium">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MT5_SECTIONS.map((s) => (
              <SelectItem key={s.key} value={s.key} className="text-xs">
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Desktop 9-Section Navigation */}
      <div className="hidden sm:flex flex-wrap items-center gap-1.5 pb-2 border-b border-border">
        {MT5_SECTIONS.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => setSection(s.key)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer",
              section === s.key
                ? "bg-primary text-primary-foreground font-semibold shadow-xs"
                : "bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground",
            )}
          >
            {s.label}
            {s.key === "devices" && ` (${devices.length})`}
            {s.key === "accounts" && ` (${connections.length})`}
            {s.key === "positions" && livePositions.length > 0 && ` (${livePositions.length})`}
            {s.key === "pending" && pendingOrders.length > 0 && ` (${pendingOrders.length})`}
            {s.key === "trades" && matchCandidates.length > 0 && ` (${matchCandidates.length})`}
            {s.key === "symbols" && unmappedSpecsCount > 0 && ` (${unmappedSpecsCount}!)`}
          </button>
        ))}
      </div>

      {/* 1. OVERVIEW */}
      {section === "overview" && (
        <div className="space-y-4">
          {wrongAccountConns.length > 0 && (
            <div className="p-3 rounded-xl bg-loss/10 border border-loss/30 text-xs text-loss flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="break-words">{wrongAccountConns.length} MT5 terminal switched accounts and paused to protect your ledger.</span>
              </div>
              <Button size="sm" variant="destructive" className="h-7 text-xs shrink-0 self-start sm:self-auto" onClick={() => setSection("accounts")}>
                Review Accounts
              </Button>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card className="cursor-pointer hover:border-primary/40 transition-colors" onClick={() => setSection("devices")}>
              <CardContent className="p-4">
                <div className="text-[11px] text-muted-foreground">Active Devices</div>
                <div className="text-xl font-bold tabular-nums mt-1">{activeDevicesCount}</div>
              </CardContent>
            </Card>
            <Card className="cursor-pointer hover:border-primary/40 transition-colors" onClick={() => setSection("accounts")}>
              <CardContent className="p-4">
                <div className="text-[11px] text-muted-foreground">Trading Accounts</div>
                <div className="text-xl font-bold tabular-nums mt-1">{connections.length}</div>
              </CardContent>
            </Card>
            <Card className="cursor-pointer hover:border-primary/40 transition-colors" onClick={() => setSection("positions")}>
              <CardContent className="p-4">
                <div className="text-[11px] text-muted-foreground">Live Positions</div>
                <div className="text-xl font-bold tabular-nums mt-1">{livePositions.length}</div>
              </CardContent>
            </Card>
            <Card className="cursor-pointer hover:border-primary/40 transition-colors" onClick={() => setSection("pending")}>
              <CardContent className="p-4">
                <div className="text-[11px] text-muted-foreground">Pending Orders</div>
                <div className="text-xl font-bold tabular-nums mt-1">{pendingOrders.length}</div>
              </CardContent>
            </Card>
          </div>

          {connections.length === 0 ? (
            <Card>
              <CardContent className="p-6 text-center space-y-3">
                <Terminal className="h-8 w-8 mx-auto text-muted-foreground/60" />
                <div className="text-sm font-semibold">No MetaTrader 5 accounts connected yet</div>
                <Button onClick={handleOpenWizard} size="sm" className="gap-1.5">
                  <Plus className="h-3.5 w-3.5" /> Pair MT5 Terminal
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Mt5WorkspacePanel onOpenWizard={handleOpenWizard} />
          )}
        </div>
      )}

      {/* 2. CONNECTED DEVICES */}
      {section === "devices" && (
        <Card>
          <CardHeader className="pb-3 flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base min-w-0">Connected Workstation Devices</CardTitle>
            <Button size="sm" onClick={handleOpenWizard} className="h-8 text-xs gap-1.5 shrink-0">
              <Plus className="h-3.5 w-3.5" /> Pair Device
            </Button>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {devices.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
                No paired MT5 devices yet.
              </div>
            ) : (
              devices.map((d: any) => {
                const isRevoked = d.status === "revoked";
                const devConns = connections.filter((c) => c.deviceId === d.id);
                const allPaused = devConns.length > 0 && devConns.every((c) => c.syncPaused);
                return (
                  <div key={d.id} className="p-3.5 rounded-xl border border-border flex flex-col gap-3 text-xs">
                    <div className="space-y-1 min-w-0">
                      <div className="font-semibold flex items-center gap-2 flex-wrap">
                        <span className="break-words">{d.name}</span>
                        <Badge variant={isRevoked ? "destructive" : "outline"} className="text-[10px] uppercase">
                          {d.status}
                        </Badge>
                        {allPaused && !isRevoked && (
                          <Badge variant="secondary" className="text-[10px]">All Paused</Badge>
                        )}
                        <span className="text-[11px] font-mono text-muted-foreground break-all">{d.tokenPrefix}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground break-words">
                        Connector v{d.connectorVersion} · {d.activeConnectionsCount ?? devConns.length} terminal(s) · Last Heartbeat:{" "}
                        {d.lastHeartbeatAt ? formatInstantInTimezone(d.lastHeartbeatAt, timezone) : "Never"}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-border/50">
                      {!isRevoked && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setRenameDeviceModal({ deviceId: d.id, name: d.name })}
                            className="h-7 text-xs gap-1"
                          >
                            <Pencil className="h-3 w-3" /> Rename
                          </Button>
                          {devConns.length > 0 && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={deviceMutation.isPending}
                              onClick={() =>
                                deviceMutation.mutate({
                                  id: d.id,
                                  body: { action: allPaused ? "resume_device" : "pause_device" },
                                })
                              }
                              className="h-7 text-xs gap-1"
                            >
                              {allPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                              {allPaused ? "Resume All" : "Pause All"}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={deviceMutation.isPending}
                            onClick={() => deviceMutation.mutate({ id: d.id, body: { action: "rotate_token" } })}
                            className="h-7 text-xs gap-1"
                          >
                            <KeyRound className="h-3 w-3" /> Rotate Token
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setInspectDeviceModal(d)}
                        className="h-7 text-xs gap-1"
                      >
                        <Eye className="h-3 w-3" /> Details
                      </Button>
                      {!isRevoked ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={deviceMutation.isPending}
                          onClick={() => setRevokeDeviceModal(d)}
                          className="h-7 text-xs text-loss hover:text-loss gap-1"
                        >
                          <Unlink2 className="h-3 w-3" /> Revoke
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={deleteDeviceEntryMutation.isPending}
                          onClick={() => deleteDeviceEntryMutation.mutate(d.id)}
                          className="h-7 text-xs text-loss hover:text-loss gap-1"
                        >
                          <Trash2 className="h-3 w-3" /> Remove Entry
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      )}

      {/* 3. CONNECTED TRADING ACCOUNTS */}
      {section === "accounts" && (
        <div className="space-y-4">
          {connections.length === 0 ? (
            <Card>
              <CardContent className="p-6 text-center text-xs text-muted-foreground">
                No MT5 trading accounts connected yet.
              </CardContent>
            </Card>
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
              const marginFmt =
                c.lastFreeMarginCents != null
                  ? formatSignedCents(c.lastFreeMarginCents, c.currency)
                  : { text: "—" };
              const diffFmt =
                rec.reconciliationDiffCents != null
                  ? formatSignedCents(rec.reconciliationDiffCents, c.currency)
                  : null;
              const linkedChallenges = c.account?.propChallenges ?? [];

              return (
                <Card key={c.id}>
                  <CardContent className="p-4 space-y-3">
                    <div className="space-y-3 min-w-0">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-foreground break-words">
                            {c.accountLabel || `${c.brokerCompany} · #${c.accountLogin}`}
                          </span>
                          {c.accountLabel && (
                            <span className="text-xs text-muted-foreground font-mono break-words">
                              ({c.brokerCompany} · #{c.accountLogin})
                            </span>
                          )}
                          <Badge variant="outline" className={cn("text-[10px] font-semibold", badge.className)}>
                            {badge.label}
                          </Badge>
                          <Badge variant="outline" className="text-[10px] uppercase">
                            {c.marginMode} · {c.currency} {c.leverage ? `· 1:${c.leverage}` : ""}
                          </Badge>
                          {c.completeness && (
                            <Badge variant="secondary" className="text-[10px]">
                              {c.completeness.scorePct}% Complete
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground flex items-center gap-x-2 gap-y-1 flex-wrap min-w-0">
                          <span className="break-words">Server: <strong>{c.serverName}</strong></span>
                          <span>·</span>
                          <span className="break-words">
                            AlphaPips Account:{" "}
                            <strong>{c.account ? c.account.name : "Unlinked"}</strong>
                          </span>
                          {linkedChallenges.length > 0 && (
                            <>
                              <span>·</span>
                              <span className="inline-flex items-center gap-1 text-primary font-medium break-words">
                                <Trophy className="h-3 w-3 shrink-0" /> {linkedChallenges[0].name}
                              </span>
                            </>
                          )}
                          <span>·</span>
                          <span>{c.syncedTradesCount ?? 0} synced trade(s)</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setRenameAccountModal({
                              connectionId: c.id,
                              label: c.accountLabel || c.accountName || "",
                            })
                          }
                          className="h-7 text-xs gap-1"
                        >
                          <Pencil className="h-3 w-3" /> Label
                        </Button>

                        <Button
                          size="sm"
                          variant={c.effectiveStatus === "wrong_account" || !c.accountId ? "default" : "outline"}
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
                          {c.effectiveStatus === "wrong_account" ? "Confirm Switch" : c.accountId ? "Change Account" : "Link Account"}
                        </Button>

                        {c.accountId && propChallenges.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setChallengeModal({
                                connectionId: c.id,
                                challengeId: linkedChallenges[0]?.id || propChallenges[0]?.id || "",
                              })
                            }
                            className="h-7 text-xs gap-1"
                          >
                            <Trophy className="h-3 w-3" /> Prop Challenge
                          </Button>
                        )}

                        <Button
                          size="sm"
                          variant="outline"
                          disabled={deviceMutation.isPending}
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
                          onClick={() => {
                            setPrefsConnId(c.id);
                            setSection("preferences");
                          }}
                          className="h-7 text-xs gap-1"
                        >
                          <SlidersHorizontal className="h-3 w-3" /> Sync Prefs
                        </Button>

                        <Button
                          size="sm"
                          variant="outline"
                          disabled={overviewActionMutation.isPending}
                          onClick={() =>
                            overviewActionMutation.mutate({
                              action: "trigger_backfill",
                              connectionId: c.id,
                              rangePreset: c.backfillRange || "90d",
                            })
                          }
                          className="h-7 text-xs gap-1"
                        >
                          <RefreshCw className="h-3 w-3" /> Backfill
                        </Button>

                        {c.accountId && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setUnlinkModal(c)}
                            className="h-7 text-xs gap-1"
                          >
                            <Unlink2 className="h-3 w-3" /> Unlink
                          </Button>
                        )}

                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openDeletePreviewModal(c)}
                          className="h-7 text-xs text-loss hover:text-loss gap-1"
                        >
                          <Trash2 className="h-3 w-3" /> Delete Data
                        </Button>
                      </div>
                    </div>

                    {c.effectiveStatus === "wrong_account" && (
                      <div className="p-2.5 rounded-lg bg-loss/10 border border-loss/30 text-xs text-loss flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>
                          Account changed to <code>#{c.detectedMismatch?.incomingIdentity?.accountLogin}</code> (bound:{" "}
                          <code>#{c.accountLogin}</code>). Sync paused to protect your ledger.
                        </span>
                      </div>
                    )}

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
                        <div className="text-[10px] uppercase text-muted-foreground">Free Margin</div>
                        <div className="font-semibold tabular-nums">{marginFmt.text}</div>
                      </div>
                      <div>
                        <div className="text-[10px] uppercase text-muted-foreground">Reconciliation Diff</div>
                        <div className={cn("font-semibold tabular-nums", diffFmt && rec.reconciliationDiffCents !== 0 ? "text-amber-600" : "text-profit")}>
                          {diffFmt ? (rec.reconciliationDiffCents === 0 ? "Reconciled ($0.00)" : diffFmt.text) : "Pending"}
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })
          )}
        </div>
      )}

      {/* 4. LIVE POSITIONS */}
      {section === "positions" && <Mt5WorkspacePanel forcedTab="positions" onOpenWizard={handleOpenWizard} />}

      {/* 5. PENDING ORDERS */}
      {section === "pending" && <Mt5WorkspacePanel forcedTab="pending" onOpenWizard={handleOpenWizard} />}

      {/* 6. TRADE SYNCHRONIZATION */}
      {section === "trades" && (
        <div className="space-y-4">
          <Card>
            <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs min-w-0">
                <span className="font-semibold text-foreground">Synchronized Journal Trades</span>
                <span className="text-muted-foreground">
                  {connections.reduce((s, c) => s + (c.syncedTradesCount ?? 0), 0)} reconstructed trade(s) across {connections.length} connection(s)
                </span>
              </div>
              <Button size="sm" variant="outline" className="h-8 text-xs gap-1 shrink-0 self-start sm:self-auto" onClick={() => navigate("tradesLog")}>
                Open Trades Log <ArrowUpRight className="h-3.5 w-3.5" />
              </Button>
            </CardContent>
          </Card>
          <Mt5WorkspacePanel forcedTab="matches" onOpenWizard={handleOpenWizard} />
        </div>
      )}

      {/* 7. SYNC PREFERENCES */}
      {section === "preferences" && (
        <Mt5SyncPreferencesPanel
          connections={connections}
          strategies={strategies}
          selectedConnId={prefsConnId}
          onSelectConnId={setPrefsConnId}
          onSavePreferences={(connectionId, body) =>
            deviceMutation.mutateAsync({ id: connectionId, body })
          }
          isSaving={deviceMutation.isPending}
        />
      )}

      {/* 8. SYMBOL SPECIFICATIONS */}
      {section === "symbols" && <Mt5WorkspacePanel forcedTab="symbols" onOpenWizard={handleOpenWizard} />}

      {/* 9. ACTIVITY & DIAGNOSTICS */}
      {section === "diagnostics" && (
        <div className="space-y-4">
          {connections.map((c: any) => (
            <Card key={c.id}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <span className="break-words min-w-0">{c.accountLabel || `${c.brokerCompany} · #${c.accountLogin}`}</span>
                  <span className="text-[11px] font-normal text-muted-foreground font-mono">
                    Queue: {c.queuedRecordsCount} pending · {c.retryingRecordsCount} retrying
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="text-[11px] text-muted-foreground break-words">
                  Terminal: <code className="break-all">{c.terminalPath}</code>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-[10px] pt-1 border-t border-border/50">
                  <div>Heartbeat: <strong className="text-foreground">{c.freshness?.lastHeartbeatAt ? formatInstantInTimezone(c.freshness.lastHeartbeatAt, timezone) : "Never"}</strong></div>
                  <div>Terminal Poll: <strong className="text-foreground">{c.freshness?.lastTerminalPollAt ? formatInstantInTimezone(c.freshness.lastTerminalPollAt, timezone) : "Never"}</strong></div>
                  <div>Account Snap: <strong className="text-foreground">{c.freshness?.lastAccountSyncAt ? formatInstantInTimezone(c.freshness.lastAccountSyncAt, timezone) : "Never"}</strong></div>
                  <div>Positions: <strong className="text-foreground">{c.freshness?.lastPositionSyncAt ? formatInstantInTimezone(c.freshness.lastPositionSyncAt, timezone) : "Never"}</strong></div>
                  <div>Pending Orders: <strong className="text-foreground">{c.freshness?.lastPendingOrderSyncAt ? formatInstantInTimezone(c.freshness.lastPendingOrderSyncAt, timezone) : "Never"}</strong></div>
                  <div>Order History: <strong className="text-foreground">{c.freshness?.lastOrderHistorySyncAt ? formatInstantInTimezone(c.freshness.lastOrderHistorySyncAt, timezone) : "Never"}</strong></div>
                  <div>Deals: <strong className="text-foreground">{c.freshness?.lastDealSyncAt ? formatInstantInTimezone(c.freshness.lastDealSyncAt, timezone) : "Never"}</strong></div>
                  <div>Ingestion ACK: <strong className="text-foreground">{c.freshness?.lastSuccessfulUploadAt ? formatInstantInTimezone(c.freshness.lastSuccessfulUploadAt, timezone) : "Pending"}</strong></div>
                  <div>Prop Recalc: <strong className="text-foreground">{c.freshness?.lastPropReconcileAt ? formatInstantInTimezone(c.freshness.lastPropReconcileAt, timezone) : "Pending"}</strong></div>
                </div>
                {c.lastUploadError && (
                  <div className="p-2 rounded bg-loss/10 border border-loss/25 text-loss text-[11px]">
                    Last Error: {c.lastUploadError}
                  </div>
                )}
                {simulationAllowed && c.accountId && isSimulatedConn(c) && (
                  <div className="pt-2 border-t border-dashed border-border/60 flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-mono uppercase text-muted-foreground mr-1">
                      Sim Lab (Test DB):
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
              </CardContent>
            </Card>
          ))}
          <Mt5WorkspacePanel forcedTab="history" onOpenWizard={handleOpenWizard} />
        </div>
      )}

      {/* Rename Device Dialog */}
      <Dialog open={Boolean(renameDeviceModal)} onOpenChange={(o) => !o && setRenameDeviceModal(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-sm">Rename Connected Device</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <Label className="text-xs">Device Name</Label>
            <Input
              value={renameDeviceModal?.name || ""}
              onChange={(e) =>
                setRenameDeviceModal((p) => (p ? { ...p, name: e.target.value } : p))
              }
              className="h-8 text-xs"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setRenameDeviceModal(null)}>Cancel</Button>
            <Button
              size="sm"
              disabled={!renameDeviceModal?.name?.trim() || deviceMutation.isPending}
              onClick={() => {
                if (!renameDeviceModal) return;
                deviceMutation.mutate({
                  id: renameDeviceModal.deviceId,
                  body: { action: "rename_device", name: renameDeviceModal.name.trim() },
                });
              }}
            >
              Save Name
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename Account Label Dialog */}
      <Dialog open={Boolean(renameAccountModal)} onOpenChange={(o) => !o && setRenameAccountModal(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-sm">Edit MT5 Account Label</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <Label className="text-xs">Display Label</Label>
            <Input
              value={renameAccountModal?.label || ""}
              onChange={(e) =>
                setRenameAccountModal((p) => (p ? { ...p, label: e.target.value } : p))
              }
              placeholder="e.g. Maven 5K Main"
              className="h-8 text-xs"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setRenameAccountModal(null)}>Cancel</Button>
            <Button
              size="sm"
              disabled={deviceMutation.isPending}
              onClick={() => {
                if (!renameAccountModal) return;
                deviceMutation.mutate({
                  id: renameAccountModal.connectionId,
                  body: { action: "update_connection", accountLabel: renameAccountModal.label.trim() || null },
                });
              }}
            >
              Save Label
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Device Details Dialog */}
      <Dialog open={Boolean(inspectDeviceModal)} onOpenChange={(o) => !o && setInspectDeviceModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">{inspectDeviceModal?.name}</DialogTitle>
            <DialogDescription className="text-xs">Device security &amp; diagnostics</DialogDescription>
          </DialogHeader>
          {inspectDeviceModal && (
            <div className="space-y-2 text-xs">
              <div>Status: <strong className="uppercase">{inspectDeviceModal.status}</strong></div>
              <div>Machine ID: <code>{inspectDeviceModal.machineId || "—"}</code></div>
              <div>OS: {inspectDeviceModal.osVersion || "—"}</div>
              <div>Connector v{inspectDeviceModal.connectorVersion} (Schema {inspectDeviceModal.schemaVersion})</div>
              <div>Token Prefix: <code>{inspectDeviceModal.tokenPrefix}</code></div>
              <div>Last Heartbeat: {inspectDeviceModal.lastHeartbeatAt ? formatInstantInTimezone(inspectDeviceModal.lastHeartbeatAt, timezone) : "Never"}</div>
              {inspectDeviceModal.lastError && (
                <div className="p-2 rounded bg-loss/10 text-loss text-[11px]">{inspectDeviceModal.lastError}</div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button size="sm" onClick={() => setInspectDeviceModal(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke & Disconnect Device Confirmation */}
      <Dialog open={Boolean(revokeDeviceModal)} onOpenChange={(o) => !o && setRevokeDeviceModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm text-loss">Revoke &amp; Disconnect Device?</DialogTitle>
            <DialogDescription className="text-xs">
              Revoking <strong>{revokeDeviceModal?.name}</strong> invalidates its read-only token immediately and halts sync on that workstation. Previously imported trades, executions, and snapshots are preserved.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setRevokeDeviceModal(null)}>Cancel</Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={deviceMutation.isPending}
              onClick={() =>
                revokeDeviceModal &&
                deviceMutation.mutate({ id: revokeDeviceModal.id, body: { action: "revoke" } })
              }
            >
              Confirm Revoke
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unlink MT5 Account Confirmation */}
      <Dialog open={Boolean(unlinkModal)} onOpenChange={(o) => !o && setUnlinkModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Unlink MT5 Account?</DialogTitle>
            <DialogDescription className="text-xs">
              Unlinks <strong>{unlinkModal?.brokerCompany} #{unlinkModal?.accountLogin}</strong> from{" "}
              <strong>{unlinkModal?.account?.name}</strong> and pauses sync. All already-imported trades, executions, and journal notes remain untouched.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setUnlinkModal(null)}>Cancel</Button>
            <Button
              size="sm"
              disabled={deviceMutation.isPending}
              onClick={() =>
                unlinkModal &&
                deviceMutation.mutate({ id: unlinkModal.id, body: { action: "unlink_account" } })
              }
            >
              Unlink Account
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Explicit Destructive Delete Imported MT5 Data Dialog with Impact Preview */}
      <Dialog open={Boolean(deleteDataModal)} onOpenChange={(o) => !o && setDeleteDataModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm text-loss flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" />
              Delete Imported MT5 Data
            </DialogTitle>
            <DialogDescription className="text-xs">
              Permanently deletes synced trades, broker deals, pending orders, and snapshots imported from{" "}
              <strong>#{deleteDataModal?.conn?.accountLogin}</strong>. Manual trades are preserved.
            </DialogDescription>
          </DialogHeader>

          {deleteDataModal?.loading ? (
            <div className="py-4 text-center text-xs text-muted-foreground">Calculating impact...</div>
          ) : deleteDataModal?.preview ? (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg border border-loss/30 bg-loss/5 grid grid-cols-2 gap-1.5">
                <div>Synced Trades: <strong>{deleteDataModal.preview.linkedTradesCount}</strong></div>
                <div>Executions: <strong>{deleteDataModal.preview.tradeExecutionsCount}</strong></div>
                <div>MT5 Deals: <strong>{deleteDataModal.preview.mt5DealsCount}</strong></div>
                <div>MT5 Orders: <strong>{deleteDataModal.preview.mt5OrdersCount}</strong></div>
                <div>Open Positions: <strong>{deleteDataModal.preview.openPositionsCount}</strong></div>
                <div>Snapshots: <strong>{deleteDataModal.preview.equitySnapshotsCount}</strong></div>
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox
                  checked={deleteDataModal.removeConnection}
                  onCheckedChange={(v) =>
                    setDeleteDataModal((p) => (p ? { ...p, removeConnection: Boolean(v) } : p))
                  }
                />
                <span>Also remove this MT5 terminal connection entry</span>
              </label>

              <div className="space-y-1">
                <Label className="text-xs">
                  Type <code>DELETE MT5 DATA</code> to confirm
                </Label>
                <Input
                  value={deleteDataModal.confirmPhrase}
                  onChange={(e) =>
                    setDeleteDataModal((p) => (p ? { ...p, confirmPhrase: e.target.value } : p))
                  }
                  placeholder="DELETE MT5 DATA"
                  className="h-8 text-xs font-mono"
                />
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeleteDataModal(null)}>Cancel</Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={
                deleteDataModal?.loading ||
                deleteDataModal?.confirmPhrase.trim() !== "DELETE MT5 DATA" ||
                deviceMutation.isPending
              }
              onClick={() => {
                if (!deleteDataModal) return;
                deviceMutation.mutate({
                  id: deleteDataModal.conn.id,
                  body: {
                    action: "delete_imported_data",
                    confirmPhrase: deleteDataModal.confirmPhrase.trim(),
                    removeConnection: deleteDataModal.removeConnection,
                  },
                });
              }}
            >
              Permanently Delete Data
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Assign Prop Challenge Modal */}
      <Dialog open={Boolean(challengeModal)} onOpenChange={(o) => !o && setChallengeModal(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-sm">Assign Prop Challenge</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <Label className="text-xs">Prop Challenge Tracker</Label>
            <Select
              value={challengeModal?.challengeId || ""}
              onValueChange={(val) =>
                setChallengeModal((p) => (p ? { ...p, challengeId: val } : p))
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="Choose challenge..." />
              </SelectTrigger>
              <SelectContent>
                {propChallenges.map((pc: any) => (
                  <SelectItem key={pc.id} value={pc.id} className="text-xs">
                    {pc.name} ({pc.propFirm} · {pc.stage})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setChallengeModal(null)}>Cancel</Button>
            <Button
              size="sm"
              disabled={!challengeModal?.challengeId || deviceMutation.isPending}
              onClick={() => {
                if (!challengeModal) return;
                deviceMutation.mutate({
                  id: challengeModal.connectionId,
                  body: {
                    action: "assign_prop_challenge",
                    propChallengeId: challengeModal.challengeId,
                  },
                });
              }}
            >
              Assign &amp; Reconcile
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 6-Step Connection Wizard Dialog */}
      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" />
              <span>Connect MetaTrader 5 Terminal (Step {wizardStep} / 6)</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Native Windows read-only connector · Zero broker password storage.
            </DialogDescription>
          </DialogHeader>

          {wizardStep === 1 && (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2">
                <Shield className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Read-Only Guarantee:</strong> Syncs positions, orders, deals, snapshots, and symbol specs without <code>order_send()</code> or broker passwords.
                </div>
              </div>
              <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-1.5">
                <div className="font-semibold text-foreground">Windows Connector Location</div>
                <pre className="p-2 rounded bg-background border border-border overflow-x-auto text-[11px]">
{`connectors\\alphapips-mt5\\dist\\AlphaPipsMT5Connector\\AlphaPipsMT5Connector.exe`}
                </pre>
              </div>
              <DialogFooter>
                <Button onClick={() => setWizardStep(2)} size="sm">Next</Button>
              </DialogFooter>
            </div>
          )}

          {wizardStep === 2 && (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-1.5">
                <div className="font-semibold">Prepare MT5</div>
                <ul className="list-disc pl-4 space-y-1 text-muted-foreground">
                  <li>Open MetaTrader 5 on Windows and log into your account cleanly.</li>
                  <li>Run the connector once per workstation to discover all installed terminals.</li>
                </ul>
              </div>
              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => setWizardStep(1)}>Back</Button>
                <Button size="sm" onClick={() => setWizardStep(3)}>Next</Button>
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
                    <span className="font-semibold">Code (10 min expiry):</span>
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
                  <div className="font-semibold text-[11px]">Test DB Synthetic MT5 Adapter</div>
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
                    Simulate Connector Pair
                  </Button>
                </div>
              )}

              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => setWizardStep(2)}>Back</Button>
                <Button size="sm" onClick={async () => { await refetch(); setWizardStep(4); }}>
                  Next: Map Account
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
                <Label className="text-xs">Link to AlphaPips Account</Label>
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
                  Confirm Mapping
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
                    <SelectItem value="all" className="text-xs">All Available History</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={wizardAutoCreate} onCheckedChange={(v) => setWizardAutoCreate(Boolean(v))} />
                  <span>Auto-reconstruct AlphaPips trades</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={wizardImportPending} onCheckedChange={(v) => setWizardImportPending(Boolean(v))} />
                  <span>Track pending orders outside P&amp;L</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={wizardSyncPositions} onCheckedChange={(v) => setWizardSyncPositions(Boolean(v))} />
                  <span>Stream live positions &amp; intraday equity</span>
                </label>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Default Strategy (Optional)</Label>
                <Select value={wizardDefaultStrategyId} onValueChange={setWizardDefaultStrategyId}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none" className="text-xs">Leave blank</SelectItem>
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
                    Backfill complete: {wizardBackfillResult.acknowledgedCount} records,{" "}
                    {wizardBackfillResult.positionsReconstructed} position(s) reconstructed ({wizardBackfillResult.tradesCreated} new).
                  </p>
                ) : (
                  <p className="text-foreground">
                    Mapping &amp; initial backfill queued cleanly.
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
              Update your Windows connector with this token. Never share it publicly.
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
