import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, notFound, toApiError } from "@/lib/api";
import { deleteStored, readStored } from "@/lib/storage";
import { buildEconomicEventDedupKey, localDateTimeToUtc } from "@/lib/economic-calendar";
import { extractCalendarFromScreenshotBuffer } from "@/lib/economic-calendar-ocr";

export async function POST(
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

  const screenshot = await db.economicCalendarScreenshot.findFirst({
    where: { id, userId: user.id },
    include: { batch: true },
  });
  if (!screenshot) return notFound("Calendar screenshot not found.");

  const buf = await readStored(screenshot.storedPath);
  const ocr = await extractCalendarFromScreenshotBuffer(buf, {
    defaultDate: screenshot.detectedDate,
    sourceTimezone: screenshot.detectedTimezone || screenshot.batch.sourceTimezone,
  });

  // Replace only unconfirmed draft events created from this screenshot
  await db.economicCalendarEvent.deleteMany({
    where: {
      userId: user.id,
      screenshotId: screenshot.id,
      isConfirmed: false,
    },
  });

  for (const ev of ocr.events) {
    const tz = ev.sourceTimezone || screenshot.batch.sourceTimezone;
    const utc =
      !ev.isAllDay && !ev.isTentative
        ? localDateTimeToUtc(ev.eventDate, ev.eventTime, tz)
        : null;
    await db.economicCalendarEvent.create({
      data: {
        userId: user.id,
        batchId: screenshot.batchId,
        screenshotId: screenshot.id,
        eventDate: ev.eventDate,
        eventTime: ev.eventTime,
        sourceTimezone: tz,
        scheduledAtUtc: utc,
        isAllDay: ev.isAllDay,
        isTentative: ev.isTentative,
        currency: ev.currency,
        impact: ev.impact,
        title: ev.title,
        normalizedTitle: ev.normalizedTitle,
        actual: ev.actual,
        forecast: ev.forecast,
        previous: ev.previous,
        source: "forex_factory_screenshot",
        confidence: ev.confidence,
        warningsJson: JSON.stringify(ev.warnings),
        isConfirmed: false,
        isManuallyEdited: false,
        dedupKey: buildEconomicEventDedupKey(
          user.id,
          ev.eventDate,
          ev.eventTime,
          ev.currency,
          ev.title,
        ),
      },
    });
  }

  const updated = await db.economicCalendarScreenshot.update({
    where: { id: screenshot.id },
    data: {
      detectedDate: ocr.detectedDate,
      detectedTimezone: ocr.detectedTimezone || screenshot.detectedTimezone,
      ocrStatus: ocr.ocrStatus,
      ocrConfidence: ocr.ocrConfidence,
      rawOcrText: ocr.rawOcrText,
      extractedEventsJson: JSON.stringify(ocr.events),
      warningsJson: JSON.stringify(ocr.warnings),
      errorMessage: ocr.errorMessage ?? null,
    },
  });

  return ok({ screenshot: updated, extractedCount: ocr.events.length });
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

  const screenshot = await db.economicCalendarScreenshot.findFirst({
    where: { id, userId: user.id },
  });
  if (!screenshot) return notFound("Calendar screenshot not found.");

  await db.economicCalendarEvent.deleteMany({
    where: {
      userId: user.id,
      screenshotId: screenshot.id,
      isConfirmed: false,
    },
  });

  if (screenshot.storedPath) {
    try {
      await deleteStored(screenshot.storedPath);
    } catch (err) {
      await db.storageCleanupJob.create({
        data: {
          userId: user.id,
          storedPath: screenshot.storedPath,
          status: "failed",
          attempts: 1,
          lastError: err instanceof Error ? err.message : "Failed deleting calendar screenshot",
        },
      });
    }
  }

  await db.economicCalendarScreenshot.delete({ where: { id: screenshot.id } });
  return ok({ deleted: true });
}
