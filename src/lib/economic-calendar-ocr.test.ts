import { describe, it, expect } from "bun:test";
import sharp from "sharp";
import {
  classifyRgbImpactColor,
  detectTimezoneFromOcrText,
  extractCalendarFromScreenshotBuffer,
  normalizeEventTimeToken,
  parseForexFactoryDateHeader,
  parseForexFactoryOcrLines,
  validateScreenshotMagicBytes,
} from "./economic-calendar-ocr";
import {
  buildEconomicEventDedupKey,
  formatEventTimeForTimezone,
  localDateTimeToUtc,
} from "./economic-calendar";

/**
 * Generates a real PNG screenshot fixture resembling Forex Factory rows
 * using SVG -> Sharp rasterization (including crisp text & colored impact badges).
 */
async function buildForexFactoryPngFixture(rows: Array<{
  dateHeader?: string;
  time: string;
  currency: string;
  impactColor: "#dc2626" | "#ea580c" | "#eab308" | "#9ca3af";
  title: string;
  actual?: string;
  forecast?: string;
  previous?: string;
}>): Promise<Buffer> {
  const rowHeight = 46;
  const paddingTop = 28;
  const width = 1100;
  const height = paddingTop + rows.length * rowHeight + 30;

  let y = paddingTop;
  const rowSvg: string[] = [];

  for (const r of rows) {
    if (r.dateHeader) {
      rowSvg.push(
        `<text x="24" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="22" font-weight="bold" fill="#111827">${r.dateHeader}</text>`,
      );
      y += 32;
    }
    rowSvg.push(
      `<text x="30" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="21" fill="#111827">${r.time}</text>`,
      `<text x="160" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="21" font-weight="bold" fill="#111827">${r.currency}</text>`,
      // Colored impact square badge between currency and title
      `<rect x="240" y="${y - 18}" width="22" height="22" rx="3" fill="${r.impactColor}" />`,
      `<text x="290" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="21" fill="#111827">${r.title}</text>`,
      r.actual ? `<text x="770" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="21" fill="#111827">${r.actual}</text>` : "",
      r.forecast ? `<text x="890" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="21" fill="#111827">${r.forecast}</text>` : "",
      r.previous ? `<text x="1000" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="21" fill="#111827">${r.previous}</text>` : "",
    );
    y += rowHeight;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.max(height, y + 20)}">
    <rect width="100%" height="100%" fill="#ffffff" />
    ${rowSvg.join("\n")}
  </svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe("Economic Calendar OCR & Forex Factory Parser", () => {
  it("validates image magic bytes and rejects fake or corrupt payloads", async () => {
    const validPng = await sharp({
      create: { width: 10, height: 10, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();

    expect(validateScreenshotMagicBytes(validPng)).toEqual({
      valid: true,
      mimeType: "image/png",
    });

    const fakePng = Buffer.from("NOT_A_REAL_PNG_FILE_CONTENT");
    const badRes = validateScreenshotMagicBytes(fakePng);
    expect(badRes.valid).toBe(false);
  });

  it("classifies Forex Factory impact RGB colors accurately and never guesses on neutral/black", () => {
    expect(classifyRgbImpactColor(220, 38, 38)).toBe("high"); // red
    expect(classifyRgbImpactColor(234, 88, 12)).toBe("medium"); // orange
    expect(classifyRgbImpactColor(234, 179, 8)).toBe("low"); // yellow
    expect(classifyRgbImpactColor(156, 163, 175)).toBe("holiday"); // grey
    expect(classifyRgbImpactColor(255, 255, 255)).toBeNull();
    expect(classifyRgbImpactColor(17, 24, 39)).toBeNull();
  });

  it("parses Forex Factory dates, 12h/24h times, All Day, Tentative, and DST-aware UTC timestamps", () => {
    expect(parseForexFactoryDateHeader("Mon Nov 30", 2026)).toBe("2026-11-30");
    expect(parseForexFactoryDateHeader("Thu, Jul 2", 2026)).toBe("2026-07-02");
    expect(parseForexFactoryDateHeader("2026-12-04")).toBe("2026-12-04");

    expect(normalizeEventTimeToken("8:30am")).toEqual({
      time: "08:30",
      isAllDay: false,
      isTentative: false,
    });
    expect(normalizeEventTimeToken("2:00pm")).toEqual({
      time: "14:00",
      isAllDay: false,
      isTentative: false,
    });
    expect(normalizeEventTimeToken("All Day")).toEqual({
      time: "All Day",
      isAllDay: true,
      isTentative: false,
    });
    expect(normalizeEventTimeToken("Tentative")).toEqual({
      time: "Tentative",
      isAllDay: false,
      isTentative: true,
    });

    // EDT (UTC-4) in July vs EST (UTC-5) in November
    const summerUtc = localDateTimeToUtc("2026-07-15", "08:30", "America/New_York");
    expect(summerUtc?.toISOString()).toBe("2026-07-15T12:30:00.000Z");

    const winterUtc = localDateTimeToUtc("2026-11-30", "08:30", "America/New_York");
    expect(winterUtc?.toISOString()).toBe("2026-11-30T13:30:00.000Z");

    const londonDisplay = formatEventTimeForTimezone("2026-11-30T13:30:00.000Z", "Europe/London");
    expect(londonDisplay).toEqual({ dateStr: "2026-11-30", timeStr: "13:30" });
  });

  it("parses rows with missing Actual/Forecast cleanly without fabricating zeros", () => {
    const parsed = parseForexFactoryOcrLines(
      [
        { text: "Mon Nov 30 EDT" },
        { text: "8:30am USD Core CPI m/m 0.3% 0.2%", impactFromColor: "high", confidence: 92 },
        { text: "USD FOMC Member Waller Speaks", impactFromColor: "medium", confidence: 88 },
        { text: "All Day JPY Bank Holiday", impactFromColor: "holiday", confidence: 90 },
      ],
      { referenceYear: 2026 },
    );

    expect(parsed.detectedTimezone).toBe("America/New_York");
    expect(parsed.events.length).toBe(3);

    // Row 1: 2 numeric tokens -> forecast & previous, actual = null (NOT "0")
    expect(parsed.events[0].eventDate).toBe("2026-11-30");
    expect(parsed.events[0].eventTime).toBe("08:30");
    expect(parsed.events[0].currency).toBe("USD");
    expect(parsed.events[0].impact).toBe("high");
    expect(parsed.events[0].title).toBe("Core CPI m/m");
    expect(parsed.events[0].actual).toBeNull();
    expect(parsed.events[0].forecast).toBe("0.3%");
    expect(parsed.events[0].previous).toBe("0.2%");

    // Row 2 inherits 08:30 time and keeps actual/forecast/previous null
    expect(parsed.events[1].eventTime).toBe("08:30");
    expect(parsed.events[1].impact).toBe("medium");
    expect(parsed.events[1].actual).toBeNull();
    expect(parsed.events[1].forecast).toBeNull();
    expect(parsed.events[1].previous).toBeNull();

    // Row 3 All Day holiday
    expect(parsed.events[2].isAllDay).toBe(true);
    expect(parsed.events[2].impact).toBe("holiday");
  });

  it("generates stable duplicate keys across identical events", () => {
    const k1 = buildEconomicEventDedupKey("u1", "2026-11-30", "08:30", "usd", "Core CPI m/m");
    const k2 = buildEconomicEventDedupKey("u1", "2026-11-30", "08:30", "USD", "  Core   CPI m/m ");
    expect(k1).toBe(k2);
  });

  it("runs real Tesseract.js OCR + Sharp color impact detection end-to-end on a Forex Factory PNG screenshot", async () => {
    const pngBuf = await buildForexFactoryPngFixture([
      {
        dateHeader: "Mon Nov 30",
        time: "8:30am",
        currency: "USD",
        impactColor: "#dc2626", // Red -> high
        title: "Non-Farm Employment Change",
        forecast: "180K",
        previous: "175K",
      },
      {
        time: "10:00am",
        currency: "EUR",
        impactColor: "#ea580c", // Orange -> medium
        title: "Consumer Confidence",
        actual: "104.2",
        forecast: "103.5",
        previous: "102.0",
      },
    ]);

    const res = await extractCalendarFromScreenshotBuffer(pngBuf, {
      sourceTimezone: "America/New_York",
      referenceYear: 2026,
    });

    expect(res.ocrStatus).toBe("completed");
    expect(res.detectedDate).toBe("2026-11-30");
    expect(res.events.length).toBeGreaterThanOrEqual(2);

    const nfp = res.events.find((e) => e.currency === "USD");
    expect(nfp).toBeDefined();
    expect(nfp?.eventTime).toBe("08:30");
    expect(nfp?.impact).toBe("high");
    expect(nfp?.title.toLowerCase()).toContain("employment");

    const eur = res.events.find((e) => e.currency === "EUR");
    expect(eur).toBeDefined();
    expect(eur?.eventTime).toBe("10:00");
    expect(eur?.impact).toBe("medium");
  }, 45000);
});
