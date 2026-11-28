import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError } from "@/lib/api";
import { MAX_IMAGE_BYTES, saveUpload } from "@/lib/storage";
import {
  buildEconomicEventDedupKey,
  localDateTimeToUtc,
} from "@/lib/economic-calendar";
import {
  extractCalendarFromScreenshotBuffer,
  validateScreenshotMagicBytes,
} from "@/lib/economic-calendar-ocr";

const MAX_SCREENSHOTS_PER_BATCH = 5;

export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const batches = await db.economicCalendarImportBatch.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 25,
    include: {
      screenshots: {
        select: {
          id: true,
          filename: true,
          detectedDate: true,
          ocrStatus: true,
          ocrConfidence: true,
        },
      },
      _count: {
        select: {
          events: true,
        },
      },
    },
  });

  return ok({ batches });
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return bad("Multipart form-data with 1 to 5 screenshot files is required.");
  }

  const files = formData
    .getAll("files")
    .filter((f): f is File => typeof File !== "undefined" && f instanceof File);

  if (files.length === 0) {
    const single = formData.get("file");
    if (single && typeof File !== "undefined" && single instanceof File) {
      files.push(single);
    }
  }

  if (files.length === 0) {
    return bad("Please upload at least 1 screenshot image.");
  }

  if (files.length > MAX_SCREENSHOTS_PER_BATCH) {
    return bad(`Maximum ${MAX_SCREENSHOTS_PER_BATCH} screenshots allowed per import batch.`);
  }

  const defaultDate =
    typeof formData.get("defaultDate") === "string"
      ? (formData.get("defaultDate") as string).trim() || null
      : null;

  const userSettings = await db.userSettings.findUnique({
    where: { userId: user.id },
    select: { timezone: true },
  });
  const sourceTimezone =
    (typeof formData.get("sourceTimezone") === "string" &&
      (formData.get("sourceTimezone") as string).trim()) ||
    userSettings?.timezone ||
    "America/New_York";

  // Pre-validate every file buffer before creating DB batch records
  const preparedFiles: Array<{
    filename: string;
    buffer: Buffer;
    mimeType: string;
    sizeBytes: number;
  }> = [];

  for (const file of files) {
    if (file.size > MAX_IMAGE_BYTES) {
      return bad(`File "${file.name}" exceeds the 20 MB maximum image size.`);
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const validation = validateScreenshotMagicBytes(buf);
    if (!validation.valid || !validation.mimeType) {
      return bad(`File "${file.name}": ${validation.error || "Invalid image file."}`);
    }
    preparedFiles.push({
      filename: file.name || `calendar_${preparedFiles.length + 1}.png`,
      buffer: buf,
      mimeType: validation.mimeType,
      sizeBytes: buf.length,
    });
  }

  const batch = await db.economicCalendarImportBatch.create({
    data: {
      userId: user.id,
      status: "processing",
      sourceTimezone,
      screenshotCount: preparedFiles.length,
    },
  });

  const screenshotResults: Array<{
    id: string;
    filename: string;
    ocrStatus: string;
    ocrConfidence: number | null;
    detectedDate: string | null;
    detectedTimezone: string | null;
    warnings: string[];
    extractedCount: number;
  }> = [];
  let totalEventsExtracted = 0;

  for (const item of preparedFiles) {
    const storedPath = await saveUpload(
      user.id,
      item.filename,
      item.buffer,
      "economic-calendar",
      item.mimeType,
    );

    const ocr = await extractCalendarFromScreenshotBuffer(item.buffer, {
      defaultDate,
      sourceTimezone,
    });

    const screenshot = await db.economicCalendarScreenshot.create({
      data: {
        userId: user.id,
        batchId: batch.id,
        filename: item.filename,
        storedPath,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        detectedDate: ocr.detectedDate,
        detectedTimezone: ocr.detectedTimezone || sourceTimezone,
        ocrStatus: ocr.ocrStatus,
        ocrConfidence: ocr.ocrConfidence,
        rawOcrText: ocr.rawOcrText,
        extractedEventsJson: JSON.stringify(ocr.events),
        warningsJson: JSON.stringify(ocr.warnings),
        errorMessage: ocr.errorMessage ?? null,
      },
    });

    // Stage extracted rows with isConfirmed=false (NEVER leaks to live calendar before review/confirm)
    for (const ev of ocr.events) {
      const tz = ev.sourceTimezone || sourceTimezone;
      const utc =
        !ev.isAllDay && !ev.isTentative
          ? localDateTimeToUtc(ev.eventDate, ev.eventTime, tz)
          : null;

      await db.economicCalendarEvent.create({
        data: {
          userId: user.id,
          batchId: batch.id,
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
      totalEventsExtracted++;
    }

    screenshotResults.push({
      id: screenshot.id,
      filename: screenshot.filename,
      ocrStatus: screenshot.ocrStatus,
      ocrConfidence: screenshot.ocrConfidence,
      detectedDate: screenshot.detectedDate,
      detectedTimezone: screenshot.detectedTimezone,
      warnings: ocr.warnings,
      extractedCount: ocr.events.length,
    });
  }

  const updatedBatch = await db.economicCalendarImportBatch.update({
    where: { id: batch.id },
    data: {
      status: "reviewed",
      extractedCount: totalEventsExtracted,
    },
  });

  return ok({
    batch: updatedBatch,
    screenshots: screenshotResults,
    totalEventsExtracted,
  });
}
