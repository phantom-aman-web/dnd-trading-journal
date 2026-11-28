# ALPHAPIPS — MASTER PROJECT REFERENCE

**Authoritative Technical Overview of AlphaPips (Trading Journal & Performance Analytics Platform)**  
**Audit Date:** 2026-11-29 · **Package Version:** `0.2.1` (`package.json`)

---

## 1. Project Overview

AlphaPips is a multi-tenant trading journal, financial analytics, prop-firm compliance, and Telegram workflow platform for discretionary and systematic traders across **Forex, Metals/Gold, Indices, Futures, Crypto, and Custom** instruments.

- **What AlphaPips Is**: A precision trade journal (`Trade`, `TradeExecution`, `NoTradeEntry`), centralized financial/prop-rule engine, OCR-backed Economic Calendar importer, and durable Telegram publishing/alerting workspace.
- **What AlphaPips Is Not**: It is **not** an automated order-execution broker terminal or live price-feed platform; broker sync (`src/lib/broker-sync.ts`) is read-only, and economic events come strictly from user-reviewed OCR/manual entries.

---

## 2. Verified Technology Stack (`package.json`)

| Layer | Technology & Version |
|---|---|
| **Framework & UI** | Next.js `^16.1.1` (App Router + Turbopack), React `^19.0.0`, TypeScript `^5` |
| **Styling & Components** | Tailwind CSS `^4`, Radix UI (`@radix-ui/react-*`), `sonner ^2.0.6`, `lucide-react ^0.525.0` |
| **Database & ORM** | PostgreSQL (Neon/Supabase) + Prisma `^6.11.1` / `@prisma/client ^6.11.1` (51 models) |
| **Auth & Security** | `bcryptjs ^3.0.3`, `jose ^6.2.10` (HS256 `dnd_session` JWT), AES-256-GCM bot token encryption |
| **State & Data Fetching** | Zustand `^5.0.6`, TanStack React Query `^5.82.0`, `zod ^4.0.2` |
| **Precision & Analytics** | `decimal.js ^10.4.3`, `recharts ^2.15.4`, `BigInt` scaled rounding |
| **OCR & File Processing** | `tesseract.js ^7.0.0`, `sharp ^0.34.3`, `xlsx ^0.18.5`, `@supabase/supabase-js ^2.116.0` |
| **Runtime & Testing** | Bun (`bun test`, `bun-types ^1.3.4`), ESLint `^9` (`eslint-config-next ^16.1.1`) |

---

## 3. Complete Application Structure

- **App Router Root**: `src/app/page.tsx` renders the client shell; `src/app/layout.tsx` provides fonts and the pre-hydration theme script; `src/app/globals.css` defines tokens for Nordic, Sleek Terminal, and Slate Contrast.
- **Client View Routing**: `src/lib/nav-store.ts` (`ViewKey` + `ALL_APP_VIEWS`) and `src/lib/navigation-config.ts` (`APP_NAV_GROUPS`) drive `Sidebar` (`src/components/sidebar.tsx`), `TopBar` (`src/components/top-bar.tsx`), `MobileNav` (`src/components/mobile-nav.tsx`), `Workspace` multi-panel layouts (`workspace-store.ts`), and 17 views in `src/components/views/`.
- **API Layer**: 67 Next.js route handlers under `src/app/api/**/route.ts`.
- **Domain Engines & Services**: Centralized pure/server modules in `src/lib/*` and `src/lib/telegram/*`.

---

## 4. Product Modules

1. **Dashboard (`dashboard-view.tsx`)**: Portfolio KPIs, equity curve, prop challenge overview, customizable dashboard widgets.
2. **Trades Log (`trades-log-view.tsx`)**: Simplified 3-tab log (`Executed Trades`, `Observations`, `Favorites` via `trades-log-tabs.ts`), search, saved filter presets, pagination, and post-save Telegram dialog.
3. **Trade Capture & Detail (`trade-form-view.tsx`, `trade-detail-view.tsx`)**: Quick Entry + 5-step wizard with embedded `TelegramPostComposer` (`#publish-telegram-toggle`), annotated media (`ImageAnnotator`), and fill-by-fill `TradeReplay`.
4. **Accounts & Risk Calculator (`accounts-view.tsx`, `risk-calculator-view.tsx`)**: Multi-currency accounts, read-only broker sync, and instrument-aware lot sizing.
5. **Prop Challenges (`prop-challenges-view.tsx`)**: Multi-phase rules, drawdown gauges, failure diagnosis, payout history, and simulator alerts.
6. **Analytics Engine (`analytics-view.tsx`)**: Equity/drawdown curves, Process vs Outcome 2×2 matrix, checklist adherence, data quality scanner, and Report Builder.
7. **Setups & Checklists (`playbooks-view.tsx`)**: Versioned strategies, checklist grading, glossary dictionary, and A/B experiments.
8. **Trading Calendar & OCR (`calendar-view.tsx`)**: Daily P&L heatmap, Forex Factory screenshot OCR importer, and Watchlist Outcomes.
9. **Trading To-Do (`trading-todo-view.tsx`)**: Session tasks with private Telegram interactive reminders.
10. **Settings, Archive & Backup (`settings-view.tsx`, `archived-view.tsx`, `backup-view.tsx`)**: Profile, trading defaults, theme/typography/density preferences, Telegram connection/alerts/outbox, workspace data clear, archive, CSV/XLSX imports, and JSON backups.

---

## 5. Data & Financial Architecture Summary

- **51 Prisma Models**: Documented in full in [DATABASE_SCHEMA_AND_DATA_OWNERSHIP_REFERENCE.md](./docs/architecture/DATABASE_SCHEMA_AND_DATA_OWNERSHIP_REFERENCE.md).
- **Cents & Decimal Math**: Monetary values stored as `Int` cents (`src/lib/money.ts`), prices/ratios as decimal strings (`decimal.js`), and core calculations in `src/lib/financial-engine.ts` (never mutating historical `executions` or `instrumentSnapshot` on note edits).

---

## 6. Integrations & UX Summary

- **Telegram**: Embedded directly into New Trade creation (`TelegramPostComposer` + `persistAndQueueTradeTelegramPost`), with bot connection, channel verification, To-Do reminders, Daily Major Economic News Alerts, and outbox history in Settings → Telegram.
- **Themes**: Three canonical themes — **Nordic** (light), **Sleek Terminal** (hybrid deep-teal `#3C6E71` sidebar + `#BBE6E4` active pill + `#FFFFFF`/`#F3FAFA` light workspace), and **Slate Contrast** (dark).
- **Onboarding & Widgets**: 5-step `SetupWizard` + 12-step `ProductTour` auto-shown on registration (and replayable in Settings → Profile; removed from the top-right profile menu), plus 7 floating widgets (`floating-widgets-store.ts`).

---

## 7. Security, Operations & Testing Summary

- **Isolation & Deletion**: `requireUser()` + `userId` scoping on every query; AES-256-GCM bot token encryption; magic-byte upload checks; comprehensive dependency-ordered deletion (`src/lib/user-data-deletion.ts`) covering all 51 Prisma models and Supabase `media` cleanup.
- **Background Jobs**: `/api/telegram/worker` protected by `CRON_SECRET` / `TELEGRAM_WORKER_SECRET`, atomic optimistic job leases (`processDueJobs`), exponential backoff retries, and daily news alert deduplication.
- **Verification Snapshot**: Prior to this documentation-only rebuild, `bunx tsc --noEmit` (`0` errors) and `bun run lint` (`0` errors, `3` pre-existing warnings) passed after the `top-bar.tsx` update; an 8-file `bun test` verification run passed `95/95` tests (`343` assertions) with mocked Telegram APIs. Live Chrome browser inspection was blocked by missing host `DevToolsActivePort`.

---

## 8. Complete Documentation Map

- **Navigation Index**: [docs/DOCUMENTATION_INDEX.md](./docs/DOCUMENTATION_INDEX.md)
- **Architecture**:
  - [Data & API Architecture](./docs/architecture/DATA_AND_API_ARCHITECTURE_REFERENCE.md)
  - [Database Schema & Data Ownership](./docs/architecture/DATABASE_SCHEMA_AND_DATA_OWNERSHIP_REFERENCE.md)
  - [Module Dependency & Shared Services Map](./docs/architecture/MODULE_DEPENDENCY_AND_SHARED_SERVICES_MAP.md)
  - [Route, Page & View Catalog](./docs/architecture/ROUTE_PAGE_AND_VIEW_CATALOG.md)
  - [Authentication & Security](./docs/architecture/AUTHENTICATION_AND_SECURITY_REFERENCE.md)
- **Finance & Design**:
  - [Financial Algorithms & Business Logic](./docs/finance/FINANCIAL_ALGORITHMS_AND_BUSINESS_LOGIC_MASTER_REFERENCE.md)
  - [Design System & Visual Identity](./docs/design/DESIGN_SYSTEM_AND_VISUAL_IDENTITY_REFERENCE.md)
- **Product & Integrations**:
  - [Major Product Functionality Upgrade Report](./docs/product/MAJOR_PRODUCT_FUNCTIONALITY_UPGRADE_REPORT.md)
  - [Telegram Integration & Automation](./docs/product/TELEGRAM_INTEGRATION_AND_AUTOMATION_REFERENCE.md)
  - [Economic Calendar OCR & News Alerts](./docs/product/ECONOMIC_CALENDAR_OCR_AND_NEWS_ALERTS_REFERENCE.md)
  - [Onboarding & Product Walkthrough](./docs/product/ONBOARDING_AND_PRODUCT_WALKTHROUGH_REFERENCE.md)
  - [User Preferences & Workspace](./docs/product/USER_PREFERENCES_AND_WORKSPACE_REFERENCE.md)
- **Engineering & Maintenance**:
  - [Testing, QA & Release](./docs/engineering/TESTING_QA_AND_RELEASE_REFERENCE.md)
  - [Background Jobs & Scheduling](./docs/engineering/BACKGROUND_JOBS_AND_SCHEDULING_REFERENCE.md)
  - [File Storage & Media](./docs/engineering/FILE_STORAGE_AND_MEDIA_REFERENCE.md)
  - [Project Maintenance & Development Guide](./docs/maintenance/PROJECT_MAINTENANCE_AND_DEVELOPMENT_GUIDE.md)
  - [Documentation Cleanup & History](./docs/maintenance/DOCUMENTATION_CLEANUP_AND_HISTORY.md)
