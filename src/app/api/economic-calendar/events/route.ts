import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import {
  buildEconomicEventDedupKey,
  localDateTimeToUtc,
  normalizeEventTitle,
} from "@/lib/economic-calendar";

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

  const where: Record<string, unknown> = {
    userId: user.id,
    isConfirmed: true,
  };
  if (fromDate || toDate) {
    where.eventDate = {
      ...(fromDate ? { gte: fromDate } : {}),
      ...(toDate ? { lte: toDate } : {}),
    };
  }
  if (currency && currency !== "ALL") {
    where.currency = currency;
  }
  if (impact && impact !== "all") {
    where.impact = impact;
  }

  let events = await db.economicCalendarEvent.findMany({
    where,
    orderBy: [{ eventDate: "asc" }, { eventTime: "asc" }, { currency: "asc" }],
  });

  if (search) {
    events = events.filter((e) =>
      `${e.currency} ${e.title} ${e.impact}`.toLowerCase().includes(search),
    );
  }

  return ok({ events });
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
  const sourceTimezone =
    typeof body.sourceTimezone === "string" && body.sourceTimezone.trim()
      ? body.sourceTimezone.trim()
      : "America/New_York";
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
