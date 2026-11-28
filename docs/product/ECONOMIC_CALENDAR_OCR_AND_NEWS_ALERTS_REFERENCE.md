# AlphaPips — Economic Calendar OCR & Daily News Alerts Reference

**Engines:** `src/lib/economic-calendar-ocr.ts` · `src/lib/economic-calendar.ts` · `src/lib/telegram/news-alert-scheduler.ts`  
**APIs:** `/api/economic-calendar/*` · `/api/telegram/news-alerts`

---

## 1. Screenshot-Based OCR Import Workflow

AlphaPips never injects static or synthetic economic events. Every event originates from either user-reviewed screenshot OCR or manual entry:

1. **Upload & Validation (`POST /api/economic-calendar/batches`)**:
   - Validates binary magic bytes (`validateScreenshotMagicBytes` — PNG, JPEG, WEBP, GIF) and stores originals in Supabase Storage (`EconomicCalendarScreenshot`).
   - Creates `EconomicCalendarImportBatch`.
2. **Preprocessing & OCR (`src/lib/economic-calendar-ocr.ts`)**:
   - Uses `sharp` for image preprocessing and `tesseract.js` (`createWorker`) for text extraction.
   - Performs pixel-level RGB/HSV impact badge detection (`high`, `medium`, `low`, `holiday`, `unknown`), currency normalization (`CURRENCY_OCR_CORRECTIONS`), date/time parsing, and `actual` / `forecast` / `previous` extraction.
   - Assigns per-row `confidence` (`0..1`) and `warnings[]`.
3. **Human Review, Deduplication & Confirmation (`PATCH /api/economic-calendar/batches/[id]`)**:
   - Users review and correct extracted drafts in the Trading Calendar modal, check `dedupKey` (`buildEconomicEventDedupKey`), and explicitly confirm import into `EconomicCalendarEvent` (`isConfirmed: true`, `isManuallyEdited` tracked cleanly while original `EconomicCalendarScreenshot` raw OCR text remains separated).
4. **Timezone & DST Display (`src/lib/economic-calendar.ts`)**:
   - Converts `sourceTimezone` + `eventDate` + `eventTime` to `scheduledAtUtc` using IANA `Intl.DateTimeFormat` offset calculation (`getTimezoneOffsetMinutes`) honoring Daylight Saving Time across `America/New_York`, `Europe/London`, `UTC`, `Europe/Berlin`, `Asia/Tokyo`, `Asia/Singapore`, and `Australia/Sydney`.

---

## 2. Daily Major Economic News Telegram Alerts

- **Preferences (`TelegramNewsAlertSettings`)**: User configures `enabled`, `sendTime`, `timezone`, target `impactsJson`, `currenciesJson`, and `skipIfNoEvents`.
- **Execution (`processDailyEconomicNewsAlerts`)**: Triggered by `/api/telegram/worker` (or manual test via `/api/telegram/news-alerts`), queries confirmed `EconomicCalendarEvent` records for the user's local date, formats the digest, records `TelegramNewsAlertDelivery` (`localDate`, `idempotencyKey`, `isCatchUp`) to prevent duplicate daily sends, and supports catch-up if a scheduled window was missed.
