# AlphaPips — Authentication & Security Reference

**Core Modules:** `src/lib/auth.ts` · `src/lib/api.ts` · `src/lib/telegram/encryption.ts` · `src/lib/user-data-deletion.ts`

---

## 1. Authentication & Session Lifecycle

- **Password Hashing**: `bcryptjs` (`hashPassword` with cost factor `12`, `verifyPassword`) in `src/lib/auth.ts`.
- **Session Tokens**: HS256-signed JWTs (`jose` `SignJWT` / `jwtVerify`) stored in an `httpOnly` cookie named `dnd_session` with 30-day expiration (`SESSION_MAX_AGE = 60 * 60 * 24 * 30`).
- **Lazy Secret Resolution**: `SESSION_SECRET` is validated lazily at runtime (`>= 32` chars required in `NODE_ENV === "production"`) so `next build` never fails at static build time while production enforces secret presence.
- **Session Revocation**: `DeviceSession` records track active sessions; signing out, password resets, or account deletion invalidate session cookies.

---

## 2. Multi-Tenant Isolation & Authorization

- Every protected API route invokes `requireUser()` before touching application data.
- **Database Scoping**: Every Prisma query filters explicitly by `userId: user.id` (or relation `parent: { userId: user.id }`) — client-provided IDs alone are never trusted.
- **Media & Telegram Scoping**:
  - `POST /api/trades`, `PATCH /api/trades/[id]`, and `PUT /api/telegram/trade-post` intersect requested `selectedMediaIds` against `db.tradeMedia.findMany({ where: { userId: user.id, tradeId, kind: "image" } })`, silently dropping any cross-user or unowned IDs.
  - `GET /api/media/[id]` and `GET /api/economic-calendar/screenshots/[id]` verify `userId` ownership before issuing a 15-minute Supabase signed URL.

---

## 3. Secrets, Encryption & Webhook Security

- **Telegram Bot Tokens**: Encrypted at rest with AES-256-GCM (`encryptBotToken` / `decryptBotToken` in `src/lib/telegram/encryption.ts`) storing `encryptedBotToken`, `botTokenIv`, and `botTokenTag` on `TelegramIntegration`. Tokens are decrypted strictly server-side inside `delivery-engine.ts` and never returned in API JSON responses.
- **Background Worker Auth**: `/api/telegram/worker` verifies `CRON_SECRET` / authorization header before executing cross-user due outbox jobs.
- **HTML Injection Prevention**:
  - `escapeHtml()` escapes substituted trade placeholder values when `parseMode === "HTML"` (`src/lib/telegram/formatter.ts`).
  - Client preview (`renderSafeTelegramHtmlPreview` in `src/components/telegram/telegram-post-composer.tsx`) strips/escapes raw HTML and whitelists only safe Telegram inline tags (`<b>`, `<i>`, `<u>`, `<s>`, `<code>`, `<pre>`, `https://` `<a>`).

---

## 4. Upload & Input Validation

- **Binary Magic-Byte Checks**: Media uploads (`src/app/api/media/route.ts`) and Economic Calendar screenshots (`validateScreenshotMagicBytes` in `src/lib/economic-calendar-ocr.ts`) inspect binary file headers (PNG, JPEG, WEBP, GIF, MP4/WEBM/MOV) rather than trusting MIME headers or file extensions.
- **Size Caps**: `MAX_IMAGE_BYTES = 20 MB`, `MAX_VIDEO_BYTES = 500 MB` (`src/lib/storage.ts`).

---

## 5. Workspace Clear vs. Account Deletion vs. External Records

| Action | Endpoint | Database Impact | Storage & External Impact | Auth Identity |
|---|---|---|---|---|
| **Clear Workspace Data** | `POST /api/clear-data` | Deletes all records in `USER_OWNED_DATA_MANIFEST`; resets `UserSettings` & `NotificationPreferences` | Deletes `TradeMedia`, `EconomicCalendarScreenshot`, `Backup` from Supabase `media` bucket (with `StorageCleanupJob` retry on failure); best-effort Telegram `deleteWebhook` | Preserved (`User`, `LegalAcceptance`, `DeviceSession` kept; user stays logged in) |
| **Delete Account** | `POST /api/delete-account` | Deletes all workspace models + `LegalAcceptance`, `DeviceSession`, `User` | Same Supabase & Telegram webhook cleanup | Destroyed & session cookie cleared |
| **External Telegram Messages** | — | Local `TelegramDelivery` / `TelegramTradePost` rows deleted | Already-posted Telegram channel messages remain in Telegram chat history (Telegram Bot API limitation) | — |
