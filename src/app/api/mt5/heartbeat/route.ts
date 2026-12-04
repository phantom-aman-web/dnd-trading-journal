import { NextRequest } from "next/server";
import { ok, bad } from "@/lib/api";
import { Mt5HeartbeatSchema } from "@/lib/mt5/types";
import {
  assertNoTradingExecutionOrPasswordPayload,
  assertSupportedSchemaVersion,
  authenticateMt5DeviceRequest,
} from "@/lib/mt5/security";
import { handleMt5Heartbeat } from "@/lib/mt5/service";

export async function POST(req: NextRequest) {
  const rawBodyText = await req.text();
  if (rawBodyText.length > 512_000) {
    return bad("Heartbeat payload exceeds 512KB limit.");
  }

  const auth = await authenticateMt5DeviceRequest(req, rawBodyText);
  if (!auth.authenticated) {
    return Response.json({ error: auth.error }, { status: auth.statusCode });
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawBodyText);
  } catch {
    return bad("Invalid JSON body");
  }

  const roCheck = assertNoTradingExecutionOrPasswordPayload(rawJson);
  if (!roCheck.valid) {
    return Response.json({ error: roCheck.reason }, { status: 403 });
  }

  const parsed = Mt5HeartbeatSchema.safeParse(rawJson);
  if (!parsed.success) {
    return bad("Invalid heartbeat payload", parsed.error.flatten());
  }

  const schemaCheck = assertSupportedSchemaVersion(parsed.data.schemaVersion);
  if (!schemaCheck.supported) {
    return bad(schemaCheck.reason || "Unsupported schema version");
  }

  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    null;

  const result = await handleMt5Heartbeat({
    deviceId: auth.device.id,
    userId: auth.device.userId,
    payload: parsed.data,
    ipAddress: ip,
  });

  return ok(result);
}
