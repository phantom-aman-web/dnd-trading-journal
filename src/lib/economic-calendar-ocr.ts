/**
 * AlphaPips — Economic Calendar OCR Importer Engine
 * Processes Forex Factory weekly/daily calendar screenshots using Tesseract.js OCR
 * paired with Sharp image preprocessing & pixel-color RGB/HSV impact badge detection.
 */

import sharp from "sharp";
import { createWorker } from "tesseract.js";
import path from "path";
import fs from "fs";
import {
  buildEconomicEventDedupKey,
  localDateTimeToUtc,
  normalizeEventTitle,
  type EconomicImpact,
} from "./economic-calendar";

export interface ExtractedEconomicEventDraft {
  tempId: string;
  eventDate: string; // YYYY-MM-DD
  eventTime: string; // HH:mm | "All Day" | "Tentative"
  sourceTimezone: string;
  scheduledAtUtc: string | null;
  isAllDay: boolean;
  isTentative: boolean;
  currency: string;
  impact: EconomicImpact;
  title: string;
  normalizedTitle: string;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  confidence: number; // 0..1
  warnings: string[];
  rawLine: string;
}

export interface ScreenshotOcrResult {
  detectedDate: string | null;
  detectedTimezone: string | null;
  ocrStatus: "completed" | "failed";
  ocrConfidence: number;
  rawOcrText: string;
  events: ExtractedEconomicEventDraft[];
  warnings: string[];
  errorMessage?: string;
}

export interface ImageValidationResult {
  valid: boolean;
  mimeType: string | null;
  error?: string;
}

const VALID_CURRENCIES = new Set([
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "CAD",
  "AUD",
  "CHF",
  "NZD",
  "CNY",
]);

const CURRENCY_OCR_CORRECTIONS: Record<string, string> = {
  USO: "USD",
  US0: "USD",
  U5D: "USD",
  EUP: "EUR",
  G8P: "GBP",
  "JP¥": "JPY",
  JPV: "JPY",
  CA0: "CAD",
  AU0: "AUD",
};

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

/**
 * Validates uploaded image buffers via binary magic signatures (not just file extensions).
 */
export function validateScreenshotMagicBytes(buf: Buffer): ImageValidationResult {
  if (!buf || buf.length < 12) {
    return { valid: false, mimeType: null, error: "File is empty or corrupted." };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { valid: true, mimeType: "image/png" };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, mimeType: "image/jpeg" };
  }
  // WEBP: RIFF....WEBP
  if (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { valid: true, mimeType: "image/webp" };
  }
  // GIF: GIF87a / GIF89a
  const gifHdr = buf.toString("ascii", 0, 6);
  if (gifHdr === "GIF87a" || gifHdr === "GIF89a") {
    return { valid: true, mimeType: "image/gif" };
  }

  return {
    valid: false,
    mimeType: null,
    error: "Unsupported or corrupted image signature. Upload a valid PNG, JPG, or WEBP screenshot.",
  };
}

/**
 * Classifies an RGB pixel triple into Forex Factory impact folder colors.
 */
export function classifyRgbImpactColor(
  r: number,
  g: number,
  b: number,
): EconomicImpact | null {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  // Ignore near-white backgrounds or near-black text pixels
  if (max > 240 && min > 235) return null;
  if (max < 55 && delta < 25) return null;

  // Compute HSV hue (0..360) and saturation (0..1)
  const sat = max === 0 ? 0 : delta / max;
  let hue = 0;
  if (delta > 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
    if (hue < 0) hue += 360;
  }

  // Grey folder icon (Holiday / non-economic): low saturation mid-tone grey
  if (sat < 0.16 && max >= 95 && max <= 210) {
    return "holiday";
  }

  if (sat >= 0.35 && max >= 120) {
    // Red (high impact): hue near 0/360
    if (hue <= 14 || hue >= 340) return "high";
    // Orange (medium impact): hue ~15..39
    if (hue > 14 && hue <= 39) return "medium";
    // Yellow (low impact): hue ~40..68
    if (hue > 39 && hue <= 68) return "low";
  }

  return null;
}

/**
 * Samples pixel band along a horizontal OCR line in the original color screenshot
 * to detect Forex Factory red/orange/yellow/grey impact badges without guessing.
 */
async function detectRowImpactFromColorBuffer(
  rawRgb: Buffer,
  width: number,
  height: number,
  channels: number,
  yTopOrig: number,
  yBottomOrig: number,
  xMaxSearchOrig: number,
): Promise<EconomicImpact> {
  const y0 = Math.max(0, Math.floor(yTopOrig) - 2);
  const y1 = Math.min(height - 1, Math.ceil(yBottomOrig) + 2);
  const x0 = 0;
  const x1 = Math.min(width - 1, Math.max(20, Math.ceil(xMaxSearchOrig)));

  const votes: Record<EconomicImpact, number> = {
    high: 0,
    medium: 0,
    low: 0,
    holiday: 0,
    unknown: 0,
  };

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const offset = (y * width + x) * channels;
      const r = rawRgb[offset];
      const g = rawRgb[offset + 1];
      const b = rawRgb[offset + 2];
      const cls = classifyRgbImpactColor(r, g, b);
      if (cls) votes[cls]++;
    }
  }

  // Prefer high > medium > low > holiday when clear badge cluster >= 8 pixels exists
  const ranked: Array<{ impact: EconomicImpact; count: number }> = [
    { impact: "high", count: votes.high },
    { impact: "medium", count: votes.medium },
    { impact: "low", count: votes.low },
    { impact: "holiday", count: votes.holiday },
  ];
  ranked.sort((a, b) => b.count - a.count);

  if (ranked[0].count >= 8) {
    return ranked[0].impact;
  }
  return "unknown";
}

/**
 * Parses a Forex Factory date header token (e.g. "Mon Nov 30", "Tue, Dec 1", "2026-11-30")
 * into ISO YYYY-MM-DD using referenceYear as fallback when year is omitted.
 */
export function parseForexFactoryDateHeader(
  lineText: string,
  referenceYear = new Date().getUTCFullYear(),
): string | null {
  const clean = lineText.trim();
  const isoMatch = clean.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  const monthFirst = clean.match(
    /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*[,\s]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:[,\s]+(20\d{2}))?\b/i,
  ) ||
    clean.match(
      /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:[,\s]+(20\d{2}))?$/i,
    );

  if (monthFirst) {
    const monKey = monthFirst[1].toLowerCase();
    const mon = MONTH_MAP[monKey];
    const day = Number(monthFirst[2]);
    const year = monthFirst[3] ? Number(monthFirst[3]) : referenceYear;
    if (mon && day >= 1 && day <= 31) {
      return `${year}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  return null;
}

/**
 * Parses Forex Factory time strings (`8:30am`, `12:00pm`, `14:30`, `All Day`, `Tentative`).
 */
export function normalizeEventTimeToken(raw: string): {
  time: string;
  isAllDay: boolean;
  isTentative: boolean;
} | null {
  const t = raw.trim().toLowerCase();
  if (!t) return null;
  if (t === "all day" || t === "allday") {
    return { time: "All Day", isAllDay: true, isTentative: false };
  }
  if (t === "tentative") {
    return { time: "Tentative", isAllDay: false, isTentative: true };
  }

  // 12-hour format e.g. 8:30am, 12:15pm, 10am
  const ampm = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (ampm) {
    let hh = Number(ampm[1]);
    const mm = Number(ampm[2] ?? "0");
    const mer = ampm[3].toLowerCase();
    if (hh < 1 || hh > 12 || mm < 0 || mm > 59) return null;
    if (mer === "am") {
      if (hh === 12) hh = 0;
    } else {
      if (hh !== 12) hh += 12;
    }
    return {
      time: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
      isAllDay: false,
      isTentative: false,
    };
  }

  // 24-hour format e.g. 08:30 or 14:45
  const h24 = t.match(/^(\d{1,2}):(\d{2})$/);
  if (h24) {
    const hh = Number(h24[1]);
    const mm = Number(h24[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return {
        time: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
        isAllDay: false,
        isTentative: false,
      };
    }
  }

  return null;
}

export function detectTimezoneFromOcrText(text: string): string | null {
  const lower = text.toLowerCase();
  if (/\b(edt|est|new york|nyc|america\/new_york)\b/i.test(lower)) return "America/New_York";
  if (/\b(bst|london|europe\/london)\b/i.test(lower)) return "Europe/London";
  if (/\b(cest|cet|berlin|frankfurt)\b/i.test(lower)) return "Europe/Berlin";
  if (/\b(jst|tokyo)\b/i.test(lower)) return "Asia/Tokyo";
  if (/\b(utc|gmt)\b/i.test(lower)) return "UTC";
  return null;
}

/**
 * Checks whether a trailing OCR token looks like an economic data readout
 * (`2.8%`, `175K`, `-0.3%`, `52.4`, `1.2B`, `4.75%`). Never matches ordinary title words.
 */
function isEconomicMetricToken(tok: string): boolean {
  return /^[+-]?\d+(?:[.,]\d+)?(?:[%KMBTkmbt]|bps)?$/.test(tok.trim());
}

/**
 * Parses plain OCR lines into structured economic event drafts (used both by real Tesseract OCR
 * and directly testable on extracted text rows).
 */
export function parseForexFactoryOcrLines(
  lines: Array<{
    text: string;
    confidence?: number;
    impactFromColor?: EconomicImpact;
  }>,
  options: {
    defaultDate?: string | null;
    sourceTimezone?: string;
    referenceYear?: number;
  } = {},
): {
  detectedDate: string | null;
  detectedTimezone: string | null;
  events: ExtractedEconomicEventDraft[];
  warnings: string[];
} {
  const rawAll = lines.map((l) => l.text).join("\n");
  const detectedTimezone = detectTimezoneFromOcrText(rawAll);
  const effectiveTimezone = options.sourceTimezone || detectedTimezone || "America/New_York";
  const warnings: string[] = [];

  let currentDate = options.defaultDate || null;
  let firstDetectedDate: string | null = null;
  let lastTime: { time: string; isAllDay: boolean; isTentative: boolean } | null = null;
  const events: ExtractedEconomicEventDraft[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineObj = lines[i];
    const text = lineObj.text.replace(/[|•·]+/g, " ").replace(/\s+/g, " ").trim();
    if (!text) continue;

    // 1. Check if line is or begins with a Date header
    const maybeDate = parseForexFactoryDateHeader(text, options.referenceYear);
    if (maybeDate) {
      currentDate = maybeDate;
      if (!firstDetectedDate) firstDetectedDate = maybeDate;
      // If line contains ONLY the date header (no currency), move to next line
      const hasCurrency = text.split(/\s+/).some((w) => {
        const up = w.toUpperCase();
        return VALID_CURRENCIES.has(up) || Boolean(CURRENCY_OCR_CORRECTIONS[up]);
      });
      if (!hasCurrency) {
        lastTime = null;
        continue;
      }
    }

    // 2. Skip table column headers / navigation chrome
    if (/^(date|time|currency|impact|actual|forecast|previous|calendar|up next)/i.test(text)) {
      continue;
    }

    const tokens = text.split(/\s+/);
    let currencyIndex = -1;
    let currency = "";
    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const cleaned = tokens[tIdx].replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      if (VALID_CURRENCIES.has(cleaned)) {
        currencyIndex = tIdx;
        currency = cleaned;
        break;
      }
      if (CURRENCY_OCR_CORRECTIONS[cleaned]) {
        currencyIndex = tIdx;
        currency = CURRENCY_OCR_CORRECTIONS[cleaned];
        break;
      }
    }

    if (currencyIndex === -1) {
      continue;
    }

    // 3. Parse time from tokens preceding currency (or inherited from previous Forex Factory row)
    const rowWarnings: string[] = [];
    const prefix = tokens.slice(0, currencyIndex).join(" ").trim();
    let parsedTime = normalizeEventTimeToken(prefix);
    if (!parsedTime) {
      // Check two-word prefix like "All Day" or trailing time token right before currency
      const lastTwo = tokens.slice(Math.max(0, currencyIndex - 2), currencyIndex).join(" ");
      const lastOne = tokens[currencyIndex - 1] || "";
      parsedTime =
        normalizeEventTimeToken(lastTwo) ||
        normalizeEventTimeToken(lastOne);
    }
    if (!parsedTime && lastTime) {
      parsedTime = lastTime;
    } else if (!parsedTime) {
      parsedTime = { time: "Tentative", isAllDay: false, isTentative: true };
      rowWarnings.push("Event time could not be parsed cleanly — marked Tentative for review.");
    } else {
      lastTime = parsedTime;
    }

    // 4. Determine event date
    let eventDate = currentDate;
    if (!eventDate) {
      eventDate = new Date().toISOString().slice(0, 10);
      rowWarnings.push("Date header missing — verify or set the event date.");
    }

    // 5. Split tokens after currency into [title words] + up to 3 numeric/metric columns (Actual, Forecast, Previous)
    const afterCurrency = tokens.slice(currencyIndex + 1);
    const trailingMetrics: string[] = [];
    while (afterCurrency.length > 0 && trailingMetrics.length < 3) {
      const candidate = afterCurrency[afterCurrency.length - 1];
      if (isEconomicMetricToken(candidate)) {
        trailingMetrics.unshift(afterCurrency.pop()!);
      } else {
        break;
      }
    }

    const title = afterCurrency.join(" ").trim();
    if (!title || title.length < 2) {
      continue;
    }

    // Map trailing metric columns cleanly; never invent zeros when missing
    let actual: string | null = null;
    let forecast: string | null = null;
    let previous: string | null = null;
    if (trailingMetrics.length === 3) {
      [actual, forecast, previous] = trailingMetrics;
    } else if (trailingMetrics.length === 2) {
      [forecast, previous] = trailingMetrics;
    } else if (trailingMetrics.length === 1) {
      [previous] = trailingMetrics;
    }

    const impact: EconomicImpact = lineObj.impactFromColor || "unknown";
    if (impact === "unknown") {
      rowWarnings.push("Impact severity not visually verified — please confirm High / Medium / Low.");
    }

    const lineConf =
      typeof lineObj.confidence === "number"
        ? Math.max(0, Math.min(1, lineObj.confidence > 1 ? lineObj.confidence / 100 : lineObj.confidence))
        : 0.75;
    if (lineConf < 0.6) {
      rowWarnings.push("Low OCR confidence — double check title and values.");
    }

    const scheduledAtUtcDate =
      !parsedTime.isAllDay && !parsedTime.isTentative
        ? localDateTimeToUtc(eventDate, parsedTime.time, effectiveTimezone)
        : null;

    events.push({
      tempId: `ocr_${i}_${Math.random().toString(36).slice(2, 8)}`,
      eventDate,
      eventTime: parsedTime.time,
      sourceTimezone: effectiveTimezone,
      scheduledAtUtc: scheduledAtUtcDate ? scheduledAtUtcDate.toISOString() : null,
      isAllDay: parsedTime.isAllDay,
      isTentative: parsedTime.isTentative,
      currency,
      impact,
      title,
      normalizedTitle: normalizeEventTitle(title),
      actual,
      forecast,
      previous,
      confidence: Number(lineConf.toFixed(2)),
      warnings: rowWarnings,
      rawLine: text,
    });
  }

  if (events.length === 0) {
    warnings.push("No structured Forex Factory event rows were detected. You can add or correct rows manually or upload a sharper crop.");
  }

  return {
    detectedDate: firstDetectedDate || options.defaultDate || null,
    detectedTimezone,
    events,
    warnings,
  };
}

/**
 * Resolves worker script path cleanly across Next.js / Bun / Node runtimes.
 */
function resolveTesseractWorkerOptions() {
  const opts: Record<string, unknown> = {};
  try {
    const workerCandidate = path.resolve(
      process.cwd(),
      "node_modules/tesseract.js/src/worker-script/node/index.js",
    );
    if (fs.existsSync(workerCandidate)) {
      opts.workerPath = workerCandidate;
    }
    const coreCandidate = path.resolve(
      process.cwd(),
      "node_modules/tesseract.js-core/tesseract-core-simd.wasm.js",
    );
    if (fs.existsSync(coreCandidate)) {
      opts.corePath = coreCandidate;
    }
    const cacheDir = path.resolve(process.cwd(), ".cache/tesseract");
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
    opts.cachePath = cacheDir;
  } catch {
    // Fallback to tesseract.js defaults
  }
  return opts;
}

/**
 * Full screenshot OCR pipeline:
 * 1. Decodes original RGB buffer with `sharp` for accurate color-badge detection.
 * 2. Preprocesses grayscale normalized upscaled buffer for optimal Tesseract text accuracy.
 * 3. Runs real Tesseract.js OCR (`blocks` + `text`) and merges line bounding boxes with
 *    original-screenshot color sampling to assign High/Medium/Low/Holiday impact safely.
 */
export async function extractCalendarFromScreenshotBuffer(
  imageBuffer: Buffer,
  options: {
    defaultDate?: string | null;
    sourceTimezone?: string;
    referenceYear?: number;
  } = {},
): Promise<ScreenshotOcrResult> {
  const validation = validateScreenshotMagicBytes(imageBuffer);
  if (!validation.valid) {
    return {
      detectedDate: null,
      detectedTimezone: null,
      ocrStatus: "failed",
      ocrConfidence: 0,
      rawOcrText: "",
      events: [],
      warnings: [validation.error || "Invalid image buffer"],
      errorMessage: validation.error,
    };
  }

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    // 1. Decode original color image for impact badge RGB/HSV detection
    const origMeta = await sharp(imageBuffer).metadata();
    const origWidth = origMeta.width || 1000;
    const origHeight = origMeta.height || 600;
    const scale = origWidth < 1400 ? 2 : 1;

    const { data: rawRgb, info: rgbInfo } = await sharp(imageBuffer)
      .ensureAlpha()
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    // 2. Preprocess monochrome high-contrast upscaled PNG for Tesseract
    const preprocessedBuf = await sharp(imageBuffer)
      .resize({
        width: origWidth * scale,
        height: origHeight * scale,
        kernel: sharp.kernel.lanczos3,
      })
      .grayscale()
      .normalize()
      .sharpen({ sigma: 1 })
      .png()
      .toBuffer();

    const workerOpts = resolveTesseractWorkerOptions();
    worker = await createWorker("eng", 1, workerOpts as any);

    const ocrResult = await worker.recognize(
      preprocessedBuf,
      {},
      { text: true, blocks: true },
    );

    const rawText = ocrResult?.data?.text || "";
    const overallConfidence =
      typeof ocrResult?.data?.confidence === "number"
        ? Number((ocrResult.data.confidence / 100).toFixed(2))
        : 0;

    // Collect OCR lines with bounding boxes mapped back onto original RGB coordinates
    const ocrLines: Array<{
      text: string;
      confidence?: number;
      impactFromColor?: EconomicImpact;
    }> = [];

    const blocks = ocrResult?.data?.blocks || [];
    for (const block of blocks) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const lineText = (line.text || "").trim();
          if (!lineText) continue;

          // Detect impact folder color across left-to-middle band on original screenshot
          const yTop = (line.bbox?.y0 ?? 0) / scale;
          const yBottom = (line.bbox?.y1 ?? 0) / scale;

          // Look for currency word x-coordinate to focus impact color search near time..title region
          let searchMaxX = origWidth * 0.55;
          const currencyWord = (line.words || []).find((w) => {
            const c = w.text.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
            return VALID_CURRENCIES.has(c) || Boolean(CURRENCY_OCR_CORRECTIONS[c]);
          });
          if (currencyWord?.bbox) {
            // Forex Factory places impact icon right after Currency column
            const xCurrRight = currencyWord.bbox.x1 / scale;
            searchMaxX = Math.min(origWidth - 1, xCurrRight + Math.max(90, origWidth * 0.12));
          }

          const impactFromColor = await detectRowImpactFromColorBuffer(
            rawRgb,
            rgbInfo.width,
            rgbInfo.height,
            rgbInfo.channels,
            yTop,
            yBottom,
            searchMaxX,
          );

          ocrLines.push({
            text: lineText,
            confidence: line.confidence,
            impactFromColor,
          });
        }
      }
    }

    // Fallback to plain line split if blocks were empty
    if (ocrLines.length === 0 && rawText.trim()) {
      for (const line of rawText.split(/\r?\n/)) {
        if (line.trim()) {
          ocrLines.push({ text: line.trim(), confidence: ocrResult.data.confidence });
        }
      }
    }

    const parsed = parseForexFactoryOcrLines(ocrLines, options);

    return {
      detectedDate: parsed.detectedDate,
      detectedTimezone: parsed.detectedTimezone,
      ocrStatus: "completed",
      ocrConfidence: overallConfidence,
      rawOcrText: rawText,
      events: parsed.events,
      warnings: parsed.warnings,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "OCR processing failed.";
    return {
      detectedDate: null,
      detectedTimezone: null,
      ocrStatus: "failed",
      ocrConfidence: 0,
      rawOcrText: "",
      events: [],
      warnings: [`OCR failure: ${message}`],
      errorMessage: message,
    };
  } finally {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
  }
}

export { buildEconomicEventDedupKey };
