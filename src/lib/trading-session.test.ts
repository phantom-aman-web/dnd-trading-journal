import { describe, expect, it } from "bun:test";
import {
  classifyTradingSession,
  formatInstantInTimezone,
  formatTimezoneDisplayLabel,
  getSessionLabel,
  getZonedDateTimeParts,
  resolveAppTimezone,
  zonedDateTimeToUtc,
} from "./trading-session";

describe("Trade Timezone Single Source of Truth & Canonical Session Detection", () => {
  it("resolves app timezone from user settings in strict priority without browser/hardcoded overrides", () => {
    expect(resolveAppTimezone({ timezone: "Africa/Addis_Ababa", displayTimezone: "UTC" })).toBe(
      "Africa/Addis_Ababa",
    );
    expect(resolveAppTimezone({ timezone: "", tradingTimezone: "America/New_York" })).toBe(
      "America/New_York",
    );
    expect(resolveAppTimezone({ timezone: "Invalid/Zone" })).toBe("UTC");
    expect(resolveAppTimezone(null)).toBe("UTC");
  });

  it("formats explicit timezone display label with dynamic offset & abbreviation", () => {
    const addis = formatTimezoneDisplayLabel("Africa/Addis_Ababa", new Date("2026-06-15T12:00:00.000Z"));
    expect(addis).toContain("Africa/Addis_Ababa");
    expect(addis).toContain("UTC+03:00");

    const nyWinter = formatTimezoneDisplayLabel("America/New_York", new Date("2026-01-15T15:00:00.000Z"));
    expect(nyWinter).toContain("America/New_York");
    expect(nyWinter).toContain("UTC-05:00");

    const nySummer = formatTimezoneDisplayLabel("America/New_York", new Date("2026-07-15T15:00:00.000Z"));
    expect(nySummer).toContain("America/New_York");
    expect(nySummer).toContain("UTC-04:00");
  });

  it("converts user-entered local date+time to canonical UTC and handles midnight/date rollover cleanly", () => {
    // 2026-05-10 01:30 in Africa/Addis_Ababa (UTC+03:00) == 2026-05-09 22:30:00.000Z
    const conv = zonedDateTimeToUtc("2026-05-10", "01:30", "Africa/Addis_Ababa");
    expect(conv.ok).toBe(true);
    expect(conv.status).toBe("valid");
    expect(conv.iso).toBe("2026-05-09T22:30:00.000Z");

    // Converting same UTC instant back into Africa/Addis_Ababa yields May 10 01:30; into America/New_York yields May 9 18:30
    const backAddis = getZonedDateTimeParts(conv.instant!, "Africa/Addis_Ababa");
    expect(backAddis?.dateStr).toBe("2026-05-10");
    expect(backAddis?.timeStr).toBe("01:30");

    const inNy = getZonedDateTimeParts(conv.instant!, "America/New_York");
    expect(inNy?.dateStr).toBe("2026-05-09");
    expect(inNy?.timeStr).toBe("18:30");

    const formatted = formatInstantInTimezone(conv.instant!, "Africa/Addis_Ababa");
    expect(formatted).toContain("01:30");
  });

  it("detects DST spring-forward nonexistent local wall-clock times without silent adjustment", () => {
    // America/New_York clocks jump from 01:59 EST -> 03:00 EDT on 2026-03-08
    const springForward = zonedDateTimeToUtc("2026-03-08", "02:30", "America/New_York");
    expect(springForward.ok).toBe(false);
    expect(springForward.status).toBe("nonexistent");
    expect(springForward.instant).toBeNull();
    expect(springForward.message).toContain("does not exist");
  });

  it("detects DST fall-back ambiguous local wall-clock times and exposes both candidate instants", () => {
    // America/New_York repeats 01:00..01:59 on 2026-11-01 (EDT -04:00 then EST -05:00)
    const earlier = zonedDateTimeToUtc("2026-11-01", "01:30", "America/New_York", "earlier");
    expect(earlier.ok).toBe(true);
    expect(earlier.status).toBe("ambiguous");
    expect(earlier.candidates.length).toBe(2);
    expect(earlier.candidates[0].offsetString).toBe("UTC-04:00");
    expect(earlier.candidates[1].offsetString).toBe("UTC-05:00");
    expect(earlier.iso).toBe("2026-11-01T05:30:00.000Z");

    const later = zonedDateTimeToUtc("2026-11-01", "01:30", "America/New_York", "later");
    expect(later.status).toBe("ambiguous");
    expect(later.iso).toBe("2026-11-01T06:30:00.000Z");
  });

  it("handles historical offsets across winter GMT vs summer BST cleanly", () => {
    const winterLondon = zonedDateTimeToUtc("2026-01-15", "09:00", "Europe/London");
    expect(winterLondon.iso).toBe("2026-01-15T09:00:00.000Z");
    expect(winterLondon.offsetString).toBe("UTC+00:00");

    const summerLondon = zonedDateTimeToUtc("2026-07-15", "09:00", "Europe/London");
    expect(summerLondon.iso).toBe("2026-07-15T08:00:00.000Z");
    expect(summerLondon.offsetString).toBe("UTC+01:00");
  });

  it("classifies forex/indices sessions against America/New_York MarketClock including DST & overlaps", () => {
    // Summer EDT (UTC-4): 15:00 UTC == 11:00 EDT -> NY AM (London/NY overlap < 11:30)
    const nyAmRes = classifyTradingSession(new Date("2026-07-15T15:00:00.000Z"), { market: "forex" });
    expect(nyAmRes.applicable).toBe(true);
    expect(nyAmRes.session).toBe("ny_am");
    expect(nyAmRes.overlapNote).toContain("London / NY Overlap");
    expect(getSessionLabel(nyAmRes.session)).toBe("New York AM");

    // 10:00 UTC == 06:00 EDT -> London Open
    const londonRes = classifyTradingSession(new Date("2026-07-15T10:00:00.000Z"), { market: "forex" });
    expect(londonRes.session).toBe("london_open");

    // 03:00 UTC == 23:00 EDT (prior day) -> Asian Range (Sydney/Tokyo Open)
    const asiaRes = classifyTradingSession(new Date("2026-07-15T03:00:00.000Z"), { market: "forex" });
    expect(asiaRes.session).toBe("asian_range");
    expect(asiaRes.overlapNote).toContain("Sydney / Tokyo");

    // 16:30 UTC == 12:30 EDT -> NY Lunch
    const lunchRes = classifyTradingSession(new Date("2026-07-15T16:30:00.000Z"), { market: "indices" });
    expect(lunchRes.session).toBe("ny_lunch");

    // 19:00 UTC == 15:00 EDT -> NY PM
    const pmRes = classifyTradingSession(new Date("2026-07-15T19:00:00.000Z"), { market: "gold" });
    expect(pmRes.session).toBe("ny_pm");

    // 22:00 UTC == 18:00 EDT -> Off Hours
    const offRes = classifyTradingSession(new Date("2026-07-15T22:00:00.000Z"), { market: "forex" });
    expect(offRes.session).toBe("off_hours");
  });

  it("respects market coverage rules (does not force forex sessions onto crypto; classifies stocks RTH vs extended)", () => {
    const cryptoRes = classifyTradingSession(new Date("2026-07-15T15:00:00.000Z"), { market: "crypto" });
    expect(cryptoRes.applicable).toBe(false);
    expect(cryptoRes.session).toBeNull();
    expect(cryptoRes.label).toContain("24/7");

    // US stocks pre-market 08:30 EDT (12:30 UTC in summer) -> off_hours (Extended)
    const stockPremarket = classifyTradingSession(new Date("2026-07-15T12:30:00.000Z"), { market: "stocks" });
    expect(stockPremarket.applicable).toBe(true);
    expect(stockPremarket.session).toBe("off_hours");
    expect(stockPremarket.overlapNote).toContain("Extended");

    // US stocks RTH 10:00 EDT (14:00 UTC in summer) -> ny_am
    const stockOpen = classifyTradingSession(new Date("2026-07-15T14:00:00.000Z"), { market: "stocks" });
    expect(stockOpen.session).toBe("ny_am");
    expect(stockOpen.overlapNote).toContain("RTH");
  });
});
