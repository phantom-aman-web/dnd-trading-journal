import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError } from "@/lib/api";
import { decryptBotToken } from "@/lib/telegram/encryption";
import { ensureWebhookRegistered, getWebhookInfo } from "@/lib/telegram/bot-api";
import { processIncomingTelegramUpdate } from "@/lib/telegram/webhook-handler";
import crypto from "crypto";

export const dynamic = "force-dynamic";

/**
 * When running locally (no HTTPS webhook active), safely polls Telegram `getUpdates`
 * only if `getWebhookInfo().url` is empty (preventing any webhook/polling 409 conflict).
 */
async function pollPendingUpdatesWhenNoWebhook(rawToken: string, webhookSecret?: string | null) {
  try {
    const info = await getWebhookInfo(rawToken);
    if (info.url && info.url.trim().length > 0) {
      return; // Webhook is active — never call getUpdates
    }
    const res = await fetch(`https://api.telegram.org/bot${rawToken}/getUpdates?limit=20&timeout=0`, {
      method: "GET",
      cache: "no-store",
    });
    const json: any = await res.json().catch(() => null);
    if (!json?.ok || !Array.isArray(json.result) || json.result.length === 0) return;

    let highestOffset = 0;
    for (const upd of json.result) {
      if (typeof upd.update_id === "number" && upd.update_id >= highestOffset) {
        highestOffset = upd.update_id + 1;
      }
      await processIncomingTelegramUpdate(upd, webhookSecret || undefined);
    }

    if (highestOffset > 0) {
      await fetch(`https://api.telegram.org/bot${rawToken}/getUpdates?offset=${highestOffset}&limit=1&timeout=0`, {
        method: "GET",
        cache: "no-store",
      }).catch(() => {});
    }
  } catch {
    // Non-fatal fallback
  }
}

export async function GET(_req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  let integration = await db.telegramIntegration.findUnique({
    where: { userId: user.id },
    select: {
      isPrivateLinked: true,
      privateChatId: true,
      privateChatUsername: true,
      privateFirstName: true,
      privateLinkedAt: true,
      linkingTokenExpiresAt: true,
      encryptedBotToken: true,
      botTokenIv: true,
      botTokenTag: true,
      webhookSecret: true,
    },
  });

  if (!integration) {
    return bad("Telegram integration not configured.");
  }

  // If still waiting to link and running without a webhook, poll getUpdates safely
  if (!integration.isPrivateLinked && integration.encryptedBotToken) {
    try {
      const rawToken = decryptBotToken(
        integration.encryptedBotToken,
        integration.botTokenIv,
        integration.botTokenTag
      );
      await pollPendingUpdatesWhenNoWebhook(rawToken, integration.webhookSecret);
      const refreshed = await db.telegramIntegration.findUnique({
        where: { userId: user.id },
        select: {
          isPrivateLinked: true,
          privateChatId: true,
          privateChatUsername: true,
          privateFirstName: true,
          privateLinkedAt: true,
          linkingTokenExpiresAt: true,
          encryptedBotToken: true,
          botTokenIv: true,
          botTokenTag: true,
          webhookSecret: true,
        },
      });
      if (refreshed) integration = refreshed;
    } catch {
      // Decryption failed or network unreachable; preserve existing DB state
    }
  }

  const isExpired = Boolean(
    integration.linkingTokenExpiresAt &&
      new Date() > integration.linkingTokenExpiresAt &&
      !integration.isPrivateLinked
  );

  return NextResponse.json(
    {
      isPrivateLinked: integration.isPrivateLinked,
      privateChatUsername: integration.privateChatUsername,
      privateFirstName: integration.privateFirstName,
      privateLinkedAt: integration.privateLinkedAt,
      expired: isExpired,
    },
    {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        Pragma: "no-cache",
        Expires: "0",
      },
    }
  );
}

export async function POST(_req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const integration = await db.telegramIntegration.findUnique({
    where: { userId: user.id },
  });

  if (!integration || !integration.botUsername) {
    return bad("Telegram bot not connected. Connect your bot first.");
  }

  // Ensure webhook registration is active or attempted with production URL
  let webhookStatus = { registered: false, error: null as string | null };
  if (integration.encryptedBotToken) {
    try {
      const rawToken = decryptBotToken(
        integration.encryptedBotToken,
        integration.botTokenIv,
        integration.botTokenTag
      );
      const secret = integration.webhookSecret || crypto.randomBytes(32).toString("hex");
      if (!integration.webhookSecret) {
        await db.telegramIntegration.update({
          where: { id: integration.id },
          data: { webhookSecret: secret },
        });
      }
      const reg = await ensureWebhookRegistered(rawToken, secret);
      webhookStatus = {
        registered: reg.success,
        error: reg.error || null,
      };
    } catch (decErr: any) {
      webhookStatus = { registered: false, error: decErr.message };
    }
  }

  // Generate cryptographically random 32-character single-use linking token (16 bytes = 32 hex chars, well below Telegram 64 char limit)
  const token = crypto.randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes TTL

  await db.telegramIntegration.update({
    where: { userId: user.id },
    data: {
      linkingToken: token,
      linkingTokenExpiresAt: expiresAt,
    },
  });

  const deepLink = `https://t.me/${integration.botUsername}?start=${token}`;

  return ok({
    token,
    deepLink,
    botUsername: integration.botUsername,
    expiresAt,
    webhookRegistered: webhookStatus.registered,
    webhookError: webhookStatus.error,
  });
}
