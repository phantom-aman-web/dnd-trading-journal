import { describe, it, expect, beforeAll, afterAll, beforeEach, setDefaultTimeout } from "bun:test";

setDefaultTimeout(60000);
import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { assertIsolatedTestDatabase } from "@/lib/test-db-guard";
import { encryptBotToken } from "./encryption";
import { persistAndQueueTradeTelegramPost } from "./delivery-engine";
import {
  renderMessagePlaceholders,
  BUILT_IN_COMPOSER_TEMPLATES,
  type FormatterTradeInput,
} from "./formatter";

describe("Custom Per-Trade Telegram Composer & Embedded Save-Then-Publish", () => {
  const testUserId = `test_composer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const otherUserId = `test_composer_other_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  let accountId: string;
  let strategyId: string;
  let integrationId: string;
  let foreignMediaId: string;
  const tempImgDir = path.join(process.cwd(), ".tmp_composer_test_images");
  const originalFetch = globalThis.fetch;

  let simulateApiFailure = false;
  const capturedRequests: Array<{
    url: string;
    endpoint: string;
    filenames: string[];
    caption: string | null;
    text: string | null;
    parseMode: string | null;
    replyTo: string | null;
  }> = [];

  beforeAll(async () => {
    await assertIsolatedTestDatabase(db);
    if (!fs.existsSync(tempImgDir)) {
      fs.mkdirSync(tempImgDir, { recursive: true });
    }

    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === "string" ? input : input?.url || "";
      if (url.includes("api.telegram.org")) {
        const endpoint = url.split("/").pop()?.split("?")[0] || "unknown";

        if (simulateApiFailure) {
          return new Response(
            JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: simulated channel rejection" }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }

        const filenames: string[] = [];
        let caption: string | null = null;
        let text: string | null = null;
        let parseMode: string | null = null;
        let replyTo: string | null = null;

        if (init?.body instanceof FormData) {
          const mediaRaw = init.body.get("media");
          if (typeof mediaRaw === "string") {
            try {
              const items = JSON.parse(mediaRaw) as Array<{ media?: string; caption?: string; parse_mode?: string }>;
              for (const item of items) {
                const attachKey = String(item.media || "").replace("attach://", "");
                const blob = init.body.get(attachKey) as any;
                if (blob?.name) filenames.push(blob.name);
                if (item.caption) caption = item.caption;
                if (item.parse_mode) parseMode = item.parse_mode;
              }
            } catch {}
          }
          const singlePhoto = init.body.get("photo") as any;
          if (singlePhoto?.name) filenames.push(singlePhoto.name);
          const formCap = init.body.get("caption");
          if (typeof formCap === "string") caption = formCap;
          const formPm = init.body.get("parse_mode");
          if (typeof formPm === "string") parseMode = formPm;
          const formReply = init.body.get("reply_to_message_id");
          if (typeof formReply === "string") replyTo = formReply;
        } else if (typeof init?.body === "string") {
          try {
            const parsed = JSON.parse(init.body);
            text = typeof parsed.text === "string" ? parsed.text : null;
            parseMode = typeof parsed.parse_mode === "string" ? parsed.parse_mode : null;
            replyTo = parsed.reply_to_message_id != null ? String(parsed.reply_to_message_id) : null;
          } catch {}
        }

        capturedRequests.push({ url, endpoint, filenames, caption, text, parseMode, replyTo });

        if (endpoint === "sendMediaGroup") {
          const count = Math.max(1, filenames.length);
          const result = Array.from({ length: count }, (_, idx) => ({
            message_id: 5000 + capturedRequests.length * 20 + idx,
            chat: { id: -100999888777 },
          }));
          return new Response(JSON.stringify({ ok: true, result }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }

        return new Response(
          JSON.stringify({
            ok: true,
            result: { message_id: 6000 + capturedRequests.length, chat: { id: -100999888777 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return originalFetch(input, init);
    }) as typeof fetch;

    await db.user.createMany({
      data: [
        { id: testUserId, email: `${testUserId}@example.com`, name: "Composer Verifier", passwordHash: "x" },
        { id: otherUserId, email: `${otherUserId}@example.com`, name: "Other User", passwordHash: "x" },
      ],
    });

    const acc = await db.tradingAccount.create({
      data: {
        userId: testUserId,
        name: "Alpha Funded 100K",
        broker: "FTMO",
        accountType: "prop_funded",
        currency: "USD",
        startingBalanceCents: 10000000,
        currentBalanceCents: 10000000,
      },
    });
    accountId = acc.id;

    const otherAcc = await db.tradingAccount.create({
      data: {
        userId: otherUserId,
        name: "Other Account",
        broker: "Manual",
        accountType: "personal_live",
        currency: "USD",
        startingBalanceCents: 5000000,
        currentBalanceCents: 5000000,
      },
    });

    const strat = await db.strategy.create({
      data: { userId: testUserId, name: "London Breakout", description: "BO" },
    });
    strategyId = strat.id;

    const enc = encryptBotToken("123456:AAFakeComposerBotToken000");
    const integration = await db.telegramIntegration.create({
      data: {
        userId: testUserId,
        botId: "123456",
        botUsername: "AlphaComposerTestBot",
        encryptedBotToken: enc.encryptedBotToken,
        botTokenIv: enc.botTokenIv,
        botTokenTag: enc.botTokenTag,
        channelId: "-100999888777",
        channelTitle: "AlphaSignals Test",
        channelVerified: true,
        status: "configured",
        publishingSettings: {
          create: {
            enabled: true,
            templateType: "standard",
            includeScreenshots: true,
            includeTags: true,
            includeDescription: true,
            includeRisk: true,
            includePerformance: true,
            includeAccountName: true,
          },
        },
      },
    });
    integrationId = integration.id;

    const foreignImgPath = path.join(tempImgDir, "foreign.png");
    fs.writeFileSync(foreignImgPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const foreignTrade = await db.trade.create({
      data: {
        userId: otherUserId,
        accountId: otherAcc.id,
        instrumentSymbol: "EURUSD",
        market: "forex",
        direction: "short",
        status: "open",
        positionSize: "1",
      },
    });
    const foreignMedia = await db.tradeMedia.create({
      data: {
        userId: otherUserId,
        tradeId: foreignTrade.id,
        kind: "image",
        filename: "foreign-secret.png",
        mimeType: "image/png",
        sizeBytes: 8,
        storedPath: foreignImgPath,
      },
    });
    foreignMediaId = foreignMedia.id;
  }, 60000);

  beforeEach(() => {
    capturedRequests.length = 0;
    simulateApiFailure = false;
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    await db.telegramDelivery.deleteMany({ where: { userId: { in: [testUserId, otherUserId] } } });
    await db.telegramTradePost.deleteMany({ where: { userId: { in: [testUserId, otherUserId] } } });
    await db.telegramPublishingSettings.deleteMany({ where: { integrationId } });
    await db.telegramIntegration.deleteMany({ where: { userId: { in: [testUserId, otherUserId] } } });
    await db.tradeMedia.deleteMany({ where: { userId: { in: [testUserId, otherUserId] } } });
    await db.trade.deleteMany({ where: { userId: { in: [testUserId, otherUserId] } } });
    await db.strategy.deleteMany({ where: { userId: { in: [testUserId, otherUserId] } } });
    await db.tradingAccount.deleteMany({ where: { userId: { in: [testUserId, otherUserId] } } });
    await db.user.deleteMany({ where: { id: { in: [testUserId, otherUserId] } } });
    if (fs.existsSync(tempImgDir)) {
      fs.rmSync(tempImgDir, { recursive: true, force: true });
    }
  }, 60000);

  it("renders placeholders safely with HTML escaping and never fabricates closed metrics for open trades", () => {
    const closedTrade: FormatterTradeInput = {
      instrumentSymbol: "XAUUSD",
      direction: "long",
      status: "win",
      market: "gold",
      session: "ny_am",
      entryPriceAvg: "2650.5",
      plannedStopPrice: "2645.0",
      plannedTargetPrice: "2665.0",
      plannedRiskPct: "1.0",
      plannedRR: "2.6",
      actualR: "2.5",
      netPnlCents: 125000,
      accountName: "FTMO <100K>",
      accountCurrency: "USD",
      strategyName: "Break & Retest",
      notes: "Clean sweep <5m> & strong displacement.",
    };

    const htmlRendered = renderMessagePlaceholders(
      "<b>{{symbol}}</b> | {{account}} | {{net_pnl}} | {{notes}}",
      closedTrade,
      { parseMode: "HTML" },
    );
    expect(htmlRendered).toContain("<b>XAUUSD</b>");
    expect(htmlRendered).toContain("FTMO &lt;100K&gt;");
    expect(htmlRendered).toContain("+$1250.00");
    expect(htmlRendered).toContain("Clean sweep &lt;5m&gt; &amp; strong displacement.");

    const openTrade: FormatterTradeInput = {
      instrumentSymbol: "EURUSD",
      direction: "short",
      status: "open",
      netPnlCents: 0,
      actualR: "0",
      exitTime: "2026-11-28T15:00:00.000Z",
    };
    const openRendered = renderMessagePlaceholders(
      "{{symbol}}|{{net_pnl}}|{{r_multiple}}|{{closed_at}}",
      openTrade,
      { parseMode: "plain" },
    );
    expect(openRendered).toBe("EURUSD|||");
  });

  it("provides optional starter templates that never alter default blank state", () => {
    expect(BUILT_IN_COMPOSER_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    for (const tpl of BUILT_IN_COMPOSER_TEMPLATES) {
      expect(tpl.content.length).toBeGreaterThan(10);
    }
  });

  it("removes standalone Advanced Message Templates from Settings and embeds composer directly in New Trade form", () => {
    const settingsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/settings/telegram-settings-tab.tsx"),
      "utf8",
    );
    expect(settingsSrc).not.toContain("Advanced Message Templates");
    expect(settingsSrc).not.toContain("Saved Per-Trade Composer Templates");

    const tradeFormSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/views/trade-form-view.tsx"),
      "utf8",
    );
    expect(tradeFormSrc).toContain("TelegramPostComposer");
    expect(tradeFormSrc).toContain('id="publish-telegram-toggle"');
    expect(tradeFormSrc).toContain("Post this trade to Telegram");
    expect(tradeFormSrc).not.toContain("hidden sm:flex items-center gap-1.5");
  });

  it("does not queue or create TelegramTradePost when toggle is OFF or when trade is saved as draft", async () => {
    const offTrade = await db.trade.create({
      data: {
        userId: testUserId,
        accountId,
        strategyId,
        instrumentSymbol: "GBPUSD",
        market: "forex",
        direction: "long",
        status: "open",
        positionSize: "1.0",
        plannedEntryPrice: "1.2700",
      },
    });

    const offRes = await persistAndQueueTradeTelegramPost({
      tradeId: offTrade.id,
      userId: testUserId,
      isDraft: false,
      publishToTelegram: false,
      telegramPost: { messageText: "Should not send", parseMode: "plain", selectedMediaIds: [] },
    });
    expect(offRes.status).toBe("skipped_disabled");
    expect(offRes.queued).toBe(false);
    expect(capturedRequests.length).toBe(0);

    const draftTrade = await db.trade.create({
      data: {
        userId: testUserId,
        accountId,
        instrumentSymbol: "USDJPY",
        market: "forex",
        direction: "short",
        status: "open",
        isDraft: true,
        positionSize: "1.0",
      },
    });

    const draftRes = await persistAndQueueTradeTelegramPost({
      tradeId: draftTrade.id,
      userId: testUserId,
      isDraft: true,
      publishToTelegram: true,
      telegramPost: { messageText: "Draft note for {{symbol}}", parseMode: "plain", selectedMediaIds: [] },
    });
    expect(draftRes.status).toBe("skipped_draft");
    expect(draftRes.queued).toBe(false);
    expect(capturedRequests.length).toBe(0);
    const savedDraftPost = await db.telegramTradePost.findUnique({
      where: { userId_tradeId: { userId: testUserId, tradeId: draftTrade.id } },
    });
    expect(savedDraftPost?.status).toBe("draft");
  });

  it("publishes selectively chosen screenshots in exact user order while preserving excluded TradeMedia and blocking foreign IDs", async () => {
    const trade = await db.trade.create({
      data: {
        userId: testUserId,
        accountId,
        strategyId,
        instrumentSymbol: "XAUUSD",
        market: "gold",
        direction: "long",
        status: "open",
        positionSize: "2.0",
        plannedEntryPrice: "2650.00",
        plannedStopPrice: "2640.00",
        plannedTargetPrice: "2680.00",
      },
    });

    const files = ["chart-1-htf.png", "chart-2-excluded.png", "chart-3-entry.png"];
    const mediaIds: string[] = [];
    for (const f of files) {
      const p = path.join(tempImgDir, f);
      fs.writeFileSync(p, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const m = await db.tradeMedia.create({
        data: {
          userId: testUserId,
          tradeId: trade.id,
          kind: "image",
          filename: f,
          mimeType: "image/png",
          sizeBytes: 8,
          storedPath: p,
        },
      });
      mediaIds.push(m.id);
    }

    const res = await persistAndQueueTradeTelegramPost({
      tradeId: trade.id,
      userId: testUserId,
      isDraft: false,
      publishToTelegram: true,
      telegramRequestId: "req-order-1",
      telegramPost: {
        messageText: "<b>{{symbol}}</b> {{direction}} | Entry {{entry}} | Strategy {{strategy}} | PnL: {{net_pnl}}",
        parseMode: "HTML",
        // User explicitly picked [chart-3, chart-1], excluded chart-2, and test injects foreignMediaId
        selectedMediaIds: [mediaIds[2], foreignMediaId, mediaIds[0]],
      },
    });

    expect(res.status).toBe("published");
    expect(res.selectedMediaCount).toBe(2);
    expect(res.resolvedMessageText).toBe("<b>XAUUSD</b> LONG | Entry 2650.00 | Strategy London Breakout | PnL:");
    expect(capturedRequests.length).toBe(1);
    expect(capturedRequests[0].endpoint).toBe("sendMediaGroup");
    expect(capturedRequests[0].filenames).toEqual(["chart-3-entry.png", "chart-1-htf.png"]);
    expect(capturedRequests[0].parseMode).toBe("HTML");

    // Excluded image remains intact on trade
    const stillExists = await db.tradeMedia.findUnique({ where: { id: mediaIds[1] } });
    expect(stillExists?.tradeId).toBe(trade.id);

    // Retry with exact same telegramRequestId deduplicates cleanly
    await persistAndQueueTradeTelegramPost({
      tradeId: trade.id,
      userId: testUserId,
      isDraft: false,
      publishToTelegram: true,
      telegramRequestId: "req-order-1",
      telegramPost: {
        messageText: "<b>{{symbol}}</b> duplicate check",
        parseMode: "HTML",
        selectedMediaIds: [mediaIds[2], mediaIds[0]],
      },
    });
    const deliveries = await db.telegramDelivery.findMany({ where: { tradeId: trade.id, userId: testUserId } });
    expect(deliveries.length).toBe(1);
  });

  it("handles 11+ screenshots and >1024-char captions cleanly without failure", async () => {
    const trade = await db.trade.create({
      data: {
        userId: testUserId,
        accountId,
        instrumentSymbol: "NAS100",
        market: "indices",
        direction: "short",
        status: "closed",
        positionSize: "1",
        entryPriceAvg: "21000",
        exitPriceAvg: "20800",
        netPnlCents: 20000,
        actualR: "2.0",
      },
    });

    const ids: string[] = [];
    for (let i = 1; i <= 11; i++) {
      const p = path.join(tempImgDir, `multi-${i}.png`);
      fs.writeFileSync(p, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const m = await db.tradeMedia.create({
        data: {
          userId: testUserId,
          tradeId: trade.id,
          kind: "image",
          filename: `multi-${i}.png`,
          mimeType: "image/png",
          sizeBytes: 8,
          storedPath: p,
        },
      });
      ids.push(m.id);
    }

    const longBody = "{{symbol}} Analysis: " + "A".repeat(1100);
    const res = await persistAndQueueTradeTelegramPost({
      tradeId: trade.id,
      userId: testUserId,
      isDraft: false,
      publishToTelegram: true,
      telegramPost: {
        messageText: longBody,
        parseMode: "plain",
        selectedMediaIds: ids,
      },
    });

    expect(res.status).toBe("published");
    expect(res.selectedMediaCount).toBe(11);
    expect(capturedRequests.map((r) => r.endpoint)).toEqual(["sendMediaGroup", "sendPhoto", "sendMessage"]);
    expect(capturedRequests[0].filenames.length).toBe(10);
    expect(capturedRequests[0].caption).toBeNull();
    expect(capturedRequests[1].filenames).toEqual(["multi-11.png"]);
    expect(capturedRequests[2].text).toContain("NAS100 Analysis:");
    expect(capturedRequests[2].replyTo).not.toBeNull();
  });

  it("never rolls back saved trade when channel is disconnected or Telegram API returns an error", async () => {
    const trade = await db.trade.create({
      data: {
        userId: testUserId,
        accountId,
        instrumentSymbol: "BTCUSD",
        market: "crypto",
        direction: "long",
        status: "open",
        positionSize: "0.5",
      },
    });

    await db.telegramIntegration.update({
      where: { id: integrationId },
      data: { channelVerified: false },
    });

    const disconnectedRes = await persistAndQueueTradeTelegramPost({
      tradeId: trade.id,
      userId: testUserId,
      isDraft: false,
      publishToTelegram: true,
      telegramPost: { messageText: "Entry on {{symbol}}", parseMode: "plain", selectedMediaIds: [] },
    });
    expect(disconnectedRes.status).toBe("not_connected");
    expect(await db.trade.findUnique({ where: { id: trade.id } })).not.toBeNull();

    // Restore verified channel, then simulate non-retryable Telegram 400 failure
    await db.telegramIntegration.update({
      where: { id: integrationId },
      data: { channelVerified: true },
    });
    simulateApiFailure = true;

    const failedRes = await persistAndQueueTradeTelegramPost({
      tradeId: trade.id,
      userId: testUserId,
      isDraft: false,
      publishToTelegram: true,
      telegramPost: { messageText: "Entry on {{symbol}}", parseMode: "plain", selectedMediaIds: [] },
    });
    expect(failedRes.status).toBe("failed");
    expect(await db.trade.findUnique({ where: { id: trade.id } })).not.toBeNull();
  });
});
