import { describe, it, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";

setDefaultTimeout(90000);
import { db } from "@/lib/db";
import { assertIsolatedTestDatabase } from "@/lib/test-db-guard";
import {
  parseForexFactoryJsonRoot,
  parseIsoTimestampWithExplicitOffset,
  validateAndNormalizeForexFactoryEvents,
  enqueueEconomicCalendarJsonImport,
  processEconomicCalendarImportJob,
  processDueEconomicCalendarImportJobs,
} from "./economic-calendar-json";
import { formatEventTimeForTimezone } from "./economic-calendar";
import { filterEventsForNewsAlert } from "./telegram/news-alert-scheduler";

function buildWeekly106Fixture() {
  const events: Array<{
    title: string;
    country: string;
    date: string;
    impact: string;
    forecast: string;
    previous: string;
    actual?: string;
  }> = [
    // Key boundary, country=All, and formatted string examples
    {
      title: "OPEC-JMMC Meetings",
      country: "All",
      date: "2026-11-29T05:15:00-05:00",
      impact: "Medium",
      forecast: "",
      previous: "",
    },
    {
      title: "China Manufacturing PMI Cross-Day",
      country: "CNY",
      date: "2026-11-29T18:50:00-05:00",
      impact: "High",
      forecast: "50.3",
      previous: "50.1",
    },
    {
      title: "GDP q/q",
      country: "CAD",
      date: "2026-11-30T08:30:00-05:00",
      impact: "High",
      forecast: "-0.1%",
      previous: "0.0%",
    },
    {
      title: "ECB President Lagarde Speaks",
      country: "EUR",
      date: "2026-11-30T09:30:00-05:00",
      impact: "Medium",
      forecast: "",
      previous: "",
    },
    {
      title: "US Unemployment Claims",
      country: "USD",
      date: "2026-12-03T08:30:00-05:00",
      impact: "High",
      forecast: "20.3K",
      previous: "1.52B",
    },
    {
      title: "10-y Bond Auction",
      country: "GBP",
      date: "2026-12-04T06:00:00-05:00",
      impact: "Low",
      forecast: "2.77|3.2",
      previous: "2.81|3.1",
    },
  ];

  // Fill remaining events so total = 106 (82 Low, 14 Medium, 10 High)
  // Already added: 1 Low, 2 Medium, 3 High -> need 81 Low, 12 Medium, 7 High = 100 more
  const dates = [
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2026-12-04",
  ];
  const currencies = ["USD", "EUR", "GBP", "JPY", "AUD", "CHF", "NZD", "CAD"];

  for (let i = 0; i < 81; i++) {
    const d = dates[i % dates.length];
    const hh = String(1 + (i % 20)).padStart(2, "0");
    const mm = String((i * 7) % 60).padStart(2, "0");
    events.push({
      title: `Low Macro Release ${i + 1}`,
      country: currencies[i % currencies.length],
      date: `${d}T${hh}:${mm}:00-05:00`,
      impact: "Low",
      forecast: i % 3 === 0 ? "" : `${(i % 9) + 0.1}%`,
      previous: `${(i % 5) + 0.2}%`,
    });
  }

  for (let i = 0; i < 12; i++) {
    const d = dates[i % dates.length];
    const hh = String(8 + (i % 10)).padStart(2, "0");
    events.push({
      title: `Medium Macro Release ${i + 1}`,
      country: currencies[i % currencies.length],
      date: `${d}T${hh}:15:00-05:00`,
      impact: "Medium",
      forecast: `${i + 1}.2%`,
      previous: `${i + 1}.0%`,
    });
  }

  for (let i = 0; i < 7; i++) {
    const d = dates[i % dates.length];
    const hh = String(8 + i).padStart(2, "0");
    events.push({
      title: `High Macro Release ${i + 1}`,
      country: currencies[i % currencies.length],
      date: `${d}T${hh}:45:00-05:00`,
      impact: "High",
      forecast: `${i + 1}.5%`,
      previous: `${i + 1}.3%`,
    });
  }

  return events;
}

describe("Asynchronous Forex Factory JSON Import System", () => {
  const userA = `test_ffjson_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const userB = `test_ffjson_b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  beforeAll(async () => {
    await assertIsolatedTestDatabase(db);
    await db.user.createMany({
      data: [
        { id: userA, email: `${userA}@example.com`, name: "FF JSON User A", passwordHash: "x" },
        { id: userB, email: `${userB}@example.com`, name: "FF JSON User B", passwordHash: "x" },
      ],
    });
    // Set userA's authoritative website timezone to Africa/Addis_Ababa (EAT, UTC+3)
    await db.userSettings.createMany({
      data: [
        { userId: userA, timezone: "Africa/Addis_Ababa", theme: "nordic" },
        { userId: userB, timezone: "America/New_York", theme: "nordic" },
      ],
    });
  }, 60000);

  afterAll(async () => {
    await db.economicCalendarEvent.deleteMany({ where: { userId: { in: [userA, userB] } } });
    await db.economicCalendarImportBatch.deleteMany({ where: { userId: { in: [userA, userB] } } });
    await db.userSettings.deleteMany({ where: { userId: { in: [userA, userB] } } });
    await db.user.deleteMany({ where: { id: { in: [userA, userB] } } });
  }, 60000);

  it("parses raw JSON arrays and { events } wrappers while rejecting malformed JSON or invalid roots", () => {
    const sample = buildWeekly106Fixture();
    expect(sample.length).toBe(106);

    const rawRes = parseForexFactoryJsonRoot(JSON.stringify(sample));
    expect(rawRes.ok).toBe(true);
    if (rawRes.ok) expect(rawRes.items.length).toBe(106);

    const wrapRes = parseForexFactoryJsonRoot(JSON.stringify({ events: sample }));
    expect(wrapRes.ok).toBe(true);
    if (wrapRes.ok) expect(wrapRes.items.length).toBe(106);

    expect(parseForexFactoryJsonRoot("{ bad json").ok).toBe(false);
    expect(parseForexFactoryJsonRoot(JSON.stringify({ wrong: [] })).ok).toBe(false);
    expect(parseForexFactoryJsonRoot("[]").ok).toBe(false);
  });

  it("validates 106-event fixture counts, preserves formatted strings, and enforces explicit ISO-8601 offsets + DST", () => {
    const sample = buildWeekly106Fixture();
    const parsed = validateAndNormalizeForexFactoryEvents(sample);

    expect(parsed.invalidRecords.length).toBe(0);
    expect(parsed.validEvents.length).toBe(106);

    const high = parsed.validEvents.filter((e) => e.impact === "high").length;
    const medium = parsed.validEvents.filter((e) => e.impact === "medium").length;
    const low = parsed.validEvents.filter((e) => e.impact === "low").length;
    expect(high).toBe(10);
    expect(medium).toBe(14);
    expect(low).toBe(82);

    const opec = parsed.validEvents.find((e) => e.title === "OPEC-JMMC Meetings");
    expect(opec?.currency).toBe("ALL");
    expect(opec?.forecast).toBeNull();
    expect(opec?.previous).toBeNull();

    const claims = parsed.validEvents.find((e) => e.title === "US Unemployment Claims");
    expect(claims?.forecast).toBe("20.3K");
    expect(claims?.previous).toBe("1.52B");

    const auction = parsed.validEvents.find((e) => e.title === "10-y Bond Auction");
    expect(auction?.forecast).toBe("2.77|3.2");

    // Cross-day instant check: 2026-11-29T18:50:00-05:00 = 2026-11-29T23:50:00Z -> Nov 30 02:50 EAT
    const crossDay = parsed.validEvents.find((e) => e.title === "China Manufacturing PMI Cross-Day");
    expect(crossDay?.utcDate.toISOString()).toBe("2026-11-29T23:50:00.000Z");
    const addisDisplay = formatEventTimeForTimezone(crossDay!.utcDate.toISOString(), "Africa/Addis_Ababa");
    expect(addisDisplay.dateStr).toBe("2026-11-30");
    expect(addisDisplay.timeStr).toBe("02:50");

    // DST transition verification (New York switches EDT->EST on 2026-11-01; March 2026 EST->EDT on 2026-03-08)
    const winterNy = parseIsoTimestampWithExplicitOffset("2026-01-15T08:30:00-05:00");
    const summerNy = parseIsoTimestampWithExplicitOffset("2026-07-15T08:30:00-04:00");
    expect(winterNy.ok && summerNy.ok).toBe(true);
    if (winterNy.ok && summerNy.ok) {
      expect(formatEventTimeForTimezone(winterNy.utcDate.toISOString(), "America/New_York").timeStr).toBe("08:30");
      expect(formatEventTimeForTimezone(summerNy.utcDate.toISOString(), "America/New_York").timeStr).toBe("08:30");
      expect(formatEventTimeForTimezone(winterNy.utcDate.toISOString(), "Europe/London").timeStr).toBe("13:30");
      expect(formatEventTimeForTimezone(summerNy.utcDate.toISOString(), "Europe/London").timeStr).toBe("13:30");
    }

    // Missing or invalid timezone offset must be rejected explicitly
    expect(parseIsoTimestampWithExplicitOffset("2026-11-30T08:30:00").ok).toBe(false);
    expect(parseIsoTimestampWithExplicitOffset("2026-11-30").ok).toBe(false);
    expect(parseIsoTimestampWithExplicitOffset("2026-02-30T08:30:00-05:00").ok).toBe(false);
  });

  it("executes persistent background import job for all 106 events, tracks real progress, prevents duplicates on reimport, and updates Daily News Alerts compatibility", async () => {
    const sample = buildWeekly106Fixture();
    const job1 = await enqueueEconomicCalendarJsonImport({
      userId: userA,
      filename: "ff_week_2026_11_29.json",
      rawJsonText: JSON.stringify(sample),
    });
    expect(job1.status).toBe("queued");
    expect(job1.totalCount).toBe(106);

    // Concurrent simultaneous invocations must safely lease once and not duplicate rows
    const [r1, r2] = await Promise.all([
      processEconomicCalendarImportJob(job1.id),
      processEconomicCalendarImportJob(job1.id),
    ]);
    expect(r1.processed || r2.processed).toBe(true);
    expect(r1.processed && r2.processed).toBe(false);

    const finishedJob1 = await db.economicCalendarImportBatch.findUnique({ where: { id: job1.id } });
    expect(finishedJob1?.status).toBe("completed");
    expect(finishedJob1?.progressPct).toBe(100);
    expect(finishedJob1?.importedCount).toBe(106);
    expect(finishedJob1?.duplicateCount).toBe(0);
    expect(finishedJob1?.sourceTimezone).toBe("Africa/Addis_Ababa");

    // Verify Daily Major News Alert compatibility for November 30 in Africa/Addis_Ababa
    const userAEvents = await db.economicCalendarEvent.findMany({
      where: { userId: userA, isConfirmed: true },
    });
    const addisHighNov30 = filterEventsForNewsAlert(
      userAEvents,
      "2026-11-30",
      "Africa/Addis_Ababa",
      "high",
      [],
    );
    expect(addisHighNov30.some((e) => e.title === "China Manufacturing PMI Cross-Day")).toBe(true);
    expect(addisHighNov30.some((e) => e.title === "GDP q/q")).toBe(true);
    // Low/Medium excluded when impactThreshold is "high"
    expect(addisHighNov30.every((e) => e.impact === "high")).toBe(true);

    // Re-import the exact same week with one updated forecast and empty strings that must NOT wipe existing non-empty fields
    const reimportPayload = JSON.parse(JSON.stringify(sample));
    const gdp = reimportPayload.find((e: any) => e.title === "GDP q/q");
    gdp.forecast = "-0.2%"; // legitimate forecast update
    gdp.previous = ""; // empty string must NOT wipe existing "0.0%"

    const job2 = await enqueueEconomicCalendarJsonImport({
      userId: userA,
      filename: "ff_week_reimport.json",
      rawJsonText: JSON.stringify(reimportPayload),
    });
    await processEconomicCalendarImportJob(job2.id);

    const finishedJob2 = await db.economicCalendarImportBatch.findUnique({ where: { id: job2.id } });
    expect(finishedJob2?.status).toBe("completed");
    expect(finishedJob2?.importedCount).toBe(0);
    expect(finishedJob2?.updatedCount).toBe(1);
    expect(finishedJob2?.duplicateCount).toBe(105);

    const updatedGdp = await db.economicCalendarEvent.findFirst({
      where: { userId: userA, title: "GDP q/q" },
    });
    expect(updatedGdp?.forecast).toBe("-0.2%");
    expect(updatedGdp?.previous).toBe("0.0%"); // preserved!
  });

  it("handles partial invalid records with completed_with_warnings, in-file duplicates, worker queue recovery, and user isolation", async () => {
    const mixedPayload = [
      {
        title: "Duplicate Valid Event",
        country: "USD",
        date: "2026-12-01T10:00:00-05:00",
        impact: "High",
        forecast: "1.0%",
        previous: "0.9%",
      },
      {
        title: "Duplicate  Valid   Event", // in-file duplicate
        country: "USD",
        date: "2026-12-01T15:00:00Z", // same instant!
        impact: "High",
        forecast: "",
        previous: "",
      },
      {
        title: "Missing Offset Event",
        country: "EUR",
        date: "2026-12-01T10:00:00", // missing explicit offset -> invalid!
        impact: "Medium",
      },
    ];

    const jobB = await enqueueEconomicCalendarJsonImport({
      userId: userB,
      filename: "mixed_with_warnings.json",
      rawJsonText: JSON.stringify(mixedPayload),
    });

    const workerRes = await processDueEconomicCalendarImportJobs(5, userB);
    expect(workerRes.processed).toBe(1);

    const doneB = await db.economicCalendarImportBatch.findUnique({ where: { id: jobB.id } });
    expect(doneB?.status).toBe("completed_with_warnings");
    expect(doneB?.importedCount).toBe(1);
    expect(doneB?.duplicateCount).toBe(1);
    expect(doneB?.invalidCount).toBe(1);

    // Tenant isolation check: userA cannot query userB's job
    const crossRead = await db.economicCalendarImportBatch.findFirst({
      where: { id: jobB.id, userId: userA },
    });
    expect(crossRead).toBeNull();
  });
});
