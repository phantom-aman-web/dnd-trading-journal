import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import { processDueJobs, queueTradePublication } from "@/lib/telegram/delivery-engine";
import { renderMessagePlaceholders, type FormatterTradeInput } from "@/lib/telegram/formatter";

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<Record<string, unknown>>(req);
  const tradeId = typeof body?.tradeId === "string" ? body.tradeId.trim() : "";
  const requestId =
    (typeof body?.requestId === "string" && body.requestId.trim()) ||
    req.headers.get("x-request-id") ||
    undefined;

  if (!tradeId) {
    return bad("tradeId is required.");
  }

  // Validate trade ownership with full fields in case placeholder rendering is needed
  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId: user.id },
    include: {
      account: { select: { name: true, currency: true } },
      strategy: { select: { name: true } },
    },
  });

  if (!trade) {
    return notFound("Trade not found or not owned by user.");
  }

  if (trade.isDraft) {
    return bad("Draft trades cannot be published to Telegram until finalized.");
  }

  // Verify integration
  const integration = await db.telegramIntegration.findUnique({
    where: { userId: user.id },
    include: { publishingSettings: true },
  });

  if (!integration || !integration.channelId || !integration.channelVerified) {
    return bad("Telegram trade channel is not configured and verified.");
  }

  const isCustomCompose = body?.messageText !== undefined || body?.selectedMediaIds !== undefined;

  if (isCustomCompose) {
    const rawMessageText = typeof body?.messageText === "string" ? body.messageText : "";
    const parseMode: "plain" | "HTML" = body?.parseMode === "HTML" ? "HTML" : "plain";
    const sourceTemplate =
      typeof body?.templateId === "string" && body.templateId.trim() ? body.templateId.trim() : null;

    let selectedMediaIds: string[] = [];
    if (Array.isArray(body?.selectedMediaIds)) {
      const reqIds = body.selectedMediaIds.filter((x): x is string => typeof x === "string");
      if (reqIds.length > 0) {
        const ownedMedia = await db.tradeMedia.findMany({
          where: { userId: user.id, tradeId: trade.id, id: { in: reqIds }, kind: "image" },
          select: { id: true },
        });
        const validSet = new Set(ownedMedia.map((m) => m.id));
        selectedMediaIds = reqIds.filter((id) => validSet.has(id));
        if (selectedMediaIds.length !== reqIds.length) {
          return bad("One or more selected media items are invalid or do not belong to this trade.");
        }
      }
    }

    // Resolve any remaining {{placeholder}} tags with safe HTML escaping when parseMode === "HTML"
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
      accountName: trade.account?.name ?? null,
      accountCurrency: trade.account?.currency ?? null,
      strategyName: trade.strategy?.name ?? null,
      setupGrade: trade.setupGrade,
      setupScore: trade.setupScore,
      entryTime: trade.entryTime ? trade.entryTime.toISOString() : null,
      exitTime: trade.exitTime ? trade.exitTime.toISOString() : null,
      notes: trade.notes,
      lessons: trade.lessons,
    };
    const resolvedText = renderMessagePlaceholders(rawMessageText, tradeInput, { parseMode }).trim();

    if (!resolvedText && selectedMediaIds.length === 0) {
      return bad("Please enter a message or attach at least one screenshot before publishing.");
    }

    const customPost = await db.telegramTradePost.upsert({
      where: { userId_tradeId: { userId: user.id, tradeId: trade.id } },
      create: {
        userId: user.id,
        tradeId: trade.id,
        sourceTemplate,
        messageText: rawMessageText,
        parseMode,
        selectedMediaIdsJson: JSON.stringify(selectedMediaIds),
        status: "publishing",
        lastError: null,
      },
      update: {
        sourceTemplate,
        messageText: rawMessageText,
        parseMode,
        selectedMediaIdsJson: JSON.stringify(selectedMediaIds),
        status: "publishing",
        lastError: null,
      },
    });

    const deliveryId = await queueTradePublication({
      tradeId: trade.id,
      userId: user.id,
      isManual: true,
      requestId,
      customPostId: customPost.id,
      customMessageText: resolvedText,
      parseMode,
      selectedMediaIds,
    });

    if (!deliveryId) {
      return bad("Failed to queue custom Telegram post.");
    }

    // Attempt immediate delivery for responsive UX when sendNow !== false
    if (body?.sendNow !== false) {
      await processDueJobs(5, user.id).catch(() => {});
    }

    const [updatedDelivery, updatedPost] = await Promise.all([
      db.telegramDelivery.findUnique({
        where: { id: deliveryId },
        select: { status: true, lastError: true, deliveredAt: true },
      }),
      db.telegramTradePost.findUnique({
        where: { id: customPost.id },
        select: { status: true, lastError: true, publishedAt: true },
      }),
    ]);

    return ok({
      success: updatedDelivery?.status !== "failed",
      deliveryId,
      deliveryStatus: updatedDelivery?.status ?? "pending",
      postStatus: updatedPost?.status ?? "queued",
      lastError: updatedPost?.lastError || updatedDelivery?.lastError || null,
      message:
        updatedPost?.status === "published"
          ? "Published to Telegram channel."
          : updatedPost?.status === "partial_failed"
            ? "Delivered with partial media warning."
            : updatedDelivery?.status === "failed"
              ? updatedDelivery.lastError || "Telegram delivery failed."
              : "Custom post queued for Telegram delivery.",
    });
  }

  // Legacy immediate one-click fallback if called without custom fields
  if (!integration.publishingSettings) {
    await db.telegramPublishingSettings.create({
      data: {
        integrationId: integration.id,
        enabled: true,
      },
    });
  }

  const deliveryId = await queueTradePublication({
    tradeId: trade.id,
    userId: user.id,
    isManual: true,
    requestId,
  });

  return ok({
    success: true,
    message: "Trade publication queued successfully.",
    deliveryId,
  });
}
