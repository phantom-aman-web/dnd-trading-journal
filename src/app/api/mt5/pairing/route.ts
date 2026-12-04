import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import { Mt5PairingRedeemSchema } from "@/lib/mt5/types";
import { createMt5PairingCode, redeemMt5PairingCode } from "@/lib/mt5/service";

export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const codes = await db.mt5PairingCode.findMany({
    where: {
      userId: user.id,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: {
      id: true,
      codePrefix: true,
      label: true,
      expiresAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  return ok({ items: codes });
}

export async function POST(req: NextRequest) {
  const body = await parseJson<any>(req);
  if (!body) return bad("Invalid JSON body");

  // Connector-initiated code redemption (authenticates via high-entropy single-use code!)
  if (body.action === "redeem") {
    const parsed = Mt5PairingRedeemSchema.safeParse(body);
    if (!parsed.success) {
      return bad("Invalid pairing payload", parsed.error.flatten());
    }

    try {
      const ip =
        req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
        req.headers.get("x-real-ip") ||
        "local";
      const result = await redeemMt5PairingCode({
        ...parsed.data,
        ipAddress: ip,
      });
      return ok(result, 201);
    } catch (err) {
      return bad(err instanceof Error ? err.message : "Pairing failed");
    }
  }

  // Authenticated UI user generating a fresh single-use pairing code
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  try {
    const created = await createMt5PairingCode(user.id, typeof body.label === "string" ? body.label : null);
    return ok(created, 201);
  } catch (err) {
    return bad(err instanceof Error ? err.message : "Failed to create pairing code");
  }
}
