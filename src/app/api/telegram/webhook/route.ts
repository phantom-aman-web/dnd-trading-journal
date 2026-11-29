import { NextRequest, NextResponse } from "next/server";
import { processIncomingTelegramUpdate } from "@/lib/telegram/webhook-handler";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest) {
  return NextResponse.json({ ok: true, status: "webhook_endpoint_ready" });
}

export async function POST(req: NextRequest) {
  try {
    const secretTokenHeader = req.headers.get("x-telegram-bot-api-secret-token")?.trim();
    const json: any = await req.json().catch(() => null);
    const result = await processIncomingTelegramUpdate(json, secretTokenHeader);
    return NextResponse.json(result.body, { status: result.status });
  } catch (err: any) {
    console.error("[TelegramWebhook] Unhandled error:", err);
    return NextResponse.json({ ok: true });
  }
}
