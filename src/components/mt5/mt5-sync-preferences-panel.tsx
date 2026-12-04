"use client";

import { useEffect, useState } from "react";
import { Loader2, Save, SlidersHorizontal, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface Mt5SyncPreferencesPanelProps {
  connections: any[];
  strategies: any[];
  selectedConnId: string;
  onSelectConnId: (id: string) => void;
  onSavePreferences: (connectionId: string, body: Record<string, any>) => Promise<any>;
  isSaving: boolean;
}

const CADENCE_PRESETS = [
  {
    key: "realtime",
    label: "Real-time",
    hint: "2s pos · 5s hist",
    positionPollSec: 2,
    orderPollSec: 2,
    accountPollSec: 3,
    historyPollSec: 5,
    snapshotIntervalSec: 15,
  },
  {
    key: "balanced",
    label: "Balanced",
    hint: "5s pos · 15s hist",
    positionPollSec: 5,
    orderPollSec: 5,
    accountPollSec: 10,
    historyPollSec: 15,
    snapshotIntervalSec: 30,
  },
  {
    key: "low_overhead",
    label: "Low Overhead",
    hint: "15s pos · 60s hist",
    positionPollSec: 15,
    orderPollSec: 15,
    accountPollSec: 30,
    historyPollSec: 60,
    snapshotIntervalSec: 120,
  },
] as const;

export function Mt5SyncPreferencesPanel({
  connections,
  strategies,
  selectedConnId,
  onSelectConnId,
  onSavePreferences,
  isSaving,
}: Mt5SyncPreferencesPanelProps) {
  const conn = connections.find((c) => c.id === selectedConnId) || connections[0] || null;

  const [accountLabel, setAccountLabel] = useState("");
  const [positionPollSec, setPositionPollSec] = useState(3);
  const [orderPollSec, setOrderPollSec] = useState(3);
  const [accountPollSec, setAccountPollSec] = useState(5);
  const [historyPollSec, setHistoryPollSec] = useState(10);
  const [snapshotIntervalSec, setSnapshotIntervalSec] = useState(30);
  const [backfillRange, setBackfillRange] = useState("90d");

  const [syncLivePositions, setSyncLivePositions] = useState(true);
  const [importPendingOrders, setImportPendingOrders] = useState(true);
  const [autoImportHistorical, setAutoImportHistorical] = useState(true);
  const [autoCreateTrades, setAutoCreateTrades] = useState(true);
  const [importNonTradingOps, setImportNonTradingOps] = useState(true);
  const [defaultStrategyId, setDefaultStrategyId] = useState("__none");

  const [excludedSymbolsText, setExcludedSymbolsText] = useState("");
  const [excludedMagicsText, setExcludedMagicsText] = useState("");
  const [excludedCommentsText, setExcludedCommentsText] = useState("");

  const [notifAccountSwitch, setNotifAccountSwitch] = useState(true);
  const [notifGapRecovery, setNotifGapRecovery] = useState(true);
  const [notifDealRevision, setNotifDealRevision] = useState(true);
  const [notifUnmappedSymbol, setNotifUnmappedSymbol] = useState(true);

  useEffect(() => {
    if (!conn) return;
    setAccountLabel(conn.accountLabel || conn.accountName || "");
    setPositionPollSec(Number(conn.positionPollSec ?? 3));
    setOrderPollSec(Number(conn.orderPollSec ?? 3));
    setAccountPollSec(Number(conn.accountPollSec ?? 5));
    setHistoryPollSec(Number(conn.historyPollSec ?? 10));
    setSnapshotIntervalSec(Number(conn.snapshotIntervalSec ?? 30));
    setBackfillRange(String(conn.backfillRange || "90d"));

    setSyncLivePositions(conn.syncLivePositions !== false);
    setImportPendingOrders(conn.importPendingOrders !== false);
    setAutoImportHistorical(conn.autoImportHistorical !== false);
    setAutoCreateTrades(conn.autoCreateTrades !== false);
    setImportNonTradingOps(conn.importNonTradingOps !== false);
    setDefaultStrategyId(conn.defaultStrategyId || "__none");

    setExcludedSymbolsText(Array.isArray(conn.excludedSymbols) ? conn.excludedSymbols.join(", ") : "");
    setExcludedMagicsText(Array.isArray(conn.excludedMagicNumbers) ? conn.excludedMagicNumbers.join(", ") : "");
    setExcludedCommentsText(Array.isArray(conn.excludedComments) ? conn.excludedComments.join(", ") : "");

    const np = conn.notifications || {};
    setNotifAccountSwitch(np.accountSwitch !== false);
    setNotifGapRecovery(np.gapRecovery !== false);
    setNotifDealRevision(np.dealRevision !== false);
    setNotifUnmappedSymbol(np.unmappedSymbol !== false);
  }, [conn?.id]);

  if (!conn) {
    return (
      <Card>
        <CardContent className="p-6 text-center text-xs text-muted-foreground">
          Pair and map an MT5 trading account first to configure synchronization preferences.
        </CardContent>
      </Card>
    );
  }

  const splitCsv = (raw: string) =>
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const clampInt = (val: number, min: number, max: number) =>
    Math.max(min, Math.min(max, Math.round(Number.isFinite(val) ? val : min)));

  const handleSave = async () => {
    await onSavePreferences(conn.id, {
      action: "update_connection",
      accountLabel: accountLabel.trim() || null,
      positionPollSec: clampInt(positionPollSec, 2, 60),
      orderPollSec: clampInt(orderPollSec, 2, 60),
      accountPollSec: clampInt(accountPollSec, 3, 120),
      historyPollSec: clampInt(historyPollSec, 5, 300),
      snapshotIntervalSec: clampInt(snapshotIntervalSec, 15, 600),
      backfillRange,
      syncLivePositions,
      importPendingOrders,
      autoImportHistorical,
      autoCreateTrades,
      importNonTradingOps,
      defaultStrategyId: defaultStrategyId === "__none" ? null : defaultStrategyId,
      excludedSymbols: splitCsv(excludedSymbolsText).map((s) => s.toUpperCase()),
      excludedMagicNumbers: splitCsv(excludedMagicsText),
      excludedComments: splitCsv(excludedCommentsText),
      notifications: {
        accountSwitch: notifAccountSwitch,
        gapRecovery: notifGapRecovery,
        dealRevision: notifDealRevision,
        unmappedSymbol: notifUnmappedSymbol,
      },
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-primary" />
          <CardTitle className="text-base">Synchronization Preferences</CardTitle>
        </div>

        {connections.length > 1 && (
          <Select value={conn.id} onValueChange={onSelectConnId}>
            <SelectTrigger className="h-8 w-full sm:w-64 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {connections.map((c) => (
                <SelectItem key={c.id} value={c.id} className="text-xs">
                  {c.accountLabel || `${c.brokerCompany} · #${c.accountLogin}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </CardHeader>

      <CardContent className="space-y-5 text-xs">
        <div className="grid sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label className="text-xs">Account Display Label</Label>
            <Input
              value={accountLabel}
              onChange={(e) => setAccountLabel(e.target.value)}
              placeholder={`${conn.brokerCompany} #${conn.accountLogin}`}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Default Strategy for New Synced Trades</Label>
            <Select value={defaultStrategyId} onValueChange={setDefaultStrategyId}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none" className="text-xs">Leave blank</SelectItem>
                {strategies.map((s) => (
                  <SelectItem key={s.id} value={s.id} className="text-xs">
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Cadence Presets + Bounded Custom Intervals */}
        <div className="space-y-2.5 pt-2 border-t border-border/60">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <Label className="text-xs font-semibold flex items-center gap-1.5">
              <Zap className="h-3.5 w-3.5 text-primary" /> Polling &amp; Snapshot Cadence
            </Label>
            <div className="flex items-center gap-1.5 flex-wrap">
              {CADENCE_PRESETS.map((p) => {
                const active =
                  positionPollSec === p.positionPollSec &&
                  historyPollSec === p.historyPollSec &&
                  snapshotIntervalSec === p.snapshotIntervalSec;
                return (
                  <Button
                    key={p.key}
                    type="button"
                    size="sm"
                    variant={active ? "default" : "outline"}
                    onClick={() => {
                      setPositionPollSec(p.positionPollSec);
                      setOrderPollSec(p.orderPollSec);
                      setAccountPollSec(p.accountPollSec);
                      setHistoryPollSec(p.historyPollSec);
                      setSnapshotIntervalSec(p.snapshotIntervalSec);
                    }}
                    className={cn("h-7 text-[11px] px-2.5")}
                  >
                    {p.label} ({p.hint})
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Positions (2–60s)</Label>
              <Input
                type="number"
                min={2}
                max={60}
                value={positionPollSec}
                onChange={(e) => setPositionPollSec(Number(e.target.value))}
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Orders (2–60s)</Label>
              <Input
                type="number"
                min={2}
                max={60}
                value={orderPollSec}
                onChange={(e) => setOrderPollSec(Number(e.target.value))}
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Account (3–120s)</Label>
              <Input
                type="number"
                min={3}
                max={120}
                value={accountPollSec}
                onChange={(e) => setAccountPollSec(Number(e.target.value))}
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">History (5–300s)</Label>
              <Input
                type="number"
                min={5}
                max={300}
                value={historyPollSec}
                onChange={(e) => setHistoryPollSec(Number(e.target.value))}
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Snapshots (15–600s)</Label>
              <Input
                type="number"
                min={15}
                max={600}
                value={snapshotIntervalSec}
                onChange={(e) => setSnapshotIntervalSec(Number(e.target.value))}
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Backfill Range</Label>
              <Select value={backfillRange} onValueChange={setBackfillRange}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="30d" className="text-xs">30 Days</SelectItem>
                  <SelectItem value="90d" className="text-xs">90 Days</SelectItem>
                  <SelectItem value="180d" className="text-xs">180 Days</SelectItem>
                  <SelectItem value="365d" className="text-xs">365 Days</SelectItem>
                  <SelectItem value="all" className="text-xs">All History</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {/* Category Toggles */}
        <div className="space-y-2 pt-2 border-t border-border/60">
          <Label className="text-xs font-semibold">Synchronized Data Categories</Label>
          <div className="grid sm:grid-cols-2 gap-2.5">
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer">
              <Checkbox checked={syncLivePositions} onCheckedChange={(v) => setSyncLivePositions(Boolean(v))} />
              <span>Live Open Positions &amp; Equity Updates</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer">
              <Checkbox checked={importPendingOrders} onCheckedChange={(v) => setImportPendingOrders(Boolean(v))} />
              <span>Pending Limit/Stop Orders (Outside P&amp;L)</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer">
              <Checkbox checked={autoImportHistorical} onCheckedChange={(v) => setAutoImportHistorical(Boolean(v))} />
              <span>Historical Orders &amp; Execution Deals</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer">
              <Checkbox checked={autoCreateTrades} onCheckedChange={(v) => setAutoCreateTrades(Boolean(v))} />
              <span>Auto-Reconstruct AlphaPips Trades</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer sm:col-span-2">
              <Checkbox checked={importNonTradingOps} onCheckedChange={(v) => setImportNonTradingOps(Boolean(v))} />
              <span>Import Non-Trading Balance Operations (Deposits, Withdrawals, Credits)</span>
            </label>
          </div>
        </div>

        {/* Future Sync Filters / Exclusions */}
        <div className="space-y-2 pt-2 border-t border-border/60">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs font-semibold">Future Sync Exclusions (Optional)</Label>
            <Badge variant="outline" className="text-[10px]">Comma-separated</Badge>
          </div>
          <div className="grid sm:grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Excluded Symbols</Label>
              <Input
                value={excludedSymbolsText}
                onChange={(e) => setExcludedSymbolsText(e.target.value)}
                placeholder="e.g. BTCUSD, US30"
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Excluded Magic Numbers</Label>
              <Input
                value={excludedMagicsText}
                onChange={(e) => setExcludedMagicsText(e.target.value)}
                placeholder="e.g. 90123, 550"
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Excluded Comment Filters</Label>
              <Input
                value={excludedCommentsText}
                onChange={(e) => setExcludedCommentsText(e.target.value)}
                placeholder="e.g. test_ea"
                className="h-8 text-xs"
              />
            </div>
          </div>
        </div>

        {/* Notification Preferences */}
        <div className="space-y-2 pt-2 border-t border-border/60">
          <Label className="text-xs font-semibold">Alert Notifications</Label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={notifAccountSwitch} onCheckedChange={(v) => setNotifAccountSwitch(Boolean(v))} />
              <span>Account Switch</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={notifGapRecovery} onCheckedChange={(v) => setNotifGapRecovery(Boolean(v))} />
              <span>Gap Recovery</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={notifDealRevision} onCheckedChange={(v) => setNotifDealRevision(Boolean(v))} />
              <span>Deal Revision</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={notifUnmappedSymbol} onCheckedChange={(v) => setNotifUnmappedSymbol(Boolean(v))} />
              <span>Unmapped Symbol</span>
            </label>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <Button size="sm" onClick={handleSave} disabled={isSaving} className="gap-1.5">
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Sync Preferences
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
