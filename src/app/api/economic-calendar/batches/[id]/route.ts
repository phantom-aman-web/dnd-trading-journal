import { NextRequest, after } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError } from "@/lib/api";
import { deleteStored } from "@/lib/storage";
import { processEconomicCalendarImportJob } from "@/lib/economic-calendar-json";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function scheduleBackgroundImportJob(batchId: string) {
  try {
    after(async () => {
      await processEconomicCalendarImportJob(batchId);
    });
  } catch {
    queueMicrotask(() => {
      void processEconomicCalendarImportJob(batchId);
    });
  }
}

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
      _count: { select: { events: true } },
    },
  });

  if (!batch) return notFound("Import job not found.");

  // If queued or lease expired without finishing, recover automatically on background worker
  const leaseExpired = !batch.leaseExpiresAt || batch.leaseExpiresAt <= new Date();
  if (
    batch.jobType === "json" &&
    ["queued", "validating", "processing"].includes(batch.status) &&
    leaseExpired
  ) {
    scheduleBackgroundImportJob(batch.id);
  }

  let errors: Array<{ index: number; title?: string; reason: string }> = [];
  try {
    errors = JSON.parse(batch.errorsJson || "[]");
  } catch {
    errors = [];
  }

  return ok({
    batch: {
      id: batch.id,
      filename: batch.filename || batch.title || "calendar-import",
      jobType: batch.jobType,
      fileSizeBytes: batch.fileSizeBytes,
      status: batch.status,
      stage: batch.stage,
      progressPct: batch.progressPct,
      totalCount: batch.totalCount,
      processedCount: batch.processedCount,
      importedCount: batch.importedCount,
      updatedCount: batch.updatedCount,
      duplicateCount: batch.duplicateCount,
      skippedCount: batch.skippedCount,
      invalidCount: batch.invalidCount,
      sourceTimezone: batch.sourceTimezone,
      resultSummary: batch.resultSummary,
      errors,
      attempts: batch.attempts,
      startedAt: batch.startedAt,
      finishedAt: batch.finishedAt,
      confirmedAt: batch.confirmedAt,
      createdAt: batch.createdAt,
      eventsCount: batch._count.events,
    },
  });
}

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

  const batch = await db.economicCalendarImportBatch.findFirst({
    where: { id, userId: user.id },
  });
  if (!batch) return notFound("Import job not found.");
  if (batch.jobType !== "json") {
    return bad("Only JSON import jobs can be retried.");
  }
  if (!batch.rawPayloadJson) {
    return bad("Cannot retry: original JSON payload is unavailable.");
  }
  if (["validating", "processing"].includes(batch.status) && batch.leaseExpiresAt && batch.leaseExpiresAt > new Date()) {
    return bad("Import job is currently running.");
  }

  await db.economicCalendarImportBatch.update({
    where: { id: batch.id },
    data: {
      status: "queued",
      stage: "queued",
      progressPct: 10,
      leaseExpiresAt: null,
      finishedAt: null,
      resultSummary: "Retry queued...",
    },
  });

  scheduleBackgroundImportJob(batch.id);

  return ok({ retried: true, id: batch.id }, 202);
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

  await db.economicCalendarEvent.deleteMany({
    where: {
      userId: user.id,
      batchId: batch.id,
      ...(deleteEvents ? {} : { isConfirmed: false }),
    },
  });

  const pathsToDelete = [
    ...(batch.storedPayloadPath ? [batch.storedPayloadPath] : []),
    ...batch.screenshots.map((s) => s.storedPath).filter(Boolean),
  ];

  for (const storedPath of pathsToDelete) {
    try {
      await deleteStored(storedPath);
    } catch (err) {
      await db.storageCleanupJob.create({
        data: {
          userId: user.id,
          storedPath,
          status: "failed",
          attempts: 1,
          lastError: err instanceof Error ? err.message : "Failed deleting calendar import artifact",
        },
      });
    }
  }

  await db.economicCalendarImportBatch.delete({ where: { id: batch.id } });
  return ok({ deleted: true });
}
