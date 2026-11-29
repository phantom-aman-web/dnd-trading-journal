import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import {
  buildEconomicEventDedupKey,
  formatEventTimeForTimezone,
  localDateTimeToUtc,
  normalizeEventTitle,
  resolveIanaTimezone,
} from "@/lib/economic-calendar";
import {
  deleteEconomicCalendarEvents,
  resolveWebsiteUserTimezone,
} from "@/lib/economic-calendar-json";

export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const url = new URL(req.url);
  const fromDate = url.searchParams.get("fromDate")?.trim() || undefined;
  const toDate = url.searchParams.get("toDate")?.trim() || undefined;
  const currency = url.searchParams.get("currency")?.trim().toUpperCase() || undefined;
  const impact = url.searchParams.get("impact")?.trim().toLowerCase() || undefined;
  const search = url.searchParams.get("search")?.trim().toLowerCase() || undefined;
  const requestedTz = url.searchParams.get("timezone")?.trim() || undefined;

  const websiteTimezone = await resolveWebsiteUserTimezone(user.id);
  const effectiveTimezone =
    requestedTz && requestedTz !== "WebsiteDefault"
      ? resolveIanaTimezone(requestedTz)
      : websiteTimezone;

  const where: Record<string, unknown> = {
    userId: user.id,
    isConfirmed: true,
  };
  if (currency && currency !== "ALL_FILTER") {
    if (currency === "ALL") {
      // Allow explicit "ALL" country filter cleanly when filtering specifically for global events
      where.currency = "ALL";
    } else if (currency !== "ALL_CURRENCIES") {
      where.currency = currency;
    }
  }
  if (impact && impact !== "all") {
    where.impact = impact;
  }

  const [rawEvents, totalStoredCount] = await Promise.all([
    db.economicCalendarEvent.findMany({
      where,
      orderBy: [{ scheduledAtUtc: "asc" }, { eventDate: "asc" }, { eventTime: "asc" }, { currency: "asc" }],
    }),
    db.economicCalendarEvent.count({
      where: { userId: user.id, isConfirmed: true },
    }),
  ]);

  // Compute exact local calendar day/time in effectiveTimezone (so cross-midnight UTC->local conversions land on the right day)
  const enriched = rawEvents
    .map((ev) => {
      const display = ev.scheduledAtUtc
        ? formatEventTimeForTimezone(ev.scheduledAtUtc.toISOString(), effectiveTimezone)
        : { dateStr: ev.eventDate, timeStr: ev.eventTime };

      return {
        ...ev,
        displayDate: display.dateStr,
        displayTime: ev.isAllDay ? "All Day" : ev.isTentative ? "Tentative" : display.timeStr,
      };
    })
    .filter((ev) => {
      if (fromDate && ev.displayDate < fromDate) return false;
      if (toDate && ev.displayDate > toDate) return false;
      if (search) {
        const hay = `${ev.currency} ${ev.title} ${ev.impact}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.displayDate !== b.displayDate) return a.displayDate.localeCompare(b.displayDate);
      const ta = a.scheduledAtUtc ? a.scheduledAtUtc.getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.scheduledAtUtc ? b.scheduledAtUtc.getTime() : Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.currency.localeCompare(b.currency);
    });

  return ok({
    events: enriched,
    totalStoredCount,
    websiteTimezone,
    effectiveTimezone,
  });
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body) return bad("Invalid JSON body.");

  const eventDate = typeof body.eventDate === "string" ? body.eventDate.trim() : "";
  const eventTime = typeof body.eventTime === "string" ? body.eventTime.trim() : "Tentative";
  const websiteTimezone = await resolveWebsiteUserTimezone(user.id);
  const sourceTimezone =
    typeof body.sourceTimezone === "string" && body.sourceTimezone.trim()
      ? body.sourceTimezone.trim()
      : websiteTimezone;
  const currency = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "";
  const impact =
    body.impact === "high" ||
    body.impact === "medium" ||
    body.impact === "low" ||
    body.impact === "holiday"
      ? body.impact
      : "unknown";
  const title = typeof body.title === "string" ? body.title.trim() : "";

  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return bad("Valid eventDate (YYYY-MM-DD) is required.");
  if (!currency) return bad("Currency is required.");
  if (!title) return bad("Event title is required.");

  const isAllDay = eventTime.toLowerCase() === "all day";
  const isTentative = eventTime.toLowerCase() === "tentative";
  const utc = !isAllDay && !isTentative ? localDateTimeToUtc(eventDate, eventTime, sourceTimezone) : null;

  const event = await db.economicCalendarEvent.create({
    data: {
      userId: user.id,
      eventDate,
      eventTime,
      sourceTimezone,
      scheduledAtUtc: utc,
      isAllDay,
      isTentative,
      currency,
      impact,
      title,
      normalizedTitle: normalizeEventTitle(title),
      actual: typeof body.actual === "string" ? body.actual.trim() || null : null,
      forecast: typeof body.forecast === "string" ? body.forecast.trim() || null : null,
      previous: typeof body.previous === "string" ? body.previous.trim() || null : null,
      source: "manual",
      confidence: 1,
      warningsJson: "[]",
      isConfirmed: true,
      isManuallyEdited: true,
      dedupKey: buildEconomicEventDedupKey(user.id, eventDate, eventTime, currency, title),
    },
  });

  return ok({ event });
}

export async function DELETE(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body || typeof body !== "object") {
    return bad("Invalid JSON request body");
  }

  const mode = body.mode;
  const confirm = body.confirm === true;
  if (mode !== "selected" && mode !== "all") {
    return bad("mode must be 'selected' or 'all'");
  }
  if (!confirm) {
    return bad("Explicit deletion confirmation is required");
  }

  const rawIds = Array.isArray(body.ids)
    ? body.ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : undefined;

  try {
    const result = await deleteEconomicCalendarEvents({
      userId: user.id,
      mode,
      confirm: true,
      ids: rawIds,
    });
    return ok(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to delete economic calendar events";
    return bad(message);
  }
}
