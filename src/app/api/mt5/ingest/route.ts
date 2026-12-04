import { NextRequest } from "next/server";
import { bad } from "@/lib/api";
import { Mt5IngestBatchSchema } from "@/lib/mt5/types";
import {
  assertNoTradingExecutionOrPasswordPayload,
  authenticateMt5DeviceRequest,
} from "@/lib/mt5/security";
import { ingestMt5Batch } from "@/lib/mt5/service";

const MAX_MT5_INGEST_BYTES = 2 * 1024 * 1024; // 2 MB strict cap

export async function POST(req: NextRequest) {
  const rawBodyText = await req.text();
  if (rawBodyText.length > MAX_MT5_INGEST_BYTES) {
    return Response.json(
      { error: `Payload exceeds maximum size of ${MAX_MT5_INGEST_BYTES} bytes.` },
      { status: 413 },
    );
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

  const parsed = Mt5IngestBatchSchema.safeParse(rawJson);
  if (!parsed.success) {
    return bad("Invalid MT5 ingestion batch payload", parsed.error.flatten());
  }

  const res = await ingestMt5Batch({
    deviceId: auth.device.id,
    userId: auth.device.userId,
    batch: parsed.data,
    rawBodyText,
  });

  if ("error" in res && res.error) {
    return Response.json({ error: res.error }, { status: res.statusCode });
  }

  return Response.json(res.ack, { status: 200 });
}
