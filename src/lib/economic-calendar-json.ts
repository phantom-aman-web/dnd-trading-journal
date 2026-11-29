/**
 * AlphaPips — Asynchronous Forex Factory JSON Import Engine
 *
 * Replaces screenshot OCR with strict server-side JSON validation, explicit ISO-8601 offset parsing,
 * IANA timezone normalization, multi-layer deduplication, and durable leased background job processing.
 */

import { db } from "@/lib/db";
import {
  formatEventTimeForTimezone,
  normalizeEventTitle,
  resolveIanaTimezone,
  type EconomicImpact,
} from "@/lib/economic-calendar";
import { processDailyEconomicNewsAlerts } from "@/lib/telegram/news-alert-scheduler";

export const MAX_FF_JSON_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_FF_JSON_EVENTS = 2500;
const CHUNK_SIZE = 30;
const LEASE_DURATION_MS = 2 * 60 * 1000;

export type JsonImportJobStage =
  | "queued"
  | "file_received"
  | "validating_json"
  | "validating_events"
  | "normalizing_timezones"
  | "checking_duplicates"
  | "importing_events"
  | "finalizing"
  | "completed"
  | "completed_with_warnings"
  | "failed";

export interface JsonImportValidationErrorItem {
  index: number;
  title?: string;
  reason: string;
}

export interface ValidatedForexFactoryEvent {
  index: number;
  title: string;
  normalizedTitle: string;
  currency: string; // Uppercase 3-letter code or "ALL"
  impact: EconomicImpact;
  utcDate: Date;
  utcEventDate: string; // YYYY-MM-DD in UTC
  utcEventTime: string; // HH:mm in UTC
  sourceTimestamp: string;
  sourceOffset: string;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
}

export interface ParsedForexFactoryBatchResult {
  validEvents: ValidatedForexFactoryEvent[];
  invalidRecords: JsonImportValidationErrorItem[];
  duplicateInFileCount: number;
  totalReceived: number;
}

const KNOWN_CURRENCIES = new Set([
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
]);

/**
 * Parses root JSON text expecting either `[...]` or `{ "events": [...] }`.
 */
export function parseForexFactoryJsonRoot(rawText: string): {
  ok: true;
  items: unknown[];
} | {
  ok: false;
  error: string;
} {
  if (!rawText || typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "Uploaded JSON file is empty." };
  }
  const byteLength = Buffer.byteLength(rawText, "utf8");
  if (byteLength > MAX_FF_JSON_BYTES) {
    return {
      ok: false,
      error: `JSON file exceeds the ${Math.round(MAX_FF_JSON_BYTES / (1024 * 1024))} MB maximum size limit.`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err: any) {
    return {
      ok: false,
      error: `Malformed JSON syntax: ${err?.message || "unable to parse file"}`,
    };
  }

  let items: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (
    parsed &&
    typeof parsed === "object" &&
    Array.isArray((parsed as Record<string, unknown>).events)
  ) {
    items = (parsed as Record<string, unknown>).events as unknown[];
  }

  if (!items) {
    return {
      ok: false,
      error:
        'Unsupported JSON root structure. Expected a JSON array of event objects or an object containing an "events" array.',
    };
  }

  if (items.length === 0) {
    return { ok: false, error: "JSON file contains 0 events to import." };
  }

  if (items.length > MAX_FF_JSON_EVENTS) {
    return {
      ok: false,
      error: `JSON file contains ${items.length} events, exceeding the maximum of ${MAX_FF_JSON_EVENTS} events per import.`,
    };
  }

  return { ok: true, items };
}

/**
 * Strictly parses an ISO 8601 timestamp with an explicit timezone offset (e.g. `2026-11-30T08:30:00-05:00` or `Z`).
 * Rejects timestamps lacking an explicit timezone offset so nothing is silently guessed.
 */
export function parseIsoTimestampWithExplicitOffset(rawDate: unknown): {
  ok: true;
  utcDate: Date;
  sourceTimestamp: string;
  sourceOffset: string;
  utcEventDate: string;
  utcEventTime: string;
} | {
  ok: false;
  reason: string;
} {
  if (typeof rawDate !== "string" || !rawDate.trim()) {
    return { ok: false, reason: "Missing required 'date' timestamp." };
  }

  const trimmed = rawDate.trim();
  const match = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})$/,
  );

  if (!match) {
    return {
      ok: false,
      reason: `Timestamp "${trimmed}" must be ISO 8601 with an explicit timezone offset (e.g. YYYY-MM-DDTHH:mm:ss-05:00 or Z).`,
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const rawOffset = match[8];

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return { ok: false, reason: `Invalid calendar date in "${trimmed}".` };
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return { ok: false, reason: `Invalid time component in "${trimmed}".` };
  }

  // Verify exact calendar validity (reject e.g. 2026-02-30)
  const checkCal = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    checkCal.getUTCFullYear() !== year ||
    checkCal.getUTCMonth() !== month - 1 ||
    checkCal.getUTCDate() !== day
  ) {
    return { ok: false, reason: `Non-existent calendar date in "${trimmed}".` };
  }

  let normalizedOffset = rawOffset;
  if (rawOffset !== "Z") {
    const cleanOff = rawOffset.includes(":")
      ? rawOffset
      : `${rawOffset.slice(0, 3)}:${rawOffset.slice(3)}`;
    const offH = Number(cleanOff.slice(1, 3));
    const offM = Number(cleanOff.slice(4, 6));
    if (offH > 23 || offM > 59) {
      return { ok: false, reason: `Invalid timezone offset "${rawOffset}" in "${trimmed}".` };
    }
    normalizedOffset = cleanOff;
  }

  const secPart = match[6] ? `:${match[6]}${match[7] ? `.${match[7]}` : ""}` : ":00";
  const isoNormalized = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}${secPart}${normalizedOffset}`;
  const utcDate = new Date(isoNormalized);
  if (Number.isNaN(utcDate.getTime())) {
    return { ok: false, reason: `Could not parse timestamp "${trimmed}".` };
  }

  const utcFormatted = formatEventTimeForTimezone(utcDate.toISOString(), "UTC");
  return {
    ok: true,
    utcDate,
    sourceTimestamp: trimmed,
    sourceOffset: normalizedOffset,
    utcEventDate: utcFormatted.dateStr,
    utcEventTime: utcFormatted.timeStr,
  };
}

export function normalizeCountryIdentifier(rawCountry: unknown): string | null {
  if (typeof rawCountry !== "string") return null;
  const clean = rawCountry.trim();
  if (!clean) return null;
  const upper = clean.toUpperCase();
  if (upper === "ALL") return "ALL";
  if (KNOWN_CURRENCIES.has(upper) || /^[A-Z]{3}$/.test(upper)) {
    return upper;
  }
  return null;
}

export function normalizeForexFactoryImpact(rawImpact: unknown): EconomicImpact | null {
  if (typeof rawImpact !== "string") return null;
  const lower = rawImpact.trim().toLowerCase();
  if (lower === "high") return "high";
  if (lower === "medium") return "medium";
  if (lower === "low") return "low";
  if (lower === "holiday" || lower === "non-economic") return "holiday";
  return null;
}

function parseFormattedMetricField(
  rawValue: unknown,
  fieldName: string,
): { ok: true; value: string | null } | { ok: false; reason: string } {
  if (rawValue === undefined || rawValue === null) {
    return { ok: true, value: null };
  }
  if (typeof rawValue !== "string") {
    return {
      ok: false,
      reason: `Optional field '${fieldName}' must be a formatted string when provided.`,
    };
  }
  const trimmed = rawValue.trim();
  if (trimmed.length > 100) {
    return {
      ok: false,
      reason: `Field '${fieldName}' exceeds maximum length of 100 characters.`,
    };
  }
  return { ok: true, value: trimmed === "" ? null : trimmed };
}

export function buildForexFactoryDedupKey(
  userId: string,
  utcDate: Date,
  currency: string,
  title: string,
): string {
  return `${userId}:ff:${utcDate.toISOString()}:${currency.toUpperCase()}:${normalizeEventTitle(title)}`;
}

/**
 * Validates all individual records and deduplicates identical records within the same JSON payload.
 */
export function validateAndNormalizeForexFactoryEvents(
  rawItems: unknown[],
): ParsedForexFactoryBatchResult {
  const invalidRecords: JsonImportValidationErrorItem[] = [];
  const validEvents: ValidatedForexFactoryEvent[] = [];
  const seenWithinFile = new Map<string, number>();
  let duplicateInFileCount = 0;

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      invalidRecords.push({
        index: i,
        reason: "Event item must be a JSON object.",
      });
      continue;
    }

    const row = raw as Record<string, unknown>;
    const rawTitle = typeof row.title === "string" ? row.title.trim() : "";
    if (!rawTitle) {
      invalidRecords.push({
        index: i,
        reason: "Missing required non-empty 'title' field.",
      });
      continue;
    }
    if (rawTitle.length > 300) {
      invalidRecords.push({
        index: i,
        title: rawTitle.slice(0, 60),
        reason: "Event 'title' exceeds maximum length of 300 characters.",
      });
      continue;
    }

    const currency = normalizeCountryIdentifier(row.country);
    if (!currency) {
      invalidRecords.push({
        index: i,
        title: rawTitle,
        reason: `Unsupported or missing 'country' currency identifier: ${JSON.stringify(row.country ?? null)}.`,
      });
      continue;
    }

    const impact = normalizeForexFactoryImpact(row.impact);
    if (!impact) {
      invalidRecords.push({
        index: i,
        title: rawTitle,
        reason: `Unrecognized 'impact' value: ${JSON.stringify(row.impact ?? null)} (expected Low, Medium, High, or Holiday).`,
      });
      continue;
    }

    const tsResult = parseIsoTimestampWithExplicitOffset(row.date);
    if (!tsResult.ok) {
      invalidRecords.push({
        index: i,
        title: rawTitle,
        reason: tsResult.reason,
      });
      continue;
    }

    const forecastRes = parseFormattedMetricField(row.forecast, "forecast");
    if (!forecastRes.ok) {
      invalidRecords.push({ index: i, title: rawTitle, reason: forecastRes.reason });
      continue;
    }
    const previousRes = parseFormattedMetricField(row.previous, "previous");
    if (!previousRes.ok) {
      invalidRecords.push({ index: i, title: rawTitle, reason: previousRes.reason });
      continue;
    }
    const actualRes = parseFormattedMetricField(row.actual, "actual");
    if (!actualRes.ok) {
      invalidRecords.push({ index: i, title: rawTitle, reason: actualRes.reason });
      continue;
    }

    const normalizedTitle = normalizeEventTitle(rawTitle);
    const inFileKey = `${tsResult.utcDate.toISOString()}:${currency}:${normalizedTitle}`;
    if (seenWithinFile.has(inFileKey)) {
      duplicateInFileCount++;
      // Merge richer non-empty values into first seen record without clearing existing ones
      const existingIdx = seenWithinFile.get(inFileKey)!;
      const prev = validEvents[existingIdx];
      if (forecastRes.value && !prev.forecast) prev.forecast = forecastRes.value;
      if (previousRes.value && !prev.previous) prev.previous = previousRes.value;
      if (actualRes.value && !prev.actual) prev.actual = actualRes.value;
      continue;
    }

    seenWithinFile.set(inFileKey, validEvents.length);
    validEvents.push({
      index: i,
      title: rawTitle,
      normalizedTitle,
      currency,
      impact,
      utcDate: tsResult.utcDate,
      utcEventDate: tsResult.utcEventDate,
      utcEventTime: tsResult.utcEventTime,
      sourceTimestamp: tsResult.sourceTimestamp,
      sourceOffset: tsResult.sourceOffset,
      forecast: forecastRes.value,
      previous: previousRes.value,
      actual: actualRes.value,
    });
  }

  return {
    validEvents,
    invalidRecords,
    duplicateInFileCount,
    totalReceived: rawItems.length,
  };
}

/**
 * Resolves the authoritative AlphaPips website timezone from UserSettings.
 */
export async function resolveWebsiteUserTimezone(userId: string): Promise<string> {
  const settings = await db.userSettings.findUnique({
    where: { userId },
    select: { timezone: true },
  });
  return resolveIanaTimezone(settings?.timezone || "UTC");
}

export interface EnqueueJsonImportOptions {
  userId: string;
  filename: string;
  rawJsonText: string;
  storedPayloadPath?: string | null;
}

/**
 * Validates root JSON syntax cleanly and persists a durable queued import job.
 */
export async function enqueueEconomicCalendarJsonImport(
  options: EnqueueJsonImportOptions,
) {
  const rootCheck = parseForexFactoryJsonRoot(options.rawJsonText);
  if (!rootCheck.ok) {
    throw new Error(rootCheck.error);
  }

  const websiteTz = await resolveWebsiteUserTimezone(options.userId);
  const fileSizeBytes = Buffer.byteLength(options.rawJsonText, "utf8");

  const job = await db.economicCalendarImportBatch.create({
    data: {
      userId: options.userId,
      title: options.filename,
      jobType: "json",
      filename: options.filename,
      fileSizeBytes,
      storedPayloadPath: options.storedPayloadPath ?? null,
      rawPayloadJson: options.rawJsonText,
      sourceTimezone: websiteTz,
      timezoneConfirmed: true,
      status: "queued",
      stage: "file_received",
      progressPct: 10,
      totalCount: rootCheck.items.length,
      processedCount: 0,
      importedCount: 0,
      updatedCount: 0,
      duplicateCount: 0,
      skippedCount: 0,
      invalidCount: 0,
      extractedCount: rootCheck.items.length,
    },
  });

  return job;
}

async function updateJobProgress(
  batchId: string,
  data: Record<string, unknown>,
) {
  await db.economicCalendarImportBatch.update({
    where: { id: batchId },
    data: {
      ...data,
      leaseExpiresAt: new Date(Date.now() + LEASE_DURATION_MS),
    },
  });
}

/**
 * Executes a single durable Forex Factory JSON import job with optimistic lease locking,
 * chunked progress persistence, duplicate protection, and Daily News Alert integration.
 */
export async function processEconomicCalendarImportJob(
  batchId: string,
): Promise<{
  processed: boolean;
  status: string;
  importedCount: number;
  updatedCount: number;
  duplicateCount: number;
  invalidCount: number;
}> {
  const now = new Date();
  const claimed = await db.economicCalendarImportBatch.updateMany({
    where: {
      id: batchId,
      jobType: "json",
      status: { in: ["queued", "validating", "processing"] },
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    data: {
      status: "validating",
      stage: "validating_json",
      progressPct: 15,
      attempts: { increment: 1 },
      leaseExpiresAt: new Date(Date.now() + LEASE_DURATION_MS),
      startedAt: now,
    },
  });

  if (claimed.count === 0) {
    const existing = await db.economicCalendarImportBatch.findUnique({
      where: { id: batchId },
      select: {
        status: true,
        importedCount: true,
        updatedCount: true,
        duplicateCount: true,
        invalidCount: true,
      },
    });
    return {
      processed: false,
      status: existing?.status || "skipped",
      importedCount: existing?.importedCount ?? 0,
      updatedCount: existing?.updatedCount ?? 0,
      duplicateCount: existing?.duplicateCount ?? 0,
      invalidCount: existing?.invalidCount ?? 0,
    };
  }

  const batch = await db.economicCalendarImportBatch.findUnique({
    where: { id: batchId },
  });

  if (!batch) {
    return {
      processed: false,
      status: "failed",
      importedCount: 0,
      updatedCount: 0,
      duplicateCount: 0,
      invalidCount: 0,
    };
  }

  try {
    if (!batch.rawPayloadJson) {
      throw new Error("Durable JSON payload is missing for this import job.");
    }

    const root = parseForexFactoryJsonRoot(batch.rawPayloadJson);
    if (!root.ok) {
      await db.economicCalendarImportBatch.update({
        where: { id: batch.id },
        data: {
          status: "failed",
          stage: "failed",
          progressPct: 100,
          errorsJson: JSON.stringify([{ index: -1, reason: root.error }]),
          resultSummary: root.error,
          finishedAt: new Date(),
          leaseExpiresAt: null,
        },
      });
      return {
        processed: true,
        status: "failed",
        importedCount: 0,
        updatedCount: 0,
        duplicateCount: 0,
        invalidCount: 0,
      };
    }

    await updateJobProgress(batch.id, {
      stage: "validating_events",
      progressPct: 30,
      totalCount: root.items.length,
    });

    const parsed = validateAndNormalizeForexFactoryEvents(root.items);

    await updateJobProgress(batch.id, {
      stage: "normalizing_timezones",
      progressPct: 45,
      invalidCount: parsed.invalidRecords.length,
    });

    await updateJobProgress(batch.id, {
      status: "processing",
      stage: "checking_duplicates",
      progressPct: 55,
    });

    const websiteTz = await resolveWebsiteUserTimezone(batch.userId);
    const totalToProcess = parsed.validEvents.length;
    let importedCount = 0;
    let updatedCount = 0;
    let dbDuplicateCount = 0;
    let processedValid = 0;

    if (totalToProcess === 0 && parsed.invalidRecords.length > 0) {
      const summary = `0 imported, ${parsed.invalidRecords.length} invalid record(s). Import failed validation.`;
      await db.economicCalendarImportBatch.update({
        where: { id: batch.id },
        data: {
          status: "failed",
          stage: "failed",
          progressPct: 100,
          processedCount: parsed.totalReceived,
          importedCount: 0,
          updatedCount: 0,
          duplicateCount: parsed.duplicateInFileCount,
          skippedCount: parsed.invalidRecords.length + parsed.duplicateInFileCount,
          invalidCount: parsed.invalidRecords.length,
          errorsJson: JSON.stringify(parsed.invalidRecords),
          resultSummary: summary,
          finishedAt: new Date(),
          leaseExpiresAt: null,
        },
      });
      return {
        processed: true,
        status: "failed",
        importedCount: 0,
        updatedCount: 0,
        duplicateCount: parsed.duplicateInFileCount,
        invalidCount: parsed.invalidRecords.length,
      };
    }

    await updateJobProgress(batch.id, {
      stage: "importing_events",
      progressPct: 60,
    });

    for (let offset = 0; offset < parsed.validEvents.length; offset += CHUNK_SIZE) {
      const chunk = parsed.validEvents.slice(offset, offset + CHUNK_SIZE);
      const chunkDedupKeys = chunk.map((ev) =>
        buildForexFactoryDedupKey(batch.userId, ev.utcDate, ev.currency, ev.title),
      );
      const chunkDates = chunk.map((ev) => ev.utcDate);

      const existingRows = await db.economicCalendarEvent.findMany({
        where: {
          userId: batch.userId,
          OR: [
            { dedupKey: { in: chunkDedupKeys } },
            { scheduledAtUtc: { in: chunkDates } },
          ],
        },
      });

      const byDedup = new Map<string, (typeof existingRows)[number]>();
      const byInstantKey = new Map<string, (typeof existingRows)[number]>();
      for (const row of existingRows) {
        if (row.dedupKey) byDedup.set(row.dedupKey, row);
        if (row.scheduledAtUtc) {
          byInstantKey.set(
            `${row.scheduledAtUtc.toISOString()}:${row.currency.toUpperCase()}:${row.normalizedTitle}`,
            row,
          );
        }
      }

      const toCreate: Array<{
        userId: string;
        batchId: string;
        eventDate: string;
        eventTime: string;
        sourceTimezone: string;
        scheduledAtUtc: Date;
        isAllDay: boolean;
        isTentative: boolean;
        currency: string;
        impact: string;
        title: string;
        normalizedTitle: string;
        actual: string | null;
        forecast: string | null;
        previous: string | null;
        sourceTimestamp: string;
        sourceOffset: string;
        source: string;
        confidence: number;
        warningsJson: string;
        isConfirmed: boolean;
        isManuallyEdited: boolean;
        dedupKey: string;
      }> = [];
      const toUpdate: Array<{
        id: string;
        data: {
          forecast: string | null;
          previous: string | null;
          actual: string | null;
          isConfirmed: boolean;
          sourceTimestamp: string | null;
          sourceOffset: string | null;
        };
      }> = [];

      for (let i = 0; i < chunk.length; i++) {
        const ev = chunk[i];
        const dedupKey = chunkDedupKeys[i];
        const instantKey = `${ev.utcDate.toISOString()}:${ev.currency}:${ev.normalizedTitle}`;
        const existing = byDedup.get(dedupKey) ?? byInstantKey.get(instantKey) ?? null;

        if (existing) {
          const nextForecast =
            ev.forecast && ev.forecast !== existing.forecast && !existing.isManuallyEdited
              ? ev.forecast
              : !existing.forecast && ev.forecast
                ? ev.forecast
                : existing.forecast;
          const nextPrevious =
            ev.previous && ev.previous !== existing.previous && !existing.isManuallyEdited
              ? ev.previous
              : !existing.previous && ev.previous
                ? ev.previous
                : existing.previous;
          const nextActual =
            ev.actual && ev.actual !== existing.actual && !existing.isManuallyEdited
              ? ev.actual
              : !existing.actual && ev.actual
                ? ev.actual
                : existing.actual;

          const hasValueChange =
            nextForecast !== existing.forecast ||
            nextPrevious !== existing.previous ||
            nextActual !== existing.actual ||
            !existing.isConfirmed;

          if (hasValueChange) {
            toUpdate.push({
              id: existing.id,
              data: {
                forecast: nextForecast,
                previous: nextPrevious,
                actual: nextActual,
                isConfirmed: true,
                sourceTimestamp: existing.sourceTimestamp || ev.sourceTimestamp,
                sourceOffset: existing.sourceOffset || ev.sourceOffset,
              },
            });
            updatedCount++;
          } else {
            dbDuplicateCount++;
          }
        } else {
          toCreate.push({
            userId: batch.userId,
            batchId: batch.id,
            eventDate: ev.utcEventDate,
            eventTime: ev.utcEventTime,
            sourceTimezone: "UTC",
            scheduledAtUtc: ev.utcDate,
            isAllDay: false,
            isTentative: false,
            currency: ev.currency,
            impact: ev.impact,
            title: ev.title,
            normalizedTitle: ev.normalizedTitle,
            actual: ev.actual,
            forecast: ev.forecast,
            previous: ev.previous,
            sourceTimestamp: ev.sourceTimestamp,
            sourceOffset: ev.sourceOffset,
            source: "forex_factory_json",
            confidence: 1,
            warningsJson: "[]",
            isConfirmed: true,
            isManuallyEdited: false,
            dedupKey,
          });
          importedCount++;
        }
        processedValid++;
      }

      const txOps: any[] = [];
      if (toCreate.length > 0) {
        txOps.push(db.economicCalendarEvent.createMany({ data: toCreate }));
      }
      for (const upd of toUpdate) {
        txOps.push(db.economicCalendarEvent.update({ where: { id: upd.id }, data: upd.data }));
      }
      if (txOps.length > 0) {
        await db.$transaction(txOps);
      }

      const pct = Math.min(
        92,
        60 + Math.round((processedValid / Math.max(1, totalToProcess)) * 32),
      );
      await updateJobProgress(batch.id, {
        processedCount: processedValid + parsed.invalidRecords.length + parsed.duplicateInFileCount,
        importedCount,
        updatedCount,
        duplicateCount: parsed.duplicateInFileCount + dbDuplicateCount,
        skippedCount: dbDuplicateCount + parsed.duplicateInFileCount + parsed.invalidRecords.length,
        progressPct: pct,
      });
    }

    await updateJobProgress(batch.id, {
      stage: "finalizing",
      progressPct: 95,
      sourceTimezone: websiteTz,
    });

    const totalDuplicates = parsed.duplicateInFileCount + dbDuplicateCount;
    const totalInvalid = parsed.invalidRecords.length;
    const totalSkipped = totalDuplicates + totalInvalid;
    const finalStatus = totalInvalid > 0 ? "completed_with_warnings" : "completed";

    const parts: string[] = [
      `${importedCount} imported`,
      ...(updatedCount > 0 ? [`${updatedCount} updated`] : []),
      ...(totalDuplicates > 0 ? [`${totalDuplicates} duplicate(s) skipped`] : []),
      ...(totalInvalid > 0 ? [`${totalInvalid} invalid record(s) skipped`] : []),
    ];
    const resultSummary = `${parsed.totalReceived} events processed: ${parts.join(", ")}.`;

    await db.economicCalendarImportBatch.update({
      where: { id: batch.id },
      data: {
        status: finalStatus,
        stage: finalStatus,
        progressPct: 100,
        totalCount: parsed.totalReceived,
        processedCount: parsed.totalReceived,
        importedCount,
        updatedCount,
        duplicateCount: totalDuplicates,
        skippedCount: totalSkipped,
        invalidCount: totalInvalid,
        confirmedCount: importedCount + updatedCount,
        confirmedAt: new Date(),
        finishedAt: new Date(),
        leaseExpiresAt: null,
        errorsJson: JSON.stringify(parsed.invalidRecords),
        resultSummary,
      },
    });

    if (importedCount > 0 || updatedCount > 0) {
      await processDailyEconomicNewsAlerts({
        scopedUserId: batch.userId,
        isCatchUpTrigger: true,
      }).catch(() => {});
    }

    return {
      processed: true,
      status: finalStatus,
      importedCount,
      updatedCount,
      duplicateCount: totalDuplicates,
      invalidCount: totalInvalid,
    };
  } catch (err: any) {
    const errMsg = err?.message || "Unexpected JSON import failure.";
    await db.economicCalendarImportBatch
      .update({
        where: { id: batch.id },
        data: {
          status: "failed",
          stage: "failed",
          progressPct: 100,
          errorsJson: JSON.stringify([{ index: -1, reason: errMsg }]),
          resultSummary: errMsg,
          finishedAt: new Date(),
          leaseExpiresAt: null,
        },
      })
      .catch(() => {});
    return {
      processed: true,
      status: "failed",
      importedCount: 0,
      updatedCount: 0,
      duplicateCount: 0,
      invalidCount: 0,
    };
  }
}

/**
 * Worker runner for queued or stale-lease JSON import jobs (used by cron `/api/telegram/worker`).
 */
export async function processDueEconomicCalendarImportJobs(
  limit = 5,
  scopedUserId?: string,
) {
  const now = new Date();
  const candidates = await db.economicCalendarImportBatch.findMany({
    where: {
      ...(scopedUserId ? { userId: scopedUserId } : {}),
      jobType: "json",
      status: { in: ["queued", "validating", "processing"] },
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true },
  });

  let processedCount = 0;
  for (const job of candidates) {
    const res = await processEconomicCalendarImportJob(job.id);
    if (res.processed) processedCount++;
  }
  return { claimed: candidates.length, processed: processedCount };
}

export interface BulkDeleteEconomicEventsInput {
  userId: string;
  mode: "selected" | "all";
  confirm: boolean;
  ids?: string[];
}

export interface BulkDeleteEconomicEventsResult {
  mode: "selected" | "all";
  deletedCount: number;
}

/**
 * Transaction-safe, strictly user-scoped economic calendar event deletion.
 * Preserves import job history (`EconomicCalendarImportBatch`), stored files, trades, Prop Challenges,
 * and Telegram delivery/alert history (`TelegramNewsAlertDelivery`).
 */
export async function deleteEconomicCalendarEvents(
  input: BulkDeleteEconomicEventsInput,
): Promise<BulkDeleteEconomicEventsResult> {
  if (input.confirm !== true) {
    throw new Error("Explicit confirmation is required before deleting economic calendar events.");
  }

  if (input.mode === "all") {
    const res = await db.$transaction(async (tx) => {
      return tx.economicCalendarEvent.deleteMany({
        where: { userId: input.userId },
      });
    });
    return { mode: "all", deletedCount: res.count };
  }

  const cleanIds = Array.from(
    new Set(
      (input.ids || [])
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ).slice(0, MAX_FF_JSON_EVENTS);

  if (cleanIds.length === 0) {
    throw new Error("No valid event IDs provided for selected deletion.");
  }

  const deletedCount = await db.$transaction(async (tx) => {
    // Verify strict ownership before deleting
    const owned = await tx.economicCalendarEvent.findMany({
      where: {
        userId: input.userId,
        id: { in: cleanIds },
      },
      select: { id: true },
    });

    if (owned.length === 0) {
      throw new Error("No matching economic calendar events owned by your account were found.");
    }

    const res = await tx.economicCalendarEvent.deleteMany({
      where: {
        userId: input.userId,
        id: { in: owned.map((o) => o.id) },
      },
    });
    return res.count;
  });

  return { mode: "selected", deletedCount };
}
