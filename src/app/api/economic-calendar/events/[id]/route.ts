import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import {
  buildEconomicEventDedupKey,
  localDateTimeToUtc,
  normalizeEventTitle,
} from "@/lib/economic-calendar";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }
  const { id } = await context.params;

  const existing = await db.economicCalendarEvent.findFirst({
    where: { id, userId: user.id },
  });
  if (!existing) return notFound("Economic event not found.");

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body) return bad("Invalid JSON body.");

  const eventDate =
    typeof body.eventDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.eventDate.trim())
      ? body.eventDate.trim()
      : existing.eventDate;
  const eventTime =
    typeof body.eventTime === "string" && body.eventTime.trim()
      ? body.eventTime.trim()
      : existing.eventTime;
  const sourceTimezone =
    typeof body.sourceTimezone === "string" && body.sourceTimezone.trim()
      ? body.sourceTimezone.trim()
      : existing.sourceTimezone;
  const currency =
    typeof body.currency === "string" && body.currency.trim()
      ? body.currency.trim().toUpperCase()
      : existing.currency;
  const impact =
    body.impact === "high" ||
    body.impact === "medium" ||
    body.impact === "low" ||
    body.impact === "holiday" ||
    body.impact === "unknown"
      ? body.impact
      : existing.impact;
  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim()
      : existing.title;

  const isAllDay = eventTime.toLowerCase() === "all day";
  const isTentative = eventTime.toLowerCase() === "tentative";
  const utc = !isAllDay && !isTentative ? localDateTimeToUtc(eventDate, eventTime, sourceTimezone) : null;

  const updated = await db.economicCalendarEvent.update({
    where: { id: existing.id },
    data: {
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
      actual: "actual" in body ? (typeof body.actual === "string" ? body.actual.trim() || null : null) : existing.actual,
      forecast: "forecast" in body ? (typeof body.forecast === "string" ? body.forecast.trim() || null : null) : existing.forecast,
      previous: "previous" in body ? (typeof body.previous === "string" ? body.previous.trim() || null : null) : existing.previous,
      isManuallyEdited: true,
      dedupKey: buildEconomicEventDedupKey(user.id, eventDate, eventTime, currency, title),
    },
  });

  return ok({ event: updated });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }
  const { id } = await context.params;

  const deleted = await db.economicCalendarEvent.deleteMany({
    where: { id, userId: user.id },
  });
  if (deleted.count === 0) return notFound("Economic event not found.");

  return ok({ deleted: true });
}
