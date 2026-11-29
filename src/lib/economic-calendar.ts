/**
 * AlphaPips — Economic Calendar Domain Engine
 * Verified imported & manually curated macroeconomic events, timezone/DST conversion,
 * filtering, and formatting utilities. Never injects static/fake placeholder events.
 */

export type EconomicImpact = "high" | "medium" | "low" | "holiday" | "unknown";
export type EconomicTimezone =
  | "Local"
  | "UTC"
  | "America/New_York"
  | "Europe/London"
  | "Asia/Tokyo";

export interface VerifiedEconomicEvent {
  id: string;
  batchId?: string | null;
  screenshotId?: string | null;
  eventDate: string; // YYYY-MM-DD in sourceTimezone
  eventTime: string; // HH:mm (24h) | "All Day" | "Tentative"
  sourceTimezone: string;
  scheduledAtUtc: string | null;
  isAllDay: boolean;
  isTentative: boolean;
  currency: string;
  impact: EconomicImpact;
  title: string;
  normalizedTitle?: string;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  revisedPrevious?: string | null;
  sourceTimestamp?: string | null;
  sourceOffset?: string | null;
  source: string;
  confidence?: number | null;
  warningsJson?: string;
  isConfirmed: boolean;
  isManuallyEdited: boolean;
  dedupKey?: string;
}

export const SUPPORTED_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "CAD",
  "AUD",
  "CHF",
  "NZD",
  "CNY",
  "ALL",
] as const;

export const ECONOMIC_TIMEZONES: Array<{ value: string; label: string }> = [
  { value: "UTC", label: "UTC (Universal)" },
  { value: "America/New_York", label: "New York (EST/EDT)" },
  { value: "Europe/London", label: "London (GMT/BST)" },
  { value: "Europe/Berlin", label: "Frankfurt / Berlin (CET/CEST)" },
  { value: "Africa/Addis_Ababa", label: "Addis Ababa (EAT)" },
  { value: "Africa/Johannesburg", label: "Johannesburg (SAST)" },
  { value: "Asia/Dubai", label: "Dubai (GST)" },
  { value: "Asia/Tokyo", label: "Tokyo (JST)" },
  { value: "Asia/Singapore", label: "Singapore (SGT)" },
  { value: "Australia/Sydney", label: "Sydney (AEST/AEDT)" },
];

export function resolveIanaTimezone(tz: string | null | undefined): string {
  if (!tz || tz === "Local") {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }
  if (tz === "New York") return "America/New_York";
  if (tz === "London") return "Europe/London";
  return tz;
}

/**
 * Computes timezone offset in minutes relative to UTC at a given UTC Date,
 * honoring DST rules for the IANA timezone.
 */
function getTimezoneOffsetMinutes(utcDate: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(utcDate);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(hour),
    Number(map.minute),
    Number(map.second),
  );
  return Math.round((asUtc - utcDate.getTime()) / 60000);
}

/**
 * Converts a calendar date (`YYYY-MM-DD`) and 24-hour time (`HH:mm`) in `sourceTimezone`
 * to a canonical UTC Date, correctly accounting for Daylight Saving Time (EDT/EST, BST/GMT, etc.).
 */
export function localDateTimeToUtc(
  eventDate: string,
  eventTime: string,
  sourceTimezone: string,
): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return null;
  if (!/^\d{2}:\d{2}$/.test(eventTime)) return null;

  const [y, m, d] = eventDate.split("-").map(Number);
  const [hh, mm] = eventTime.split(":").map(Number);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;

  const tz = resolveIanaTimezone(sourceTimezone);
  const approxUtc = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));
  if (Number.isNaN(approxUtc.getTime())) return null;

  try {
    // Two-pass iterative offset adjustment guarantees accuracy across DST transition boundaries
    const offset1 = getTimezoneOffsetMinutes(approxUtc, tz);
    const pass1 = new Date(approxUtc.getTime() - offset1 * 60000);
    const offset2 = getTimezoneOffsetMinutes(pass1, tz);
    return new Date(approxUtc.getTime() - offset2 * 60000);
  } catch {
    return approxUtc;
  }
}

/**
 * Formats a canonical UTC timestamp or date/time for display in a chosen IANA timezone (with DST).
 */
export function formatEventTimeForTimezone(
  utcIsoOrEvent: string | Pick<VerifiedEconomicEvent, "scheduledAtUtc" | "eventDate" | "eventTime" | "isAllDay" | "isTentative">,
  displayTimezone = "Local",
): { dateStr: string; timeStr: string } {
  const tz = resolveIanaTimezone(displayTimezone);

  if (typeof utcIsoOrEvent !== "string") {
    if (utcIsoOrEvent.isAllDay || utcIsoOrEvent.eventTime === "All Day") {
      return { dateStr: utcIsoOrEvent.eventDate, timeStr: "All Day" };
    }
    if (utcIsoOrEvent.isTentative || utcIsoOrEvent.eventTime === "Tentative") {
      return { dateStr: utcIsoOrEvent.eventDate, timeStr: "Tentative" };
    }
    if (!utcIsoOrEvent.scheduledAtUtc) {
      return { dateStr: utcIsoOrEvent.eventDate, timeStr: utcIsoOrEvent.eventTime };
    }
    return formatEventTimeForTimezone(utcIsoOrEvent.scheduledAtUtc, tz);
  }

  try {
    const d = new Date(utcIsoOrEvent);
    if (Number.isNaN(d.getTime())) return { dateStr: utcIsoOrEvent, timeStr: "" };

    const dateStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);

    const timeStr = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);

    return { dateStr, timeStr: timeStr === "24:00" ? "00:00" : timeStr };
  } catch {
    return {
      dateStr: utcIsoOrEvent.split("T")[0] || "",
      timeStr: (utcIsoOrEvent.split("T")[1] || "").slice(0, 5),
    };
  }
}

/**
 * Formats YYYY-MM-DD into the current local date string in an IANA timezone.
 */
export function getLocalDateString(date: Date, timeZone: string): string {
  const tz = resolveIanaTimezone(timeZone);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Formats HH:mm (24h) into the current local time string in an IANA timezone.
 */
export function getLocalTimeString(date: Date, timeZone: string): string {
  const tz = resolveIanaTimezone(timeZone);
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  return formatted === "24:00" ? "00:00" : formatted;
}

export function normalizeEventTitle(title: string): string {
  return String(title || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\w\s/%.-]/g, "");
}

export function buildEconomicEventDedupKey(
  userId: string,
  eventDate: string,
  eventTime: string,
  currency: string,
  title: string,
): string {
  return `${userId}:${eventDate}:${eventTime}:${currency.toUpperCase()}:${normalizeEventTitle(title)}`;
}

export interface EconomicCalendarFilters {
  currency?: string;
  impact?: string;
  search?: string;
  fromDate?: string;
  toDate?: string;
}

export function filterEconomicEvents(
  events: VerifiedEconomicEvent[],
  filters: EconomicCalendarFilters,
  displayTimezone?: string,
): VerifiedEconomicEvent[] {
  const q = filters.search?.trim().toLowerCase() || "";
  return events.filter((ev) => {
    if (filters.currency && filters.currency !== "all") {
      if (ev.currency.toUpperCase() !== filters.currency.toUpperCase()) {
        return false;
      }
    }
    if (filters.impact && filters.impact !== "all" && ev.impact !== filters.impact) {
      return false;
    }
    if (filters.fromDate || filters.toDate) {
      const effectiveDate =
        displayTimezone && ev.scheduledAtUtc
          ? formatEventTimeForTimezone(ev, displayTimezone).dateStr
          : ev.eventDate;
      if (filters.fromDate && effectiveDate < filters.fromDate) {
        return false;
      }
      if (filters.toDate && effectiveDate > filters.toDate) {
        return false;
      }
    }
    if (q) {
      const hay = `${ev.currency} ${ev.title} ${ev.impact}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function getAffectedInstrumentsForCurrency(currency: string): string[] {
  switch (currency.toUpperCase()) {
    case "USD":
      return ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD", "NAS100", "SPX500"];
    case "EUR":
      return ["EURUSD", "EURGBP", "EURJPY", "GER40"];
    case "GBP":
      return ["GBPUSD", "EURGBP", "GBPJPY", "UK100"];
    case "JPY":
      return ["USDJPY", "EURJPY", "GBPJPY"];
    case "CAD":
      return ["USDCAD", "CADJPY"];
    case "AUD":
      return ["AUDUSD", "AUDJPY", "EURAUD"];
    case "CHF":
      return ["USDCHF", "EURCHF"];
    case "NZD":
      return ["NZDUSD", "NZDJPY"];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// Weekly Calendar Grouping & Timezone-Aware Date Arithmetic
// ---------------------------------------------------------------------------

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

const FULL_WEEKDAYS = [
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
] as const;

/**
 * Adds or subtracts calendar days from a `YYYY-MM-DD` string purely via UTC date math
 * so Daylight Saving Time transitions never skip or duplicate a calendar day.
 */
export function addCalendarDays(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns 0 for Monday .. 6 for Sunday for any `YYYY-MM-DD` string.
 */
export function getWeekdayIndexMondayStart(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay(); // 0=Sun..6=Sat
  return (utcDay + 6) % 7;
}

/**
 * Computes Monday (`YYYY-MM-DD`) of the ISO/trading week containing `dateStr`.
 */
export function getWeekStartMonday(dateStr: string): string {
  const offset = getWeekdayIndexMondayStart(dateStr);
  return addCalendarDays(dateStr, -offset);
}

/**
 * Computes Sunday (`YYYY-MM-DD`) of the week starting on `weekStartMonday`.
 */
export function getWeekEndSunday(weekStartMonday: string): string {
  return addCalendarDays(weekStartMonday, 6);
}

/**
 * Returns all 7 `YYYY-MM-DD` strings (Monday through Sunday) for a week starting on `weekStartMonday`.
 */
export function getWeekRangeDates(weekStartMonday: string): string[] {
  return Array.from({ length: 7 }, (_, idx) => addCalendarDays(weekStartMonday, idx));
}

/**
 * Returns today's `YYYY-MM-DD` and current Monday week start in the configured calendar timezone.
 */
export function getCurrentWeekContext(
  timezone: string,
  now: Date = new Date(),
): { todayLocal: string; weekStart: string; weekEnd: string } {
  const todayLocal = getLocalDateString(now, resolveIanaTimezone(timezone));
  const weekStart = getWeekStartMonday(todayLocal);
  const weekEnd = getWeekEndSunday(weekStart);
  return { todayLocal, weekStart, weekEnd };
}

export function formatWeekRangeLabel(weekStartMonday: string): string {
  const end = getWeekEndSunday(weekStartMonday);
  const [sy, sm, sd] = weekStartMonday.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  if (sy === ey && sm === em) {
    return `${FULL_MONTHS[sm - 1]} ${sd} – ${ed}, ${sy}`;
  }
  if (sy === ey) {
    return `${SHORT_MONTHS[sm - 1]} ${sd} – ${SHORT_MONTHS[em - 1]} ${ed}, ${sy}`;
  }
  return `${SHORT_MONTHS[sm - 1]} ${sd}, ${sy} – ${SHORT_MONTHS[em - 1]} ${ed}, ${ey}`;
}

export function formatDayHeadingParts(dateStr: string): { weekday: string; fullDate: string } {
  const [y, m, d] = dateStr.split("-").map(Number);
  const weekdayIdx = getWeekdayIndexMondayStart(dateStr);
  return {
    weekday: FULL_WEEKDAYS[weekdayIdx],
    fullDate: `${FULL_MONTHS[m - 1]} ${d}, ${y}`,
  };
}

export interface WeeklyEventLike {
  id: string;
  eventDate: string;
  eventTime: string;
  scheduledAtUtc?: string | Date | null;
  isAllDay: boolean;
  isTentative: boolean;
  currency: string;
  impact: string;
  title: string;
  actual?: string | null;
  forecast?: string | null;
  previous?: string | null;
  displayDate?: string;
  displayTime?: string;
}

export interface WeekDayGroup<T extends WeeklyEventLike = WeeklyEventLike> {
  date: string; // YYYY-MM-DD
  weekday: string;
  fullDate: string;
  isToday: boolean;
  events: Array<T & { localDate: string; localTime: string }>;
  totalCount: number;
  highImpactCount: number;
}

/**
 * Groups events into Monday–Sunday day buckets for the selected week using the target timezone.
 * Events are sorted strictly chronologically within each day.
 */
export function groupEventsIntoWeekAgenda<T extends WeeklyEventLike>(
  events: T[],
  weekStartMonday: string,
  timezone: string,
  todayLocal: string,
): WeekDayGroup<T>[] {
  const tz = resolveIanaTimezone(timezone);
  const weekDates = getWeekRangeDates(weekStartMonday);
  const byDate = new Map<string, Array<T & { localDate: string; localTime: string; sortMs: number }>>();
  for (const d of weekDates) {
    byDate.set(d, []);
  }

  for (const ev of events) {
    const utcIso =
      ev.scheduledAtUtc instanceof Date
        ? ev.scheduledAtUtc.toISOString()
        : ev.scheduledAtUtc || null;

    const converted = utcIso
      ? formatEventTimeForTimezone(utcIso, tz)
      : { dateStr: ev.eventDate, timeStr: ev.eventTime };

    const localDate = ev.displayDate || converted.dateStr;
    if (!byDate.has(localDate)) continue;

    const localTime = ev.isAllDay
      ? "All Day"
      : ev.isTentative
        ? "Tentative"
        : ev.displayTime || converted.timeStr;

    const sortMs = utcIso
      ? new Date(utcIso).getTime()
      : /^\d{2}:\d{2}$/.test(localTime)
        ? Number(localTime.replace(":", ""))
        : Number.MAX_SAFE_INTEGER;

    byDate.get(localDate)!.push({
      ...ev,
      localDate,
      localTime,
      sortMs,
    });
  }

  return weekDates.map((date) => {
    const dayEvents = byDate.get(date)!;
    dayEvents.sort((a, b) => {
      if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
      return a.currency.localeCompare(b.currency);
    });
    const parts = formatDayHeadingParts(date);
    return {
      date,
      weekday: parts.weekday,
      fullDate: parts.fullDate,
      isToday: date === todayLocal,
      events: dayEvents.map(({ sortMs: _omit, ...rest }) => rest as T & { localDate: string; localTime: string }),
      totalCount: dayEvents.length,
      highImpactCount: dayEvents.filter((e) => e.impact === "high").length,
    };
  });
}

/**
 * Default expansion rule:
 * 1. If today is in the displayed week and has events, expand today.
 * 2. Otherwise expand the first day in the week that has scheduled events.
 * 3. If the entire week has 0 events, expand today (if in week) or Monday.
 */
export function computeDefaultExpandedDays<T extends WeeklyEventLike>(
  groups: WeekDayGroup<T>[],
): Record<string, boolean> {
  const expanded: Record<string, boolean> = {};
  const todayWithEvents = groups.find((g) => g.isToday && g.totalCount > 0);
  if (todayWithEvents) {
    expanded[todayWithEvents.date] = true;
    return expanded;
  }
  const firstWithEvents = groups.find((g) => g.totalCount > 0);
  if (firstWithEvents) {
    expanded[firstWithEvents.date] = true;
    return expanded;
  }
  const todayGroup = groups.find((g) => g.isToday);
  if (todayGroup) {
    expanded[todayGroup.date] = true;
  } else if (groups[0]) {
    expanded[groups[0].date] = true;
  }
  return expanded;
}
