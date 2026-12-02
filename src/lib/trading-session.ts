/**
 * AlphaPips — Canonical Timezone & Trading Session Engine
 *
 * Single source of truth for:
 *  1. Resolving the application's configured IANA timezone (never browser/server fallback).
 *  2. Formatting timezone labels with live DST-aware abbreviation & UTC offset.
 *  3. Converting local date + time in a configured IANA timezone to canonical UTC,
 *     explicitly detecting DST spring-forward (nonexistent) and fall-back (ambiguous) times.
 *  4. Converting canonical UTC instants back into the configured IANA timezone for display.
 *  5. Classifying trading sessions from the UTC instant in `America/New_York` market time
 *     (reusing AlphaPips' MarketClock session definitions + respecting market coverage).
 */

export type CanonicalTradingSession =
  | "asian_range"
  | "london_open"
  | "ny_am"
  | "ny_lunch"
  | "ny_pm"
  | "off_hours";

export const CANONICAL_SESSIONS: ReadonlyArray<{
  value: CanonicalTradingSession;
  label: string;
  shortLabel: string;
  nyWindow: string;
}> = [
  { value: "asian_range", label: "Asian Range", shortLabel: "Asian", nyWindow: "20:00–03:00 NY" },
  { value: "london_open", label: "London Open", shortLabel: "London", nyWindow: "03:00–08:30 NY" },
  { value: "ny_am", label: "New York AM", shortLabel: "NY AM", nyWindow: "08:30–12:00 NY" },
  { value: "ny_lunch", label: "New York Lunch", shortLabel: "NY Lunch", nyWindow: "12:00–13:00 NY" },
  { value: "ny_pm", label: "New York PM", shortLabel: "NY PM", nyWindow: "13:00–17:00 NY" },
  { value: "off_hours", label: "Off Hours", shortLabel: "Off", nyWindow: "17:00–20:00 NY" },
];

const SESSION_LABEL_MAP: Record<string, string> = {
  asian_range: "Asian Range",
  asia: "Asian Range",
  london_open: "London Open",
  london: "London Open",
  ny_am: "New York AM",
  ny_lunch: "New York Lunch",
  ny_pm: "New York PM",
  off_hours: "Off Hours",
  custom: "Custom",
};

const SESSION_SHORT_LABEL_MAP: Record<string, string> = {
  asian_range: "Asian",
  asia: "Asian",
  london_open: "London",
  london: "London",
  ny_am: "NY AM",
  ny_lunch: "NY Lunch",
  ny_pm: "NY PM",
  off_hours: "Off",
  custom: "Custom",
};

export function getSessionLabel(session: string | null | undefined, short = false): string {
  if (!session) return "—";
  const map = short ? SESSION_SHORT_LABEL_MAP : SESSION_LABEL_MAP;
  return map[session] ?? session.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Validates whether a string is a recognized IANA timezone in this runtime.
 */
export function isValidIanaTimezone(tz: string | null | undefined): tz is string {
  if (!tz || typeof tz !== "string" || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the single application timezone source of truth from UserSettings.
 * Never falls back to browser or server timezone.
 */
export function resolveAppTimezone(
  settings?: {
    timezone?: string | null;
    displayTimezone?: string | null;
    tradingTimezone?: string | null;
  } | null,
): string {
  const candidates = [
    settings?.timezone,
    settings?.displayTimezone,
    settings?.tradingTimezone,
  ];
  for (const c of candidates) {
    if (isValidIanaTimezone(c)) return c.trim();
  }
  return "UTC";
}

export interface TimezoneOffsetDetails {
  timeZone: string;
  offsetMinutes: number;
  offsetString: string; // e.g. "UTC+03:00", "UTC-04:00", "UTC+00:00"
  shortOffset: string; // e.g. "UTC+3", "UTC-4"
  abbreviation: string; // e.g. "EAT", "EDT", "EST", "BST", "UTC"
}

function formatOffsetMinutes(offsetMinutes: number): { full: string; short: string } {
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const full = `UTC${sign}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const short = m === 0 ? `UTC${sign}${h}` : full;
  return { full, short };
}

function getZonedRawParts(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  const minute = Number(map.minute);
  const second = Number(map.second);
  return { year, month, day, hour, minute, second };
}

export function getTimezoneOffsetDetails(
  instant: Date = new Date(),
  timeZone = "UTC",
): TimezoneOffsetDetails {
  const tz = isValidIanaTimezone(timeZone) ? timeZone : "UTC";
  const validDate = Number.isNaN(instant.getTime()) ? new Date() : instant;
  const p = getZonedRawParts(validDate, tz);
  const zonedAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Compare at whole-second granularity to avoid sub-second ms jitter
  const utcWholeSecMs = Math.floor(validDate.getTime() / 1000) * 1000;
  const offsetMinutes = Math.round((zonedAsUtcMs - utcWholeSecMs) / 60000);
  const { full, short } = formatOffsetMinutes(offsetMinutes);

  let abbreviation = "";
  try {
    const abbrParts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "short",
    }).formatToParts(validDate);
    abbreviation = abbrParts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    abbreviation = "";
  }

  // Some runtimes emit "GMT+3" as the short name when there's no dedicated abbr (e.g., Asia/Dubai or Africa/Addis_Ababa in certain ICU builds)
  if (!abbreviation) {
    abbreviation = tz === "UTC" ? "UTC" : short;
  } else if (abbreviation.startsWith("GMT") && abbreviation.length > 3 && tz !== "Europe/London") {
    abbreviation = abbreviation.replace(/^GMT/, "UTC");
  }

  return {
    timeZone: tz,
    offsetMinutes,
    offsetString: full,
    shortOffset: short,
    abbreviation,
  };
}

/**
 * Formats an explicit timezone label for UI display next to time fields.
 * Example: "Africa/Addis_Ababa (EAT, UTC+03:00)" or "America/New_York (EDT, UTC-04:00)"
 */
export function formatTimezoneDisplayLabel(
  timeZone: string,
  referenceDate: Date = new Date(),
): string {
  const details = getTimezoneOffsetDetails(referenceDate, timeZone);
  if (details.timeZone === "UTC") {
    return `UTC (${details.offsetString})`;
  }
  const abbrUpper = details.abbreviation.toUpperCase();
  if (abbrUpper.startsWith("UTC") || abbrUpper.startsWith("GMT")) {
    return `${details.timeZone} (${details.offsetString})`;
  }
  return `${details.timeZone} (${details.abbreviation}, ${details.offsetString})`;
}

export interface ZonedDateTimeParts {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:mm
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * Extracts calendar date (YYYY-MM-DD) and wall-clock time (HH:mm) of an instant
 * in the given IANA timezone. Never mixes UTC date with browser local time.
 */
export function getZonedDateTimeParts(
  instant: Date | string | number,
  timeZone = "UTC",
): ZonedDateTimeParts | null {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(d.getTime())) return null;
  const tz = isValidIanaTimezone(timeZone) ? timeZone : "UTC";
  const p = getZonedRawParts(d, tz);
  const dateStr = `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  const timeStr = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  return { dateStr, timeStr, ...p };
}

/**
 * Formats an instant for display strictly in the configured IANA timezone.
 */
export function formatInstantInTimezone(
  instant: Date | string | null | undefined,
  timeZone = "UTC",
  opts: { includeDate?: boolean; includeTime?: boolean; includeTz?: boolean; hour12?: boolean } = {},
): string {
  if (!instant) return "—";
  const d = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(d.getTime())) return "—";
  const tz = isValidIanaTimezone(timeZone) ? timeZone : "UTC";
  const { includeDate = true, includeTime = true, includeTz = true, hour12 = false } = opts;

  const formatOpts: Intl.DateTimeFormatOptions = {
    timeZone: tz,
    ...(includeDate ? { year: "numeric", month: "short", day: "numeric" } : {}),
    ...(includeTime ? { hour: "2-digit", minute: "2-digit", hour12 } : {}),
  };

  let base = new Intl.DateTimeFormat("en-US", formatOpts).format(d);
  if (!hour12 && includeTime) {
    // Some locales emit "24:xx" for midnight; normalize to "00:xx"
    base = base.replace(/\b24:(\d{2})/, "00:$1");
  }
  if (!includeTz) return base;
  const details = getTimezoneOffsetDetails(d, tz);
  return `${base} ${details.abbreviation}`;
}

export interface ZonedConversionCandidate {
  instant: Date;
  iso: string;
  offsetString: string;
  abbreviation: string;
  label: string;
}

export interface ZonedConversionResult {
  ok: boolean;
  status: "valid" | "ambiguous" | "nonexistent" | "invalid";
  instant: Date | null;
  iso: string | null;
  offsetString: string | null;
  abbreviation: string | null;
  message: string | null;
  candidates: ZonedConversionCandidate[];
}

function matchesWallClock(
  date: Date,
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): boolean {
  const p = getZonedRawParts(date, timeZone);
  return (
    p.year === year &&
    p.month === month &&
    p.day === day &&
    p.hour === hour &&
    p.minute === minute
  );
}

/**
 * Converts a local calendar date (YYYY-MM-DD) and wall-clock time (HH:mm)
 * interpreted in `timeZone` into a canonical UTC Date.
 *
 * Explicitly detects:
 *  - DST spring-forward nonexistent wall-clock times (e.g. 2026-03-08 02:30 in America/New_York)
 *  - DST fall-back ambiguous wall-clock times (e.g. 2026-11-01 01:30 in America/New_York)
 *  - Historical timezone offsets via Intl.DateTimeFormat
 */
export function zonedDateTimeToUtc(
  dateStr: string,
  timeStr: string,
  timeZone = "UTC",
  disambiguation: "earlier" | "later" = "earlier",
): ZonedConversionResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}(:\d{2})?$/.test(timeStr)) {
    return {
      ok: false,
      status: "invalid",
      instant: null,
      iso: null,
      offsetString: null,
      abbreviation: null,
      message: "Enter a valid date (YYYY-MM-DD) and time (HH:mm).",
      candidates: [],
    };
  }

  const [year, month, day] = dateStr.split("-").map(Number);
  const [hour, minute, second = 0] = timeStr.split(":").map(Number);

  // Verify calendar date doesn't roll over (e.g. Feb 30)
  const checkCal = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    checkCal.getUTCFullYear() !== year ||
    checkCal.getUTCMonth() !== month - 1 ||
    checkCal.getUTCDate() !== day ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return {
      ok: false,
      status: "invalid",
      instant: null,
      iso: null,
      offsetString: null,
      abbreviation: null,
      message: "Invalid calendar date or time.",
      candidates: [],
    };
  }

  const tz = isValidIanaTimezone(timeZone) ? timeZone : "UTC";
  const approxUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);

  // Probe offsets widely around approxUtcMs AND around rough local-to-UTC anchor
  // so DST transitions in any timezone (UTC-12 to UTC+14) are always captured.
  const probeOffsets = new Set<number>();
  const initialProbe = getTimezoneOffsetDetails(new Date(approxUtcMs), tz).offsetMinutes;
  const roughTargetMs = approxUtcMs - initialProbe * 60_000;
  for (const baseMs of [approxUtcMs, roughTargetMs]) {
    for (const deltaHours of [-14, -8, -4, -2, 0, 2, 4, 8, 14]) {
      const probeDate = new Date(baseMs + deltaHours * 3600_000);
      const details = getTimezoneOffsetDetails(probeDate, tz);
      probeOffsets.add(details.offsetMinutes);
    }
  }

  const matchingInstants: Date[] = [];
  const seenMs = new Set<number>();

  for (const offsetMin of probeOffsets) {
    const candidate = new Date(approxUtcMs - offsetMin * 60_000);
    if (
      !seenMs.has(candidate.getTime()) &&
      matchesWallClock(candidate, tz, year, month, day, hour, minute)
    ) {
      seenMs.add(candidate.getTime());
      matchingInstants.push(candidate);
    }
  }

  matchingInstants.sort((a, b) => a.getTime() - b.getTime());

  if (matchingInstants.length === 0) {
    return {
      ok: false,
      status: "nonexistent",
      instant: null,
      iso: null,
      offsetString: null,
      abbreviation: null,
      message: `${timeStr.slice(0, 5)} does not exist on ${dateStr} in ${tz} due to a Daylight Saving Time spring-forward transition. Choose a valid local time.`,
      candidates: [],
    };
  }

  const candidates: ZonedConversionCandidate[] = matchingInstants.map((inst, idx) => {
    const d = getTimezoneOffsetDetails(inst, tz);
    const occurrenceLabel =
      matchingInstants.length > 1
        ? `${idx === 0 ? "First" : "Second"} occurrence (${d.abbreviation}, ${d.offsetString})`
        : `${d.abbreviation} (${d.offsetString})`;
    return {
      instant: inst,
      iso: inst.toISOString(),
      offsetString: d.offsetString,
      abbreviation: d.abbreviation,
      label: occurrenceLabel,
    };
  });

  if (matchingInstants.length > 1) {
    const chosen = disambiguation === "later" ? candidates[candidates.length - 1] : candidates[0];
    return {
      ok: true,
      status: "ambiguous",
      instant: chosen.instant,
      iso: chosen.iso,
      offsetString: chosen.offsetString,
      abbreviation: chosen.abbreviation,
      message: `${timeStr.slice(0, 5)} on ${dateStr} occurs twice in ${tz} due to a Daylight Saving Time fall-back transition. Select which occurrence applies.`,
      candidates,
    };
  }

  const only = candidates[0];
  return {
    ok: true,
    status: "valid",
    instant: only.instant,
    iso: only.iso,
    offsetString: only.offsetString,
    abbreviation: only.abbreviation,
    message: null,
    candidates,
  };
}

export interface SessionClassificationResult {
  session: CanonicalTradingSession | null;
  applicable: boolean;
  label: string;
  shortLabel: string;
  overlapNote: string | null;
  nyTimeLabel: string;
  reason: string | null;
}

/**
 * Classifies a UTC instant into AlphaPips' canonical trading session using
 * `America/New_York` wall-clock time (automatic EST/EDT DST).
 *
 * Reuses the exact MarketClock boundaries:
 *   - Asian Range:  20:00 – 03:00 NY (covers Sydney & Tokyo / Asian)
 *   - London Open:  03:00 – 08:30 NY
 *   - NY AM:        08:30 – 12:00 NY (08:30–11:30 overlaps London session)
 *   - NY Lunch:     12:00 – 13:00 NY
 *   - NY PM:        13:00 – 17:00 NY
 *   - Off Hours:    17:00 – 20:00 NY
 *
 * Respects instrument market coverage:
 *   - `crypto`: 24/7 market; does not force forex sessions (`applicable: false`, `session: null`).
 *   - `stocks`: classifies US cash market hours (`ny_am`, `ny_lunch`, `ny_pm`) and `off_hours`
 *               for pre-market / after-hours (never labels pre-market stocks as Asian/London FX).
 */
export function classifyTradingSession(
  instantUtc: Date | string | number,
  options?: { market?: string | null },
): SessionClassificationResult {
  const date = instantUtc instanceof Date ? instantUtc : new Date(instantUtc);
  if (Number.isNaN(date.getTime())) {
    return {
      session: null,
      applicable: false,
      label: "—",
      shortLabel: "—",
      overlapNote: null,
      nyTimeLabel: "—",
      reason: "Invalid timestamp.",
    };
  }

  const nyParts = getZonedRawParts(date, "America/New_York");
  const nyDetails = getTimezoneOffsetDetails(date, "America/New_York");
  const nyTimeLabel = `${String(nyParts.hour).padStart(2, "0")}:${String(nyParts.minute).padStart(2, "0")} ${nyDetails.abbreviation}`;
  const market = (options?.market || "").trim().toLowerCase();

  if (market === "crypto") {
    return {
      session: null,
      applicable: false,
      label: "24/7 Crypto Market",
      shortLabel: "24/7",
      overlapNote: null,
      nyTimeLabel,
      reason: "Crypto trades 24/7; forex session classification is not forced automatically.",
    };
  }

  const decimalHour = nyParts.hour + nyParts.minute / 60;

  if (market === "stocks") {
    let stockSession: CanonicalTradingSession = "off_hours";
    let stockOverlap: string | null = "Extended / Outside US RTH";
    if (decimalHour >= 9.5 && decimalHour < 12) {
      stockSession = "ny_am";
      stockOverlap = "US Equity Morning (RTH)";
    } else if (decimalHour >= 12 && decimalHour < 13) {
      stockSession = "ny_lunch";
      stockOverlap = "US Equity Midday (RTH)";
    } else if (decimalHour >= 13 && decimalHour < 16) {
      stockSession = "ny_pm";
      stockOverlap = "US Equity Afternoon (RTH)";
    }
    return {
      session: stockSession,
      applicable: true,
      label: getSessionLabel(stockSession, false),
      shortLabel: getSessionLabel(stockSession, true),
      overlapNote: stockOverlap,
      nyTimeLabel,
      reason: null,
    };
  }

  let session: CanonicalTradingSession;
  let overlapNote: string | null = null;

  if (decimalHour >= 20 || decimalHour < 3) {
    session = "asian_range";
    if (decimalHour >= 19 || decimalHour < 0) {
      overlapNote = "Sydney / Tokyo Open";
    } else {
      overlapNote = "Tokyo / Asian Session";
    }
  } else if (decimalHour >= 3 && decimalHour < 8.5) {
    session = "london_open";
    overlapNote = decimalHour >= 8 ? "London / NY Pre-Overlap" : "London Session";
  } else if (decimalHour >= 8.5 && decimalHour < 12) {
    session = "ny_am";
    overlapNote = decimalHour < 11.5 ? "London / NY Overlap" : "New York Morning";
  } else if (decimalHour >= 12 && decimalHour < 13) {
    session = "ny_lunch";
    overlapNote = "NY Midday";
  } else if (decimalHour >= 13 && decimalHour < 17) {
    session = "ny_pm";
    overlapNote = "New York Afternoon";
  } else {
    session = "off_hours";
    overlapNote = "NY Close / Pre-Asia";
  }

  return {
    session,
    applicable: true,
    label: getSessionLabel(session, false),
    shortLabel: getSessionLabel(session, true),
    overlapNote,
    nyTimeLabel,
    reason: null,
  };
}
