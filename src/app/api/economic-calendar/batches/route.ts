import { NextRequest, after } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError } from "@/lib/api";
import { saveUpload } from "@/lib/storage";
import {
  MAX_FF_JSON_BYTES,
  enqueueEconomicCalendarJsonImport,
  processEconomicCalendarImportJob,
  resolveWebsiteUserTimezone,
} from "@/lib/economic-calendar-json";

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

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const activeOnly = new URL(req.url).searchParams.get("activeOnly") === "1";

  const [rows, websiteTimezone] = await Promise.all([
    db.economicCalendarImportBatch.findMany({
      where: {
        userId: user.id,
        ...(activeOnly
          ? { status: { in: ["queued", "validating", "processing"] } }
          : {}),
      },
      orderBy: { createdAt: "desc" },
      take: activeOnly ? 10 : 25,
      select: {
        id: true,
        title: true,
        jobType: true,
        filename: true,
        fileSizeBytes: true,
        sourceTimezone: true,
        status: true,
        stage: true,
        progressPct: true,
        totalCount: true,
        processedCount: true,
        importedCount: true,
        updatedCount: true,
        duplicateCount: true,
        skippedCount: true,
        invalidCount: true,
        screenshotCount: true,
        extractedCount: true,
        confirmedCount: true,
        errorsJson: true,
        resultSummary: true,
        startedAt: true,
        finishedAt: true,
        confirmedAt: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { events: true } },
      },
    }),
    resolveWebsiteUserTimezone(user.id),
  ]);

  const batches = rows.map((row) => ({
    ...row,
    errors: parseJsonSafe<Array<{ index: number; title?: string; reason: string }>>(
      row.errorsJson,
      [],
    ),
  }));

  const activeCount = batches.filter((b) =>
    ["queued", "validating", "processing"].includes(b.status),
  ).length;

  return ok({ batches, activeCount, websiteTimezone });
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  let filename = "forex-factory-calendar.json";
  let rawJsonText = "";

  const contentType = req.headers.get("content-type")?.toLowerCase() || "";
  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return bad("Invalid multipart form-data upload.");
    }

    const file =
      (formData.get("file") instanceof File ? (formData.get("file") as File) : null) ??
      formData
        .getAll("files")
        .find((f): f is File => typeof File !== "undefined" && f instanceof File) ??
      null;

    if (!file) {
      return bad("Please upload a Forex Factory .json file.");
    }

    if (file.size > MAX_FF_JSON_BYTES) {
      return bad(
        `File "${file.name}" exceeds the ${Math.round(MAX_FF_JSON_BYTES / (1024 * 1024))} MB limit.`,
      );
    }

    filename = file.name || filename;
    const lowerName = filename.toLowerCase();
    const isJsonType =
      file.type === "application/json" ||
      file.type === "text/json" ||
      file.type === "text/plain" ||
      file.type === "" ||
      lowerName.endsWith(".json");

    if (!isJsonType) {
      return bad("Unsupported file type. Please upload a valid .json file.");
    }

    rawJsonText = await file.text();
  } else if (contentType.includes("application/json")) {
    rawJsonText = await req.text();
    const headerFilename = req.headers.get("x-import-filename")?.trim();
    if (headerFilename) filename = headerFilename;
  } else {
    return bad("Upload must use multipart/form-data (.json file) or application/json.");
  }

  let job;
  try {
    // Store optional raw JSON backup in Supabase Storage cleanly without blocking if offline/test
    let storedPayloadPath: string | null = null;
    try {
      storedPayloadPath = await saveUpload(
        user.id,
        filename,
        Buffer.from(rawJsonText, "utf8"),
        "economic-calendar-json",
        "application/json",
      );
    } catch {
      storedPayloadPath = null;
    }

    job = await enqueueEconomicCalendarJsonImport({
      userId: user.id,
      filename,
      rawJsonText,
      storedPayloadPath,
    });
  } catch (err: any) {
    return bad(err?.message || "Invalid Forex Factory JSON file.");
  }

  // Hand off execution to background runtime immediately so HTTP returns 202 and user can navigate freely
  scheduleBackgroundImportJob(job.id);

  return ok(
    {
      accepted: true,
      batch: {
        id: job.id,
        filename: job.filename,
        jobType: job.jobType,
        status: job.status,
        stage: job.stage,
        progressPct: job.progressPct,
        totalCount: job.totalCount,
        processedCount: job.processedCount,
        importedCount: job.importedCount,
        updatedCount: job.updatedCount,
        duplicateCount: job.duplicateCount,
        invalidCount: job.invalidCount,
        sourceTimezone: job.sourceTimezone,
        createdAt: job.createdAt,
      },
    },
    202,
  );
}
