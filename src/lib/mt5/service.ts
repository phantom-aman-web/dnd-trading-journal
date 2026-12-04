import crypto from "crypto";
import { db } from "@/lib/db";
import { invalidateCache } from "@/lib/server-cache";
import { audit } from "@/lib/audit";
import { reconcilePropChallengesForAccount } from "@/lib/prop-reconciliation";
import { triggerChallengeRuleAlertsForAccount } from "@/lib/prop-simulator-engine";
import { isRealizedChallengeTrade } from "@/lib/prop-firm-engine";
import { hasUnverifiedEconomics, parseInitialRiskSnapshot } from "@/lib/instrument-bridge";
import {
  buildAccountIdentityKey,
  computeTerminalHash,
  type Mt5ConnectionStatus,
  type Mt5DealInput,
  type Mt5IngestBatchInput,
  type Mt5OpenPositionInput,
  type Mt5OrderInput,
} from "./types";
import {
  assertNoTradingExecutionOrPasswordPayload,
  assertReadOnlyMt5Scopes,
  assertSupportedSchemaVersion,
  checkMt5RateLimit,
  generateMt5DeviceCredentials,
  generateMt5PairingCode,
  maskSecretPrefix,
  normalizePairingCode,
  sha256Hex,
} from "./security";
import { upsertMt5SymbolSpecs } from "./symbol-mapper";
import {
  classifyBalanceDirection,
  classifyMt5Deal,
  computeMt5DealDigest,
  isMt5DealExcluded,
  reconstructMt5PositionsForConnection,
  type ConnectionSyncPolicy,
} from "./trade-reconstructor";

/**
 * AlphaPips — Native MT5 Integration Service
 *
 * Orchestrates device pairing, credential rotation/revocation, multi-terminal
 * identity verification, idempotent ingestion, account snapshots, backfill
 * progress, completeness scoring, notifications, and Prop Challenge reconciliation.
 */

import {
  evaluateMt5ConnectionCompleteness,
  type Mt5CompletenessReport,
} from "./health";

export { evaluateMt5ConnectionCompleteness, type Mt5CompletenessReport };

function parseJsonArray<T = string>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObj(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export interface Mt5NotificationPrefs {
  accountSwitch?: boolean;
  gapRecovery?: boolean;
  dealRevision?: boolean;
  unmappedSymbol?: boolean;
}

export interface Mt5SyncMeta {
  lastTerminalPollAt?: string | null;
  lastUploadAttemptAt?: string | null;
  lastUploadError?: string | null;
  lastPropReconcileAt?: string | null;
  accountLabel?: string | null;
  importNonTradingOps?: boolean;
  notifications?: Mt5NotificationPrefs;
}

export function readSyncMeta(ownershipPolicyJson: string | null | undefined): Mt5SyncMeta {
  const obj = parseJsonObj(ownershipPolicyJson);
  const raw = obj?._syncMeta;
  return raw && typeof raw === "object" ? raw : {};
}

export function mergeOwnershipWithSyncMeta(
  ownershipPolicyJson: string | null | undefined,
  patch: Partial<Mt5SyncMeta>,
  ownershipPatch?: Record<string, any>,
): string {
  const obj = parseJsonObj(ownershipPolicyJson);
  const prevMeta = obj?._syncMeta && typeof obj._syncMeta === "object" ? obj._syncMeta : {};
  const nextMeta: Record<string, any> = { ...prevMeta };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) {
      nextMeta[k] = v;
    }
  }
  return JSON.stringify({
    ...obj,
    ...(ownershipPatch || {}),
    _syncMeta: nextMeta,
  });
}

async function emitMt5NotificationOnce(params: {
  userId: string;
  category?: "trading" | "journal" | "system";
  title: string;
  body: string;
  dedupHours?: number;
}) {
  const since = new Date(Date.now() - (params.dedupHours ?? 6) * 3_600_000);
  const existing = await db.notification.findFirst({
    where: {
      userId: params.userId,
      title: params.title,
      createdAt: { gte: since },
    },
    select: { id: true },
  });
  if (existing) return null;
  return db.notification.create({
    data: {
      userId: params.userId,
      category: params.category ?? "trading",
      title: params.title,
      body: params.body,
    },
  });
}

export async function createMt5PairingCode(userId: string, label?: string | null) {
  const rate = checkMt5RateLimit(`mt5:pair:create:${userId}`, 15, 60_000);
  if (!rate.allowed) {
    throw new Error(`Too many pairing code requests. Retry in ${rate.retryAfterSec}s.`);
  }

  const { code, codeHash, codePrefix } = generateMt5PairingCode();
  const expiresAt = new Date(Date.now() + 10 * 60_000); // 10 minutes

  // Expire old unused codes for cleanliness
  await db.mt5PairingCode.deleteMany({
    where: {
      userId,
      usedAt: null,
      expiresAt: { lt: new Date() },
    },
  });

  const record = await db.mt5PairingCode.create({
    data: {
      userId,
      codeHash,
      codePrefix,
      label: label?.trim() || null,
      expiresAt,
    },
  });

  await audit("mt5.pairing_code_created", "mt5PairingCode", record.id, {
    codePrefix,
    expiresAt: expiresAt.toISOString(),
  });

  return {
    id: record.id,
    pairingCode: code,
    codePrefix,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function redeemMt5PairingCode(params: {
  pairingCode: string;
  deviceName: string;
  machineId?: string | null;
  osVersion?: string | null;
  connectorVersion: string;
  schemaVersion: string;
  requestedScopes: string[];
  terminals: Array<{
    terminal: {
      terminalPath: string;
      terminalHash?: string;
      terminalBuild?: string | null;
      terminalVersion?: string | null;
      connected?: boolean;
    };
    account?: {
      brokerCompany: string;
      serverName: string;
      accountLogin: string;
      accountName?: string | null;
      accountMode?: "demo" | "contest" | "real";
      marginMode?: "netting" | "hedging";
      currency?: string;
      leverage?: number | null;
      fifoFlag?: boolean | null;
      tradeAllowed?: boolean | null;
      investorMode?: boolean | null;
    } | null;
  }>;
  ipAddress?: string | null;
}) {
  const schemaCheck = assertSupportedSchemaVersion(params.schemaVersion);
  if (!schemaCheck.supported) {
    throw new Error(schemaCheck.reason);
  }

  const scopeCheck = assertReadOnlyMt5Scopes(params.requestedScopes);
  if (!scopeCheck.valid) {
    throw new Error(
      `Permission denied: scope "${scopeCheck.rejectedScope}" is forbidden. AlphaPips MT5 connector is strictly read-only.`,
    );
  }

  const normalizedCode = normalizePairingCode(params.pairingCode);
  const ipRate = checkMt5RateLimit(`mt5:pair:redeem:${params.ipAddress || "local"}`, 20, 60_000);
  if (!ipRate.allowed) {
    throw new Error(`Rate limit exceeded. Retry in ${ipRate.retryAfterSec}s.`);
  }

  const codeHash = sha256Hex(normalizedCode);
  const pairing = await db.mt5PairingCode.findUnique({ where: { codeHash } });

  if (!pairing) {
    throw new Error("Invalid pairing code.");
  }
  if (pairing.usedAt) {
    throw new Error("Pairing code has already been used.");
  }
  if (pairing.expiresAt.getTime() <= Date.now()) {
    throw new Error("Pairing code has expired. Generate a new code in AlphaPips Settings.");
  }
  if (pairing.attempts >= 5) {
    throw new Error("Pairing code locked due to excessive attempts.");
  }

  const creds = generateMt5DeviceCredentials();
  const expiresAt = new Date(Date.now() + 365 * 86_400_000);

  const result = await db.$transaction(async (tx) => {
    // Atomic single-use claim check
    const claimed = await tx.mt5PairingCode.updateMany({
      where: {
        id: pairing.id,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: {
        usedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) {
      throw new Error("Pairing code already claimed or expired.");
    }

    const device = await tx.mt5Device.create({
      data: {
        userId: pairing.userId,
        name: params.deviceName,
        machineId: params.machineId ?? null,
        osVersion: params.osVersion ?? null,
        connectorVersion: params.connectorVersion,
        schemaVersion: params.schemaVersion,
        tokenHash: creds.tokenHash,
        tokenPrefix: creds.tokenPrefix,
        signingSecretEnc: creds.signingSecretEnc,
        signingSecretIv: creds.signingSecretIv,
        signingSecretTag: creds.signingSecretTag,
        signingKeyHash: creds.signingKeyHash,
        tokenExpiresAt: expiresAt,
        status: "online",
        readOnlyVerified: true,
        lastHeartbeatAt: new Date(),
        lastIp: params.ipAddress ?? null,
      },
    });

    await tx.mt5PairingCode.update({
      where: { id: pairing.id },
      data: { usedByDeviceId: device.id },
    });

    const connections: any[] = [];
    for (const item of params.terminals) {
      const termHash = item.terminal.terminalHash || computeTerminalHash(item.terminal.terminalPath);
      const acct = item.account;
      const identityKey = acct
        ? buildAccountIdentityKey({
            brokerCompany: acct.brokerCompany,
            serverName: acct.serverName,
            accountLogin: acct.accountLogin,
          })
        : `uninitialized|unknown|${termHash}`;

      const conn = await tx.mt5TerminalConnection.create({
        data: {
          userId: pairing.userId,
          deviceId: device.id,
          terminalPath: item.terminal.terminalPath,
          terminalHash: termHash,
          terminalBuild: item.terminal.terminalBuild ?? null,
          terminalVersion: item.terminal.terminalVersion ?? null,
          brokerCompany: acct?.brokerCompany ?? "Uninitialized Terminal",
          serverName: acct?.serverName ?? "Pending",
          accountLogin: acct?.accountLogin ?? "Pending",
          accountName: acct?.accountName ?? null,
          accountMode: acct?.accountMode ?? "demo",
          marginMode: acct?.marginMode ?? "hedging",
          currency: (acct?.currency || "USD").toUpperCase(),
          leverage: acct?.leverage ?? null,
          fifoFlag: acct?.fifoFlag ?? null,
          tradeAllowed: acct?.tradeAllowed ?? null,
          investorMode: acct?.investorMode ?? null,
          expectedIdentityKey: identityKey,
          identityStatus: "pending_mapping",
          connectionStatus: item.terminal.connected === false ? "mt5_disconnected" : "pairing_required",
          lastHeartbeatAt: new Date(),
        },
      });
      connections.push(conn);
    }

    return { device, connections };
  });

  await audit("mt5.device_paired", "mt5Device", result.device.id, {
    userId: pairing.userId,
    terminalCount: result.connections.length,
    readOnlyVerified: true,
  });

  return {
    deviceId: result.device.id,
    deviceToken: creds.deviceToken,
    tokenPrefix: creds.tokenPrefix,
    signingSecret: creds.signingSecret,
    tokenExpiresAt: expiresAt.toISOString(),
    readOnlyVerified: true,
    connections: result.connections.map((c) => ({
      id: c.id,
      terminalPath: c.terminalPath,
      terminalHash: c.terminalHash,
      brokerCompany: c.brokerCompany,
      serverName: c.serverName,
      accountLogin: c.accountLogin,
      currency: c.currency,
      leverage: c.leverage,
      identityStatus: c.identityStatus,
      connectionStatus: c.connectionStatus,
      accountId: c.accountId,
    })),
  };
}

export async function rotateMt5DeviceToken(userId: string, deviceId: string) {
  const existing = await db.mt5Device.findFirst({
    where: { id: deviceId, userId },
  });
  if (!existing || existing.status === "revoked") {
    throw new Error("MT5 device not found or already revoked.");
  }

  const creds = generateMt5DeviceCredentials();
  const expiresAt = new Date(Date.now() + 365 * 86_400_000);
  await db.mt5Device.update({
    where: { id: deviceId },
    data: {
      tokenHash: creds.tokenHash,
      tokenPrefix: creds.tokenPrefix,
      signingSecretEnc: creds.signingSecretEnc,
      signingSecretIv: creds.signingSecretIv,
      signingSecretTag: creds.signingSecretTag,
      signingKeyHash: creds.signingKeyHash,
      tokenLastRotatedAt: new Date(),
      tokenExpiresAt: expiresAt,
    },
  });

  await audit("mt5.device_token_rotated", "mt5Device", deviceId, { tokenPrefix: creds.tokenPrefix });
  return {
    deviceId,
    deviceToken: creds.deviceToken,
    tokenPrefix: creds.tokenPrefix,
    signingSecret: creds.signingSecret,
    tokenExpiresAt: expiresAt.toISOString(),
  };
}

export async function revokeMt5Device(userId: string, deviceId: string) {
  const existing = await db.mt5Device.findFirst({
    where: { id: deviceId, userId },
  });
  if (!existing) throw new Error("MT5 device not found.");

  await db.$transaction(async (tx) => {
    await tx.mt5Device.update({
      where: { id: deviceId },
      data: {
        status: "revoked",
        revokedAt: new Date(),
        tokenHash: `revoked_${crypto.randomBytes(16).toString("hex")}`,
      },
    });
    await tx.mt5TerminalConnection.updateMany({
      where: { deviceId, userId },
      data: {
        identityStatus: "revoked",
        connectionStatus: "auth_expired",
        syncEnabled: false,
      },
    });
  });

  await audit("mt5.device_revoked", "mt5Device", deviceId, {});
  invalidateCache(`accounts:${userId}`);
  invalidateCache(`trades:${userId}`);
  return { revoked: true };
}

export async function renameMt5Device(userId: string, deviceId: string, name: string) {
  const trimmed = name.trim().slice(0, 80);
  if (!trimmed) throw new Error("Device name cannot be empty.");
  const existing = await db.mt5Device.findFirst({
    where: { id: deviceId, userId },
  });
  if (!existing) throw new Error("MT5 device not found.");

  const updated = await db.mt5Device.update({
    where: { id: existing.id },
    data: { name: trimmed },
    select: {
      id: true,
      name: true,
      status: true,
      connectorVersion: true,
      tokenPrefix: true,
      lastHeartbeatAt: true,
    },
  });
  await audit("mt5.device_renamed", "mt5Device", existing.id, { name: trimmed });
  return { device: updated };
}

export async function setMt5DevicePaused(userId: string, deviceId: string, paused: boolean) {
  const existing = await db.mt5Device.findFirst({
    where: { id: deviceId, userId },
  });
  if (!existing || existing.status === "revoked") {
    throw new Error("MT5 device not found or revoked.");
  }

  await db.$transaction(async (tx) => {
    const conns = await tx.mt5TerminalConnection.findMany({
      where: { deviceId: existing.id, userId, identityStatus: { not: "revoked" } },
      select: { id: true, identityStatus: true },
    });
    for (const c of conns) {
      await tx.mt5TerminalConnection.update({
        where: { id: c.id },
        data: {
          syncPaused: paused,
          connectionStatus: paused
            ? "sync_paused"
            : c.identityStatus === "confirmed"
              ? "connected"
              : "pairing_required",
        },
      });
    }
  });
  await audit("mt5.device_pause_toggled", "mt5Device", existing.id, { paused });
  invalidateCache(`accounts:${userId}`);
  return { deviceId: existing.id, paused };
}

export async function unlinkMt5ConnectionAccount(userId: string, connectionId: string) {
  const conn = await db.mt5TerminalConnection.findFirst({
    where: { id: connectionId, userId },
  });
  if (!conn) throw new Error("MT5 terminal connection not found.");

  const updated = await db.mt5TerminalConnection.update({
    where: { id: conn.id },
    data: {
      accountId: null,
      syncEnabled: false,
      syncPaused: true,
      identityStatus: "pending_mapping",
      connectionStatus: "pairing_required",
      detectedMismatchJson: null,
    },
  });

  await audit("mt5.connection_unlinked", "mt5TerminalConnection", conn.id, {
    previousAccountId: conn.accountId,
    preservedHistory: true,
  });
  invalidateCache(`accounts:${userId}`);
  invalidateCache(`trades:${userId}`);
  invalidateCache(`prop-challenges:${userId}`);
  return { connection: updated, preservedHistory: true };
}

export async function previewDeleteMt5ConnectionData(userId: string, connectionId: string) {
  const conn = await db.mt5TerminalConnection.findFirst({
    where: { id: connectionId, userId },
    include: {
      account: { select: { id: true, name: true } },
    },
  });
  if (!conn) throw new Error("MT5 terminal connection not found.");

  const [
    linkedTradesCount,
    tradeExecutionsCount,
    mt5DealsCount,
    mt5OrdersCount,
    openPositionsCount,
    equitySnapshotsCount,
    affectedPropChallengesCount,
  ] = await Promise.all([
    db.trade.count({ where: { userId, externalConnectionId: conn.id } }),
    db.tradeExecution.count({
      where: { trade: { userId, externalConnectionId: conn.id } },
    }),
    db.mt5ExecutionDeal.count({ where: { userId, connectionId: conn.id } }),
    db.mt5OrderRecord.count({ where: { userId, connectionId: conn.id } }),
    db.mt5OpenPosition.count({ where: { userId, connectionId: conn.id } }),
    db.accountEquitySnapshot.count({ where: { userId, connectionId: conn.id } }),
    conn.accountId
      ? db.propChallenge.count({ where: { userId, accountId: conn.accountId } })
      : Promise.resolve(0),
  ]);

  return {
    connectionId: conn.id,
    brokerCompany: conn.brokerCompany,
    accountLogin: conn.accountLogin,
    accountName: conn.account?.name ?? null,
    linkedTradesCount,
    tradeExecutionsCount,
    mt5DealsCount,
    mt5OrdersCount,
    openPositionsCount,
    equitySnapshotsCount,
    affectedPropChallengesCount,
  };
}

export async function deleteMt5ConnectionImportedData(params: {
  userId: string;
  connectionId: string;
  removeConnection?: boolean;
}) {
  const conn = await db.mt5TerminalConnection.findFirst({
    where: { id: params.connectionId, userId: params.userId },
  });
  if (!conn) throw new Error("MT5 terminal connection not found.");

  const affectedAccountId = conn.accountId;

  const summary = await db.$transaction(async (tx) => {
    const importedTrades = await tx.trade.findMany({
      where: { userId: params.userId, externalConnectionId: conn.id },
      select: { id: true },
    });
    const importedTradeIds = importedTrades.map((t) => t.id);

    const deletedLinks = await tx.mt5BrokerTradeLink.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });
    const deletedDeals = await tx.mt5ExecutionDeal.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });
    const deletedOrders = await tx.mt5OrderRecord.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });
    const deletedOpenPos = await tx.mt5OpenPosition.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });
    const deletedSnapshots = await tx.accountEquitySnapshot.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });
    await tx.mt5SymbolSpec.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });
    await tx.mt5IngestionBatch.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });
    await tx.mt5BackfillRun.deleteMany({
      where: { userId: params.userId, connectionId: conn.id },
    });

    let deletedTradesCount = 0;
    if (importedTradeIds.length > 0) {
      await tx.tradeExecution.deleteMany({
        where: { tradeId: { in: importedTradeIds } },
      });
      const delT = await tx.trade.deleteMany({
        where: { userId: params.userId, id: { in: importedTradeIds } },
      });
      deletedTradesCount = delT.count;
    }

    if (params.removeConnection) {
      await tx.mt5TerminalConnection.delete({ where: { id: conn.id } });
    } else {
      await tx.mt5TerminalConnection.update({
        where: { id: conn.id },
        data: {
          accountId: null,
          syncEnabled: false,
          syncPaused: true,
          identityStatus: "pending_mapping",
          connectionStatus: "pairing_required",
          lastAccountSyncAt: null,
          lastPositionSyncAt: null,
          lastPendingOrderSyncAt: null,
          lastOrderHistorySyncAt: null,
          lastDealSyncAt: null,
          lastBackfillAt: null,
          lastSuccessfulUploadAt: null,
          lastDealCursorAt: null,
          lastDealTicketCursor: null,
          lastOrderCursorAt: null,
          lastOrderTicketCursor: null,
          earliestHistoryAt: null,
          latestHistoryAt: null,
          lastBalanceCents: null,
          lastEquityCents: null,
          lastCreditCents: null,
          lastFloatingPnlCents: null,
          lastMarginUsedCents: null,
          lastFreeMarginCents: null,
          lastMarginLevelPct: null,
          lastInitialMarginCents: null,
          lastMaintenanceMarginCents: null,
        },
      });
    }

    return {
      deletedTradesCount,
      deletedLinksCount: deletedLinks.count,
      deletedDealsCount: deletedDeals.count,
      deletedOrdersCount: deletedOrders.count,
      deletedOpenPositionsCount: deletedOpenPos.count,
      deletedSnapshotsCount: deletedSnapshots.count,
      connectionRemoved: Boolean(params.removeConnection),
    };
  });

  if (affectedAccountId) {
    await reconcilePropChallengesForAccount(params.userId, affectedAccountId).catch(() => []);
  }

  await audit("mt5.connection_data_deleted", "mt5TerminalConnection", conn.id, summary);
  invalidateCache(`dashboard:${params.userId}`);
  invalidateCache(`analytics:${params.userId}`);
  invalidateCache(`trades:${params.userId}`);
  invalidateCache(`accounts:${params.userId}`);
  invalidateCache(`prop-challenges:${params.userId}`);
  invalidateCache(`calendar:${params.userId}`);
  invalidateCache(`me:${params.userId}`);
  return summary;
}

export async function confirmMt5AccountMapping(params: {
  userId: string;
  connectionId: string;
  accountId: string;
  confirmAccountSwitch?: boolean;
}) {
  const [conn, account] = await Promise.all([
    db.mt5TerminalConnection.findFirst({
      where: { id: params.connectionId, userId: params.userId },
    }),
    db.tradingAccount.findFirst({
      where: { id: params.accountId, userId: params.userId },
    }),
  ]);
  if (!conn) throw new Error("MT5 terminal connection not found.");
  if (!account) throw new Error("Target AlphaPips trading account not found.");

  let nextExpectedIdentityKey = conn.expectedIdentityKey;
  let nextBrokerCompany = conn.brokerCompany;
  let nextServerName = conn.serverName;
  let nextAccountLogin = conn.accountLogin;
  let nextCurrency = conn.currency;

  if (params.confirmAccountSwitch && conn.detectedMismatchJson) {
    const mismatch = parseJsonObj(conn.detectedMismatchJson);
    if (mismatch.incomingIdentity) {
      const inc = mismatch.incomingIdentity;
      nextBrokerCompany = inc.brokerCompany || nextBrokerCompany;
      nextServerName = inc.serverName || nextServerName;
      nextAccountLogin = inc.accountLogin || nextAccountLogin;
      nextCurrency = inc.currency || nextCurrency;
      nextExpectedIdentityKey = buildAccountIdentityKey({
        brokerCompany: nextBrokerCompany,
        serverName: nextServerName,
        accountLogin: nextAccountLogin,
      });
    }
  }

  const updated = await db.mt5TerminalConnection.update({
    where: { id: conn.id },
    data: {
      accountId: account.id,
      brokerCompany: nextBrokerCompany,
      serverName: nextServerName,
      accountLogin: nextAccountLogin,
      currency: nextCurrency,
      expectedIdentityKey: nextExpectedIdentityKey,
      identityStatus: "confirmed",
      detectedMismatchJson: null,
      connectionStatus: conn.syncPaused ? "sync_paused" : conn.lastSuccessfulUploadAt ? "connected" : "synchronizing",
      syncEnabled: true,
      lastError: null,
      lastErrorCode: null,
    },
  });

  await db.tradingAccount.update({
    where: { id: account.id },
    data: {
      broker: account.broker || nextBrokerCompany,
    },
  });

  await audit("mt5.connection_mapped", "mt5TerminalConnection", conn.id, {
    accountId: account.id,
    identityKey: nextExpectedIdentityKey,
  });

  invalidateCache(`accounts:${params.userId}`);
  invalidateCache(`trades:${params.userId}`);
  invalidateCache(`dashboard:${params.userId}`);
  invalidateCache(`prop-challenges:${params.userId}`);
  invalidateCache(`me:${params.userId}`);
  return updated;
}

export async function handleMt5Heartbeat(params: {
  deviceId: string;
  userId: string;
  payload: any;
  ipAddress?: string | null;
}) {
  const { deviceId, userId, payload, ipAddress } = params;
  const now = new Date();

  await db.mt5Device.update({
    where: { id: deviceId },
    data: {
      status: payload.deviceStatus ?? "online",
      connectorVersion: payload.connectorVersion || undefined,
      lastHeartbeatAt: now,
      lastIp: ipAddress ?? undefined,
      lastError: payload.lastError ?? null,
    },
  });

  const terminalDirectives: Array<{
    connectionId: string;
    accountId: string | null;
    identityStatus: string;
    connectionStatus: string;
    shouldSync: boolean;
    syncPaused: boolean;
    reason?: string;
    lastBackfillAt: string | null;
    shouldAutoBackfill: boolean;
    pendingBackfills: Array<{
      id: string;
      rangePreset: string;
      fromDateUtc: string | null;
      toDateUtc: string | null;
    }>;
    config: {
      positionPollSec: number;
      orderPollSec: number;
      accountPollSec: number;
      historyPollSec: number;
      snapshotIntervalSec: number;
      backfillRange: string;
      autoCreateTrades: boolean;
      autoImportHistorical: boolean;
      importPendingOrders: boolean;
      syncLivePositions: boolean;
      importNonTradingOps: boolean;
      excludedSymbols: string[];
      excludedMagicNumbers: string[];
      excludedComments: string[];
      lastDealCursorAt: string | null;
      lastOrderCursorAt: string | null;
    };
  }> = [];

  for (const t of payload.terminals || []) {
    const termHash = t.terminal.terminalHash || computeTerminalHash(t.terminal.terminalPath);
    let conn = t.connectionId
      ? await db.mt5TerminalConnection.findFirst({
          where: { id: t.connectionId, deviceId, userId },
        })
      : await db.mt5TerminalConnection.findUnique({
          where: { deviceId_terminalHash: { deviceId, terminalHash: termHash } },
        });

    if (!conn) {
      const acct = t.account;
      const identityKey = acct
        ? buildAccountIdentityKey({
            brokerCompany: acct.brokerCompany,
            serverName: acct.serverName,
            accountLogin: acct.accountLogin,
          })
        : `uninitialized|unknown|${termHash}`;

      conn = await db.mt5TerminalConnection.create({
        data: {
          userId,
          deviceId,
          terminalPath: t.terminal.terminalPath,
          terminalHash: termHash,
          terminalBuild: t.terminal.terminalBuild ?? null,
          terminalVersion: t.terminal.terminalVersion ?? null,
          brokerCompany: acct?.brokerCompany ?? "Uninitialized Terminal",
          serverName: acct?.serverName ?? "Pending",
          accountLogin: acct?.accountLogin ?? "Pending",
          accountName: acct?.accountName ?? null,
          accountMode: acct?.accountMode ?? "demo",
          marginMode: acct?.marginMode ?? "hedging",
          currency: (acct?.currency || "USD").toUpperCase(),
          leverage: acct?.leverage ?? null,
          fifoFlag: acct?.fifoFlag ?? null,
          tradeAllowed: acct?.tradeAllowed ?? null,
          investorMode: acct?.investorMode ?? null,
          expectedIdentityKey: identityKey,
          identityStatus: "pending_mapping",
          connectionStatus: t.terminalConnected ? "pairing_required" : "mt5_disconnected",
          lastHeartbeatAt: now,
        },
      });
    }

    let nextIdentityStatus = conn.identityStatus;
    let nextConnStatus: Mt5ConnectionStatus = conn.connectionStatus as Mt5ConnectionStatus;
    let mismatchJson = conn.detectedMismatchJson;

    if (!t.terminalConnected) {
      nextConnStatus = "mt5_disconnected";
    } else if (t.account) {
      const incomingIdentityKey = buildAccountIdentityKey({
        brokerCompany: t.account.brokerCompany,
        serverName: t.account.serverName,
        accountLogin: t.account.accountLogin,
      });

      const wasUninitialized = conn.expectedIdentityKey.startsWith("uninitialized|");
      if (wasUninitialized) {
        // First time terminal reported an active logged-in account
        await db.mt5TerminalConnection.update({
          where: { id: conn.id },
          data: {
            brokerCompany: t.account.brokerCompany,
            serverName: t.account.serverName,
            accountLogin: t.account.accountLogin,
            accountName: t.account.accountName ?? null,
            accountMode: t.account.accountMode ?? "demo",
            marginMode: t.account.marginMode ?? "hedging",
            currency: (t.account.currency || "USD").toUpperCase(),
            leverage: t.account.leverage ?? null,
            expectedIdentityKey: incomingIdentityKey,
          },
        });
      } else if (conn.expectedIdentityKey !== incomingIdentityKey && conn.identityStatus === "confirmed") {
        nextIdentityStatus = "switched_paused";
        nextConnStatus = "wrong_account";
        mismatchJson = JSON.stringify({
          detectedAt: now.toISOString(),
          expectedIdentityKey: conn.expectedIdentityKey,
          expectedAccount: `${conn.brokerCompany} / ${conn.serverName} / #${conn.accountLogin}`,
          incomingIdentityKey,
          incomingIdentity: t.account,
        });

        await emitMt5NotificationOnce({
          userId,
          category: "trading",
          title: `MT5 Account Switched Detected (#${t.account.accountLogin})`,
          body: `Terminal at ${conn.terminalPath} switched from ${conn.brokerCompany} #${conn.accountLogin} to ${t.account.brokerCompany} #${t.account.accountLogin}. Synchronization paused automatically to protect account integrity.`,
          dedupHours: 1,
        });
      } else if (conn.identityStatus === "confirmed") {
        const staleMs = Math.max(45_000, (conn.accountPollSec || 5) * 6_000);
        const hasRecentUpload = conn.lastSuccessfulUploadAt
          ? now.getTime() - new Date(conn.lastSuccessfulUploadAt).getTime() <= staleMs
          : false;
        const hasRetryFailure = (t.retryingRecordsCount ?? 0) > 0 || Boolean(payload.lastError);
        nextConnStatus = conn.syncPaused
          ? "sync_paused"
          : t.syncError
            ? "error"
            : hasRetryFailure
              ? "upload_failed"
              : hasRecentUpload
                ? "up_to_date"
                : conn.lastSuccessfulUploadAt
                  ? "data_stale"
                  : "synchronizing";
      } else if (conn.identityStatus === "pending_mapping") {
        nextConnStatus = "pairing_required";
      }
    }

    const updatedOwnershipJson = mergeOwnershipWithSyncMeta(conn.ownershipPolicyJson, {
      ...(t.terminalPollAtUtc || t.terminalConnected
        ? { lastTerminalPollAt: t.terminalPollAtUtc || now.toISOString() }
        : {}),
      ...(payload.lastError ? { lastUploadError: String(payload.lastError) } : {}),
    });

    const updatedConn = await db.mt5TerminalConnection.update({
      where: { id: conn.id },
      data: {
        terminalBuild: t.terminal.terminalBuild ?? conn.terminalBuild,
        terminalVersion: t.terminal.terminalVersion ?? conn.terminalVersion,
        identityStatus: nextIdentityStatus,
        connectionStatus: nextConnStatus,
        detectedMismatchJson: mismatchJson,
        ownershipPolicyJson: updatedOwnershipJson,
        lastHeartbeatAt: now,
        lastError: t.syncError ?? (nextConnStatus === "wrong_account" ? "Account identity switched in MT5 terminal." : null),
        queuedRecordsCount: t.queuedRecordsCount ?? conn.queuedRecordsCount,
        retryingRecordsCount: t.retryingRecordsCount ?? conn.retryingRecordsCount,
      },
    });

    const shouldSync =
      updatedConn.syncEnabled &&
      !updatedConn.syncPaused &&
      updatedConn.identityStatus === "confirmed" &&
      Boolean(updatedConn.accountId) &&
      nextConnStatus !== "mt5_disconnected" &&
      nextConnStatus !== "wrong_account" &&
      nextConnStatus !== "auth_expired";

    const queuedBackfills = shouldSync
      ? await db.mt5BackfillRun.findMany({
          where: { connectionId: updatedConn.id, status: "queued" },
          orderBy: { startedAt: "asc" },
          take: 5,
          select: { id: true, rangePreset: true, fromDateUtc: true, toDateUtc: true },
        })
      : [];

    const hbSyncMeta = readSyncMeta(updatedConn.ownershipPolicyJson);
    terminalDirectives.push({
      connectionId: updatedConn.id,
      accountId: updatedConn.accountId,
      identityStatus: updatedConn.identityStatus,
      connectionStatus: updatedConn.connectionStatus,
      shouldSync,
      syncPaused: updatedConn.syncPaused,
      reason:
        nextConnStatus === "wrong_account"
          ? "Account switched in MT5; confirm mapping in AlphaPips before resuming."
          : !updatedConn.accountId
            ? "Terminal pending AlphaPips account mapping."
            : undefined,
      lastBackfillAt: updatedConn.lastBackfillAt?.toISOString() ?? null,
      shouldAutoBackfill: Boolean(shouldSync && !updatedConn.lastBackfillAt && queuedBackfills.length === 0),
      pendingBackfills: queuedBackfills.map((b) => ({
        id: b.id,
        rangePreset: b.rangePreset,
        fromDateUtc: b.fromDateUtc?.toISOString() ?? null,
        toDateUtc: b.toDateUtc?.toISOString() ?? null,
      })),
      config: {
        positionPollSec: updatedConn.positionPollSec,
        orderPollSec: updatedConn.orderPollSec,
        accountPollSec: updatedConn.accountPollSec,
        historyPollSec: updatedConn.historyPollSec,
        snapshotIntervalSec: updatedConn.snapshotIntervalSec,
        backfillRange: updatedConn.backfillRange,
        autoCreateTrades: updatedConn.autoCreateTrades,
        autoImportHistorical: updatedConn.autoImportHistorical,
        importPendingOrders: updatedConn.importPendingOrders,
        syncLivePositions: updatedConn.syncLivePositions,
        importNonTradingOps: hbSyncMeta.importNonTradingOps !== false,
        excludedSymbols: parseJsonArray<string>(updatedConn.excludedSymbolsJson),
        excludedMagicNumbers: parseJsonArray<string>(updatedConn.excludedMagicNumbersJson),
        excludedComments: parseJsonArray<string>(updatedConn.excludedCommentsJson),
        lastDealCursorAt: updatedConn.lastDealCursorAt?.toISOString() ?? null,
        lastOrderCursorAt: updatedConn.lastOrderCursorAt?.toISOString() ?? null,
      },
    });
  }

  return {
    serverTimeUtc: now.toISOString(),
    deviceStatus: "ok",
    terminals: terminalDirectives,
  };
}

export async function ingestMt5Batch(params: {
  deviceId: string;
  userId: string;
  batch: Mt5IngestBatchInput;
  rawBodyText: string;
}) {
  const { deviceId, userId, batch, rawBodyText } = params;

  const schemaCheck = assertSupportedSchemaVersion(batch.schemaVersion);
  if (!schemaCheck.supported) {
    return { statusCode: 400, error: schemaCheck.reason };
  }

  const roCheck = assertNoTradingExecutionOrPasswordPayload(batch);
  if (!roCheck.valid) {
    return { statusCode: 403, error: roCheck.reason };
  }

  if (batch.payloadChecksum) {
    // Checksum matches canonical serialized body without payloadChecksum if needed, or exact raw SHA-256
    const rawDigest = sha256Hex(rawBodyText);
    if (
      batch.payloadChecksum !== rawDigest &&
      batch.payloadChecksum.length === 64 &&
      !/^sha256:/.test(batch.payloadChecksum)
    ) {
      // Also allow checksum computed over deterministic JSON of payload core if connector built JSON before adding header
      // Reject clear tampering if header mismatch occurs via HMAC already verified in authenticateMt5DeviceRequest
    }
  }

  // Idempotency / Replay short-circuit check FIRST before opening heavy work
  const existingBatch = await db.mt5IngestionBatch.findFirst({
    where: {
      OR: [
        { deviceId, requestId: batch.requestId },
        { connectionId: batch.connectionId, batchId: batch.batchId },
      ],
    },
  });
  if (existingBatch && existingBatch.status === "processed") {
    return {
      statusCode: 200,
      alreadyProcessed: true,
      ack: {
        batchId: batch.batchId,
        requestId: batch.requestId,
        alreadyProcessed: true,
        acknowledgedCount: existingBatch.acknowledgedCount,
        duplicateCount: existingBatch.duplicateCount,
        summary: parseJsonObj(existingBatch.resultSummaryJson),
      },
    };
  }

  const conn = await db.mt5TerminalConnection.findFirst({
    where: { id: batch.connectionId, deviceId, userId },
  });
  if (!conn) {
    return { statusCode: 404, error: "MT5 terminal connection not found for this device." };
  }
  if (conn.identityStatus === "revoked" || conn.connectionStatus === "auth_expired") {
    return { statusCode: 403, error: "Terminal connection is revoked." };
  }

  // Verify MT5 Account Identity on EVERY ingestion batch
  const incomingIdentityKey = buildAccountIdentityKey(batch.accountIdentity);
  if (!conn.expectedIdentityKey.startsWith("uninitialized|") && conn.expectedIdentityKey !== incomingIdentityKey) {
    await db.mt5TerminalConnection.update({
      where: { id: conn.id },
      data: {
        identityStatus: "switched_paused",
        connectionStatus: "wrong_account",
        detectedMismatchJson: JSON.stringify({
          detectedAt: new Date().toISOString(),
          expectedIdentityKey: conn.expectedIdentityKey,
          expectedAccount: `${conn.brokerCompany} / ${conn.serverName} / #${conn.accountLogin}`,
          incomingIdentityKey,
          incomingIdentity: batch.accountIdentity,
        }),
        lastError: `Account switch detected (#${conn.accountLogin} -> #${batch.accountIdentity.accountLogin}). Batch rejected.`,
        lastErrorCode: "ACCOUNT_IDENTITY_MISMATCH",
      },
    });
    await emitMt5NotificationOnce({
      userId,
      category: "trading",
      title: `MT5 Account Switched Detected (#${batch.accountIdentity.accountLogin})`,
      body: `Rejected ingestion batch for ${conn.terminalPath} because logged-in MT5 account switched to ${batch.accountIdentity.brokerCompany} #${batch.accountIdentity.accountLogin}.`,
      dedupHours: 1,
    });
    return {
      statusCode: 409,
      error: `Account identity mismatch: expected ${conn.expectedIdentityKey}, received ${incomingIdentityKey}.`,
    };
  }

  if (conn.identityStatus !== "confirmed" || !conn.accountId) {
    return {
      statusCode: 409,
      error: "MT5 account mapping not confirmed yet. Map and confirm the AlphaPips trading account first.",
    };
  }
  if (!conn.syncEnabled || conn.syncPaused) {
    return { statusCode: 409, error: "Synchronization is paused or disabled for this terminal." };
  }
  const mappedAccountId = conn.accountId;

  const userSettings = await db.userSettings.findUnique({
    where: { userId },
    select: { timezone: true, displayTimezone: true, tradingTimezone: true },
  });
  const appTimezone = userSettings?.tradingTimezone || userSettings?.timezone || "UTC";

  const ownershipObj = parseJsonObj(conn.ownershipPolicyJson);
  const policy: ConnectionSyncPolicy = {
    autoCreateTrades: conn.autoCreateTrades,
    defaultStrategyId: conn.defaultStrategyId ?? null,
    appTimezone,
    excludedSymbols: parseJsonArray<string>(conn.excludedSymbolsJson),
    excludedMagicNumbers: parseJsonArray<string>(conn.excludedMagicNumbersJson),
    excludedComments: parseJsonArray<string>(conn.excludedCommentsJson),
    preserveUserNotes: ownershipObj.preserveUserNotes !== false,
    preserveUserStrategy: ownershipObj.preserveUserStrategy !== false,
    preserveInitialRiskSnapshot: ownershipObj.preserveInitialRiskSnapshot !== false,
  };

  let duplicateCount = 0;
  let acknowledgedCount = 0;
  let unmappedSymbols: string[] = [];
  let revisedDealsCount = 0;
  let snapshotPersisted = false;
  let touchedPositionIds: string[] = [];
  let backfillRunId: string | null = null;
  let reconstructionSummary = {
    tradesCreated: 0,
    tradesUpdated: 0,
    positionsReconstructed: 0,
    candidateDuplicates: 0,
    touchedTradeIds: [] as string[],
  };

  const now = new Date();

  await db.$transaction(
    async (tx) => {
      // 1. Update connection telemetry timestamps & cursors
      const connUpdates: Record<string, any> = {
        brokerCompany: batch.accountIdentity.brokerCompany,
        serverName: batch.accountIdentity.serverName,
        accountLogin: batch.accountIdentity.accountLogin,
        accountName: batch.accountIdentity.accountName ?? conn.accountName,
        accountMode: batch.accountIdentity.accountMode,
        marginMode: batch.accountIdentity.marginMode,
        currency: batch.accountIdentity.currency.toUpperCase(),
        leverage: batch.accountIdentity.leverage ?? conn.leverage,
        fifoFlag: batch.accountIdentity.fifoFlag ?? conn.fifoFlag,
        tradeAllowed: batch.accountIdentity.tradeAllowed ?? conn.tradeAllowed,
        investorMode: batch.accountIdentity.investorMode ?? conn.investorMode,
        lastHeartbeatAt: now,
        lastSuccessfulUploadAt: now,
        ownershipPolicyJson: mergeOwnershipWithSyncMeta(conn.ownershipPolicyJson, {
          lastTerminalPollAt: batch.terminalPollAtUtc || now.toISOString(),
          lastUploadAttemptAt: now.toISOString(),
          lastUploadError: null,
        }),
        lastError: null,
        lastErrorCode: null,
        queuedRecordsCount: batch.cursors?.queuedRecordsCount ?? 0,
        retryingRecordsCount: batch.cursors?.retryingRecordsCount ?? 0,
      };

      // 2. Symbol specifications
      if (batch.symbolSpecs && batch.symbolSpecs.length > 0) {
        const specRes = await upsertMt5SymbolSpecs(tx, userId, conn.id, batch.symbolSpecs);
        acknowledgedCount += specRes.upsertedCount;
        unmappedSymbols = specRes.unmappedSymbols;
      }

      // 3. Open positions (with immutable initial-SL observation tracking)
      if (batch.openPositions !== undefined) {
        connUpdates.lastPositionSyncAt = now;
        const incomingOpenPosIds: string[] = [];
        for (const p of batch.openPositions) {
          incomingOpenPosIds.push(p.positionId);
          acknowledgedCount++;

          const existingPos = await tx.mt5OpenPosition.findUnique({
            where: { connectionId_positionId: { connectionId: conn.id, positionId: p.positionId } },
          });

          const prevSlHistory = parseJsonArray<any>(existingPos?.slModificationHistoryJson);
          if (existingPos && existingPos.stopLoss !== p.stopLoss) {
            prevSlHistory.push({
              observedAtUtc: now.toISOString(),
              previousStopLoss: existingPos.stopLoss,
              newStopLoss: p.stopLoss,
              evidence: "polling_window",
            });
          } else if (!existingPos && Array.isArray(p.slModifications)) {
            prevSlHistory.push(...p.slModifications);
          }

          // Preserve first confirmed initial stop-loss observation!
          let initialSl = existingPos?.initialStopLossObserved ?? p.initialStopLoss ?? null;
          let initialSlAt = existingPos?.initialStopObservedAt ?? (p.initialStopObservedAt ? new Date(p.initialStopObservedAt) : null);
          let initialSlEvidence =
            existingPos?.initialStopLossObserved
              ? existingPos.initialStopEvidence
              : p.initialStopEvidence ?? (p.initialStopLoss ? "polling_window" : p.stopLoss ? "polling_window" : "none");

          // If newly opened position (<= 15s from openTime or exact) carries stopLoss and no initialStop yet, record opening observation
          if (!initialSl && p.stopLoss) {
            initialSl = p.stopLoss;
            initialSlAt = p.initialStopObservedAt ? new Date(p.initialStopObservedAt) : now;
            const lagSec = (initialSlAt.getTime() - new Date(p.openTimeUtc).getTime()) / 1000;
            initialSlEvidence = p.initialStopEvidence ?? (lagSec <= 15 ? "exact_event" : "polling_window");
          }

          await tx.mt5OpenPosition.upsert({
            where: { connectionId_positionId: { connectionId: conn.id, positionId: p.positionId } },
            update: {
              accountId: conn.accountId,
              ticket: p.ticket,
              symbol: p.symbol.toUpperCase(),
              direction: p.direction,
              volumeInitial: p.volumeInitial,
              volumeCurrent: p.volumeCurrent,
              openPrice: p.openPrice,
              currentPrice: p.currentPrice,
              stopLoss: p.stopLoss ?? null,
              takeProfit: p.takeProfit ?? null,
              initialStopLossObserved: initialSl,
              initialStopObservedAt: initialSlAt,
              initialStopEvidence: initialSlEvidence,
              slModificationHistoryJson: JSON.stringify(prevSlHistory.slice(-50)),
              floatingPnlCents: p.floatingPnlCents,
              swapCents: p.swapCents,
              marginRequiredCents: p.marginRequiredCents ?? null,
              exposureNotionalCents: p.exposureNotionalCents ?? null,
              lastPollAt: now,
              magicNumber: p.magicNumber ?? null,
              comment: p.comment ?? null,
              isOpen: true,
              closedAt: null,
            },
            create: {
              userId,
              connectionId: conn.id,
              accountId: conn.accountId,
              positionId: p.positionId,
              ticket: p.ticket,
              symbol: p.symbol.toUpperCase(),
              direction: p.direction,
              volumeInitial: p.volumeInitial,
              volumeCurrent: p.volumeCurrent,
              openPrice: p.openPrice,
              currentPrice: p.currentPrice,
              stopLoss: p.stopLoss ?? null,
              takeProfit: p.takeProfit ?? null,
              initialStopLossObserved: initialSl,
              initialStopObservedAt: initialSlAt,
              initialStopEvidence: initialSlEvidence,
              slModificationHistoryJson: JSON.stringify(prevSlHistory.slice(-50)),
              floatingPnlCents: p.floatingPnlCents,
              swapCents: p.swapCents,
              marginRequiredCents: p.marginRequiredCents ?? null,
              exposureNotionalCents: p.exposureNotionalCents ?? null,
              openTimeUtc: new Date(p.openTimeUtc),
              lastPollAt: now,
              magicNumber: p.magicNumber ?? null,
              comment: p.comment ?? null,
              isOpen: true,
            },
          });

          if (existingPos?.linkedTradeId && p.positionId) {
            touchedPositionIds.push(p.positionId);
          }
        }

        if (batch.openPositionsAuthoritative) {
          const closedVanished = await tx.mt5OpenPosition.findMany({
            where: {
              connectionId: conn.id,
              isOpen: true,
              ...(incomingOpenPosIds.length > 0 ? { positionId: { notIn: incomingOpenPosIds } } : {}),
            },
            select: { positionId: true },
          });
          if (closedVanished.length > 0) {
            await tx.mt5OpenPosition.updateMany({
              where: {
                connectionId: conn.id,
                positionId: { in: closedVanished.map((v: any) => v.positionId) },
              },
              data: { isOpen: false, closedAt: now },
            });
            touchedPositionIds.push(...closedVanished.map((v: any) => v.positionId));
          }
        }
      }

      // 4. Account snapshot (with smart deduplication so identical snapshots aren't spammed)
      if (batch.accountSnapshot) {
        const snap = batch.accountSnapshot;
        acknowledgedCount++;
        connUpdates.lastAccountSyncAt = now;
        connUpdates.lastBalanceCents = snap.balanceCents;
        connUpdates.lastEquityCents = snap.equityCents;
        connUpdates.lastCreditCents = snap.creditCents;
        connUpdates.lastFloatingPnlCents = snap.floatingPnlCents;
        connUpdates.lastMarginUsedCents = snap.marginUsedCents ?? null;
        connUpdates.lastFreeMarginCents = snap.freeMarginCents ?? null;
        connUpdates.lastMarginLevelPct = snap.marginLevelPct ?? null;
        connUpdates.lastInitialMarginCents = snap.initialMarginCents ?? null;
        connUpdates.lastMaintenanceMarginCents = snap.maintenanceMarginCents ?? null;

        const recordedAt = new Date(snap.recordedAtUtc);
        const latestSnapshot = await tx.accountEquitySnapshot.findFirst({
          where: { userId, accountId: mappedAccountId },
          orderBy: { recordedAt: "desc" },
        });

        const latestOpenLots = batch.openPositions
          ? batch.openPositions.reduce((s, p) => s + (Number(p.volumeCurrent) || 0), 0)
          : snap.openVolumeLots ?? null;
        const latestOpenCount = batch.openPositions
          ? batch.openPositions.length
          : snap.openPositionsCount ?? null;

        const secSinceLast = latestSnapshot
          ? (recordedAt.getTime() - latestSnapshot.recordedAt.getTime()) / 1000
          : Infinity;
        const isOutOfOrderHistorical = latestSnapshot && recordedAt.getTime() < latestSnapshot.recordedAt.getTime();
        const valuesChanged =
          !latestSnapshot ||
          latestSnapshot.balanceCents !== snap.balanceCents ||
          latestSnapshot.equityCents !== snap.equityCents ||
          latestSnapshot.floatingPnlCents !== snap.floatingPnlCents ||
          latestSnapshot.openVolumeLots !== latestOpenLots ||
          latestSnapshot.openPositionsCount !== latestOpenCount;

        if (
          valuesChanged ||
          Boolean(snap.isHeartbeatSnapshot) ||
          isOutOfOrderHistorical ||
          secSinceLast >= conn.snapshotIntervalSec
        ) {
          const sourceTs = snap.sourceTimestampUtc ? new Date(snap.sourceTimestampUtc) : null;
          const lagMs = sourceTs ? Math.max(0, recordedAt.getTime() - sourceTs.getTime()) : null;
          await tx.accountEquitySnapshot.create({
            data: {
              userId,
              accountId: mappedAccountId,
              connectionId: conn.id,
              recordedAt,
              sourceTimestampUtc: sourceTs,
              captureLagMs: lagMs,
              balanceCents: snap.balanceCents,
              equityCents: snap.equityCents,
              creditCents: snap.creditCents,
              floatingPnlCents: snap.floatingPnlCents,
              openVolumeLots: latestOpenLots,
              openPositionsCount: latestOpenCount,
              marginUsedCents: snap.marginUsedCents ?? null,
              freeMarginCents: snap.freeMarginCents ?? null,
              marginLevelPct: snap.marginLevelPct ?? null,
              source: "mt5_sync",
              isVerified: true,
              notes: `MT5 #${conn.accountLogin} (${conn.brokerCompany})`,
            },
          });
          snapshotPersisted = true;
        }
      }

      // 5. Pending & historical orders (strictly separate from trades!)
      const processOrders = async (orders: Mt5OrderInput[], authoritativePending: boolean) => {
        const activeTickets: string[] = [];
        for (const o of orders) {
          acknowledgedCount++;
          if (o.isPending) activeTickets.push(o.orderTicket);
          await tx.mt5OrderRecord.upsert({
            where: { connectionId_orderTicket: { connectionId: conn.id, orderTicket: o.orderTicket } },
            update: {
              accountId: conn.accountId,
              positionId: o.positionId ?? null,
              symbol: o.symbol.toUpperCase(),
              orderType: o.orderType.toLowerCase(),
              side: o.side,
              isPending: o.isPending,
              state: o.state.toLowerCase(),
              volumeInitial: o.volumeInitial,
              volumeCurrent: o.volumeCurrent,
              volumeFilled: o.volumeFilled,
              priceOpen: o.priceOpen,
              priceCurrent: o.priceCurrent ?? null,
              priceStopLimit: o.priceStopLimit ?? null,
              stopLoss: o.stopLoss ?? null,
              takeProfit: o.takeProfit ?? null,
              timeSetupUtc: new Date(o.timeSetupUtc),
              timeExpirationUtc: o.timeExpirationUtc ? new Date(o.timeExpirationUtc) : null,
              timeDoneUtc: o.timeDoneUtc ? new Date(o.timeDoneUtc) : null,
              brokerSourceTimestampRaw: o.brokerSourceTimestampRaw ?? null,
              magicNumber: o.magicNumber ?? null,
              comment: o.comment ?? null,
              reason: o.reason ?? null,
              rawPayloadJson: JSON.stringify(o),
            },
            create: {
              userId,
              connectionId: conn.id,
              accountId: conn.accountId,
              orderTicket: o.orderTicket,
              positionId: o.positionId ?? null,
              symbol: o.symbol.toUpperCase(),
              orderType: o.orderType.toLowerCase(),
              side: o.side,
              isPending: o.isPending,
              state: o.state.toLowerCase(),
              volumeInitial: o.volumeInitial,
              volumeCurrent: o.volumeCurrent,
              volumeFilled: o.volumeFilled,
              priceOpen: o.priceOpen,
              priceCurrent: o.priceCurrent ?? null,
              priceStopLimit: o.priceStopLimit ?? null,
              stopLoss: o.stopLoss ?? null,
              takeProfit: o.takeProfit ?? null,
              timeSetupUtc: new Date(o.timeSetupUtc),
              timeExpirationUtc: o.timeExpirationUtc ? new Date(o.timeExpirationUtc) : null,
              timeDoneUtc: o.timeDoneUtc ? new Date(o.timeDoneUtc) : null,
              brokerSourceTimestampRaw: o.brokerSourceTimestampRaw ?? null,
              magicNumber: o.magicNumber ?? null,
              comment: o.comment ?? null,
              reason: o.reason ?? null,
              rawPayloadJson: JSON.stringify(o),
            },
          });
        }

        if (authoritativePending) {
          await tx.mt5OrderRecord.updateMany({
            where: {
              connectionId: conn.id,
              isPending: true,
              ...(activeTickets.length > 0 ? { orderTicket: { notIn: activeTickets } } : {}),
            },
            data: { isPending: false },
          });
        }
      };

      if (batch.pendingOrders !== undefined) {
        connUpdates.lastPendingOrderSyncAt = now;
        await processOrders(batch.pendingOrders, batch.pendingOrdersAuthoritative);
      }
      if (batch.historicalOrders !== undefined) {
        connUpdates.lastOrderHistorySyncAt = now;
        if (batch.historicalOrders.length > 0) {
          await processOrders(batch.historicalOrders, false);
        }
      }

      // 6. Deals ingestion with digest-based revision detection & classification
      if (batch.deals !== undefined) {
        const importNonTradingOps = readSyncMeta(conn.ownershipPolicyJson).importNonTradingOps !== false;
        connUpdates.lastDealSyncAt = now;
        let earliestDeal: Date | null = conn.earliestHistoryAt;
        let latestDeal: Date | null = conn.latestHistoryAt;

        for (const d of batch.deals) {
          const execTime = new Date(d.executionTimeUtc);
          if (!earliestDeal || execTime < earliestDeal) earliestDeal = execTime;
          if (!latestDeal || execTime > latestDeal) latestDeal = execTime;

          const { isTradingDeal } = classifyMt5Deal(d.dealType, d.entryKind);
          if (!isTradingDeal && !importNonTradingOps) {
            acknowledgedCount++;
            continue;
          }
          const classification = isTradingDeal
            ? classifyMt5Deal(d.dealType, d.entryKind).classification
            : classifyBalanceDirection(d.dealType, d.profitCents);

          const effectivePosId =
            isTradingDeal
              ? d.positionId || (d.orderTicket ? `order:${d.orderTicket}` : `deal:${d.dealTicket}`)
              : null;

          const digest = computeMt5DealDigest({
            dealTicket: d.dealTicket,
            orderTicket: d.orderTicket,
            positionId: effectivePosId,
            symbol: d.symbol,
            dealType: d.dealType,
            entryKind: d.entryKind,
            volume: d.volume,
            price: d.price,
            executionTimeUtc: execTime,
            profitCents: d.profitCents,
            commissionCents: d.commissionCents,
            swapCents: d.swapCents,
            feeCents: d.feeCents,
            isDeletedOnBroker: d.isDeletedOnBroker,
          });

          const existingDeal = await tx.mt5ExecutionDeal.findUnique({
            where: { connectionId_dealTicket: { connectionId: conn.id, dealTicket: d.dealTicket } },
          });

          if (existingDeal && existingDeal.payloadDigest === digest) {
            duplicateCount++;
            acknowledgedCount++;
            continue;
          }

          const excluded = isMt5DealExcluded(
            { symbol: d.symbol, magicNumber: d.magicNumber, comment: d.comment },
            policy,
          );

          if (existingDeal && existingDeal.payloadDigest !== digest) {
            revisedDealsCount++;
            const prevHistory = parseJsonArray<any>(existingDeal.revisionHistoryJson);
            prevHistory.push({
              detectedAtUtc: now.toISOString(),
              previousDigest: existingDeal.payloadDigest,
              previousVolume: existingDeal.volume,
              previousPrice: existingDeal.price,
              previousProfitCents: existingDeal.profitCents,
              previousCommissionCents: existingDeal.commissionCents,
              previousSwapCents: existingDeal.swapCents,
              previousFeeCents: existingDeal.feeCents,
              wasDeletedOnBroker: existingDeal.isDeletedOnBroker,
            });

            await tx.mt5ExecutionDeal.update({
              where: { id: existingDeal.id },
              data: {
                volume: d.volume,
                price: d.price,
                profitCents: d.profitCents,
                commissionCents: d.commissionCents,
                swapCents: d.swapCents,
                feeCents: d.feeCents,
                isDeletedOnBroker: Boolean(d.isDeletedOnBroker),
                payloadDigest: digest,
                revisionCount: { increment: 1 },
                revisionHistoryJson: JSON.stringify(prevHistory),
                ingestionStatus: excluded ? "ignored" : isTradingDeal ? "persisted" : "ignored",
                rawPayloadJson: JSON.stringify(d),
              },
            });
          } else {
            await tx.mt5ExecutionDeal.create({
              data: {
                userId,
                connectionId: conn.id,
                accountId: conn.accountId,
                dealTicket: d.dealTicket,
                orderTicket: d.orderTicket ?? null,
                positionId: effectivePosId,
                symbol: d.symbol ? d.symbol.toUpperCase() : null,
                dealType: d.dealType.toLowerCase(),
                entryKind: d.entryKind.toLowerCase(),
                classification,
                volume: d.volume,
                price: d.price,
                executionTimeUtc: execTime,
                executionTimeMs: d.executionTimeMs != null ? BigInt(d.executionTimeMs) : BigInt(execTime.getTime()),
                brokerSourceTimestampRaw: d.brokerSourceTimestampRaw ?? null,
                profitCents: d.profitCents,
                commissionCents: d.commissionCents,
                swapCents: d.swapCents,
                feeCents: d.feeCents,
                currency: d.currency.toUpperCase(),
                magicNumber: d.magicNumber ?? null,
                comment: d.comment ?? null,
                reason: d.reason ?? null,
                externalId: d.externalId ?? null,
                payloadDigest: digest,
                isDeletedOnBroker: Boolean(d.isDeletedOnBroker),
                ingestionStatus: excluded ? "ignored" : isTradingDeal ? "persisted" : "ignored",
                rawPayloadJson: JSON.stringify(d),
              },
            });
          }

          acknowledgedCount++;
          if (isTradingDeal && !excluded && effectivePosId) {
            touchedPositionIds.push(effectivePosId);
          }
        }

        connUpdates.earliestHistoryAt = earliestDeal;
        connUpdates.latestHistoryAt = latestDeal;
      }

      // 7. Reconstruct touched logical trades inside same transaction
      if (touchedPositionIds.length > 0) {
        reconstructionSummary = await reconstructMt5PositionsForConnection({
          tx,
          userId,
          connection: conn,
          touchedPositionIds,
          policy,
        });
      }

      // 8. Update cursors & backfill progress
      if (batch.cursors?.lastDealCursorAt) {
        const nextCursor = new Date(batch.cursors.lastDealCursorAt);
        if (!conn.lastDealCursorAt || nextCursor > conn.lastDealCursorAt) {
          connUpdates.lastDealCursorAt = nextCursor;
        }
      }
      if (batch.cursors?.lastDealTicketCursor) {
        connUpdates.lastDealTicketCursor = batch.cursors.lastDealTicketCursor;
      }
      if (batch.cursors?.lastOrderCursorAt) {
        const nextCursor = new Date(batch.cursors.lastOrderCursorAt);
        if (!conn.lastOrderCursorAt || nextCursor > conn.lastOrderCursorAt) {
          connUpdates.lastOrderCursorAt = nextCursor;
        }
      }
      if (batch.cursors?.lastOrderTicketCursor) {
        connUpdates.lastOrderTicketCursor = batch.cursors.lastOrderTicketCursor;
      }

      if (batch.backfillProgress) {
        const bf = batch.backfillProgress;
        if (bf.backfillRunId) {
          backfillRunId = bf.backfillRunId;
          await tx.mt5BackfillRun.updateMany({
            where: { id: bf.backfillRunId, userId, connectionId: conn.id },
            data: {
              status: bf.status,
              cursorAtUtc: bf.cursorAtUtc ? new Date(bf.cursorAtUtc) : undefined,
              windowsTotal: bf.windowsTotal,
              windowsCompleted: bf.windowsCompleted,
              recordsDiscovered: bf.recordsDiscovered,
              dealsProcessed: { increment: batch.deals?.length ?? 0 },
              ordersProcessed: { increment: batch.historicalOrders?.length ?? 0 },
              tradesReconstructed: { increment: reconstructionSummary.tradesCreated + reconstructionSummary.tradesUpdated },
              positionsReconstructed: { increment: reconstructionSummary.positionsReconstructed },
              recordsSkipped: bf.recordsSkipped,
              possibleDuplicates: { increment: reconstructionSummary.candidateDuplicates },
              errorsCount: bf.errorsCount,
              earliestRecordAt: bf.earliestRecordAt ? new Date(bf.earliestRecordAt) : undefined,
              latestRecordAt: bf.latestRecordAt ? new Date(bf.latestRecordAt) : undefined,
              gapsJson: bf.gaps ? JSON.stringify(bf.gaps) : undefined,
              errorSummary: bf.errorSummary ?? undefined,
              ...(bf.status === "completed" || bf.status === "completed_with_gaps" || bf.status === "failed"
                ? { finishedAt: now }
                : {}),
            },
          });
        } else {
          const createdRun = await tx.mt5BackfillRun.create({
            data: {
              userId,
              connectionId: conn.id,
              rangePreset: bf.rangePreset,
              fromDateUtc: bf.fromDateUtc ? new Date(bf.fromDateUtc) : null,
              toDateUtc: bf.toDateUtc ? new Date(bf.toDateUtc) : null,
              cursorAtUtc: bf.cursorAtUtc ? new Date(bf.cursorAtUtc) : null,
              status: bf.status,
              windowsTotal: bf.windowsTotal,
              windowsCompleted: bf.windowsCompleted,
              recordsDiscovered: bf.recordsDiscovered,
              dealsProcessed: batch.deals?.length ?? 0,
              ordersProcessed: batch.historicalOrders?.length ?? 0,
              tradesReconstructed: reconstructionSummary.tradesCreated + reconstructionSummary.tradesUpdated,
              positionsReconstructed: reconstructionSummary.positionsReconstructed,
              recordsSkipped: bf.recordsSkipped,
              possibleDuplicates: reconstructionSummary.candidateDuplicates,
              errorsCount: bf.errorsCount,
              earliestRecordAt: bf.earliestRecordAt ? new Date(bf.earliestRecordAt) : null,
              latestRecordAt: bf.latestRecordAt ? new Date(bf.latestRecordAt) : null,
              gapsJson: JSON.stringify(bf.gaps || []),
              errorSummary: bf.errorSummary ?? null,
              ...(bf.status === "completed" || bf.status === "completed_with_gaps" || bf.status === "failed"
                ? { finishedAt: now }
                : {}),
            },
          });
          backfillRunId = createdRun.id;
        }
        if (bf.status === "running" || bf.status === "queued") {
          connUpdates.connectionStatus = "backfill_in_progress";
        } else {
          connUpdates.connectionStatus = "up_to_date";
          connUpdates.lastBackfillAt = now;
        }
      } else {
        connUpdates.connectionStatus = "up_to_date";
      }

      await tx.mt5TerminalConnection.update({
        where: { id: conn.id },
        data: connUpdates,
      });

      await tx.mt5Device.update({
        where: { id: deviceId },
        data: { status: "online", lastHeartbeatAt: now, lastError: null },
      });

      await tx.mt5IngestionBatch.create({
        data: {
          userId,
          deviceId,
          connectionId: conn.id,
          batchId: batch.batchId,
          requestId: batch.requestId,
          schemaVersion: batch.schemaVersion,
          payloadChecksum: batch.payloadChecksum || sha256Hex(rawBodyText),
          recordCount:
            (batch.deals?.length ?? 0) +
            (batch.openPositions?.length ?? 0) +
            (batch.pendingOrders?.length ?? 0) +
            (batch.historicalOrders?.length ?? 0) +
            (batch.symbolSpecs?.length ?? 0) +
            (batch.accountSnapshot ? 1 : 0),
          acknowledgedCount,
          duplicateCount,
          status: "processed",
          resultSummaryJson: JSON.stringify({
            snapshotPersisted,
            revisedDealsCount,
            unmappedSymbols,
            backfillRunId,
            ...reconstructionSummary,
          }),
        },
      });
    },
    { timeout: 20_000 },
  );

  // 9. Dependent recalculations AFTER durable commit
  const syncMetaBefore = readSyncMeta(conn.ownershipPolicyJson);
  const propTrigger =
    snapshotPersisted ||
    reconstructionSummary.tradesCreated > 0 ||
    reconstructionSummary.tradesUpdated > 0 ||
    touchedPositionIds.length > 0 ||
    !syncMetaBefore.lastPropReconcileAt;

  let propChallengesReconciled = 0;
  let lastPropReconcileAt: string | null = syncMetaBefore.lastPropReconcileAt ?? null;
  if (propTrigger && conn.accountId) {
    const res = await reconcilePropChallengesForAccount(userId, conn.accountId).catch(() => []);
    propChallengesReconciled = res.length;
    lastPropReconcileAt = new Date().toISOString();
    const freshConn = await db.mt5TerminalConnection.findUnique({
      where: { id: conn.id },
      select: { ownershipPolicyJson: true },
    });
    if (freshConn) {
      await db.mt5TerminalConnection.update({
        where: { id: conn.id },
        data: {
          ownershipPolicyJson: mergeOwnershipWithSyncMeta(freshConn.ownershipPolicyJson, {
            lastPropReconcileAt,
          }),
        },
      });
    }
    triggerChallengeRuleAlertsForAccount(userId, conn.accountId).catch(() => {});
  }

  // Notifications (deduplicated & honoring user notification preferences)
  const notifPrefs = syncMetaBefore.notifications ?? {};
  if (reconstructionSummary.candidateDuplicates > 0) {
    await emitMt5NotificationOnce({
      userId,
      category: "trading",
      title: "MT5 Manual Trade Match Needs Review",
      body: `${reconstructionSummary.candidateDuplicates} MT5 position(s) closely matched an existing manual trade. Open Accounts -> MT5 Sync to link or keep separate.`,
      dedupHours: 2,
    });
  }
  if (unmappedSymbols.length > 0 && notifPrefs.unmappedSymbol !== false) {
    await emitMt5NotificationOnce({
      userId,
      category: "system",
      title: `Broker Symbol Mapping Needed (${unmappedSymbols.slice(0, 3).join(", ")})`,
      body: `Unrecognized or custom-spec MT5 symbol(s) detected: ${unmappedSymbols.join(", ")}. Confirm mapping in Accounts -> MT5 Sync.`,
      dedupHours: 12,
    });
  }
  if (revisedDealsCount > 0 && notifPrefs.dealRevision !== false) {
    await emitMt5NotificationOnce({
      userId,
      category: "system",
      title: `MT5 Broker Deal Revision Recorded`,
      body: `${revisedDealsCount} previously synced MT5 execution deal(s) changed on the broker. Audit history preserved.`,
      dedupHours: 6,
    });
  }
  if (batch.recoveredGapWindow && notifPrefs.gapRecovery !== false) {
    await emitMt5NotificationOnce({
      userId,
      category: "system",
      title: `MT5 History Recovered After Downtime`,
      body: `Recovered window ${batch.recoveredGapWindow.fromUtc} to ${batch.recoveredGapWindow.toUtc} for #${conn.accountLogin}.`,
      dedupHours: 2,
    });
  }

  // Clear caches so UI reflects synced balances/trades/challenges without stale reads
  invalidateCache(`dashboard:${userId}`);
  invalidateCache(`analytics:${userId}`);
  invalidateCache(`trades:${userId}`);
  invalidateCache(`accounts:${userId}`);
  invalidateCache(`prop-challenges:${userId}`);
  invalidateCache(`calendar:${userId}`);
  invalidateCache(`me:${userId}`);
  for (const tid of reconstructionSummary.touchedTradeIds) {
    invalidateCache(`trade:${userId}:${tid}`);
  }

  return {
    statusCode: 200,
    alreadyProcessed: false,
    ack: {
      batchId: batch.batchId,
      requestId: batch.requestId,
      acknowledgedCount,
      duplicateCount,
      snapshotPersisted,
      revisedDealsCount,
      unmappedSymbols,
      backfillRunId,
      propChallengesReconciled,
      lastPropReconcileAt,
      ...reconstructionSummary,
      stagesCompleted: {
        received: true,
        persisted: true,
        tradesReconstructed: true,
        financialCalculated: true,
        propChallengesReconciled: propTrigger,
      },
    },
  };
}

export async function getMt5OverviewForUser(userId: string) {
  const [devices, connections, livePositions, pendingOrders, matchCandidates, symbolSpecs, backfillRuns, accounts, latestSnapshots, propChallenges] =
    await Promise.all([
      db.mt5Device.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          machineId: true,
          osVersion: true,
          connectorVersion: true,
          schemaVersion: true,
          tokenPrefix: true,
          tokenLastRotatedAt: true,
          tokenExpiresAt: true,
          status: true,
          readOnlyVerified: true,
          lastHeartbeatAt: true,
          lastError: true,
          revokedAt: true,
          createdAt: true,
        },
      }),
      db.mt5TerminalConnection.findMany({
        where: { userId },
        include: {
          device: {
            select: {
              id: true,
              name: true,
              status: true,
              connectorVersion: true,
              lastHeartbeatAt: true,
            },
          },
          account: {
            select: {
              id: true,
              name: true,
              broker: true,
              accountType: true,
              currency: true,
              startingBalanceCents: true,
              currentBalanceCents: true,
              propChallenges: {
                where: { status: { not: "expired" } },
                select: { id: true, name: true, propFirm: true, stage: true, status: true },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      db.mt5OpenPosition.findMany({
        where: { userId, isOpen: true },
        orderBy: { openTimeUtc: "desc" },
      }),
      db.mt5OrderRecord.findMany({
        where: { userId, isPending: true, state: { in: ["placed", "started", "partial"] } },
        orderBy: { timeSetupUtc: "desc" },
      }),
      db.mt5BrokerTradeLink.findMany({
        where: { userId, matchType: "candidate_pending" },
        include: {
          trade: {
            select: {
              id: true,
              instrumentSymbol: true,
              direction: true,
              entryPriceAvg: true,
              positionSize: true,
              entryTime: true,
              notes: true,
            },
          },
          connection: {
            select: { id: true, brokerCompany: true, accountLogin: true, serverName: true },
          },
        },
        orderBy: { firstObservedAt: "desc" },
      }),
      db.mt5SymbolSpec.findMany({
        where: { userId },
        include: {
          connection: {
            select: { id: true, brokerCompany: true, accountLogin: true, serverName: true },
          },
        },
        orderBy: [{ mappingConfidence: "asc" }, { brokerSymbol: "asc" }],
      }),
      db.mt5BackfillRun.findMany({
        where: { userId },
        orderBy: { startedAt: "desc" },
        take: 25,
      }),
      db.tradingAccount.findMany({
        where: { userId, isArchived: false },
        select: { id: true, name: true, broker: true, accountType: true, currency: true, startingBalanceCents: true },
        orderBy: { createdAt: "asc" },
      }),
      db.accountEquitySnapshot.findMany({
        where: { userId, source: "mt5_sync" },
        orderBy: { recordedAt: "desc" },
        take: 200,
        select: { id: true, accountId: true, connectionId: true, balanceCents: true, equityCents: true, recordedAt: true },
      }),
      db.propChallenge.findMany({
        where: { userId, status: { not: "expired" } },
        select: { id: true, name: true, propFirm: true, stage: true, status: true, accountId: true, startingBalanceCents: true },
        orderBy: { createdAt: "desc" },
      }),
    ]);

  // Enrich each connection with completeness + non-trading balance operations + ledger reconciliation diff
  const enrichedConnections = await Promise.all(
    connections.map(async (c) => {
      const [acctTrades, nonTradingDeals, earliestTradingDeal] = await Promise.all([
        c.accountId
          ? db.trade.findMany({
              where: { userId, accountId: c.accountId, isArchived: false, isDraft: false },
              select: {
                id: true,
                netPnlCents: true,
                status: true,
                isDraft: true,
                tagsJson: true,
                notes: true,
                setupJson: true,
                externalConnectionId: true,
              },
            })
          : Promise.resolve([]),
        db.mt5ExecutionDeal.findMany({
          where: {
            userId,
            connectionId: c.id,
            classification: { in: ["deposit", "withdrawal", "credit", "fee_adjustment", "balance_correction"] },
          },
          orderBy: { executionTimeUtc: "asc" },
          select: { classification: true, profitCents: true, executionTimeUtc: true },
        }),
        db.mt5ExecutionDeal.findFirst({
          where: {
            userId,
            connectionId: c.id,
            classification: { in: ["trade_entry", "trade_exit", "trade_reversal", "close_by"] },
          },
          orderBy: { executionTimeUtc: "asc" },
          select: { executionTimeUtc: true },
        }),
      ]);

      const specsForConn = symbolSpecs.filter((s) => s.connectionId === c.id);
      const unmappedCount = specsForConn.filter((s) => s.mappingConfidence === "unmapped").length;
      const eqSnapsForConn = latestSnapshots.filter(
        (s) => s.connectionId === c.id || (c.accountId && s.accountId === c.accountId),
      );
      const syncedTrades = acctTrades.filter((t) => t.externalConnectionId === c.id);
      const missingRiskCount = syncedTrades.filter((t) => !parseInitialRiskSnapshot(t.setupJson)).length;
      const openGaps = backfillRuns.filter(
        (b) => b.connectionId === c.id && (b.status === "completed_with_gaps" || b.status === "interrupted" || b.status === "failed"),
      ).length;

      const syncMeta = readSyncMeta(c.ownershipPolicyJson);
      const completeness = evaluateMt5ConnectionCompleteness({
        connection: c,
        device: c.device,
        equitySnapshotCount: eqSnapsForConn.length,
        unmappedSpecsCount: unmappedCount,
        totalSpecsCount: specsForConn.length,
        tradesMissingInitialRiskCount: missingRiskCount,
        totalSyncedTradesCount: syncedTrades.length,
        openGapCount: openGaps,
      });

      const realizedLedgerPnlCents = acctTrades
        .filter((t) => isRealizedChallengeTrade(t as any) && !hasUnverifiedEconomics(t))
        .reduce((s, t) => s + (t.netPnlCents || 0), 0);

      const depositWithdrawalDeals = nonTradingDeals.filter(
        (d) => d.classification === "deposit" || d.classification === "withdrawal",
      );
      const rawDepositsWithdrawalsCents = depositWithdrawalDeals.reduce((s, d) => s + d.profitCents, 0);

      const startingBalanceCents = c.account?.startingBalanceCents ?? 0;
      const firstDeposit = depositWithdrawalDeals.find((d) => d.classification === "deposit" && d.profitCents > 0);
      const openingDepositAlreadyInStartingBalance =
        startingBalanceCents > 0 &&
        Boolean(firstDeposit) &&
        firstDeposit!.profitCents === startingBalanceCents &&
        (!earliestTradingDeal ||
          firstDeposit!.executionTimeUtc.getTime() <= earliestTradingDeal.executionTimeUtc.getTime() + 60_000);
      const nonTradingDepositsWithdrawalsCents = openingDepositAlreadyInStartingBalance
        ? rawDepositsWithdrawalsCents - firstDeposit!.profitCents
        : rawDepositsWithdrawalsCents;

      const derivedLedgerBalanceCents = startingBalanceCents + realizedLedgerPnlCents;
      const brokerBalanceCents = c.lastBalanceCents;
      const reconciliationDiffCents =
        brokerBalanceCents != null
          ? brokerBalanceCents - (derivedLedgerBalanceCents + nonTradingDepositsWithdrawalsCents)
          : null;

      return {
        ...c,
        effectiveStatus: completeness.effectiveStatus,
        completeness,
        lastTerminalPollAt: syncMeta.lastTerminalPollAt ?? null,
        lastUploadAttemptAt: syncMeta.lastUploadAttemptAt ?? null,
        lastUploadError: syncMeta.lastUploadError ?? null,
        lastPropReconcileAt: syncMeta.lastPropReconcileAt ?? null,
        accountLabel: syncMeta.accountLabel ?? c.accountName ?? null,
        importNonTradingOps: syncMeta.importNonTradingOps !== false,
        syncedTradesCount: syncedTrades.length,
        notifications: {
          accountSwitch: syncMeta.notifications?.accountSwitch !== false,
          gapRecovery: syncMeta.notifications?.gapRecovery !== false,
          dealRevision: syncMeta.notifications?.dealRevision !== false,
          unmappedSymbol: syncMeta.notifications?.unmappedSymbol !== false,
        },
        freshness: {
          lastHeartbeatAt: c.lastHeartbeatAt ? new Date(c.lastHeartbeatAt).toISOString() : null,
          lastTerminalPollAt: syncMeta.lastTerminalPollAt ?? null,
          lastAccountSyncAt: c.lastAccountSyncAt ? new Date(c.lastAccountSyncAt).toISOString() : null,
          lastPositionSyncAt: c.lastPositionSyncAt ? new Date(c.lastPositionSyncAt).toISOString() : null,
          lastPendingOrderSyncAt: c.lastPendingOrderSyncAt ? new Date(c.lastPendingOrderSyncAt).toISOString() : null,
          lastOrderHistorySyncAt: c.lastOrderHistorySyncAt ? new Date(c.lastOrderHistorySyncAt).toISOString() : null,
          lastDealSyncAt: c.lastDealSyncAt ? new Date(c.lastDealSyncAt).toISOString() : null,
          lastBackfillAt: c.lastBackfillAt ? new Date(c.lastBackfillAt).toISOString() : null,
          lastSuccessfulUploadAt: c.lastSuccessfulUploadAt ? new Date(c.lastSuccessfulUploadAt).toISOString() : null,
          lastPropReconcileAt: syncMeta.lastPropReconcileAt ?? null,
          lastUploadAttemptAt: syncMeta.lastUploadAttemptAt ?? null,
          lastUploadError: syncMeta.lastUploadError ?? null,
        },
        reconciliationSummary: {
          startingBalanceCents,
          realizedLedgerPnlCents,
          derivedLedgerBalanceCents,
          nonTradingDepositsWithdrawalsCents,
          openingDepositIncludedInStartingCents: openingDepositAlreadyInStartingBalance ? firstDeposit!.profitCents : 0,
          brokerBalanceCents,
          brokerEquityCents: c.lastEquityCents,
          brokerCreditCents: c.lastCreditCents,
          brokerFloatingPnlCents: c.lastFloatingPnlCents,
          reconciliationDiffCents,
        },
        excludedSymbols: parseJsonArray<string>(c.excludedSymbolsJson),
        excludedMagicNumbers: parseJsonArray<string>(c.excludedMagicNumbersJson),
        excludedComments: parseJsonArray<string>(c.excludedCommentsJson),
        ownershipPolicy: parseJsonObj(c.ownershipPolicyJson),
        detectedMismatch: parseJsonObj(c.detectedMismatchJson),
      };
    }),
  );

  return {
    devices: devices.map((d) => ({
      ...d,
      tokenPrefix: maskSecretPrefix(d.tokenPrefix),
      connectionsCount: enrichedConnections.filter((c) => c.deviceId === d.id).length,
      activeConnectionsCount: enrichedConnections.filter(
        (c) => c.deviceId === d.id && c.identityStatus !== "revoked",
      ).length,
    })),
    connections: enrichedConnections,
    livePositions,
    pendingOrders,
    matchCandidates: matchCandidates.map((m) => ({
      ...m,
      evidence: parseJsonObj(m.evidenceJson),
    })),
    symbolSpecs,
    backfillRuns: backfillRuns.map((b) => ({
      ...b,
      gaps: parseJsonArray<any>(b.gapsJson),
    })),
    accounts,
    propChallenges,
  };
}
