import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { db } from "@/lib/db";
import { assertIsolatedTestDatabase } from "@/lib/test-db-guard";
import { encryptBotToken } from "./encryption";
import {
  buildNewsScopeKey,
  filterEventsForNewsAlert,
  formatDailyEconomicNewsBriefing,
  processDailyEconomicNewsAlerts,
} from "./news-alert-scheduler";
import { deleteUserAccountData } from "@/lib/user-data-deletion";

describe("Daily Major Economic News Telegram Alert Scheduler", () => {
  const uid = `test_news_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const fakeBotToken = "999999:TEST_SECRET_TOKEN_NEVER_LEAK";
  const sentPayloads: Array<{ chatId: string | number; text: string }> = [];

  beforeAll(async () => {
    await assertIsolatedTestDatabase(db);
    await db.user.create({
      data: {
        id: uid,
        email: `${uid}@example.com`,
        name: "News Alert Trader",
        passwordHash: "hash",
      },
    });
    const enc = encryptBotToken(fakeBotToken);
    await db.telegramIntegration.create({
      data: {
        userId: uid,
        encryptedBotToken: enc.encryptedBotToken,
        botTokenIv: enc.botTokenIv,
        botTokenTag: enc.botTokenTag,
        channelId: "-100999888",
        channelVerified: true,
      },
    });
    await db.telegramNewsAlertSettings.create({
      data: {
        userId: uid,
        enabled: true,
        alertTime: "07:00",
        timezone: "America/New_York",
        impactThreshold: "high",
        currencyFilterJson: JSON.stringify(["USD", "EUR"]),
        catchUpLateImports: true,
        sendNoNewsNotice: false,
      },
    });
    // One confirmed high-impact USD event on 2026-11-30, one unconfirmed draft (MUST be excluded), one medium event (filtered out for high-only)
    await db.economicCalendarEvent.createMany({
      data: [
        {
          userId: uid,
          eventDate: "2026-11-30",
          eventTime: "08:30",
          sourceTimezone: "America/New_York",
          scheduledAtUtc: new Date("2026-11-30T13:30:00.000Z"),
          currency: "USD",
          impact: "high",
          title: "Core CPI m/m",
          normalizedTitle: "core cpi m/m",
          forecast: "0.3%",
          previous: "0.2%",
          isConfirmed: true,
          dedupKey: `${uid}:2026-11-30:08:30:USD:core cpi m/m`,
        },
        {
          userId: uid,
          eventDate: "2026-11-30",
          eventTime: "10:00",
          sourceTimezone: "America/New_York",
          scheduledAtUtc: new Date("2026-11-30T15:00:00.000Z"),
          currency: "USD",
          impact: "high",
          title: "Unconfirmed OCR Draft",
          normalizedTitle: "unconfirmed ocr draft",
          isConfirmed: false,
          dedupKey: `${uid}:2026-11-30:10:00:USD:unconfirmed`,
        },
        {
          userId: uid,
          eventDate: "2026-11-30",
          eventTime: "09:45",
          sourceTimezone: "America/New_York",
          scheduledAtUtc: new Date("2026-11-30T14:45:00.000Z"),
          currency: "USD",
          impact: "medium",
          title: "Chicago PMI",
          normalizedTitle: "chicago pmi",
          isConfirmed: true,
          dedupKey: `${uid}:2026-11-30:09:45:USD:chicago pmi`,
        },
      ],
    });
  }, 45000);

  afterAll(async () => {
    await deleteUserAccountData(uid, {
      storageDeleter: async () => {},
      webhookDeleter: async () => {},
    }).catch(() => {});
  }, 45000);

  it("formats briefing cleanly and respects impact + currency + date filters", () => {
    const scope = buildNewsScopeKey("high", ["usd", "EUR", "USD"]);
    expect(scope).toBe("high:EUR,USD");

    const filtered = filterEventsForNewsAlert(
      [
        {
          id: "1",
          eventDate: "2026-11-30",
          eventTime: "08:30",
          sourceTimezone: "America/New_York",
          scheduledAtUtc: new Date("2026-11-30T13:30:00.000Z"),
          isAllDay: false,
          isTentative: false,
          currency: "USD",
          impact: "high",
          title: "CPI & <Retail>",
          actual: null,
          forecast: "0.3%",
          previous: "0.2%",
        },
        {
          id: "2",
          eventDate: "2026-11-30",
          eventTime: "09:00",
          sourceTimezone: "America/New_York",
          scheduledAtUtc: new Date("2026-11-30T14:00:00.000Z"),
          isAllDay: false,
          isTentative: false,
          currency: "JPY",
          impact: "high",
          title: "BOJ Speech",
          actual: null,
          forecast: null,
          previous: null,
        },
      ],
      "2026-11-30",
      "America/New_York",
      "high",
      ["USD", "EUR"],
    );
    expect(filtered.length).toBe(1);
    const msg = formatDailyEconomicNewsBriefing(filtered, "2026-11-30", "America/New_York");
    expect(msg).toContain("ALPHAPIPS — TODAY'S MAJOR NEWS");
    expect(msg).toContain("08:30 · USD");
    expect(msg).toContain("CPI &amp; &lt;Retail&gt;");
    expect(msg).not.toContain("BOJ Speech");
  });

  it("skips before alertTime, sends once after alertTime excluding unconfirmed/non-matching, and deduplicates repeat runs", async () => {
    sentPayloads.length = 0;

    // 1. 06:30 EST (11:30 UTC) -> before 07:00 EST -> MUST skip
    const before = await processDailyEconomicNewsAlerts({
      scopedUserId: uid,
      now: new Date("2026-11-30T11:30:00.000Z"),
      sender: async (_t, chatId, text) => {
        sentPayloads.push({ chatId, text });
        return { message_id: 1, chat: { id: 1, type: "channel" }, date: 0 };
      },
    });
    expect(before.skippedBeforeTime).toBe(1);
    expect(before.delivered).toBe(0);
    expect(sentPayloads.length).toBe(0);

    // 2. 07:15 EST (12:15 UTC) -> delivers confirmed Core CPI m/m ONLY
    const first = await processDailyEconomicNewsAlerts({
      scopedUserId: uid,
      now: new Date("2026-11-30T12:15:00.000Z"),
      sender: async (_t, chatId, text) => {
        sentPayloads.push({ chatId, text });
        return { message_id: 42, chat: { id: -100999888, type: "channel" }, date: 0 };
      },
    });
    expect(first.delivered).toBe(1);
    expect(sentPayloads.length).toBe(1);
    expect(sentPayloads[0].text).toContain("Core CPI m/m");
    expect(sentPayloads[0].text).not.toContain("Unconfirmed OCR Draft");
    expect(sentPayloads[0].text).not.toContain("Chicago PMI");

    // 3. Repeat run same day -> idempotently skipped (no double notification!)
    const repeat = await processDailyEconomicNewsAlerts({
      scopedUserId: uid,
      now: new Date("2026-11-30T13:00:00.000Z"),
      sender: async (_t, chatId, text) => {
        sentPayloads.push({ chatId, text });
        return { message_id: 43, chat: { id: -100999888, type: "channel" }, date: 0 };
      },
    });
    expect(repeat.skippedAlreadySent).toBe(1);
    expect(repeat.delivered).toBe(0);
    expect(sentPayloads.length).toBe(1);
  }, 45000);

  it("records failure cleanly without marking delivered or leaking bot token on Telegram error", async () => {
    const res = await processDailyEconomicNewsAlerts({
      scopedUserId: uid,
      now: new Date("2026-12-01T12:15:00.000Z"),
      forceSend: true,
      sender: async (tok) => {
        throw new Error(`Request failed with token ${tok}`);
      },
    });
    // forceSend hits same date events; even with 0 events today for Dec 1, forceSend tries sending & catches error cleanly
    expect(res.failed).toBe(1);
    const failedRow = await db.telegramNewsAlertDelivery.findFirst({
      where: { userId: uid, localDate: "2026-12-01", status: "failed" },
    });
    expect(failedRow).not.toBeNull();
    expect(failedRow?.lastError).not.toContain(fakeBotToken);
    expect(failedRow?.lastError).toContain("[REDACTED]");
  }, 30000);
});
