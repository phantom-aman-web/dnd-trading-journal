import { describe, it, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";

setDefaultTimeout(90000);

import { db } from "@/lib/db";
import { assertIsolatedTestDatabase } from "@/lib/test-db-guard";
import {
  addCalendarDays,
  computeDefaultExpandedDays,
  filterEconomicEvents,
  formatWeekRangeLabel,
  getCurrentWeekContext,
  getWeekEndSunday,
  getWeekRangeDates,
  getWeekStartMonday,
  groupEventsIntoWeekAgenda,
  type WeeklyEventLike,
} from "./economic-calendar";
import {
  deleteEconomicCalendarEvents,
  enqueueEconomicCalendarJsonImport,
  processEconomicCalendarImportJob,
} from "./economic-calendar-json";
import { filterEventsForNewsAlert } from "./telegram/news-alert-scheduler";

function makeEvent(
  id: string,
  scheduledAtUtc: string,
  overrides: Partial<WeeklyEventLike> = {},
): WeeklyEventLike {
  return {
    id,
    eventDate: scheduledAtUtc.slice(0, 10),
    eventTime: scheduledAtUtc.slice(11, 16),
    scheduledAtUtc,
    isAllDay: false,
    isTentative: false,
    currency: "USD",
    impact: "medium",
    title: `Event ${id}`,
    actual: null,
    forecast: "1.0%",
    previous: "0.9%",
    ...overrides,
  };
}

describe("Economic Calendar Weekly Agenda & Timezone Logic", () => {
  it("groups events by exact local calendar day and sorts strictly chronologically", () => {
    const events: WeeklyEventLike[] = [
      makeEvent("e3", "2026-12-01T15:00:00Z", { currency: "USD", impact: "high", title: "ISM PMI" }),
      makeEvent("e1", "2026-12-01T08:00:00Z", { currency: "EUR", impact: "low", title: "EU Retail" }),
      makeEvent("e2", "2026-12-01T13:30:00Z", { currency: "CAD", impact: "high", title: "CAD GDP" }),
      makeEvent("e0", "2026-11-30T09:00:00Z", { currency: "GBP", impact: "medium", title: "UK Credit" }),
    ];

    const groups = groupEventsIntoWeekAgenda(events, "2026-11-30", "UTC", "2026-12-01");
    expect(groups).toHaveLength(7);
    expect(groups[0].date).toBe("2026-11-30");
    expect(groups[0].weekday).toBe("Monday");
    expect(groups[0].totalCount).toBe(1);
    expect(groups[0].isToday).toBe(false);

    expect(groups[1].date).toBe("2026-12-01");
    expect(groups[1].weekday).toBe("Tuesday");
    expect(groups[1].isToday).toBe(true);
    expect(groups[1].totalCount).toBe(3);
    expect(groups[1].highImpactCount).toBe(2);
    expect(groups[1].events.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(groups[1].events.map((e) => e.localTime)).toEqual(["08:00", "13:30", "15:00"]);
  });

  it("moves cross-day UTC events into the exact local day and next week when shifted forward", () => {
    // Sunday 2026-11-29 22:30:00Z -> Monday 2026-11-30 01:30 in Asia/Riyadh (UTC+3)
    const crossWeekEvent = makeEvent("cross-week", "2026-11-29T22:30:00Z", {
      currency: "JPY",
      impact: "high",
      title: "BoJ Speech",
    });

    const prevWeekRiyadh = groupEventsIntoWeekAgenda(
      [crossWeekEvent],
      "2026-11-23",
      "Asia/Riyadh",
      "2026-11-29",
    );
    expect(prevWeekRiyadh.reduce((s, d) => s + d.totalCount, 0)).toBe(0);

    const nextWeekRiyadh = groupEventsIntoWeekAgenda(
      [crossWeekEvent],
      "2026-11-30",
      "Asia/Riyadh",
      "2026-11-30",
    );
    expect(nextWeekRiyadh[0].date).toBe("2026-11-30");
    expect(nextWeekRiyadh[0].events).toHaveLength(1);
    expect(nextWeekRiyadh[0].events[0].localTime).toBe("01:30");
  });

  it("excludes events outside the Monday–Sunday week boundary", () => {
    const events: WeeklyEventLike[] = [
      makeEvent("before", "2026-11-29T12:00:00Z"),
      makeEvent("mon", "2026-11-30T10:00:00Z"),
      makeEvent("sun", "2026-12-06T18:00:00Z"),
      makeEvent("after", "2026-12-07T08:00:00Z"),
    ];

    const week = groupEventsIntoWeekAgenda(events, "2026-11-30", "UTC", "2026-12-02");
    const ids = week.flatMap((d) => d.events.map((e) => e.id));
    expect(ids).toEqual(["mon", "sun"]);
  });

  it("navigates Previous Week, Next Week, and formats range labels cleanly", () => {
    const start = getWeekStartMonday("2026-12-02"); // Wednesday
    expect(start).toBe("2026-11-30");
    expect(getWeekEndSunday(start)).toBe("2026-12-06");
    expect(formatWeekRangeLabel(start)).toBe("Nov 30 – Dec 6, 2026");

    const prev = addCalendarDays(start, -7);
    expect(prev).toBe("2026-11-23");
    expect(formatWeekRangeLabel(prev)).toBe("November 23 – 29, 2026");

    const next = addCalendarDays(start, 7);
    expect(next).toBe("2026-12-07");
    expect(formatWeekRangeLabel(next)).toBe("December 7 – 13, 2026");

    const yearBoundary = getWeekStartMonday("2026-12-30");
    expect(yearBoundary).toBe("2026-12-28");
    expect(formatWeekRangeLabel(yearBoundary)).toBe("Dec 28, 2026 – Jan 3, 2027");
  });

  it("automatically transitions current week at midnight in the calendar timezone", () => {
    // 2026-12-06 20:59:59 UTC is 23:59:59 in Asia/Riyadh (Sunday)
    const beforeMidnight = getCurrentWeekContext(
      "Asia/Riyadh",
      new Date("2026-12-06T20:59:59Z"),
    );
    expect(beforeMidnight.todayLocal).toBe("2026-12-06");
    expect(beforeMidnight.weekStart).toBe("2026-11-30");

    // 2026-12-06 21:00:01 UTC is 00:00:01 Monday 2026-12-07 in Asia/Riyadh
    const afterMidnight = getCurrentWeekContext(
      "Asia/Riyadh",
      new Date("2026-12-06T21:00:01Z"),
    );
    expect(afterMidnight.todayLocal).toBe("2026-12-07");
    expect(afterMidnight.weekStart).toBe("2026-12-07");
  });

  it("handles DST week transitions cleanly with 7 distinct consecutive days", () => {
    // US Spring Forward week (Mar 2–8, 2026; DST starts Mar 8) & Fall Back (Oct 26–Nov 1, 2026)
    const springDays = getWeekRangeDates("2026-03-02");
    expect(springDays).toEqual([
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
    ]);

    const fallDays = getWeekRangeDates("2026-10-26");
    expect(fallDays).toEqual([
      "2026-10-26",
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
    ]);
  });

  it("expands today with events by default, or first day with events otherwise", () => {
    const events: WeeklyEventLike[] = [
      makeEvent("m1", "2026-11-30T10:00:00Z"),
      makeEvent("w1", "2026-12-02T14:00:00Z"),
    ];

    // Today = Wednesday with events -> expand Wednesday only
    const groupsTodayWithEvents = groupEventsIntoWeekAgenda(
      events,
      "2026-11-30",
      "UTC",
      "2026-12-02",
    );
    expect(computeDefaultExpandedDays(groupsTodayWithEvents)).toEqual({
      "2026-12-02": true,
    });

    // Today = Tuesday with 0 events -> expand Monday (first day with events)
    const groupsTodayEmpty = groupEventsIntoWeekAgenda(
      events,
      "2026-11-30",
      "UTC",
      "2026-12-01",
    );
    expect(computeDefaultExpandedDays(groupsTodayEmpty)).toEqual({
      "2026-11-30": true,
    });
  });

  it("computes accurate filtered & high-impact counts across search, currency, and impact filters", () => {
    const events: WeeklyEventLike[] = [
      makeEvent("1", "2026-12-01T10:00:00Z", { currency: "USD", impact: "high", title: "CPI m/m" }),
      makeEvent("2", "2026-12-01T12:00:00Z", { currency: "USD", impact: "low", title: "Crude Inventories" }),
      makeEvent("3", "2026-12-02T09:00:00Z", { currency: "EUR", impact: "high", title: "ECB Rate Decision" }),
    ];

    const filtered = filterEconomicEvents(events as any[], {
      currency: "USD",
      impact: "high",
      search: "cpi",
      timezone: "UTC",
    });

    const weekGroups = groupEventsIntoWeekAgenda(filtered, "2026-11-30", "UTC", "2026-12-01");
    const total = weekGroups.reduce((s, d) => s + d.totalCount, 0);
    const high = weekGroups.reduce((s, d) => s + d.highImpactCount, 0);
    expect(total).toBe(1);
    expect(high).toBe(1);
    expect(weekGroups[1].events[0].id).toBe("1");
  });
});

describe("Economic Calendar Bulk & Delete-All Persistence Integrity", () => {
  let userAId = "";
  let userBId = "";
  let accountAId = "";
  let challengeAId = "";
  let tradeAId = "";
  let batchAId = "";

  beforeAll(async () => {
    await assertIsolatedTestDatabase(db);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const userA = await db.user.create({
      data: {
        email: `ecocal_bulk_a_${suffix}@example.com`,
        name: "EcoCal Bulk Test User A",
        passwordHash: "test-hash",
      },
    });
    const userB = await db.user.create({
      data: {
        email: `ecocal_bulk_b_${suffix}@example.com`,
        name: "EcoCal Bulk Test User B",
        passwordHash: "test-hash",
      },
    });
    userAId = userA.id;
    userBId = userB.id;

    await db.userSettings.createMany({
      data: [
        { userId: userAId, timezone: "America/New_York", theme: "nordic" },
        { userId: userBId, timezone: "UTC", theme: "nordic" },
      ],
    });

    // Create unrelated TradingAccount, PropChallenge, and Trade records for User A to verify non-deletion
    const accountA = await db.tradingAccount.create({
      data: {
        userId: userAId,
        name: "Prop Challenge 100k",
        broker: "FTMO",
        accountType: "prop",
        startingBalanceCents: 10000000,
        currentBalanceCents: 10150000,
      },
    });
    accountAId = accountA.id;

    const challengeA = await db.propChallenge.create({
      data: {
        userId: userAId,
        accountId: accountAId,
        name: "FTMO 100k Stage 1",
        propFirm: "FTMO",
        startingBalanceCents: 10000000,
      },
    });
    challengeAId = challengeA.id;

    const tradeA = await db.trade.create({
      data: {
        userId: userAId,
        accountId: accountAId,
        instrumentSymbol: "EURUSD",
        direction: "long",
        status: "win",
        entryPriceAvg: "1.0800",
        exitPriceAvg: "1.0850",
        positionSize: "1",
        entryTime: new Date("2026-11-30T10:00:00Z"),
        exitTime: new Date("2026-11-30T12:00:00Z"),
        grossPnlCents: 50000,
        netPnlCents: 50000,
      },
    });
    tradeAId = tradeA.id;

    // Seed two weeks of Forex Factory events for User A via real async JSON pipeline
    const rawJsonA = JSON.stringify([
      {
        title: "Week1 Mon US ISM",
        country: "USD",
        date: "2026-11-30T10:00:00-05:00",
        impact: "High",
        forecast: "49.5",
        previous: "49.0",
      },
      {
        title: "Week1 Tue EU CPI",
        country: "EUR",
        date: "2026-12-01T05:00:00-05:00",
        impact: "Medium",
        forecast: "2.1%",
        previous: "2.0%",
      },
      {
        title: "Week1 Wed ADP Employment",
        country: "USD",
        date: "2026-12-02T08:15:00-05:00",
        impact: "High",
        forecast: "165K",
        previous: "150K",
      },
      {
        title: "Week2 Mon RBA Statement",
        country: "AUD",
        date: "2026-12-07T22:30:00-05:00",
        impact: "High",
        forecast: "4.35%",
        previous: "4.35%",
      },
    ]);

    const jobA = await enqueueEconomicCalendarJsonImport({
      userId: userAId,
      filename: "multi_week_test.json",
      rawJsonText: rawJsonA,
    });
    batchAId = jobA.id;
    await processEconomicCalendarImportJob(batchAId);

    // Seed an event for User B to verify strict multi-tenant ownership isolation
    const rawJsonB = JSON.stringify([
      {
        title: "User B Protected Event",
        country: "GBP",
        date: "2026-12-01T07:00:00-05:00",
        impact: "High",
        forecast: "0.2%",
        previous: "0.1%",
      },
    ]);
    const jobB = await enqueueEconomicCalendarJsonImport({
      userId: userBId,
      filename: "user_b.json",
      rawJsonText: rawJsonB,
    });
    await processEconomicCalendarImportJob(jobB.id);

    // Seed a TelegramNewsAlertDelivery record for User A to verify non-duplication
    await db.telegramNewsAlertDelivery.create({
      data: {
        userId: userAId,
        localDate: "2026-11-30",
        timezone: "America/New_York",
        scopeKey: "all",
        dedupKey: `news:${userAId}:2026-11-30:all`,
        status: "delivered",
        eventCount: 2,
      },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({
      where: { email: { startsWith: "ecocal_bulk_" } },
    });
  });

  it("refuses deletion without confirm === true (cancel safety)", async () => {
    const eventsBefore = await db.economicCalendarEvent.findMany({
      where: { userId: userAId },
      select: { id: true },
    });
    expect(eventsBefore.length).toBe(4);

    await expect(
      deleteEconomicCalendarEvents({
        userId: userAId,
        mode: "selected",
        confirm: false,
        ids: [eventsBefore[0].id],
      }),
    ).rejects.toThrow(/Explicit confirmation/i);

    await expect(
      deleteEconomicCalendarEvents({
        userId: userAId,
        mode: "all",
        confirm: false,
      }),
    ).rejects.toThrow(/Explicit confirmation/i);

    const eventsAfter = await db.economicCalendarEvent.count({
      where: { userId: userAId },
    });
    expect(eventsAfter).toBe(4);
  });

  it("blocks cross-user deletion and preserves other users' events", async () => {
    const userAEvents = await db.economicCalendarEvent.findMany({
      where: { userId: userAId },
      select: { id: true },
    });

    await expect(
      deleteEconomicCalendarEvents({
        userId: userBId,
        mode: "selected",
        confirm: true,
        ids: [userAEvents[0].id],
      }),
    ).rejects.toThrow(/No matching economic calendar events owned/i);

    expect(await db.economicCalendarEvent.count({ where: { userId: userAId } })).toBe(4);
  });

  it("deletes only confirmed selected IDs while leaving unselected events intact", async () => {
    const allA = await db.economicCalendarEvent.findMany({
      where: { userId: userAId },
      orderBy: { title: "asc" },
    });
    const toDelete = allA.slice(0, 2).map((e) => e.id);
    const keepIds = allA.slice(2).map((e) => e.id);

    const res = await deleteEconomicCalendarEvents({
      userId: userAId,
      mode: "selected",
      confirm: true,
      ids: toDelete,
    });
    expect(res.deletedCount).toBe(2);

    const remaining = await db.economicCalendarEvent.findMany({
      where: { userId: userAId },
      select: { id: true },
    });
    expect(remaining.map((r) => r.id).sort()).toEqual(keepIds.sort());
  });

  it("deletes all remaining user events across all weeks while preserving batches, trades, accounts, prop challenges, and Telegram delivery logs", async () => {
    const res = await deleteEconomicCalendarEvents({
      userId: userAId,
      mode: "all",
      confirm: true,
    });
    expect(res.deletedCount).toBe(2);

    // User A events cleared; User B untouched
    expect(await db.economicCalendarEvent.count({ where: { userId: userAId } })).toBe(0);
    expect(await db.economicCalendarEvent.count({ where: { userId: userBId } })).toBe(1);

    // Import job history preserved
    const preservedBatch = await db.economicCalendarImportBatch.findUnique({
      where: { id: batchAId },
    });
    expect(preservedBatch).not.toBeNull();
    expect(preservedBatch?.filename).toBe("multi_week_test.json");
    expect(preservedBatch?.importedCount).toBe(4);

    // Trades, Accounts, and Prop Challenges preserved
    expect(await db.trade.findUnique({ where: { id: tradeAId } })).not.toBeNull();
    expect(await db.tradingAccount.findUnique({ where: { id: accountAId } })).not.toBeNull();
    expect(await db.propChallenge.findUnique({ where: { id: challengeAId } })).not.toBeNull();

    // TelegramNewsAlertDelivery preserved so previously sent daily alerts never duplicate
    const delivery = await db.telegramNewsAlertDelivery.findUnique({
      where: { dedupKey: `news:${userAId}:2026-11-30:all` },
    });
    expect(delivery).not.toBeNull();
    expect(delivery?.status).toBe("delivered");

    // Empty post-delete list returns 0 events safely for Daily News Alert filtering
    const remainingForAlert = await db.economicCalendarEvent.findMany({
      where: { userId: userAId, isConfirmed: true },
    });
    const alertMatches = filterEventsForNewsAlert(
      remainingForAlert,
      "2026-12-01",
      "America/New_York",
      "high",
      [],
    );
    expect(alertMatches).toHaveLength(0);
  });
});
