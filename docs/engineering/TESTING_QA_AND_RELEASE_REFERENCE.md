# AlphaPips — Testing, QA & Release Reference

**Test Runner:** `bun test` (`bun-types ^1.3.4`) · **Typechecker:** `bunx tsc --noEmit` · **Linter:** `eslint .`

---

## 1. Verification Commands

| Check | Command | Purpose |
|---|---|---|
| Core Financial Suite | `bun test src/lib/financial-engine.test.ts` | 60-case G01–G60 financial calculation & immutability suite |
| Theme & Palette | `bun test src/lib/terminal-theme.test.ts` | Hybrid Sleek Terminal palette, `normalizeTheme`, WCAG AA+ contrast |
| Telegram Composer & Save-Publish | `bun test src/lib/telegram/custom-composer.test.ts` | Mocked-API tests for New Trade composer, ordering, >10 photos, >1024 chars, non-rollback |
| Telegram Multi-Image | `bun test src/lib/telegram/realworld-multi-image.test.ts` | Multi-album chunking & companion text tests (mocked `api.telegram.org`) |
| Telegram Formatter | `bun test src/lib/telegram/formatter.test.ts` | HTML escaping, templates, closure updates, reminders |
| Onboarding & Walkthrough | `bun test src/lib/onboarding-and-walkthrough.test.ts` | Versioning, nav alignment, excluded legacy labels |
| Economic Calendar OCR | `bun test src/lib/economic-calendar-ocr.test.ts` | Screenshot validation, OCR parsing, DST/timezone conversion |
| User Data Deletion | `bun test src/lib/user-data-deletion.test.ts` | Verifies every `prisma/schema.prisma` model is covered in `USER_OWNED_DATA_MANIFEST` or `NON_WORKSPACE_SCHEMA_MODELS` |
| TypeScript | `bunx tsc --noEmit` | Full strict TypeScript check |
| ESLint | `bun run lint` | `eslint .` across workspace |
| Production Build | `bun run build` | `node scripts/ensure-neon-env.mjs && next build && node scripts/copy-standalone-assets.mjs` |

---

## 2. Observed Verification Results (Pre-Docs Cleanup Session)

- **Latest Observed TypeScript (`bunx tsc --noEmit`)**: Passed (`0` errors) after the `top-bar.tsx` profile menu cleanup.
- **Latest Observed ESLint (`bun run lint`)**: Passed (`0` errors, `3` pre-existing warnings in `src/app/layout.tsx`, `src/components/views/settings-view.tsx`, and `src/lib/auth-store.ts`).
- **Latest Observed Production Build (`bun run build`)**: Passed (`44/44` routes built cleanly) prior to the `top-bar.tsx` dropdown item removal (not re-run during this documentation-only task).
- **Latest Observed 8-File Verification Run (`bun test`)**: **95 passed, 0 failed** (`343 expect()` calls) across:
  - `financial-engine.test.ts` (60), `formatter.test.ts` (8), `custom-composer.test.ts` (7), `trades-filtering.test.ts` (6), `trades-pagination-search.test.ts` (5), `realworld-multi-image.test.ts` (4), `onboarding-and-walkthrough.test.ts` (3), `terminal-theme.test.ts` (2).
- **Other Test Suites Not Re-Run in That Pass**: Additional suites exist in `src/lib/` (e.g., `economic-calendar-ocr.test.ts`, `user-data-deletion.test.ts`, `prop-lifecycle.test.ts`, `prop-simulator.test.ts`, `behavioral-engine.test.ts`, `checklist-adherence.test.ts`, `backup-safety.test.ts`, `multi-user-isolation.test.ts`).
- **Live Chrome Browser Check**: Blocked in the host environment (`DevToolsActivePort` missing for Chrome remote debugging). Manual visual inspection on desktop & 390px mobile viewports in Chrome is recommended before deployment.

---

## 3. Safe Testing Rules

- Automated Telegram tests **must** intercept `globalThis.fetch` for `api.telegram.org` — never send live Telegram messages during automated tests.
- Database tests create isolated `test_*` user IDs and clean up strictly scoped to those IDs in `afterAll`; never reset, drop, or truncate shared databases.
