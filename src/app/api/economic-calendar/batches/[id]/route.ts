import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import { buildSignedUrl, deleteStored } from "@/lib/storage";
import {
  buildEconomicEventDedupKey,
  localDateTimeToUtc,
  normalizeEventTitle,
} from "@/lib/economic-calendar";
import { processDailyEconomicNewsAlerts } from "@/lib/telegram/news-alert-scheduler";

export async function GET(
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

  const batch = await db.economicCalendarImportBatch.findFirst({
    where: { id, userId: user.id },
    include: {
      screenshots: {
        orderBy: { createdAt: "asc" },
      },
      events: {
        orderBy: [{ eventDate: "asc" }, { eventTime: "asc" }, { currency: "asc" }],
      },
    },
  });

  if (!batch) return notFound("Import batch not found.");

  const screenshotsWithUrls = await Promise.all(
    batch.screenshots.map(async (ss) => ({
      id: ss.id,
      filename: ss.filename,
      detectedDate: ss.detectedDate,
      detectedTimezone: ss.detectedTimezone,
      ocrStatus: ss.ocrStatus,
      ocrConfidence: ss.ocrConfidence,
      warnings: (() => {
        try {
          return JSON.parse(ss.warningsJson || "[]");
        } catch {
          return [];
        }
      })(),
      errorMessage: ss.errorMessage,
      previewUrl: await buildSignedUrl(ss.storedPath).catch(() => ""),
    })),
  );

  // Check for potential duplicate conflicts against previously confirmed events outside this batch
  const dedupKeys = batch.events.map((e) => e.dedupKey).filter(Boolean);
  const existingConfirmed =
    dedupKeys.length > 0
      ? await db.economicCalendarEvent.findMany({
          where: {
            userId: user.id,
            isConfirmed: true,
            batchId: { not: batch.id },
            dedupKey: { in: dedupKeys },
          },
          select: { id: true, dedupKey: true, title: true, eventDate: true, eventTime: true, currency: true },
        })
      : [];

  return ok({
    batch: {
      id: batch.id,
      status: batch.status,
      sourceTimezone: batch.sourceTimezone,
      screenshotCount: batch.screenshotCount,
      extractedCount: batch.extractedCount,
      confirmedCount: batch.confirmedCount,
      confirmedAt: batch.confirmedAt,
      createdAt: batch.createdAt,
    },
    screenshots: screenshotsWithUrls,
    events: batch.events,
    duplicateConflicts: existingConfirmed,
  });
}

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

  const batch = await db.economicCalendarImportBatch.findFirst({
    where: { id, userId: user.id },
  });
  if (!batch) return notFound("Import batch not found.");

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body) return bad("Invalid JSON body.");

  const nextSourceTz =
    typeof body.sourceTimezone === "string" && body.sourceTimezone.trim()
      ? body.sourceTimezone.trim()
      : batch.sourceTimezone;

  if (nextSourceTz !== batch.sourceTimezone) {
    await db.economicCalendarImportBatch.update({
      where: { id: batch.id },
      data: { sourceTimezone: nextSourceTz },
    });
  }

  // Delete removed row IDs scoped strictly to this user + batch
  if (Array.isArray(body.deleteEventIds) && body.deleteEventIds.length > 0) {
    const idsToDelete = body.deleteEventIds.filter((x): x is string => typeof x === "string");
    if (idsToDelete.length > 0) {
      await db.economicCalendarEvent.deleteMany({
        where: { userId: user.id, batchId: batch.id, id: { in: idsToDelete } },
      });
    }
  }

  // Apply edits or add manual rows to this batch
  if (Array.isArray(body.events)) {
    for (const rawEv of body.events) {
      if (!rawEv || typeof rawEv !== "object") continue;
      const ev = rawEv as Record<string, unknown>;
      const eventDate = typeof ev.eventDate === "string" ? ev.eventDate.trim() : "";
      const eventTime = typeof ev.eventTime === "string" ? ev.eventTime.trim() : "Tentative";
      const currency = typeof ev.currency === "string" ? ev.currency.trim().toUpperCase() : "USD";
      const impact =
        ev.impact === "high" ||
        ev.impact === "medium" ||
        ev.impact === "low" ||
        ev.impact === "holiday"
          ? ev.impact
          : "unknown";
      const title = typeof ev.title === "string" ? ev.title.trim() : "";
      if (!eventDate || !title) continue;

      const isAllDay = eventTime.toLowerCase() === "all day";
      const isTentative = eventTime.toLowerCase() === "tentative";
      const tz =
        typeof ev.sourceTimezone === "string" && ev.sourceTimezone.trim()
          ? ev.sourceTimezone.trim()
          : nextSourceTz;
      const utc = !isAllDay && !isTentative ? localDateTimeToUtc(eventDate, eventTime, tz) : null;
      const normalizedTitle = normalizeEventTitle(title);
      const dedupKey = buildEconomicEventDedupKey(user.id, eventDate, eventTime, currency, title);

      const actual = typeof ev.actual === "string" ? ev.actual.trim() || null : null;
      const forecast = typeof ev.forecast === "string" ? ev.forecast.trim() || null : null;
      const previous = typeof ev.previous === "string" ? ev.previous.trim() || null : null;

      if (typeof ev.id === "string" && ev.id.trim()) {
        await db.economicCalendarEvent.updateMany({
          where: { id: ev.id.trim(), userId: user.id, batchId: batch.id },
          data: {
            eventDate,
            eventTime,
            sourceTimezone: tz,
            scheduledAtUtc: utc,
            isAllDay,
            isTentative,
            currency,
            impact,
            title,
            normalizedTitle,
            actual,
            forecast,
            previous,
            dedupKey,
            isManuallyEdited: true,
          },
        });
      } else {
        await db.economicCalendarEvent.create({
          data: {
            userId: user.id,
            batchId: batch.id,
            eventDate,
            eventTime,
            sourceTimezone: tz,
            scheduledAtUtc: utc,
            isAllDay,
            isTentative,
            currency,
            impact,
            title,
            normalizedTitle,
            actual,
            forecast,
            previous,
            source: "manual_in_batch",
            confidence: 1,
            warningsJson: "[]",
            isConfirmed: false,
            isManuallyEdited: true,
            dedupKey,
          },
        });
      }
    }
  } else if (nextSourceTz !== batch.sourceTimezone) {
    // Recompute scheduledAtUtc for all staged events when batch timezone is changed
    const batchEvents = await db.economicCalendarEvent.findMany({
      where: { userId: user.id, batchId: batch.id },
    });
    for (const row of batchEvents) {
      const utc =
        !row.isAllDay && !row.isTentative
          ? localDateTimeToUtc(row.eventDate, row.eventTime, nextSourceTz)
          : null;
      await db.economicCalendarEvent.update({
        where: { id: row.id },
        data: { sourceTimezone: nextSourceTz, scheduledAtUtc: utc },
      });
    }
  }

  const remaining = await db.economicCalendarEvent.findMany({
    where: { userId: user.id, batchId: batch.id },
    orderBy: [{ eventDate: "asc" }, { eventTime: "asc" }],
  });
  await db.economicCalendarImportBatch.update({
    where: { id: batch.id },
    data: { extractedCount: remaining.length },
  });

  return ok({ events: remaining, sourceTimezone: nextSourceTz });
}

export async function POST(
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

  const batch = await db.economicCalendarImportBatch.findFirst({
    where: { id, userId: user.id },
  });
  if (!batch) return notFound("Import batch not found.");

  const body = await parseJson<Record<string, unknown>>(req).catch(
    (): Record<string, unknown> => ({}),
  );
  const duplicateStrategy =
    body?.duplicateStrategy === "replace" ||
    body?.duplicateStrategy === "keep_both"
      ? body.duplicateStrategy
      : "skip";

  const stagedEvents = await db.economicCalendarEvent.findMany({
    where: { userId: user.id, batchId: batch.id },
  });

  if (stagedEvents.length === 0) {
    return bad("No economic events to confirm in this batch.");
  }

  let confirmedCount = 0;
  let skippedDuplicates = 0;
  let replacedDuplicates = 0;

  for (const ev of stagedEvents) {
    const utc =
      !ev.isAllDay && !ev.isTentative
        ? localDateTimeToUtc(ev.eventDate, ev.eventTime, ev.sourceTimezone)
        : null;

    const existingDup = await db.economicCalendarEvent.findFirst({
      where: {
        userId: user.id,
        isConfirmed: true,
        id: { not: ev.id },
        dedupKey: ev.dedupKey,
      },
      select: { id: true },
    });

    if (existingDup) {
      if (duplicateStrategy === "skip") {
        await db.economicCalendarEvent.delete({ where: { id: ev.id } });
        skippedDuplicates++;
        continue;
      }
      if (duplicateStrategy === "replace") {
        await db.economicCalendarEvent.delete({ where: { id: existingDup.id } });
        replacedDuplicates++;
      }
    }

    await db.economicCalendarEvent.update({
      where: { id: ev.id },
      data: {
        scheduledAtUtc: utc,
        isConfirmed: true,
      },
    });
    confirmedCount++;
  }

  const confirmedBatch = await db.economicCalendarImportBatch.update({
    where: { id: batch.id },
    data: {
      status: "confirmed",
      confirmedCount,
      confirmedAt: new Date(),
    },
  });

  // Trigger catch-up daily Telegram news alert non-fatally if user opted in
  await processDailyEconomicNewsAlerts({
    scopedUserId: user.id,
    isCatchUpTrigger: true,
  }).catch(() => {});

  return ok({
    batch: confirmedBatch,
    confirmedCount,
    skippedDuplicates,
    replacedDuplicates,
  });
}

export async function DELETE(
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
  const deleteEvents = new URL(req.url).searchParams.get("deleteEvents") !== "false";

  const batch = await db.economicCalendarImportBatch.findFirst({
    where: { id, userId: user.id },
    include: {
      screenshots: { select: { id: true, storedPath: true } },
    },
  });
  if (!batch) return notFound("Import batch not found.");

  // Delete unconfirmed (or all linked) events for this batch
  await db.economicCalendarEvent.deleteMany({
    where: {
      userId: user.id,
      batchId: batch.id,
      ...(deleteEvents ? {} : { isConfirmed: false }),
    },
  });

  // Clean stored screenshots safely
  for (const ss of batch.screenshots) {
    if (!ss.storedPath) continue;
    try {
      await deleteStored(ss.storedPath);
    } catch (err) {
      await db.storageCleanupJob.create({
        data: {
          userId: user.id,
          storedPath: ss.storedPath,
          status: "failed",
          attempts: 1,
          lastError: err instanceof Error ? err.message : "Failed deleting calendar screenshot",
        },
      });
    }
  }

  await db.economicCalendarImportBatch.delete({ where: { id: batch.id } });
  return ok({ deleted: true });
}
