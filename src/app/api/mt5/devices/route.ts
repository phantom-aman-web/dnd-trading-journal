import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, toApiError } from "@/lib/api";
import { maskSecretPrefix } from "@/lib/mt5/security";

export async function GET(_req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const devices = await db.mt5Device.findMany({
    where: { userId: user.id },
    include: {
      connections: {
        include: {
          account: {
            select: { id: true, name: true, broker: true, currency: true, accountType: true },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return ok({
    items: devices.map((d) => ({
      id: d.id,
      name: d.name,
      machineId: d.machineId,
      osVersion: d.osVersion,
      connectorVersion: d.connectorVersion,
      schemaVersion: d.schemaVersion,
      tokenPrefix: maskSecretPrefix(d.tokenPrefix),
      tokenLastRotatedAt: d.tokenLastRotatedAt,
      tokenExpiresAt: d.tokenExpiresAt,
      status: d.status,
      readOnlyVerified: d.readOnlyVerified,
      lastHeartbeatAt: d.lastHeartbeatAt,
      lastError: d.lastError,
      revokedAt: d.revokedAt,
      createdAt: d.createdAt,
      connections: d.connections,
    })),
  });
}
