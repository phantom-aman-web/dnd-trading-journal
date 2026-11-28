# AlphaPips — Background Jobs & Scheduling Reference

**Worker Endpoint:** `/api/telegram/worker` (`src/app/api/telegram/worker/route.ts`)  
**Engines:** `src/lib/telegram/delivery-engine.ts` · `src/lib/telegram/news-alert-scheduler.ts` · `src/lib/telegram/reminder-scheduler.ts`

---

## 1. Worker Authentication & Execution Bounds

- Supports external cron/scheduler invocation (`GET` / `POST /api/telegram/worker`, `maxDuration = 30` seconds).
- **Auth**: Validates `Authorization: Bearer <CRON_SECRET>` (Vercel Cron) or `TELEGRAM_WORKER_SECRET` (`x-worker-secret` / Bearer) using constant-time `crypto.timingSafeEqual()`, or authenticated user session (`getSessionUser()`) scoped to that user.
- **Security Guard**: Explicitly rejects query-string secrets (`?secret=`, `?token=`, `?worker_secret=`) with `HTTP 401`.

---

## 2. Telegram Outbox Queue (`TelegramDelivery`)

- **Optimistic Lease Locking**: `processDueJobs(batchSize, scopedUserId?)` claims due `pending` jobs (`scheduledFor <= now`) or stale `processing` leases (`leaseExpiresAt <= now`) atomically via `updateMany`, setting a 5-minute `leaseExpiresAt`.
- **Execution Time Budget**: `MAX_BATCH_EXECUTION_MS = 20000` ensures serverless invocations yield remaining jobs cleanly before the 30s timeout.
- **Retries & Exponential Backoff**: Retryable `TelegramApiError` or network errors reschedule `status: "pending"` using `2^(attempts) * 15` seconds (or Telegram `retryAfterSeconds`) up to `maxAttempts = 5`, then mark `status: "failed"` (`TelegramTradePost.status` synced accordingly).
- **Idempotency Keys**:
  - Standard trade publish: `pub:trade:<id>:publish`
  - Embedded custom trade publish: `pub:trade:<id>:custom:<telegramRequestId>`
  - Overdue hourly reminders: `rem:task:<id>:overdue:<hourBucket>`

---

## 3. Daily News Alerts & Task Reminders

- **Economic News Alerts (`processDailyEconomicNewsAlerts`)**: Evaluates each user's `TelegramNewsAlertSettings` (`sendTime`, `timezone`, `impactsJson`, `currenciesJson`, `skipIfNoEvents`), queries only confirmed `EconomicCalendarEvent` rows for that local date, deduplicates via `TelegramNewsAlertDelivery` (`localDate` + `idempotencyKey`), and supports catch-up delivery (`isCatchUp`).
- **Trading To-Do Reminders (`reminder-scheduler.ts` + `delivery-engine.ts`)**: Dispatches private Telegram messages with inline interactive buttons (*Mark Complete*, *Snooze 15m*, *Snooze 1h*) handled by `/api/telegram/webhook` (`TelegramWebhookUpdate` deduplication).

---

## 4. Storage Cleanup Queue (`StorageCleanupJob`)

- Failed external Supabase object deletions encountered during `deleteAllUserData()` (`src/lib/user-data-deletion.ts`) are persisted in `StorageCleanupJob` (`storedPath`, `attempts`, `lastError`, `status`) so storage objects can be retried cleanly.
