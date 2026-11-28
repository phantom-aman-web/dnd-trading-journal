# AlphaPips — Major Product Functionality Upgrade Report

## Executive Summary

All six requested product upgrades have been implemented across the Prisma/PostgreSQL schema, backend API routes, background Telegram worker, Tesseract.js + Sharp OCR pipeline, and React/Next.js frontend:

1. **Complete Data Deletion Repair (`Clear User Data` vs `Delete Account`)**
2. **Modern 5-Step Onboarding Setup & Product Walkthrough Refresh**
3. **Custom Per-Trade Telegram Post Composer & Saved Templates**
4. **Trades Log Simplification (Removal of `All Entries` / `All Trades` Tab)**
5. **Sleek Terminal Palette Redesign (`#3C6E71`, `#BBE6E4`, `#FFFFFF`)**
6. **OCR-Powered Economic Calendar Importer & Daily Major News Telegram Alerts**

> **Verification Status Note:** All TypeScript checks, ESLint checks, Next.js production builds, Prisma schema sync, and 109 executed automated unit/integration tests across 12 test files passed after final edits. Interactive Chrome browser verification against `http://localhost:3000` could not attach because `DevToolsActivePort` (`C:\Users\hp\AppData\Local\Google\Chrome\User Data\DevToolsActivePort`) was unavailable on this host.

---

## 1. Priority One — Comprehensive Delete User Data Repair

- **Centralized Deletion Service:** [user-data-deletion.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/user-data-deletion.ts)
  - Introduced `USER_OWNED_DATA_MANIFEST`, `NON_WORKSPACE_SCHEMA_MODELS`, and `auditPrismaSchemaForManifestCoverage()` so every current and future Prisma schema model is audited for explicit user-ownership scoping.
  - Refactored `clearUserWorkspaceData(userId)` to tear down active Telegram webhooks best-effort, collect storage object keys (`TradeMedia`, `Backup`, `EconomicCalendarScreenshot`, pending `StorageCleanupJob`), delete all 44 workspace models in FK-safe dependency tiers strictly scoped to `userId`, reset `UserSettings` (including `onboardingVersion = 0`, `walkthroughVersion = 0`) and `NotificationPreferences` to safe defaults, invalidate server & session caches (`invalidateAllUserCaches()`), execute storage deletions with retry tracking (`executeStorageCleanup()` / `retryPendingStorageCleanup()`), and verify zero remaining user workspace rows via `verifyUserWorkspaceCleared()`.
  - Fixed [storage.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/storage.ts) (`deleteStored`) to throw on Supabase `.remove()` errors instead of silently ignoring failures.
  - Preserved authentication identity (`User`) and compliance records (`LegalAcceptance`) during **Clear User Data**, while `deleteUserAccountData()` handles **Delete Account** separately.
- **APIs & UI:**
  - [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/clear-data/route.ts) (`DELETE`, `GET`, `POST` retry cleanup) and [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/delete-account/route.ts).
  - [settings-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/settings-view.tsx): Added typed-phrase (`CLEAR MY DATA`) confirmation modal detailing deleted categories, preserved auth/legal items, external Telegram/broker limitations, post-deletion store/IndexedDB reset, and honest cleanup verification/retry UI.

---

## 2. Modern 5-Step Onboarding & Product Walkthrough

- **Schema & API Persistence:**
  - Added `onboardingVersion`, `onboardingCompletedAt`, `walkthroughVersion`, `walkthroughCompletedAt` to `UserSettings` in [schema.prisma](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/prisma/schema.prisma).
  - Updated [settings/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/settings/route.ts) and [me/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/me/route.ts) to persist and return version fields so completed existing users are never forced through setup again ([client-home.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/client-home.tsx)).
- **Shared Navigation Single Source of Truth:**
  - Created [navigation-config.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/navigation-config.ts) (`APP_NAV_GROUPS`) shared by [sidebar.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/sidebar.tsx), [mobile-drawer.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/mobile-drawer.tsx), and [tour.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/onboarding/tour.tsx).
- **Updated Wizard & Walkthrough Components:**
  - [onboarding-store.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/onboarding-store.ts) (`CURRENT_ONBOARDING_VERSION = 2`, `CURRENT_WALKTHROUGH_VERSION = 2`, draft persistence, `replaySetup()`, `replayTour()`).
  - [setup-wizard.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/onboarding/setup-wizard.tsx): 5 responsive steps — Theme/Density/Timezone, Markets & Instruments (Forex, Gold `XAUUSD`, Silver `XAGUSD`, Indices, Futures, Crypto), Optional Trading Account, Trading Session (`asia|london|ny_am|ny_pm`) & Risk Guardrails, Alerts & Summary.
  - [welcome-screen.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/onboarding/welcome-screen.tsx), [getting-started-card.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/onboarding/getting-started-card.tsx), and [tour.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/onboarding/tour.tsx) (12 steps aligned with active pages, viewport clamping, sidebar collapse awareness, and replay buttons added to TopBar & Settings → Profile).

---

## 3. Custom Per-Trade Telegram Post Composer

- **Schema & Placeholder Formatting:**
  - Added `TelegramCustomTemplate` and `TelegramTradePost` models in [schema.prisma](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/prisma/schema.prisma).
  - Extended [formatter.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/formatter.ts) with `TRADE_PLACEHOLDERS`, `BUILT_IN_COMPOSER_TEMPLATES`, and `renderMessagePlaceholders()` (HTML-escaping values safely when `parseMode === "HTML"` and gracefully handling missing trade fields).
  - Updated [bot-api.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/bot-api.ts) to accept `parse_mode: null` for plain-text messages.
  - Extended [delivery-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/delivery-engine.ts) to respect custom message text, `plain` vs `HTML` mode, ordered `selectedMediaIds`, multi-album/long-caption handling, and `TelegramTradePost` status updates (`published`, `partial_failed`, `failed`).
- **APIs & UI:**
  - [templates/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/telegram/templates/route.ts), [trade-post/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/telegram/trade-post/route.ts), [publish/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/telegram/publish/route.ts).
  - [trade-telegram-composer-dialog.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/telegram/trade-telegram-composer-dialog.tsx): Opens blank by default (unless draft saved), optional template insertion, formatting toolbar, placeholder chips, live preview, selectable/reorderable trade screenshots, draft saving, and direct channel publish. Wired into [trades-log-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx) and [trade-detail-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-detail-view.tsx), plus template management in [telegram-settings-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/settings/telegram-settings-tab.tsx).

---

## 4. Trades Log Tab Simplification

- Created [trades-log-tabs.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trades-log-tabs.ts) exporting `TRADES_LOG_TABS` (`trades`, `observations`, `favorites`) and `resolveTradesLogTab()` (gracefully mapping legacy `tab=all` parameters to `trades`).
- Removed the `All Entries` tab and `all` entry aggregation path from [trades-log-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx), defaulting to **Executed Trades** alongside **Observations** and **Favorites**.

---

## 5. Sleek Terminal Palette Redesign (`#3C6E71`, `#BBE6E4`, `#FFFFFF`)

- Updated `[data-theme="terminal"]` in [globals.css](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/globals.css) to remove `#55C8F2` and build cohesive dark teal surfaces (`#081314`, `#0F2123`, `#0A1719`), deep teal primary actions (`--primary: #3C6E71`, `--primary-foreground: #FFFFFF`), and soft aqua accents/muted text (`--muted-foreground: #BBE6E4`, `--ring: #BBE6E4`, `.text-primary: #BBE6E4`).
- Updated theme swatches and metadata in [preferences-center-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/settings/preferences-center-tab.tsx), [top-bar.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/top-bar.tsx), [mobile-nav.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/mobile-nav.tsx), and [settings-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/settings-view.tsx).

---

## 6. OCR-Powered Economic Calendar & Daily Major News Telegram Alerts

- **Removed Static Events:** Removed `SAMPLE_ECONOMIC_EVENTS` completely from [economic-calendar.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/economic-calendar.ts) and replaced the static table with database-backed confirmed events and an explicit empty state in [economic-calendar-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/calendar/economic-calendar-tab.tsx).
- **OCR Engine & Review Importer:**
  - Built [economic-calendar-ocr.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/economic-calendar-ocr.ts) using `tesseract.js@7.0.0` (configured with `serverExternalPackages: ["tesseract.js"]` in [next.config.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/next.config.ts)) paired with `sharp` image preprocessing and RGB/HSV pixel-band color classification for Forex Factory High (Red), Medium (Orange), Low (Yellow), Holiday (Grey), and Unknown impact states, preserving `null` for missing Actual/Forecast/Previous values and handling DST-aware UTC conversion via `localDateTimeToUtc()`.
  - Created backend routes: [batches/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/economic-calendar/batches/route.ts), [batches/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/economic-calendar/batches/[id]/route.ts), [screenshots/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/economic-calendar/screenshots/[id]/route.ts), [events/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/economic-calendar/events/route.ts), [events/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/economic-calendar/events/[id]/route.ts).
  - Built [economic-calendar-importer.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/calendar/economic-calendar-importer.tsx) supporting 1–5 screenshot batches, side-by-side preview + editable rows, duplicate conflict strategies (`skip` / `replace` / `keep_both`), screenshot rescan, batch deletion, and import history.
- **Daily Major News Telegram Alerts:**
  - Added `TelegramNewsAlertSettings` and `TelegramNewsAlertDelivery` models in [schema.prisma](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/prisma/schema.prisma).
  - Built [news-alert-scheduler.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/news-alert-scheduler.ts) and [news-alerts/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/telegram/news-alerts/route.ts), integrated into [worker/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/telegram/worker/route.ts) and [telegram-settings-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/settings/telegram-settings-tab.tsx).

---

## Verification Summary (Post-Final Edit)

- **Prisma Schema Sync:** `bunx prisma db push` + `bunx prisma generate` exited `0`.
- **Feature & Regression Test Suites (`bun test`):**
  - [economic-calendar-ocr.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/economic-calendar-ocr.test.ts): `6 pass, 0 fail` (includes end-to-end Tesseract.js + Sharp PNG OCR test)
  - [onboarding-and-walkthrough.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/onboarding-and-walkthrough.test.ts): `3 pass, 0 fail`
  - [terminal-theme.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/terminal-theme.test.ts): `2 pass, 0 fail`
  - [trades-log-tabs.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trades-log-tabs.test.ts): `2 pass, 0 fail`
  - [custom-composer.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/custom-composer.test.ts): `3 pass, 0 fail`
  - [news-alert-scheduler.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/news-alert-scheduler.test.ts): `3 pass, 0 fail` (mocked Telegram sender, real DB)
  - [user-data-deletion.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/user-data-deletion.test.ts): `3 pass, 0 fail` (real DB, mocked storage/webhook deleters)
  - Core regression batch (`financial-engine.test.ts`, `prop-firm-engine.test.ts`, `trades-filtering.test.ts`, `trades-pagination-search.test.ts`, `telegram/formatter.test.ts`): `87 pass, 0 fail`
- **TypeScript (`bunx tsc --noEmit`):** Exit code `0` (0 errors).
- **ESLint (`bun run lint`):** Exit code `0` (0 errors, 3 pre-existing warnings).
- **Production Build (`bun run build`):** Exit code `0` (all 44 static/dynamic routes compiled cleanly).
- **Browser UI Check:** Production server started and listened on `http://127.0.0.1:3000`, but Chrome DevTools browser verification failed to connect due to missing `DevToolsActivePort` on the host machine.
