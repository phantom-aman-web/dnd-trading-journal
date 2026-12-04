import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import { invalidateCache } from "@/lib/server-cache";
import { audit } from "@/lib/audit";
import { reconcilePropChallengesForAccount } from "@/lib/prop-reconciliation";
import {
  confirmMt5AccountMapping,
  deleteMt5ConnectionImportedData,
  mergeOwnershipWithSyncMeta,
  previewDeleteMt5ConnectionData,
  renameMt5Device,
  revokeMt5Device,
  rotateMt5DeviceToken,
  setMt5DevicePaused,
  unlinkMt5ConnectionAccount,
} from "@/lib/mt5/service";

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await ctx.params;
  const body = await parseJson<any>(req);
  if (!body) return bad("Invalid JSON body");

  try {
    if (body.action === "rotate_token") {
      const res = await rotateMt5DeviceToken(user.id, id);
      return ok(res);
    }

    if (body.action === "revoke") {
      const res = await revokeMt5Device(user.id, id);
      return ok(res);
    }

    if (body.action === "rename_device") {
      if (!body.name || typeof body.name !== "string") return bad("Device name is required.");
      const res = await renameMt5Device(user.id, id, body.name);
      return ok(res);
    }

    if (body.action === "pause_device" || body.action === "resume_device") {
      const res = await setMt5DevicePaused(user.id, id, body.action === "pause_device");
      return ok(res);
    }

    if (body.action === "unlink_account") {
      const res = await unlinkMt5ConnectionAccount(user.id, id);
      return ok(res);
    }

    if (body.action === "preview_delete_imported") {
      const preview = await previewDeleteMt5ConnectionData(user.id, id);
      return ok({ preview });
    }

    if (body.action === "delete_imported_data") {
      if (String(body.confirmPhrase || "").trim() !== "DELETE MT5 DATA") {
        return bad('Confirmation phrase "DELETE MT5 DATA" is required.');
      }
      const res = await deleteMt5ConnectionImportedData({
        userId: user.id,
        connectionId: id,
        removeConnection: Boolean(body.removeConnection),
      });
      return ok({ deleted: true, summary: res });
    }

    if (body.action === "assign_prop_challenge") {
      const conn = await db.mt5TerminalConnection.findFirst({
        where: { id, userId: user.id },
      });
      if (!conn) return notFound("MT5 terminal connection not found.");
      if (!conn.accountId) return bad("Link this MT5 connection to an AlphaPips trading account first.");

      const challengeId = body.propChallengeId ? String(body.propChallengeId) : null;
      if (challengeId) {
        const challenge = await db.propChallenge.findFirst({
          where: { id: challengeId, userId: user.id },
        });
        if (!challenge) return notFound("Prop challenge not found.");
        await db.propChallenge.update({
          where: { id: challenge.id },
          data: { accountId: conn.accountId },
        });
        await reconcilePropChallengesForAccount(user.id, conn.accountId).catch(() => []);
      }
      invalidateCache(`prop-challenges:${user.id}`);
      invalidateCache(`accounts:${user.id}`);
      await audit("mt5.prop_challenge_assigned", "mt5TerminalConnection", conn.id, { challengeId });
      return ok({ assigned: true, challengeId });
    }

    if (body.action === "confirm_mapping") {
      if (!body.accountId) return bad("accountId is required.");
      const updated = await confirmMt5AccountMapping({
        userId: user.id,
        connectionId: id,
        accountId: String(body.accountId),
        confirmAccountSwitch: Boolean(body.confirmAccountSwitch),
      });
      if (body.propChallengeId) {
        const challenge = await db.propChallenge.findFirst({
          where: { id: String(body.propChallengeId), userId: user.id },
        });
        if (challenge) {
          await db.propChallenge.update({
            where: { id: challenge.id },
            data: { accountId: String(body.accountId) },
          });
          await reconcilePropChallengesForAccount(user.id, String(body.accountId)).catch(() => []);
        }
      }
      return ok({ connection: updated });
    }

    if (body.action === "update_connection") {
      const conn = await db.mt5TerminalConnection.findFirst({
        where: { id, userId: user.id },
      });
      if (!conn) return notFound("MT5 terminal connection not found");

      if (body.defaultStrategyId) {
        const strat = await db.strategy.findFirst({
          where: { id: String(body.defaultStrategyId), userId: user.id },
        });
        if (!strat) return bad("Default strategy not found or access denied.");
      }

      const data: Record<string, any> = {};
      if (typeof body.syncEnabled === "boolean") data.syncEnabled = body.syncEnabled;
      if (typeof body.syncPaused === "boolean") {
        data.syncPaused = body.syncPaused;
        if (body.syncPaused) {
          data.connectionStatus = "sync_paused";
        } else if (conn.identityStatus === "confirmed") {
          data.connectionStatus = "connected";
        }
      }
      if (typeof body.autoCreateTrades === "boolean") data.autoCreateTrades = body.autoCreateTrades;
      if (typeof body.autoImportHistorical === "boolean") data.autoImportHistorical = body.autoImportHistorical;
      if (typeof body.importPendingOrders === "boolean") data.importPendingOrders = body.importPendingOrders;
      if (typeof body.syncLivePositions === "boolean") data.syncLivePositions = body.syncLivePositions;
      if ("defaultStrategyId" in body) data.defaultStrategyId = body.defaultStrategyId || null;
      if (Array.isArray(body.excludedSymbols)) {
        data.excludedSymbolsJson = JSON.stringify(
          body.excludedSymbols.map((s: any) => String(s).trim().toUpperCase()).filter(Boolean),
        );
      }
      if (Array.isArray(body.excludedMagicNumbers)) {
        data.excludedMagicNumbersJson = JSON.stringify(
          body.excludedMagicNumbers.map((s: any) => String(s).trim()).filter(Boolean),
        );
      }
      if (Array.isArray(body.excludedComments)) {
        data.excludedCommentsJson = JSON.stringify(
          body.excludedComments.map((s: any) => String(s).trim()).filter(Boolean),
        );
      }
      if (
        (body.ownershipPolicy && typeof body.ownershipPolicy === "object") ||
        "accountLabel" in body ||
        typeof body.importNonTradingOps === "boolean" ||
        (body.notifications && typeof body.notifications === "object")
      ) {
        data.ownershipPolicyJson = mergeOwnershipWithSyncMeta(
          conn.ownershipPolicyJson,
          {
            ...("accountLabel" in body
              ? { accountLabel: body.accountLabel ? String(body.accountLabel).trim().slice(0, 80) : null }
              : {}),
            ...(typeof body.importNonTradingOps === "boolean"
              ? { importNonTradingOps: body.importNonTradingOps }
              : {}),
            ...(body.notifications && typeof body.notifications === "object"
              ? { notifications: body.notifications }
              : {}),
          },
          body.ownershipPolicy && typeof body.ownershipPolicy === "object" ? body.ownershipPolicy : undefined,
        );
      }
      if ("accountLabel" in body) {
        data.accountName = body.accountLabel ? String(body.accountLabel).trim().slice(0, 80) : conn.accountName;
      }
      if (typeof body.positionPollSec === "number") {
        data.positionPollSec = Math.max(2, Math.min(60, Math.round(body.positionPollSec)));
      }
      if (typeof body.orderPollSec === "number") {
        data.orderPollSec = Math.max(2, Math.min(60, Math.round(body.orderPollSec)));
      }
      if (typeof body.accountPollSec === "number") {
        data.accountPollSec = Math.max(3, Math.min(120, Math.round(body.accountPollSec)));
      }
      if (typeof body.historyPollSec === "number") {
        data.historyPollSec = Math.max(5, Math.min(300, Math.round(body.historyPollSec)));
      }
      if (typeof body.snapshotIntervalSec === "number") {
        data.snapshotIntervalSec = Math.max(15, Math.min(600, Math.round(body.snapshotIntervalSec)));
      }
      if (typeof body.backfillRange === "string") {
        data.backfillRange = body.backfillRange;
      }

      const updated = await db.mt5TerminalConnection.update({
        where: { id: conn.id },
        data,
      });
      await audit("mt5.connection_updated", "mt5TerminalConnection", conn.id, data);
      invalidateCache(`accounts:${user.id}`);
      return ok({ connection: updated });
    }

    if (body.action === "disconnect_terminal") {
      const conn = await db.mt5TerminalConnection.findFirst({
        where: { id, userId: user.id },
      });
      if (!conn) return notFound("MT5 terminal connection not found");

      const updated = await db.mt5TerminalConnection.update({
        where: { id: conn.id },
        data: {
          syncEnabled: false,
          syncPaused: true,
          identityStatus: "revoked",
          connectionStatus: "auth_expired",
        },
      });
      await audit("mt5.terminal_disconnected", "mt5TerminalConnection", conn.id, {});
      invalidateCache(`accounts:${user.id}`);
      return ok({ connection: updated });
    }

    return bad("Unsupported MT5 device/connection action.");
  } catch (err) {
    return bad(err instanceof Error ? err.message : "Operation failed.");
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await ctx.params;
  const device = await db.mt5Device.findFirst({
    where: { id, userId: user.id },
  });
  if (device) {
    await db.mt5Device.delete({ where: { id: device.id } });
    await audit("mt5.device_deleted", "mt5Device", device.id, {});
    return ok({ deleted: true, kind: "device" });
  }

  const conn = await db.mt5TerminalConnection.findFirst({
    where: { id, userId: user.id },
  });
  if (conn) {
    await db.mt5TerminalConnection.delete({ where: { id: conn.id } });
    await audit("mt5.connection_deleted", "mt5TerminalConnection", conn.id, {});
    return ok({ deleted: true, kind: "connection" });
  }

  return notFound("MT5 device or terminal connection not found.");
}
