# ALPHAPIPS — HYBRID SLEEK TERMINAL & EMBEDDED NEW TRADE TELEGRAM COMPOSER REPORT

## 1. Executive Summary
- **Priority A (Hybrid Sleek Terminal Theme)**: Replaced the all-dark Sleek Terminal theme across `src/app/globals.css`, `src/components/theme-provider.tsx`, `src/app/layout.tsx`, `src/components/settings/preferences-center-tab.tsx`, and `src/components/onboarding/setup-wizard.tsx` with a hybrid light/dark palette centered on `#BBE6E4` (light aqua), `#FFFFFF` (white), and `#3C6E71` (deep teal).
- **Priority B (Embedded New Trade Telegram Composer & Settings Cleanup)**: Removed `Advanced Message Templates & Album Publishing` and standalone `Saved Per-Trade Composer Templates` from `Settings → Telegram` (`src/components/settings/telegram-settings-tab.tsx`) and embedded the full `TelegramPostComposer` workflow directly inside the New Trade / Edit Trade form (`src/components/views/trade-form-view.tsx`) controlled by `#publish-telegram-toggle`, backed by a synchronous save-then-publish coordinator (`persistAndQueueTradeTelegramPost`) in `src/lib/telegram/delivery-engine.ts`.

## 2. Why the Previous Sleek Terminal Looked Dark (Root Causes Fixed)
1. **Dark token palette in CSS**: `src/app/globals.css` previously defined Sleek Terminal surfaces with dark backgrounds (`#081314`, `#0F2123`, `#55C8F2`) across cards, inputs, tables, and canvas.
2. **Global `.dark` class and `colorScheme: 'dark'`**: Both `src/components/theme-provider.tsx` (`applyThemeToDOM`) and the pre-hydration inline script in `src/app/layout.tsx` applied Tailwind's `dark` class and `colorScheme = "dark"` to `terminal`, forcing `dark:*` utility classes and browser form controls into dark mode. Both now apply `dark` and `colorScheme: "dark"` exclusively to `institutional` (Slate Contrast).

## 3. Hybrid Sleek Terminal Palette Architecture (`#BBE6E4`, `#FFFFFF`, `#3C6E71`)
- **Semantic tokens** (`src/app/globals.css`):
  - `--terminal-canvas: #F3FAFA;`
  - `--terminal-sidebar: #3C6E71;`
  - `--terminal-sidebar-foreground: #FFFFFF;`
  - `--terminal-sidebar-active: #BBE6E4;`
  - `--terminal-sidebar-active-foreground: #1F4447;`
  - `--terminal-surface: #FFFFFF;`
  - `--terminal-surface-subtle: #E9F6F5;`
  - `--terminal-border: #CEE4E3;`
  - `--terminal-primary-action: #3C6E71;`
  - `--terminal-chart-primary: #3C6E71;`
  - `--terminal-chart-secondary: #BBE6E4;`
- **Canonical theme normalization**: `normalizeTheme(value)` in `src/components/theme-provider.tsx` maps `"terminal"` / `"sleek-terminal"` → `"terminal"`, `"institutional"` / `"slate"` / `"slate-contrast"` → `"institutional"`, and everything else → `"nordic"` (keeping exactly 3 themes across onboarding, Settings → Preferences, and pre-hydration script).

## 4. Exact Light / Dark Surface Distribution & Component Audit
- **Sidebar / Navigation**: Deep teal `#3C6E71` with white foreground (`#FFFFFF`), active nav item pill in `#BBE6E4` with `#1F4447` deep teal text, translucent soft aqua hover (`rgba(187, 230, 228, 0.2)`), and high-contrast `<kbd>` shortcut chips.
- **Workspace Canvas & Surfaces**: Light canvas (`#F3FAFA`), white main cards/dialogs/inputs/chart panels (`#FFFFFF`), soft aqua secondary panels and table headers (`#E9F6F5`), white table rows, and subtle aqua borders (`#CEE4E3`).
- **Actions & Controls**: Primary CTAs in `#3C6E71` with `#FFFFFF` text; progress tracks backed by `#BBE6E4` with `#3C6E71` indicator fills; primary/secondary chart series driven via CSS variables (`--chart-1` `#3C6E71`, `--chart-2` `#BBE6E4`).
- **Previews & Onboarding**: Updated `PreferencesCenterTab` (`sidebarBg: "#3C6E71"`, `workspaceBg: "#F3FAFA"`, `cardBg: "#FFFFFF"`, `swatches: ["#BBE6E4", "#FFFFFF", "#3C6E71"]`) and `SetupWizard` theme swatches cleanly.

## 5. Removed Settings Template System & Cleanup Inventory
- Removed Section 3 (`Advanced Message Templates & Album Publishing`), unused mock-preview/template-editor state, and standalone `Saved Per-Trade Composer Templates` panel from `src/components/settings/telegram-settings-tab.tsx`.
- Updated the `settings` walkthrough description in `src/components/onboarding/tour.tsx` to remove stale references to configuring Telegram templates in Settings.
- Preserved intact in `Settings → Telegram`: Bot Connection, Channel Verification, Webhook Diagnostics, Trade Publishing behavior toggles, Trading To-Do Reminders, Daily Major Economic News Alerts, and Delivery History & Outbox.

## 6. Embedded Telegram Composer Inside New Trade Creation
- **Shared Component** (`src/components/telegram/telegram-post-composer.tsx`): Created reusable `TelegramPostComposer` (also shared by `TradeTelegramComposerDialog` to avoid duplicate composers), supporting:
  - Blank default composer state (zero forced boilerplate).
  - Optional starter templates (`BUILT_IN_COMPOSER_TEMPLATES`) and saved user templates managed inline via `Manage Templates` (`/api/telegram/templates`: create/save, rename, duplicate, confirm-delete).
  - Insertable `{{placeholder}}` dropdown & quick chips, formatting toolbar (`Bold`, `Italic`, `Underline`, `Strikethrough`, `Code`, `Link`, `Line Break`), `Plain Text` / `Telegram HTML` mode toggle, live formatted preview, and mobile `Compose` / `Preview` tabs.
- **Trade Form Integration** (`src/components/views/trade-form-view.tsx`):
  - Replaced the desktop-only footer switch with a single unified `Post this trade to Telegram` (`id="publish-telegram-toggle"`) section embedded directly in **Quick Entry** (before the action footer) and **Advanced Mode Step 5 (`review` tab)**, visible on both desktop and mobile viewports.
  - Defaults `publishToTelegram` to `false` (auto-enabling only on fresh unsaved trades when user settings have `publishing.enabled && connection.canPublishTrades`, unless toggled or restored from local draft).
  - Persists `publishToTelegram` and `telegramPost` in `localStorage` autosave drafts and hydrates saved/draft posts via `/api/telegram/trade-post` when editing a trade.

## 7. Image Selection, Reordering & Exclusion Behavior
- Newly uploaded screenshots automatically populate `telegramPost.selectedMediaIds` unless previously unchecked by the user.
- Users can toggle screenshots in/out and reorder them cleanly inside `TelegramPostComposer`, or upload screenshots directly via the Quick Entry / Review `Attach Image` trigger.
- Excluding an image in the Telegram composer only omits its ID from `selectedMediaIds` (`TelegramTradePost.selectedMediaIdsJson`); it **never deletes** the `TradeMedia` attachment from the trade.
- Both `POST /api/trades`, `PATCH /api/trades/[id]`, and `PUT /api/telegram/trade-post` enforce strict `(userId, tradeId, kind: "image")` ownership checks and preserve the user's requested ordering.

## 8. Placeholder System & Blank Default Behavior
- `buildTradePlaceholderValues` and `renderMessagePlaceholders` in `src/lib/telegram/formatter.ts` populate live values (`{{symbol}}`, `{{direction}}`, `{{entry}}`, `{{stop_loss}}`, `{{take_profit}}`, `{{position_size}}`, `{{risk_percent}}`, `{{risk_reward}}`, `{{session}}`, `{{strategy}}`, `{{account}}`, `{{timeframe}}`, `{{grade}}`, `{{notes}}`, `{{net_pnl}}`, `{{r_multiple}}`, `{{closed_at}}`, etc.).
- Open, planned, and cancelled trades return empty string `""` for `net_pnl`, `r_multiple`, and `closed_at` rather than fabricated `$0.00` or `0R` values.
- Missing fields resolve cleanly to empty string / fallback; HTML mode escapes substituted values via `escapeHtml`.

## 9. Multi-Image Album (>10 Photos) & Long Text Handling
- Handled in `executeSingleJob` (`src/lib/telegram/delivery-engine.ts`):
  - 0 selected images: `sendMessage` with selected `parse_mode`.
  - 1 selected image: `sendPhoto` (caption if `<= 1024` chars, or photo followed by `reply_to_message_id` `sendMessage` if `> 1024`).
  - 2–10 selected images: `sendMediaGroup` album (caption attached to item 0 if `<= 1024`, otherwise companion `sendMessage` replying to album message).
  - 11+ selected images: `chunkArray(mediaBuffers, 10)` dispatches sequential 10-photo albums + trailing album/`sendPhoto` linked via `reply_to_message_id`, plus companion `sendMessage` when caption `> 1024` chars.

## 10. Save-Then-Publish Backend Sequence & Failure Handling
- `submit()` in `src/components/views/trade-form-view.tsx` runs client validation first, attaches `telegramPost` + idempotency `telegramRequestId`, and (when `publishToTelegram && !asDraft`) awaits `POST /api/trades` (or `PATCH /api/trades/[id]`) before clearing the local draft so HTTP 400 validation errors keep the composed Telegram draft intact.
- `POST /api/trades` and `PATCH /api/trades/[id]` persist the `Trade` record and link `body.mediaIds` first, then invoke `persistAndQueueTradeTelegramPost()` inside a non-fatal `try/catch` and return `{ ...trade, telegramStatus }`.
- Toggle OFF (`skipped_disabled`) and draft saves (`skipped_draft`) create no queued Telegram delivery; disconnected/unverified channels (`not_connected`) and Telegram API errors (`failed`) surface clear warnings while keeping the saved trade intact.

## 11. Database Models Used
- Reused existing Prisma models without destructive schema changes:
  - `TelegramCustomTemplate` (user-saved templates managed inside the composer).
  - `TelegramTradePost` (per-trade composed `messageText`, `parseMode`, ordered `selectedMediaIdsJson`, `status`, `deliveryId`, `lastError`).
  - `TelegramDelivery` (durable idempotent outbox jobs).
  - `Trade` & `TradeMedia` (financial records and attachments).

## 12. Security & Privacy Verification
- Enforced `requireUser()` session checks and strict `(userId, tradeId)` ownership scoping on media selection (`selectedMediaIds`), templates, and `TelegramTradePost` persistence.
- Encrypted bot tokens (`decryptBotToken`) stay server-side only; zero credentials or raw tokens are exposed to client responses.
- HTML preview and outgoing HTML substitutions escape user/trade values cleanly.
- No live Telegram API calls were executed during tests (`globalThis.fetch` mocked for `api.telegram.org`).

## 13. Build, Lint, TypeScript & Test Verification Results
Executed after the final edit:
- **TypeScript (`bunx tsc --noEmit`)**: Passed (`0` errors).
- **ESLint (`bun run lint`)**: Passed (`0` errors, `3` pre-existing warnings in `src/app/layout.tsx`, `src/components/views/settings-view.tsx`, and `src/lib/auth-store.ts`).
- **Production Build (`bun run build`)**: Passed (`next build && node scripts/copy-standalone-assets.mjs`, all `44/44` static/dynamic entries built cleanly).
- **Test Suites (`bun test`)**: **95 pass, 0 fail (343 `expect()` calls across 8 files)**:
  - `src/lib/terminal-theme.test.ts`: 2 passed (hybrid tokens, `normalizeTheme`, WCAG contrast ratios >= 4.5 / 7.0 / 10.0).
  - `src/lib/telegram/custom-composer.test.ts`: 7 passed (placeholder escaping & open-trade non-fabrication, optional templates, Settings removal & New Trade embedding check, toggle OFF & draft skip, selective/reordered screenshots + foreign ID blocking + excluded media preservation, 11+ photos & >1024-char companion text, non-rollback on disconnected channel & Telegram 400 error).
  - `src/lib/telegram/formatter.test.ts`: 8 passed.
  - `src/lib/telegram/realworld-multi-image.test.ts`: 4 passed (4-image album, 10-image album, 14-image 10+4 chunked albums, >1024-char companion text).
  - `src/lib/onboarding-and-walkthrough.test.ts`: 3 passed.
  - `src/lib/financial-engine.test.ts`: 60 passed.
  - `src/lib/trades-filtering.test.ts`: 6 passed.
  - `src/lib/trades-pagination-search.test.ts`: 5 passed.

## 14. Live Browser & Visual Verification Status
- **Environment Blocker**: Invoked the `browser` subagent against the local standalone server at `http://localhost:3000`. The browser subagent reported **BLOCKED** because Chrome remote debugging was unavailable on the host (`Could not find DevToolsActivePort for chrome at C:\Users\hp\AppData\Local\Google\Chrome\User Data\DevToolsActivePort`).
- The temporary standalone server process was terminated cleanly after the verification run. Live visual browser rendering in a desktop/mobile Chrome window was therefore **not completed** in this environment; all DOM/CSS rules, theme normalization, and backend/composer logic were verified by static/DOM tests, TypeScript, ESLint, and production build.

## 15. Modified / Created Files
- `src/app/globals.css`
- `src/app/layout.tsx`
- `src/components/theme-provider.tsx`
- `src/components/settings/preferences-center-tab.tsx`
- `src/components/onboarding/setup-wizard.tsx`
- `src/components/settings/telegram-settings-tab.tsx`
- `src/components/onboarding/tour.tsx`
- `src/lib/telegram/formatter.ts`
- `src/components/telegram/telegram-post-composer.tsx`
- `src/components/telegram/trade-telegram-composer-dialog.tsx`
- `src/lib/telegram/delivery-engine.ts`
- `src/app/api/trades/route.ts`
- `src/app/api/trades/[id]/route.ts`
- `src/components/views/trade-form-view.tsx`
- `src/lib/terminal-theme.test.ts`
- `src/lib/telegram/custom-composer.test.ts`
- `ALPHAPIPS_TELEGRAM_AND_TERMINAL_CORRECTION_REPORT.md`

## 16. Risks & Recommendations
1. **Manual Chrome Visual Sign-Off**: Because `DevToolsActivePort` was unavailable on this host, open `http://localhost:3000` in Chrome locally and visually confirm Sleek Terminal (`#3C6E71` sidebar + `#BBE6E4` active item + white cards) and the embedded New Trade Telegram composer on desktop and 390px mobile viewports before deploying.
2. **Pre-existing ESLint Warnings**: Three pre-existing warnings remain in unrelated files (`src/app/layout.tsx`, `src/components/views/settings-view.tsx`, `src/lib/auth-store.ts`).
