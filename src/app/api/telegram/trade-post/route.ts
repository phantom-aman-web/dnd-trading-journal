import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import { buildSignedUrl } from "@/lib/storage";
import {
  BUILT_IN_COMPOSER_TEMPLATES,
  TRADE_PLACEHOLDERS,
  buildTradePlaceholderValues,
  type FormatterTradeInput,
} from "@/lib/telegram/formatter";

function toFormatterTrade(trade: any): FormatterTradeInput {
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
  };
}

export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const tradeId = new URL(req.url).searchParams.get("tradeId")?.trim();
  if (!tradeId) return bad("tradeId query parameter is required.");

  const [trade, post, templates, integration, recentDeliveries] = await Promise.all([
    db.trade.findFirst({
      where: { id: tradeId, userId: user.id },
      include: {
        account: { select: { name: true, currency: true } },
        strategy: { select: { name: true } },
        media: {
          where: { kind: "image" },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            filename: true,
            storedPath: true,
            thumbnailPath: true,
            stage: true,
            timeframe: true,
            caption: true,
            createdAt: true,
          },
        },
      },
    }),
    db.telegramTradePost.findUnique({
      where: { userId_tradeId: { userId: user.id, tradeId } },
    }),
    db.telegramCustomTemplate.findMany({
      where: { userId: user.id },
      orderBy: [{ updatedAt: "desc" }],
    }),
    db.telegramIntegration.findUnique({
      where: { userId: user.id },
      select: {
        botUsername: true,
        channelId: true,
        channelTitle: true,
        channelVerified: true,
      },
    }),
    db.telegramDelivery.findMany({
      where: { userId: user.id, tradeId },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        status: true,
        lastError: true,
        deliveredAt: true,
        createdAt: true,
      },
    }),
  ]);

  if (!trade) return notFound("Trade not found or not owned by user.");

  const mediaWithUrls = await Promise.all(
    trade.media.map(async (m) => {
      let previewUrl = "";
      try {
        previewUrl = await buildSignedUrl(m.thumbnailPath || m.storedPath);
      } catch {
        previewUrl = "";
      }
      return {
        id: m.id,
        filename: m.filename,
        category: m.stage,
        timeframe: m.timeframe,
        caption: m.caption,
        previewUrl,
      };
    })
  );

  const formatterInput = toFormatterTrade(trade);
  let selectedMediaIds: string[] = [];
  if (post?.selectedMediaIdsJson) {
    try {
      const parsed = JSON.parse(post.selectedMediaIdsJson);
      if (Array.isArray(parsed)) selectedMediaIds = parsed;
    } catch {
      selectedMediaIds = [];
    }
  }

  return ok({
    trade: {
      id: trade.id,
      isDraft: trade.isDraft,
      instrumentSymbol: trade.instrumentSymbol,
      direction: trade.direction,
      status: trade.status,
      accountName: trade.account?.name ?? null,
    },
    formatterInput,
    placeholderValues: buildTradePlaceholderValues(formatterInput),
    placeholders: TRADE_PLACEHOLDERS,
    builtInTemplates: BUILT_IN_COMPOSER_TEMPLATES,
    savedTemplates: templates.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      content: t.content,
      parseMode: t.content.includes("<b>") || t.content.includes("<i>") ? "HTML" : "plain",
    })),
    media: mediaWithUrls,
    post: post
      ? {
          id: post.id,
          messageText: post.messageText,
          parseMode: post.parseMode === "HTML" ? "HTML" : "plain",
          selectedMediaIds,
          templateId: post.sourceTemplate,
          status: post.status,
          lastError: post.lastError,
          publishedAt: post.publishedAt,
          updatedAt: post.updatedAt,
        }
      : null,
    integration: integration
      ? {
          connected: Boolean(integration.channelId && integration.channelVerified),
          channelConfigured: Boolean(integration.channelId),
          channelVerified: Boolean(integration.channelVerified),
          channelTitle: integration.channelTitle,
          botUsername: integration.botUsername,
        }
      : {
          connected: false,
          channelConfigured: false,
          channelVerified: false,
          channelTitle: null,
          botUsername: null,
        },
    recentDeliveries,
  });
}

export async function PUT(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body || typeof body.tradeId !== "string") {
    return bad("tradeId is required.");
  }

  const tradeId = body.tradeId.trim();
  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId: user.id },
    select: { id: true },
  });
  if (!trade) return notFound("Trade not found or not owned by user.");

  const messageText = typeof body.messageText === "string" ? body.messageText : "";
  const parseMode = body.parseMode === "HTML" ? "HTML" : "plain";
  const sourceTemplate =
    typeof body.templateId === "string" && body.templateId.trim()
      ? body.templateId.trim()
      : null;

  let selectedMediaIds: string[] = [];
  if (Array.isArray(body.selectedMediaIds)) {
    const requestedIds = body.selectedMediaIds.filter((x): x is string => typeof x === "string");
    if (requestedIds.length > 0) {
      const ownedMedia = await db.tradeMedia.findMany({
        where: {
          userId: user.id,
          tradeId,
          id: { in: requestedIds },
          kind: "image",
        },
        select: { id: true },
      });
      const validSet = new Set(ownedMedia.map((m) => m.id));
      selectedMediaIds = requestedIds.filter((id) => validSet.has(id));
    }
  }

  const saved = await db.telegramTradePost.upsert({
    where: { userId_tradeId: { userId: user.id, tradeId } },
    create: {
      userId: user.id,
      tradeId,
      sourceTemplate,
      messageText,
      parseMode,
      selectedMediaIdsJson: JSON.stringify(selectedMediaIds),
      status: "draft",
    },
    update: {
      sourceTemplate,
      messageText,
      parseMode,
      selectedMediaIdsJson: JSON.stringify(selectedMediaIds),
    },
  });

  return ok({
    post: {
      id: saved.id,
      messageText: saved.messageText,
      parseMode: saved.parseMode,
      selectedMediaIds,
      templateId: saved.sourceTemplate,
      status: saved.status,
      updatedAt: saved.updatedAt,
    },
  });
}
