import crypto from "crypto";
import { db } from "@/lib/db";
import { sendMessage, answerCallbackQuery } from "@/lib/telegram/bot-api";
import { decryptBotToken } from "@/lib/telegram/encryption";
import { cancelTaskReminders } from "@/lib/telegram/delivery-engine";

function safeCompare(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function tryDecryptForReply(integration: {
  id: string;
  encryptedBotToken: string;
  botTokenIv: string;
  botTokenTag: string;
}): Promise<string | null> {
  if (!integration.encryptedBotToken) return null;
  try {
    return decryptBotToken(
      integration.encryptedBotToken,
      integration.botTokenIv,
      integration.botTokenTag
    );
  } catch (err: any) {
    console.warn("[TelegramWebhook] Bot token decryption failed for reply", {
      integrationId: integration.id,
      error: err?.message || "decryption_failed",
    });
    return null;
  }
}

async function findFallbackBotTokenForReply(secretTokenHeader?: string): Promise<string | null> {
  const candidates = await db.telegramIntegration.findMany({
    where: { botId: { not: null } },
    orderBy: { updatedAt: "desc" },
    take: 5,
    select: {
      id: true,
      webhookSecret: true,
      encryptedBotToken: true,
      botTokenIv: true,
      botTokenTag: true,
    },
  });

  const prioritized = secretTokenHeader
    ? [
        ...candidates.filter((c) => c.webhookSecret && safeCompare(secretTokenHeader, c.webhookSecret)),
        ...candidates.filter((c) => !c.webhookSecret || !safeCompare(secretTokenHeader, c.webhookSecret)),
      ]
    : candidates;

  for (const candidate of prioritized) {
    const token = await tryDecryptForReply(candidate);
    if (token) return token;
  }
  return null;
}

async function sendPrivateReply(
  botToken: string,
  chatId: string,
  text: string,
  context: Record<string, unknown>
): Promise<{ sent: boolean; messageId?: number; error?: string }> {
  try {
    const sentMsg = await sendMessage(botToken, chatId, text, { parse_mode: "HTML" });
    if (!sentMsg || typeof sentMsg.message_id !== "number") {
      console.error("[TelegramWebhook] sendMessage returned unexpected payload", context);
      return { sent: false, error: "Unexpected Telegram sendMessage response" };
    }
    console.info("[TelegramWebhook] Confirmation/reply sent", {
      ...context,
      messageId: sentMsg.message_id,
    });
    return { sent: true, messageId: sentMsg.message_id };
  } catch (err: any) {
    const errMsg = err?.message || "sendMessage failed";
    console.error("[TelegramWebhook] Failed sending private Telegram reply", {
      ...context,
      error: errMsg,
    });
    return { sent: false, error: errMsg };
  }
}

export interface ProcessWebhookResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Shared processor for inbound Telegram updates (both HTTPS webhook and non-webhook local polling).
 */
export async function processIncomingTelegramUpdate(
  json: any,
  secretTokenHeader?: string
): Promise<ProcessWebhookResult> {
  if (!json || typeof json !== "object") {
    return { status: 400, body: { error: "Invalid payload" } };
  }

  const updateId = json.update_id != null ? String(json.update_id) : "";
  if (!updateId) {
    return { status: 400, body: { error: "Missing update_id" } };
  }

  const updateKind = json.message ? "message" : json.callback_query ? "callback_query" : "other";
  console.info("[TelegramWebhook] Update received", { updateId, updateKind });

  try {
    await db.telegramWebhookUpdate.create({
      data: {
        updateId,
        action: updateKind,
      },
    });
  } catch {
    return { status: 200, body: { ok: true, duplicate: true } };
  }

  // ── CASE 1: MESSAGE (e.g. /start or /start <token>) ─────────────
  if (json.message) {
    const msg = json.message;
    const text: string = typeof msg.text === "string" ? msg.text.trim() : "";
    const rawChatId = msg.chat?.id;
    const chatId = rawChatId != null ? String(rawChatId) : "";
    const telegramUserId = msg.from?.id != null ? String(msg.from.id) : null;
    const chatType = msg.chat?.type;
    const chatUsername = msg.from?.username || msg.chat?.username || null;
    const firstName = msg.from?.first_name || msg.chat?.first_name || null;

    if (!chatId) {
      console.warn("[TelegramWebhook] Message missing chat.id", { updateId });
      return { status: 200, body: { ok: true, ignored: "missing_chat_id" } };
    }

    const startMatch = text.match(/^\/start(?:@\w+)?(?:\s+(.*))?$/i);

    if (startMatch) {
      console.info("[TelegramWebhook] /start command recognized", {
        updateId,
        chatType,
        hasPayload: Boolean(startMatch[1]?.trim()),
      });

      if (chatType !== "private") {
        return { status: 200, body: { ok: true, ignored: "non_private_chat" } };
      }

      const rawPayload = startMatch[1]?.trim() || "";
      const isValidTokenFormat = rawPayload.length > 0 && /^[a-zA-Z0-9_-]{4,64}$/.test(rawPayload);

      // 1A. Malformed payload
      if (rawPayload && !isValidTokenFormat) {
        const botToken = await findFallbackBotTokenForReply(secretTokenHeader);
        if (botToken) {
          await sendPrivateReply(
            botToken,
            chatId,
            `⚠️ <b>Invalid Connection Link</b>\n\nThe <code>/start</code> payload was malformed. Please return to AlphaPips <b>Settings → Telegram</b>, click <b>Link Personal Telegram</b>, and open the generated link directly.`,
            { updateId, reason: "malformed_payload" }
          );
        }
        return { status: 200, body: { ok: true, reason: "malformed_payload" } };
      }

      const linkingToken = rawPayload;

      // 1B. User sent /start WITH a well-formed token
      if (linkingToken) {
        const integration = await db.telegramIntegration.findFirst({
          where: { linkingToken },
        });

        if (!integration) {
          console.info("[TelegramWebhook] Token not found or already consumed", {
            updateId,
            tokenPrefix: linkingToken.slice(0, 4),
          });

          const alreadyLinked = await db.telegramIntegration.findFirst({
            where: { privateChatId: chatId, isPrivateLinked: true },
          });

          if (alreadyLinked) {
            const botToken = await tryDecryptForReply(alreadyLinked);
            if (botToken) {
              await sendPrivateReply(
                botToken,
                chatId,
                `✅ <b>Personal Telegram Already Connected</b>\n\nYour Personal Telegram account is already connected to AlphaPips (@${alreadyLinked.botUsername || "bot"}). No duplicate connection was created.`,
                { updateId, integrationId: alreadyLinked.id, reason: "already_linked" }
              );
            }
            return { status: 200, body: { ok: true, reason: "already_linked" } };
          }

          const fallbackToken = await findFallbackBotTokenForReply(secretTokenHeader);
          if (fallbackToken) {
            await sendPrivateReply(
              fallbackToken,
              chatId,
              `⚠️ <b>Connection Link Invalid or Expired</b>\n\nThis Personal Telegram connection link is invalid, expired, or has already been used. Please return to AlphaPips <b>Settings → Telegram</b> and click <b>Link Personal Telegram</b> to generate a new link.`,
              { updateId, reason: "invalid_or_consumed_token" }
            );
          }
          return { status: 200, body: { ok: true, reason: "invalid_or_consumed_token" } };
        }

        if (integration.webhookSecret && secretTokenHeader) {
          if (!safeCompare(secretTokenHeader, integration.webhookSecret)) {
            console.warn("[TelegramWebhook] Webhook secret mismatch — run sync_webhook to re-sync secret_token", {
              updateId,
              integrationId: integration.id,
            });
            // Remove dedup marker so a re-synced webhook retry is not dropped as duplicate
            await db.telegramWebhookUpdate.deleteMany({ where: { updateId } }).catch(() => {});
            return { status: 401, body: { error: "Unauthorized webhook secret" } };
          }
        }

        if (integration.linkingTokenExpiresAt && new Date() > integration.linkingTokenExpiresAt) {
          console.info("[TelegramWebhook] Linking token expired", {
            updateId,
            integrationId: integration.id,
          });
          const botToken = await tryDecryptForReply(integration);
          if (botToken) {
            await sendPrivateReply(
              botToken,
              chatId,
              `⚠️ <b>Connection Link Expired</b>\n\nThis linking token has expired (links are valid for 15 minutes). Please return to AlphaPips <b>Settings → Telegram</b> and click <b>Link Personal Telegram</b> to generate a fresh link.`,
              { updateId, integrationId: integration.id, reason: "token_expired" }
            );
          }
          return { status: 200, body: { ok: true, reason: "token_expired" } };
        }

        const wasAlreadyLinkedSameChat =
          integration.isPrivateLinked && integration.privateChatId === chatId;

        const updated = await db.telegramIntegration.updateMany({
          where: {
            id: integration.id,
            linkingToken,
            linkingTokenExpiresAt: { gt: new Date() },
          },
          data: {
            privateChatId: chatId,
            privateChatUsername: chatUsername,
            privateFirstName: firstName,
            isPrivateLinked: true,
            privateLinkedAt: new Date(),
            linkingToken: null,
            linkingTokenExpiresAt: null,
            lastError: null,
          },
        });

        if (updated.count > 0) {
          console.info("[TelegramWebhook] Personal Telegram association saved", {
            updateId,
            integrationId: integration.id,
            userId: integration.userId,
            telegramUserId,
            wasAlreadyLinkedSameChat,
          });

          const botToken = await tryDecryptForReply(integration);
          if (botToken) {
            const welcomeText = wasAlreadyLinkedSameChat
              ? `✅ <b>Personal Telegram Already Connected</b>\n\nYour Personal Telegram account is connected to AlphaPips, <b>${firstName || "Trader"}</b>. You will continue receiving your personal notifications here.`
              : `✅ <b>Your Personal Telegram account has been connected successfully.</b>\n\nWelcome, <b>${firstName || "Trader"}</b>! You can now receive your personal notifications and Trading To-Do reminders directly in this private chat.`;

            const replyResult = await sendPrivateReply(botToken, chatId, welcomeText, {
              updateId,
              integrationId: integration.id,
              userId: integration.userId,
            });
            if (!replyResult.sent) {
              await db.telegramIntegration
                .update({
                  where: { id: integration.id },
                  data: { lastError: `Connected, but welcome reply failed: ${replyResult.error}` },
                })
                .catch(() => {});
            }
          }
        }
      }

      // 1C. User sent /start WITHOUT a token
      else {
        const alreadyLinked = await db.telegramIntegration.findFirst({
          where: { privateChatId: chatId, isPrivateLinked: true },
        });

        if (alreadyLinked) {
          const botToken = await tryDecryptForReply(alreadyLinked);
          if (botToken) {
            await sendPrivateReply(
              botToken,
              chatId,
              `✅ <b>Personal Telegram Active</b>\n\nYour Personal Telegram account is already connected to AlphaPips (@${alreadyLinked.botUsername || "bot"}). Personal task reminders and notifications will arrive here automatically.`,
              { updateId, integrationId: alreadyLinked.id, reason: "start_no_token_linked" }
            );
          }
        } else {
          const fallbackToken = await findFallbackBotTokenForReply(secretTokenHeader);
          if (fallbackToken) {
            await sendPrivateReply(
              fallbackToken,
              chatId,
              `👋 <b>Welcome to AlphaPips!</b>\n\nTo connect your Personal Telegram account:\n1. Open AlphaPips in your browser\n2. Go to <b>Settings → Telegram</b>\n3. Click <b>Link Personal Telegram</b> and tap the generated link.\n\nPressing <b>Start</b> without a connection link cannot identify your AlphaPips account.`,
              { updateId, reason: "start_no_token_unlinked" }
            );
          }
        }
      }
    }
  }

  // ── CASE 2: INLINE KEYBOARD CALLBACK QUERY ─────────────────────
  if (json.callback_query) {
    const cb = json.callback_query;
    const cbId = cb.id;
    const data: string = cb.data || "";
    const fromChatId = String(cb.from?.id || cb.message?.chat?.id || "");

    const integration = await db.telegramIntegration.findFirst({
      where: { privateChatId: fromChatId },
    });

    if (!integration) {
      return { status: 200, body: { ok: true } };
    }

    if (integration.webhookSecret && secretTokenHeader) {
      if (!safeCompare(secretTokenHeader, integration.webhookSecret)) {
        return { status: 401, body: { error: "Unauthorized webhook secret" } };
      }
    }

    const botToken = await tryDecryptForReply(integration);

    if (data.startsWith("task_done:")) {
      const taskId = data.replace("task_done:", "").trim();
      const task = await (db as any).tradingTask.findFirst({
        where: { id: taskId, userId: integration.userId },
      });

      if (task) {
        await (db as any).tradingTask.update({
          where: { id: taskId },
          data: {
            status: "completed",
            completedAt: new Date(),
          },
        });

        await cancelTaskReminders(taskId, integration.userId);

        if (botToken) {
          await answerCallbackQuery(botToken, cbId, {
            text: `✅ Task "${task.title}" marked completed!`,
            show_alert: false,
          }).catch(() => {});
        }
      } else if (botToken) {
        await answerCallbackQuery(botToken, cbId, {
          text: "Task not found or already completed.",
          show_alert: true,
        }).catch(() => {});
      }
    } else if (data.startsWith("task_snooze:")) {
      const [, taskId, minsStr] = data.split(":");
      const mins = Number(minsStr) || 15;

      const task = await (db as any).tradingTask.findFirst({
        where: { id: taskId, userId: integration.userId },
      });

      if (task) {
        const snoozeUntil = new Date(Date.now() + mins * 60 * 1000);

        await db.telegramDelivery.create({
          data: {
            userId: integration.userId,
            integrationId: integration.id,
            jobType: "todo_reminder",
            status: "pending",
            idempotencyKey: `rem:task:${taskId}:snooze:${snoozeUntil.getTime()}`,
            taskId,
            chatId: fromChatId,
            scheduledFor: snoozeUntil,
          },
        });

        if (botToken) {
          await answerCallbackQuery(botToken, cbId, {
            text: `⏰ Snoozed for ${mins} minutes.`,
            show_alert: false,
          }).catch(() => {});
        }
      }
    }
  }

  return { status: 200, body: { ok: true } };
}
