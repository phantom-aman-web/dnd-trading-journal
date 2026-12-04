import type { Mt5ConnectionStatus } from "./types";

export interface Mt5CompletenessReport {
  scorePct: number;
  effectiveStatus: Mt5ConnectionStatus;
  staleReasons: string[];
  breakdown: Array<{
    key: string;
    label: string;
    weightPct: number;
    earnedPct: number;
    status: "complete" | "partial" | "missing";
    detail: string;
  }>;
}

export function evaluateMt5ConnectionCompleteness(params: {
  connection: any;
  device: any;
  equitySnapshotCount: number;
  unmappedSpecsCount: number;
  totalSpecsCount: number;
  tradesMissingInitialRiskCount: number;
  totalSyncedTradesCount: number;
  openGapCount: number;
  now?: Date;
}): Mt5CompletenessReport {
  const { connection: c, device } = params;
  const now = params.now ?? new Date();
  const staleReasons: string[] = [];

  // Determine honest live status (never show green connected when heartbeat/data is old!)
  let effectiveStatus: Mt5ConnectionStatus = c.connectionStatus;
  const lastHbMs = c.lastHeartbeatAt ? new Date(c.lastHeartbeatAt).getTime() : 0;
  const hbAgeSec = lastHbMs > 0 ? Math.max(0, Math.floor((now.getTime() - lastHbMs) / 1000)) : Infinity;

  if (device?.status === "revoked" || c.identityStatus === "revoked") {
    effectiveStatus = "auth_expired";
    staleReasons.push("Device authorization has been revoked.");
  } else if (c.identityStatus === "switched_paused" || c.connectionStatus === "wrong_account") {
    effectiveStatus = "wrong_account";
    staleReasons.push("Logged-in MT5 account does not match confirmed AlphaPips mapping.");
  } else if (c.syncPaused) {
    effectiveStatus = "sync_paused";
  } else if (c.identityStatus !== "confirmed" || !c.accountId) {
    effectiveStatus = "pairing_required";
    staleReasons.push("Account mapping confirmation required.");
  } else if (c.connectionStatus === "mt5_disconnected") {
    effectiveStatus = "mt5_disconnected";
    staleReasons.push("MT5 terminal is disconnected from the broker server.");
  } else if (hbAgeSec > 180) {
    effectiveStatus = "connector_offline";
    staleReasons.push(`Connector heartbeat stale (${Number.isFinite(hbAgeSec) ? `${hbAgeSec}s` : "never"} since last ping).`);
  } else if (c.lastError) {
    effectiveStatus = "error";
    staleReasons.push(c.lastError);
  } else {
    const lastUploadMs = c.lastSuccessfulUploadAt ? new Date(c.lastSuccessfulUploadAt).getTime() : 0;
    const uploadAgeSec = lastUploadMs > 0 ? Math.floor((now.getTime() - lastUploadMs) / 1000) : Infinity;
    if (uploadAgeSec > Math.max(180, (c.accountPollSec || 5) * 20) && c.connectionStatus === "up_to_date") {
      effectiveStatus = "data_stale";
      staleReasons.push(`Account telemetry is stale (${uploadAgeSec}s old).`);
    }
  }

  const identityOk = c.identityStatus === "confirmed" && Boolean(c.accountId);
  const freshnessOk =
    effectiveStatus === "up_to_date" ||
    effectiveStatus === "connected" ||
    effectiveStatus === "synchronizing" ||
    effectiveStatus === "backfill_in_progress";
  const backfillDone = Boolean(c.lastBackfillAt) && params.openGapCount === 0;
  const backfillPartial = Boolean(c.lastDealSyncAt) && (!c.lastBackfillAt || params.openGapCount > 0);

  const equityCoverageOk = params.equitySnapshotCount >= 3;
  const equityPartial = params.equitySnapshotCount > 0 && params.equitySnapshotCount < 3;

  const symbolsOk = params.totalSpecsCount > 0 && params.unmappedSpecsCount === 0;
  const symbolsPartial = params.totalSpecsCount > 0 && params.unmappedSpecsCount < params.totalSpecsCount;

  const initialRiskRatio =
    params.totalSyncedTradesCount === 0
      ? 1
      : (params.totalSyncedTradesCount - params.tradesMissingInitialRiskCount) / params.totalSyncedTradesCount;

  const breakdown: Mt5CompletenessReport["breakdown"] = [
    {
      key: "identity",
      label: "Account Identity & Binding",
      weightPct: 15,
      earnedPct: identityOk ? 15 : 0,
      status: identityOk ? "complete" : "missing",
      detail: identityOk
        ? `Confirmed #${c.accountLogin} on ${c.serverName}`
        : "Confirm MT5 account mapping to enable synchronization",
    },
    {
      key: "freshness",
      label: "Connector & Terminal Health",
      weightPct: 15,
      earnedPct: freshnessOk ? 15 : effectiveStatus === "data_stale" ? 7 : 0,
      status: freshnessOk ? "complete" : effectiveStatus === "data_stale" ? "partial" : "missing",
      detail: freshnessOk ? "Live polling healthy" : staleReasons[0] || `Status: ${effectiveStatus}`,
    },
    {
      key: "history",
      label: "Historical Deal & Order Coverage",
      weightPct: 25,
      earnedPct: backfillDone ? 25 : backfillPartial ? 14 : 0,
      status: backfillDone ? "complete" : backfillPartial ? "partial" : "missing",
      detail: backfillDone
        ? `History synced (${c.earliestHistoryAt ? new Date(c.earliestHistoryAt).toISOString().slice(0, 10) : "latest"})`
        : params.openGapCount > 0
          ? `${params.openGapCount} incomplete/interrupted historical period(s) flagged`
          : "Run initial history backfill to cover prior broker deals",
    },
    {
      key: "snapshots",
      label: "Intraday Equity Snapshot Coverage",
      weightPct: 20,
      earnedPct: equityCoverageOk ? 20 : equityPartial ? 10 : 0,
      status: equityCoverageOk ? "complete" : equityPartial ? "partial" : "missing",
      detail: `${params.equitySnapshotCount} verified snapshot(s) persisted`,
    },
    {
      key: "symbols",
      label: "Instrument Specification Coverage",
      weightPct: 15,
      earnedPct: symbolsOk ? 15 : symbolsPartial ? 8 : 0,
      status: symbolsOk ? "complete" : symbolsPartial ? "partial" : "missing",
      detail:
        params.unmappedSpecsCount > 0
          ? `${params.unmappedSpecsCount} broker symbol(s) require explicit mapping`
          : params.totalSpecsCount > 0
            ? `${params.totalSpecsCount} broker symbol spec(s) verified`
            : "Awaiting broker symbol specifications",
    },
    {
      key: "initial_risk",
      label: "Initial Protective Stop Observation",
      weightPct: 10,
      earnedPct: Math.round(10 * initialRiskRatio),
      status:
        initialRiskRatio >= 0.99 ? "complete" : initialRiskRatio > 0 ? "partial" : "missing",
      detail:
        params.totalSyncedTradesCount === 0
          ? "No closed MT5 trades synced yet"
          : `${params.totalSyncedTradesCount - params.tradesMissingInitialRiskCount}/${params.totalSyncedTradesCount} trades have verified Initial Risk Snapshot`,
    },
  ];

  const scorePct = Math.min(
    100,
    breakdown.reduce((sum, item) => sum + item.earnedPct, 0),
  );

  return { scorePct, effectiveStatus, staleReasons, breakdown };
}
