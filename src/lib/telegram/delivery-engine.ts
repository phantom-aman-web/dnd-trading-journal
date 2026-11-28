/**
 * AlphaPips — Telegram Durable Delivery Engine & Outbox Worker
 * Manages atomic job leasing, retries with exponential backoff, media fetching,
 * and delivery tracking without blocking user transactions.
 */

import { db } from "@/lib/db";
import crypto from "crypto";
import fs from "fs";
import { decryptBotToken } from "./encryption";
import {
  sendMessage,
  sendPhoto,
  sendMediaGroup,
  TelegramApiError,
  MediaGroupItem,
} from "./bot-api";
import {
  formatTradePublicationMessage,
  formatTradeClosureUpdateMessage,
  formatTradingTodoReminderMessage,
  renderMessagePlaceholders,
  FormatterTradeInput,
  FormatterTaskInput,
  TemplateConfigOptions,
} from "./formatter";
import { readStored } from "@/lib/storage";

export interface QueueTradePublishOptions {
  tradeId: string;
  userId: string;
  isNewTrade?: boolean;
  isManual?: boolean;
  requestId?: string;
  idempotencyKey?: string;
  customPostId?: string;
  customMessageText?: string;
  parseMode?: "plain" | "HTML";
  selectedMediaIds?: string[];
  skipBackgroundTick?: boolean;
}

export interface TradeSaveTelegramPostInput {
  messageText?: string;
  parseMode?: "plain" | "HTML";
  selectedMediaIds?: string[];
  templateId?: string | null;
}

export interface TradeSaveTelegramInput {
  tradeId: string;
  userId: string;
  isDraft: boolean;
  publishToTelegram?: boolean;
  telegramPost?: TradeSaveTelegramPostInput | null;
  telegramRequestId?: string | null;
  sendImmediately?: boolean;
}

export interface TradeSaveTelegramResult {
  status:
    | "skipped_disabled"
    | "skipped_draft"
    | "skipped_empty"
    | "not_connected"
    | "published"
    | "partial_failed"
    | "queued"
    | "failed";
  queued: boolean;
  message: string;
  postId?: string | null;
  deliveryId?: string | null;
  resolvedMessageText?: string;
  selectedMediaCount?: number;
}

export interface QueueTradeClosureOptions {
  tradeId: string;
  userId: string;
}

export interface QueueTodoReminderOptions {
  taskId: string;
  userId: string;
  scheduledFor: Date;
  intervalMinutes?: number;
}

export interface ProcessBatchResult {
  claimed: number;
  delivered: number;
  failed: number;
  retried: number;
  uncertain: number;
}

/**
 * Chunks an array into batches of at most size chunkSize.
 */
export function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Queues a durable publication job for an executed trade.
 * For automatic events: generates deterministic idempotency key `pub:trade:<id>:publish` to deduplicate.
 * For manual republish: generates distinct event key `pub:trade:<id>:manual:<timestamp>` to preserve history.
 * Never throws — guarantees trade creation / edit succeeds even if outbox fails.
 */
export async function queueTradePublication(
  options: QueueTradePublishOptions
): Promise<string | null> {
  try {
    const { tradeId, userId } = options;

    // Check if integration and publishing are enabled for user
    const integration = await db.telegramIntegration.findUnique({
      where: { userId },
      include: { publishingSettings: true },
    });

    const hasCustomPost = options.customMessageText !== undefined;
    if (!integration || !integration.channelId) {
      return null;
    }
    if (!hasCustomPost && !options.isManual && !integration.publishingSettings?.enabled) {
      return null;
    }

    const idempotencyKey =
      options.idempotencyKey ||
      (options.isManual || hasCustomPost
        ? `pub:trade:${tradeId}:manual:${options.requestId || crypto.randomUUID()}`
        : `pub:trade:${tradeId}:publish`);

    const payloadJson = hasCustomPost
      ? JSON.stringify({
          customPost: true,
          customPostId: options.customPostId || null,
          messageText: options.customMessageText || "",
          parseMode: options.parseMode === "HTML" ? "HTML" : "plain",
          mediaIds: Array.isArray(options.selectedMediaIds) ? options.selectedMediaIds : [],
        })
      : null;

    // Upsert or create delivery job
    const delivery = await db.telegramDelivery.upsert({
      where: { idempotencyKey },
      create: {
        userId,
        integrationId: integration.id,
        jobType: "trade_publish",
        status: "pending",
        idempotencyKey,
        tradeId,
        channelId: integration.channelId,
        payloadJson,
        scheduledFor: new Date(),
      },
      update: {
        payloadJson,
        scheduledFor: new Date(),
      },
    });

    // Trigger immediate background worker tick without awaiting (unless caller dispatches inline)
    if (!options.skipBackgroundTick) {
      triggerWorkerProcessing().catch(() => {});
    }

    return delivery.id;
  } catch (err) {
    console.error("Non-fatal: Failed to queue Telegram trade publication:", err);
    return null;
  }
}

function tradeToFormatterInput(trade: any): FormatterTradeInput {
  return {
    instrumentSymbol: trade.instrumentSymbol,
    direction: trade.direction,
    status: trade.status,
    market: trade.market,
    session: trade.session,
    timeframe: trade.timeframe,
    entryPriceAvg: trade.entryPriceAvg,
    exitPriceAvg: trade.exitPriceAvg,
    plannedEntryPrice: trade.plannedEntryPrice,
    plannedStopPrice: trade.plannedStopPrice,
    plannedTargetPrice: trade.plannedTargetPrice,
    plannedRiskPct: trade.plannedRiskPct,
    plannedRiskAmountCents: trade.plannedRiskAmountCents,
    plannedRR: trade.plannedRR,
    actualR: trade.actualR,
    netPnlCents: trade.netPnlCents,
    grossPnlCents: trade.grossPnlCents,
    feesCents: trade.feesCents,
    positionSize: trade.positionSize,
    accountName: trade.account?.name ?? null,
    accountCurrency: trade.account?.currency ?? null,
    strategyName: trade.strategy?.name ?? null,
    setupGrade: trade.setupGrade,
    setupScore: trade.setupScore,
    entryTime: trade.entryTime ? new Date(trade.entryTime).toISOString() : null,
    exitTime: trade.exitTime ? new Date(trade.exitTime).toISOString() : null,
    notes: trade.notes,
    lessons: trade.lessons,
    tags: trade.tagsJson ? JSON.parse(trade.tagsJson) : [],
    setupJson: trade.setupJson,
    thesisJson: trade.thesisJson,
  };
}

/**
 * Save-then-publish coordinator invoked strictly AFTER trade creation/update and media attachment.
 * Resolves placeholders against the persisted trade, verifies channel ownership & media scoping,
 * persists TelegramTradePost, queues delivery, and never throws or rolls back the saved trade.
 */
export async function persistAndQueueTradeTelegramPost(
  input: TradeSaveTelegramInput
): Promise<TradeSaveTelegramResult> {
  try {
    const customInput = input.telegramPost ?? null;

    if (input.isDraft) {
      if (customInput && (customInput.messageText?.trim() || (customInput.selectedMediaIds?.length ?? 0) > 0)) {
        const requestedIds = Array.isArray(customInput.selectedMediaIds)
          ? customInput.selectedMediaIds.filter((x): x is string => typeof x === "string")
          : [];
        let validDraftMediaIds: string[] = [];
        if (requestedIds.length > 0) {
          const ownedMedia = await db.tradeMedia.findMany({
            where: { userId: input.userId, tradeId: input.tradeId, id: { in: requestedIds }, kind: "image" },
            select: { id: true },
          });
          const ownedSet = new Set(ownedMedia.map((m) => m.id));
          validDraftMediaIds = requestedIds.filter((id) => ownedSet.has(id));
        }

        const draftPost = await db.telegramTradePost.upsert({
          where: { userId_tradeId: { userId: input.userId, tradeId: input.tradeId } },
          create: {
            userId: input.userId,
            tradeId: input.tradeId,
            sourceTemplate: customInput.templateId || null,
            messageText: String(customInput.messageText || ""),
            parseMode: customInput.parseMode === "HTML" ? "HTML" : "plain",
            selectedMediaIdsJson: JSON.stringify(validDraftMediaIds),
            status: "draft",
          },
          update: {
            sourceTemplate: customInput.templateId || null,
            messageText: String(customInput.messageText || ""),
            parseMode: customInput.parseMode === "HTML" ? "HTML" : "plain",
            selectedMediaIdsJson: JSON.stringify(validDraftMediaIds),
            status: "draft",
          },
        });
        return {
          status: "skipped_draft",
          queued: false,
          postId: draftPost.id,
          message: "Trade saved as draft; Telegram post draft preserved without publishing.",
        };
      }
      return {
        status: "skipped_draft",
        queued: false,
        message: "Trade saved as draft; Telegram publishing skipped.",
      };
    }

    if (input.publishToTelegram !== true) {
      return {
        status: "skipped_disabled",
        queued: false,
        message: "Telegram publishing toggle is off.",
      };
    }

    const trade = await db.trade.findFirst({
      where: { id: input.tradeId, userId: input.userId },
      include: {
        account: { select: { name: true, currency: true } },
        strategy: { select: { name: true } },
        media: {
          where: { kind: "image" },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        },
      },
    });

    if (!trade) {
      return {
        status: "failed",
        queued: false,
        message: "Saved trade record could not be loaded for Telegram publishing.",
      };
    }

    const ownedMediaSet = new Set(trade.media.map((m) => m.id));
    const isCustom = Boolean(customInput);
    const parseMode: "plain" | "HTML" = customInput?.parseMode === "HTML" ? "HTML" : "plain";

    let validSelectedIds: string[] = [];
    if (isCustom && Array.isArray(customInput?.selectedMediaIds)) {
      const seen = new Set<string>();
      for (const rawId of customInput.selectedMediaIds) {
        if (typeof rawId === "string" && ownedMediaSet.has(rawId) && !seen.has(rawId)) {
          seen.add(rawId);
          validSelectedIds.push(rawId);
        }
      }
    }

    const formatterInput = tradeToFormatterInput(trade);
    const resolvedMessageText = isCustom
      ? renderMessagePlaceholders(String(customInput?.messageText || ""), formatterInput, {
          parseMode,
          missingFallback: "",
        }).trim()
      : "";

    if (isCustom && !resolvedMessageText && validSelectedIds.length === 0) {
      return {
        status: "skipped_empty",
        queued: false,
        message: "No Telegram message or screenshots selected; trade saved without publishing.",
      };
    }

    const integration = await db.telegramIntegration.findUnique({
      where: { userId: input.userId },
      include: { publishingSettings: true },
    });

    const isConnectedAndVerified = Boolean(
      integration && integration.channelId && integration.channelVerified
    );

    if (!isConnectedAndVerified) {
      let postId: string | null = null;
      if (isCustom) {
        const failedDraft = await db.telegramTradePost.upsert({
          where: { userId_tradeId: { userId: input.userId, tradeId: trade.id } },
          create: {
            userId: input.userId,
            tradeId: trade.id,
            sourceTemplate: customInput?.templateId || null,
            messageText: resolvedMessageText,
            parseMode,
            selectedMediaIdsJson: JSON.stringify(validSelectedIds),
            status: "failed",
            lastError: "Telegram channel is not connected and verified.",
          },
          update: {
            sourceTemplate: customInput?.templateId || null,
            messageText: resolvedMessageText,
            parseMode,
            selectedMediaIdsJson: JSON.stringify(validSelectedIds),
            status: "failed",
            lastError: "Telegram channel is not connected and verified.",
          },
        });
        postId = failedDraft.id;
      }

      return {
        status: "not_connected",
        queued: false,
        postId,
        resolvedMessageText,
        selectedMediaCount: validSelectedIds.length,
        message: "Trade saved, but Telegram channel is not connected and verified.",
      };
    }

    let savedPostId: string | null = null;
    if (isCustom) {
      const savedPost = await db.telegramTradePost.upsert({
        where: { userId_tradeId: { userId: input.userId, tradeId: trade.id } },
        create: {
          userId: input.userId,
          tradeId: trade.id,
          sourceTemplate: customInput?.templateId || null,
          messageText: resolvedMessageText,
          parseMode,
          selectedMediaIdsJson: JSON.stringify(validSelectedIds),
          status: "publishing",
          lastError: null,
        },
        update: {
          sourceTemplate: customInput?.templateId || null,
          messageText: resolvedMessageText,
          parseMode,
          selectedMediaIdsJson: JSON.stringify(validSelectedIds),
          status: "publishing",
          lastError: null,
        },
      });
      savedPostId = savedPost.id;
    }

    const requestId =
      typeof input.telegramRequestId === "string" && input.telegramRequestId.trim()
        ? input.telegramRequestId.trim()
        : crypto.randomUUID();
    const idempotencyKey = isCustom
      ? `pub:trade:${trade.id}:custom:${requestId}`
      : `pub:trade:${trade.id}:publish`;

    const deliveryId = await queueTradePublication({
      tradeId: trade.id,
      userId: input.userId,
      isNewTrade: !isCustom,
      isManual: isCustom,
      requestId,
      idempotencyKey,
      customPostId: savedPostId || undefined,
      customMessageText: isCustom ? resolvedMessageText : undefined,
      parseMode: isCustom ? parseMode : undefined,
      selectedMediaIds: isCustom ? validSelectedIds : undefined,
      skipBackgroundTick: input.sendImmediately !== false,
    });

    if (!deliveryId) {
      return {
        status: "failed",
        queued: false,
        postId: savedPostId,
        resolvedMessageText,
        selectedMediaCount: validSelectedIds.length,
        message: "Trade saved, but Telegram delivery could not be queued.",
      };
    }

    if (input.sendImmediately === false) {
      return {
        status: "queued",
        queued: true,
        postId: savedPostId,
        deliveryId,
        resolvedMessageText,
        selectedMediaCount: validSelectedIds.length,
        message: "Trade saved and Telegram post queued for delivery.",
      };
    }

    await processDueJobs(5, input.userId);

    const [delivery, latestPost] = await Promise.all([
      db.telegramDelivery.findUnique({ where: { id: deliveryId } }),
      savedPostId ? db.telegramTradePost.findUnique({ where: { id: savedPostId } }) : Promise.resolve(null),
    ]);

    if (latestPost?.status === "published" || (!latestPost && delivery?.status === "delivered" && !delivery.lastError)) {
      return {
        status: "published",
        queued: true,
        postId: savedPostId,
        deliveryId,
        resolvedMessageText,
        selectedMediaCount: validSelectedIds.length,
        message: "Trade saved and published to Telegram.",
      };
    }

    if (latestPost?.status === "partial_failed" || (delivery?.status === "delivered" && Boolean(delivery?.lastError))) {
      return {
        status: "partial_failed",
        queued: true,
        postId: savedPostId,
        deliveryId,
        resolvedMessageText,
        selectedMediaCount: validSelectedIds.length,
        message: latestPost?.lastError || delivery?.lastError || "Trade saved; Telegram post partially delivered.",
      };
    }

    if (latestPost?.status === "failed" || delivery?.status === "failed") {
      return {
        status: "failed",
        queued: false,
        postId: savedPostId,
        deliveryId,
        resolvedMessageText,
        selectedMediaCount: validSelectedIds.length,
        message: latestPost?.lastError || delivery?.lastError || "Trade saved, but Telegram delivery failed.",
      };
    }

    return {
      status: "queued",
      queued: true,
      postId: savedPostId,
      deliveryId,
      resolvedMessageText,
      selectedMediaCount: validSelectedIds.length,
      message: "Trade saved and Telegram post queued for retry.",
    };
  } catch (err: any) {
    console.warn("Non-fatal: persistAndQueueTradeTelegramPost failed:", err);
    return {
      status: "failed",
      queued: false,
      message: err?.message || "Trade saved, but Telegram dispatch encountered an error.",
    };
  }
}

/**
 * Queues a trade-closure update message for a previously published trade.
 */
export async function queueTradeClosure(
  options: QueueTradeClosureOptions
): Promise<string | null> {
  try {
    const { tradeId, userId } = options;

    const integration = await db.telegramIntegration.findUnique({
      where: { userId },
      include: { publishingSettings: true },
    });

    if (
      !integration ||
      !integration.channelId ||
      !integration.publishingSettings?.enabled ||
      !integration.publishingSettings?.publishTradeClosure
    ) {
      return null;
    }

    // Check if initial trade publication was ever delivered
    const initialPub = await db.telegramDelivery.findFirst({
      where: {
        userId,
        tradeId,
        jobType: "trade_publish",
        status: "delivered",
      },
    });

    // If initial trade was never published, don't send a floating closure update
    if (!initialPub) {
      return null;
    }

    const idempotencyKey = `pub:trade:${tradeId}:closure`;

    const delivery = await db.telegramDelivery.upsert({
      where: { idempotencyKey },
      create: {
        userId,
        integrationId: integration.id,
        jobType: "trade_closure",
        status: "pending",
        idempotencyKey,
        tradeId,
        channelId: integration.channelId,
        scheduledFor: new Date(),
      },
      update: {
        scheduledFor: new Date(),
      },
    });

    triggerWorkerProcessing().catch(() => {});

    return delivery.id;
  } catch (err) {
    console.error("Non-fatal: Failed to queue Telegram trade closure update:", err);
    return null;
  }
}

/**
 * Queues a Trading To-Do reminder.
 */
export async function queueTodoReminder(
  options: QueueTodoReminderOptions
): Promise<string | null> {
  try {
    const { taskId, userId, scheduledFor, intervalMinutes = 0 } = options;

    const integration = await db.telegramIntegration.findUnique({
      where: { userId },
    });

    if (!integration || !integration.privateChatId || !integration.isPrivateLinked) {
      return null;
    }

    const idempotencyKey = `rem:task:${taskId}:${intervalMinutes}:${scheduledFor.getTime()}`;

    const delivery = await db.telegramDelivery.upsert({
      where: { idempotencyKey },
      create: {
        userId,
        integrationId: integration.id,
        jobType: "todo_reminder",
        status: "pending",
        idempotencyKey,
        taskId,
        chatId: integration.privateChatId,
        scheduledFor,
      },
      update: {
        scheduledFor,
      },
    });

    return delivery.id;
  } catch (err) {
    console.error("Non-fatal: Failed to queue Telegram To-Do reminder:", err);
    return null;
  }
}

/**
 * Cancels all pending reminders for a given task (e.g. when completed or deleted).
 */
export async function cancelTaskReminders(taskId: string, userId: string): Promise<number> {
  try {
    const res = await db.telegramDelivery.updateMany({
      where: {
        userId,
        taskId,
        jobType: "todo_reminder",
        status: "pending",
      },
      data: {
        status: "cancelled",
      },
    });

    await db.telegramReminder.updateMany({
      where: {
        userId,
        taskId,
        status: "pending",
      },
      data: {
        status: "cancelled",
      },
    });

    return res.count;
  } catch (err) {
    console.error("Failed to cancel task reminders:", err);
    return 0;
  }
}

/**
 * Claims and processes a batch of due jobs using atomic leasing.
 * If scopedUserId is supplied (e.g. from an authenticated user trigger), only that user's jobs are processed.
 */
export async function processDueJobs(
  batchSize = 10,
  scopedUserId?: string
): Promise<ProcessBatchResult> {
  const result: ProcessBatchResult = {
    claimed: 0,
    delivered: 0,
    failed: 0,
    retried: 0,
    uncertain: 0,
  };

  const now = new Date();
  const leaseExpiry = new Date(now.getTime() + 5 * 60 * 1000); // 5 min lease

  // Find due jobs: status is 'pending' and scheduledFor <= now, OR stale processing lease
  const candidateJobs = await db.telegramDelivery.findMany({
    where: {
      ...(scopedUserId ? { userId: scopedUserId } : {}),
      OR: [
        {
          status: "pending",
          scheduledFor: { lte: now },
        },
        {
          status: "processing",
          leaseExpiresAt: { lte: now }, // Stale lease recovery
        },
      ],
    },
    take: batchSize,
    orderBy: { scheduledFor: "asc" },
  });

  if (candidateJobs.length === 0) return result;

  const batchStartTime = Date.now();
  // Bound total loop execution to 20 seconds to stay comfortably within
  // Vercel serverless duration limits and external scheduler (e.g. cron-job.org 30s) timeouts
  const MAX_BATCH_EXECUTION_MS = 20000;

  for (const job of candidateJobs) {
    if (Date.now() - batchStartTime > MAX_BATCH_EXECUTION_MS) {
      // Yield remaining unclaimed candidate jobs to the next scheduler cycle so invocation terminates promptly
      break;
    }

    // Atomically claim the job
    const claimed = await db.telegramDelivery.updateMany({
      where: {
        id: job.id,
        status: job.status, // Ensure optimistic lock
      },
      data: {
        status: "processing",
        attempts: { increment: 1 },
        leaseExpiresAt: leaseExpiry,
      },
    });

    if (claimed.count === 0) continue; // Claimed by another worker
    result.claimed++;

    try {
      await executeSingleJob(job.id);
      result.delivered++;
    } catch (err: any) {
      if (err?.isUncertain) {
        result.uncertain++;
      } else if (err?.isRetryable) {
        result.retried++;
      } else {
        result.failed++;
      }
    }
  }

  return result;
}

/**
 * Executes a single claimed job.
 */
async function executeSingleJob(jobId: string): Promise<void> {
  const job = await db.telegramDelivery.findUnique({
    where: { id: jobId },
    include: {
      user: true,
      integration: { include: { publishingSettings: true } },
      trade: {
        include: {
          account: true,
          strategy: true,
          media: {
            orderBy: { createdAt: "asc" },
          },
        },
      },
      task: true,
    },
  });

  if (!job || !job.integration) {
    await markJobPermanentlyFailed(jobId, "Integration not configured or deleted.");
    return;
  }

  const { integration } = job;
  let botToken: string;
  try {
    botToken = decryptBotToken(
      integration.encryptedBotToken,
      integration.botTokenIv,
      integration.botTokenTag
    );
  } catch (decErr: any) {
    await markJobPermanentlyFailed(jobId, `Decryption failure: ${decErr.message}`);
    return;
  }

  let customPayload: {
    customPost?: boolean;
    customPostId?: string | null;
    messageText?: string;
    parseMode?: "plain" | "HTML";
    mediaIds?: string[];
  } | null = null;
  if (job.payloadJson) {
    try {
      customPayload = JSON.parse(job.payloadJson);
    } catch {
      customPayload = null;
    }
  }

  try {
    let sentMessageIds: number[] = [];
    let partialFailureReason: string | null = null;

    // --- JOB TYPE 1: TRADE PUBLISH ---
    if (job.jobType === "trade_publish") {
      if (!job.trade) {
        await markJobPermanentlyFailed(jobId, "Associated trade not found.");
        return;
      }
      if (!job.channelId) {
        await markJobPermanentlyFailed(jobId, "Destination channel not configured.");
        return;
      }

      const trade = job.trade;
      const pubSettings = integration.publishingSettings;
      const isCustom = Boolean(customPayload?.customPost);
      const tgParseMode: "HTML" | null =
        isCustom && customPayload?.parseMode !== "HTML" ? null : "HTML";

      let messageText = "";
      let eligibleMedia = (trade.media || []).filter((m) => m.kind === "image");

      if (isCustom) {
        messageText = String(customPayload?.messageText ?? "");
        const selectedOrder = Array.isArray(customPayload?.mediaIds) ? customPayload.mediaIds : [];
        if (selectedOrder.length === 0) {
          eligibleMedia = [];
        } else {
          const mediaById = new Map(eligibleMedia.map((m) => [m.id, m]));
          eligibleMedia = selectedOrder
            .map((mid) => mediaById.get(mid))
            .filter((m): m is (typeof eligibleMedia)[number] => Boolean(m));
        }
      } else {
        const templateOpts: TemplateConfigOptions = {
          templateType: (pubSettings?.templateType as any) || "standard",
          customTemplateJson: pubSettings?.customTemplateJson,
          includeScreenshots: pubSettings?.includeScreenshots ?? true,
          includeTags: pubSettings?.includeTags ?? true,
          includeDescription: pubSettings?.includeDescription ?? true,
          includeRisk: pubSettings?.includeRisk ?? true,
          includePerformance: pubSettings?.includePerformance ?? true,
          includeAccountName: pubSettings?.includeAccountName ?? false,
        };

        const tradeInput: FormatterTradeInput = {
          instrumentSymbol: trade.instrumentSymbol,
          direction: trade.direction,
          status: trade.status,
          market: trade.market,
          session: trade.session,
          timeframe: (trade as any).timeframe,
          entryPriceAvg: trade.entryPriceAvg,
          exitPriceAvg: trade.exitPriceAvg,
          plannedEntryPrice: trade.plannedEntryPrice,
          plannedStopPrice: trade.plannedStopPrice,
          plannedTargetPrice: trade.plannedTargetPrice,
          plannedRiskPct: trade.plannedRiskPct,
          plannedRiskAmountCents: trade.plannedRiskAmountCents,
          plannedRR: trade.plannedRR,
          actualR: trade.actualR,
          netPnlCents: trade.netPnlCents,
          grossPnlCents: trade.grossPnlCents,
          feesCents: trade.feesCents,
          positionSize: trade.positionSize,
          accountName: trade.account?.name,
          accountCurrency: trade.account?.currency,
          strategyName: trade.strategy?.name,
          setupGrade: trade.setupGrade,
          setupScore: trade.setupScore,
          notes: trade.notes,
          lessons: trade.lessons,
          tags: trade.tagsJson ? JSON.parse(trade.tagsJson) : [],
          setupJson: trade.setupJson,
          thesisJson: trade.thesisJson,
        };

        messageText = formatTradePublicationMessage(tradeInput, templateOpts);
        if (templateOpts.includeScreenshots === false) {
          eligibleMedia = [];
        }
      }

      if (!messageText.trim() && eligibleMedia.length === 0) {
        await markJobPermanentlyFailed(jobId, "Post content and selected media cannot both be empty.");
        return;
      }

      if (eligibleMedia.length === 0) {
        const msg = await sendMessage(botToken, job.channelId, messageText, {
          parse_mode: tgParseMode,
        });
        sentMessageIds = [msg.message_id];
      } else {
        const mediaBuffers: Array<{ buffer: Buffer; filename: string }> = [];
        const seenStored = new Set<string>();
        let unreadableMediaCount = 0;

        for (const m of eligibleMedia) {
          if (!m.storedPath || seenStored.has(m.storedPath)) continue;
          seenStored.add(m.storedPath);

          try {
            let buf: Buffer | null = null;
            if (m.storedPath.startsWith("http://") || m.storedPath.startsWith("https://")) {
              const res = await fetch(m.storedPath);
              if (res.ok) {
                buf = Buffer.from(await res.arrayBuffer());
              }
            } else if (typeof fs !== "undefined" && fs.existsSync(m.storedPath)) {
              buf = await fs.promises.readFile(m.storedPath);
            } else {
              buf = await readStored(m.storedPath);
            }

            if (buf && buf.length > 0) {
              mediaBuffers.push({
                buffer: buf,
                filename: m.filename || `screenshot_${mediaBuffers.length + 1}.png`,
              });
            } else {
              unreadableMediaCount++;
            }
          } catch (storageErr) {
            unreadableMediaCount++;
            console.warn(`Could not read stored screenshot ${m.storedPath}:`, storageErr);
          }
        }

        if (unreadableMediaCount > 0) {
          partialFailureReason = `${unreadableMediaCount} screenshot(s) could not be read from storage.`;
        }

        if (mediaBuffers.length === 0) {
          if (!messageText.trim()) {
            throw new Error(partialFailureReason || "Selected screenshots could not be loaded.");
          }
          const msg = await sendMessage(botToken, job.channelId, messageText, {
            parse_mode: tgParseMode,
          });
          sentMessageIds = [msg.message_id];
        } else if (mediaBuffers.length === 1) {
          const first = mediaBuffers[0];
          const trimmedText = messageText.trim();
          try {
            if (!trimmedText) {
              const msg = await sendPhoto(botToken, job.channelId, first.buffer, first.filename);
              sentMessageIds = [msg.message_id];
            } else if (trimmedText.length <= 1024) {
              const msg = await sendPhoto(botToken, job.channelId, first.buffer, first.filename, {
                caption: trimmedText,
                parse_mode: tgParseMode,
              });
              sentMessageIds = [msg.message_id];
            } else {
              const photoMsg = await sendPhoto(botToken, job.channelId, first.buffer, first.filename);
              sentMessageIds = [photoMsg.message_id];
              const textMsg = await sendMessage(botToken, job.channelId, trimmedText, {
                parse_mode: tgParseMode,
                reply_to_message_id: photoMsg.message_id,
              });
              sentMessageIds.push(textMsg.message_id);
            }
          } catch (singlePhotoErr) {
            console.warn("Single photo dispatch failed, falling back to text:", singlePhotoErr);
            if (!trimmedText) throw singlePhotoErr;
            partialFailureReason = "Image upload failed; text message delivered without photo.";
            const textMsg = await sendMessage(botToken, job.channelId, trimmedText, {
              parse_mode: tgParseMode,
            });
            sentMessageIds = [textMsg.message_id];
          }
        } else {
          const trimmedText = messageText.trim();
          try {
            const chunks = chunkArray(mediaBuffers, 10);
            const captionPlaced = trimmedText.length > 0 && trimmedText.length <= 1024;

            for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
              const currentChunk = chunks[cIdx];
              const replyToId = sentMessageIds.length > 0 ? sentMessageIds[0] : undefined;

              if (currentChunk.length >= 2) {
                const albumItems: MediaGroupItem[] = currentChunk.map((item, idx) => ({
                  type: "photo",
                  media: item.buffer,
                  filename: item.filename,
                  caption: cIdx === 0 && idx === 0 && captionPlaced ? trimmedText : undefined,
                  parse_mode: tgParseMode,
                }));

                const msgs = await sendMediaGroup(botToken, job.channelId, albumItems, {
                  reply_to_message_id: replyToId,
                });
                for (const m of msgs) {
                  sentMessageIds.push(m.message_id);
                }
              } else if (currentChunk.length === 1) {
                const singleItem = currentChunk[0];
                const msg = await sendPhoto(
                  botToken,
                  job.channelId,
                  singleItem.buffer,
                  singleItem.filename,
                  {
                    caption: cIdx === 0 && captionPlaced ? trimmedText : undefined,
                    parse_mode: tgParseMode,
                    reply_to_message_id: replyToId,
                  }
                );
                sentMessageIds.push(msg.message_id);
              }
            }

            if (trimmedText.length > 1024 && sentMessageIds.length > 0) {
              const textMsg = await sendMessage(botToken, job.channelId, trimmedText, {
                parse_mode: tgParseMode,
                reply_to_message_id: sentMessageIds[0],
              });
              sentMessageIds.push(textMsg.message_id);
            }
          } catch (albumErr) {
            console.warn("Album media dispatch encountered an error, falling back to sequential delivery:", albumErr);
            if (sentMessageIds.length === 0) {
              try {
                for (let i = 0; i < mediaBuffers.length; i++) {
                  const item = mediaBuffers[i];
                  const replyToId = sentMessageIds.length > 0 ? sentMessageIds[0] : undefined;
                  const caption = i === 0 && trimmedText.length > 0 && trimmedText.length <= 1024 ? trimmedText : undefined;
                  const photoMsg = await sendPhoto(botToken, job.channelId, item.buffer, item.filename, {
                    caption,
                    parse_mode: tgParseMode,
                    reply_to_message_id: replyToId,
                  });
                  sentMessageIds.push(photoMsg.message_id);
                }
                if (trimmedText.length > 1024 && sentMessageIds.length > 0) {
                  const textMsg = await sendMessage(botToken, job.channelId, trimmedText, {
                    parse_mode: tgParseMode,
                    reply_to_message_id: sentMessageIds[0],
                  });
                  sentMessageIds.push(textMsg.message_id);
                }
              } catch (fallbackErr) {
                console.warn("Sequential photo fallback also failed, falling back to text:", fallbackErr);
                if (sentMessageIds.length === 0 && trimmedText.length > 0) {
                  partialFailureReason = "Media upload failed; text message delivered without images.";
                  const textMsg = await sendMessage(botToken, job.channelId, trimmedText, {
                    parse_mode: tgParseMode,
                  });
                  sentMessageIds = [textMsg.message_id];
                } else {
                  throw fallbackErr;
                }
              }
            } else if (trimmedText.length > 1024) {
              try {
                const textMsg = await sendMessage(botToken, job.channelId, trimmedText, {
                  parse_mode: tgParseMode,
                  reply_to_message_id: sentMessageIds[0],
                });
                sentMessageIds.push(textMsg.message_id);
              } catch {
                partialFailureReason = "Photos sent, but companion message exceeded limit or failed.";
              }
            }
          }
        }
      }
    }

    // --- JOB TYPE 2: TRADE CLOSURE UPDATE ---
    else if (job.jobType === "trade_closure") {
      if (!job.trade) {
        await markJobPermanentlyFailed(jobId, "Associated trade not found.");
        return;
      }
      if (!job.channelId) {
        await markJobPermanentlyFailed(jobId, "Destination channel not configured.");
        return;
      }

      // Find original publication message ID to reply to (earliest delivered publication)
      const initialPub = await db.telegramDelivery.findFirst({
        where: {
          userId: job.userId,
          tradeId: job.tradeId,
          jobType: "trade_publish",
          status: "delivered",
        },
        orderBy: { createdAt: "asc" },
      });

      let replyToMessageId: number | undefined;
      if (initialPub?.telegramMessageIds) {
        try {
          const ids: number[] = JSON.parse(initialPub.telegramMessageIds);
          if (ids.length > 0) replyToMessageId = ids[0];
        } catch {}
      }

      const trade = job.trade;
      const pubSettings = integration.publishingSettings;
      const templateOpts: TemplateConfigOptions = {
        templateType: (pubSettings?.templateType as any) || "standard",
        customTemplateJson: pubSettings?.customTemplateJson,
        includeScreenshots: pubSettings?.includeScreenshots ?? true,
        includeTags: pubSettings?.includeTags ?? true,
        includeDescription: pubSettings?.includeDescription ?? true,
        includeRisk: pubSettings?.includeRisk ?? true,
        includePerformance: pubSettings?.includePerformance ?? true,
        includeAccountName: pubSettings?.includeAccountName ?? false,
      };

      const tradeInput: FormatterTradeInput = {
        instrumentSymbol: trade.instrumentSymbol,
        direction: trade.direction,
        status: trade.status,
        market: trade.market,
        session: trade.session,
        timeframe: (trade as any).timeframe,
        exitPriceAvg: trade.exitPriceAvg,
        actualR: trade.actualR,
        netPnlCents: trade.netPnlCents,
        grossPnlCents: trade.grossPnlCents,
        feesCents: trade.feesCents,
        positionSize: trade.positionSize,
        accountName: trade.account?.name,
        accountCurrency: trade.account?.currency,
        strategyName: trade.strategy?.name,
        setupGrade: trade.setupGrade,
        setupScore: trade.setupScore,
        lessons: trade.lessons || trade.notes,
        notes: trade.notes,
        tags: trade.tagsJson ? JSON.parse(trade.tagsJson) : [],
      };

      const closureText = formatTradeClosureUpdateMessage(tradeInput, templateOpts);
      const msg = await sendMessage(botToken, job.channelId, closureText, {
        reply_to_message_id: replyToMessageId,
      });
      sentMessageIds = [msg.message_id];
    }

    // --- JOB TYPE 3: TODO REMINDER ---
    else if (job.jobType === "todo_reminder") {
      if (!job.task) {
        await markJobPermanentlyFailed(jobId, "Associated task not found.");
        return;
      }
      if (!job.chatId) {
        await markJobPermanentlyFailed(jobId, "User private chat ID not linked.");
        return;
      }

      const task = job.task;
      // Do not deliver if task was already completed or cancelled
      if (task.status === "completed" || task.status === "cancelled") {
        await db.telegramDelivery.update({
          where: { id: jobId },
          data: { status: "cancelled", lastError: "Task completed before reminder." },
        });
        return;
      }

      let isOverdue = false;
      const now = new Date();
      if (task.dueDate || task.dueTime) {
        const timeStr = task.dueTime ? task.dueTime.trim() : "09:00";
        const dateStr = task.dueDate ? task.dueDate.trim() : now.toISOString().slice(0, 10);
        const taskDue = new Date(`${dateStr}T${timeStr}:00Z`);
        if (!isNaN(taskDue.getTime()) && now.getTime() > taskDue.getTime()) {
          isOverdue = true;
        }
      }

      const taskInput: FormatterTaskInput = {
        id: task.id,
        title: task.title,
        description: task.description,
        notes: task.notes,
        priority: task.priority,
        status: task.status,
        dueDate: task.dueDate,
        dueTime: task.dueTime,
        listName: task.listName,
        subtasks: task.subtasksJson ? JSON.parse(task.subtasksJson) : [],
      };

      const reminder = formatTradingTodoReminderMessage(taskInput, { isOverdue });
      const msg = await sendMessage(botToken, job.chatId, reminder.text, {
        reply_markup: reminder.replyMarkup,
      });
      sentMessageIds = [msg.message_id];

      // Check overdue reminder repeat behavior
      const reminderSettings = await db.telegramReminderSettings.findUnique({
        where: { userId: job.userId },
      });

      if (
        isOverdue &&
        reminderSettings?.overdueBehavior === "repeat_hourly" &&
        task.status !== "completed" &&
        task.status !== "cancelled"
      ) {
        const nextHour = new Date(Date.now() + 60 * 60 * 1000);
        const hourlyKey = `rem:task:${task.id}:overdue:${Math.floor(nextHour.getTime() / (3600 * 1000))}`;
        await db.telegramDelivery.upsert({
          where: { idempotencyKey: hourlyKey },
          create: {
            userId: job.userId,
            integrationId: job.integrationId,
            jobType: "todo_reminder",
            status: "pending",
            idempotencyKey: hourlyKey,
            taskId: task.id,
            chatId: job.chatId,
            scheduledFor: nextHour,
          },
          update: {
            scheduledFor: nextHour,
          },
        });
      }
    }

    // --- JOB TYPE 4: TEST MESSAGE ---
    else if (job.jobType === "test_message") {
      const destination = job.channelId || job.chatId;
      if (!destination) {
        await markJobPermanentlyFailed(jobId, "No destination specified for test message.");
        return;
      }
      const testText =
        "🔔 <b>AlphaPips Telegram Integration</b>\n\n✅ Connection verified successfully! Automated messages will be delivered here.";
      const msg = await sendMessage(botToken, destination, testText);
      sentMessageIds = [msg.message_id];
    }

    // Mark successfully delivered (or partial failure if some attachments skipped)
    await db.telegramDelivery.update({
      where: { id: jobId },
      data: {
        status: "delivered",
        deliveredAt: new Date(),
        telegramMessageIds: JSON.stringify(sentMessageIds),
        lastError: partialFailureReason,
      },
    });
    if (customPayload?.customPostId) {
      await db.telegramTradePost
        .updateMany({
          where: { id: customPayload.customPostId, userId: job.userId },
          data: {
            status: partialFailureReason ? "partial_failed" : "published",
            publishedAt: new Date(),
            deliveryId: jobId,
            lastError: partialFailureReason,
          },
        })
        .catch(() => {});
    }
  } catch (err: any) {
    await handleJobExecutionError(jobId, job.attempts, err, customPayload?.customPostId, job.userId);
    throw err;
  }
}

/**
 * Handles error during job execution: determines backoff or permanent failure.
 */
async function handleJobExecutionError(
  jobId: string,
  currentAttempts: number,
  err: any,
  customPostId?: string | null,
  userId?: string
) {
  const isApiError = err instanceof TelegramApiError;
  const isRetryable = isApiError ? err.isRetryable : true;
  const maxAttempts = 5;

  const errorMessage = isApiError
    ? `Telegram API Error (${err.errorCode}): ${err.message}`
    : err?.message || "Unknown delivery failure";

  if (!isRetryable || currentAttempts >= maxAttempts) {
    await markJobPermanentlyFailed(jobId, errorMessage, customPostId, userId);
    return;
  }

  // Calculate exponential backoff: 2^(attempts) * 15 seconds, or retryAfterSeconds if specified
  let backoffSeconds = Math.pow(2, currentAttempts) * 15;
  if (isApiError && err.retryAfterSeconds) {
    backoffSeconds = err.retryAfterSeconds;
  }
  const nextAttemptAt = new Date(Date.now() + backoffSeconds * 1000);

  await db.telegramDelivery.update({
    where: { id: jobId },
    data: {
      status: "pending",
      nextAttemptAt,
      scheduledFor: nextAttemptAt,
      lastError: `Attempt ${currentAttempts} failed: ${errorMessage}. Retrying in ${backoffSeconds}s.`,
      leaseExpiresAt: null,
    },
  });
  if (customPostId && userId) {
    await db.telegramTradePost
      .updateMany({
        where: { id: customPostId, userId },
        data: { status: "failed", lastError: errorMessage },
      })
      .catch(() => {});
  }
}

/**
 * Marks a job permanently failed.
 */
async function markJobPermanentlyFailed(
  jobId: string,
  error: string,
  customPostId?: string | null,
  userId?: string
): Promise<void> {
  await db.telegramDelivery.update({
    where: { id: jobId },
    data: {
      status: "failed",
      lastError: error,
      leaseExpiresAt: null,
    },
  });
  if (customPostId && userId) {
    await db.telegramTradePost
      .updateMany({
        where: { id: customPostId, userId },
        data: { status: "failed", lastError: error },
      })
      .catch(() => {});
  }
}

/**
 * Triggers background worker execution non-blockingly.
 */
export async function triggerWorkerProcessing(): Promise<void> {
  // Execute asynchronously
  setTimeout(async () => {
    try {
      await processDueJobs(10);
    } catch (err) {
      console.warn("Background Telegram worker error:", err);
    }
  }, 100);
}
