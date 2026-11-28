# AlphaPips — Module Dependency & Shared Services Map

---

## 1. High-Level Module Topology

```mermaid
flowchart TB
  Shell["AppShell (Sidebar + TopBar + MobileNav + CommandPalette)"] --> Views["17 Feature Views (src/components/views/*)"]
  Shell --> Stores["Zustand Stores (nav, auth, privacy, workspace, floatingWidgets, onboarding)"]
  Views --> SharedUI["Shared UI & Domain Components (Charts, Modals, TelegramPostComposer, InstrumentSelector)"]
  Views --> API["Next.js App Router APIs (/api/*)"]
  API --> Engines["Domain & Financial Engines (src/lib/*)"]
  Engines --> Prisma["Prisma Client (src/lib/db.ts -> PostgreSQL)"]
  API --> Storage["Supabase Storage (src/lib/storage.ts)"]
  API --> Telegram["Telegram Delivery Engine (src/lib/telegram/*)"]
```

---

## 2. Module Dependency Matrix

| Module | Entry View / Component | Key Children / Modals | State & Query Keys | API Endpoints | Engines & Services | Prisma Models |
|---|---|---|---|---|---|---|
| **Dashboard** | `dashboard-view.tsx` | `EquityCurveChart`, widget cards | `["dashboard"]`, `dashboard-layout-store` | `/api/dashboard`, `/api/analytics` | `financial-engine`, `drawdown-analytics-engine` | `Trade`, `TradingAccount`, `PropChallenge` |
| **Trades Log** | `trades-log-view.tsx` | Filter bar, preset drawer, `TradeTelegramComposerDialog` | `["trades"]`, `["no-trades"]`, `favorites-store` | `/api/trades`, `/api/no-trades`, `/api/filter-presets` | `trades-log-tabs`, `fuzzy-search` | `Trade`, `NoTradeEntry`, `FilterPreset` |
| **Trade Capture & Detail** | `trade-form-view.tsx`, `trade-detail-view.tsx` | `InstrumentSelector`, `ImageAnnotator`, `TelegramPostComposer`, `TradeReplay` | `["trade", id]`, `["telegram-trade-post", id]`, localStorage draft | `/api/trades`, `/api/trades/[id]`, `/api/media`, `/api/telegram/trade-post` | `financial-engine`, `checklist-evaluation`, `trade-idempotency`, `delivery-engine` | `Trade`, `TradeExecution`, `TradeTarget`, `TradeMedia`, `MediaAnnotation`, `TradeChecklistEvaluation`, `TelegramTradePost` |
| **Accounts** | `accounts-view.tsx` | Account modal, broker sync dialog | `["accounts"]`, `["me"]` | `/api/accounts`, `/api/broker-sync` | `accounts-currency`, `broker-sync`, `money` | `TradingAccount`, `Trade` |
| **Prop Challenges** | `prop-challenges-view.tsx` | Phase tracker, breach diagnosis, simulator, payout log | `["prop-challenges"]` | `/api/prop-challenges` | `prop-lifecycle-engine`, `prop-firm-engine`, `prop-simulator-engine` | `PropChallenge`, `TradingAccount`, `Trade` |
| **Analytics Engine** | `analytics-view.tsx` | Process vs Outcome matrix, Drawdown, Data Quality, Report Builder | `["analytics"]` | `/api/analytics`, `/api/exports` | `financial-engine`, `drawdown-analytics-engine`, `behavioral-engine`, `checklist-adherence`, `data-quality-engine`, `duration-analytics` | `Trade`, `TradeChecklistEvaluation`, `Strategy` |
| **Setups & Checklists** | `playbooks-view.tsx` | Strategy version editor, checklist builder, dictionary, A/B compare | `["strategies"]`, `["checklists"]` | `/api/strategies`, `/api/checklists`, `/api/dictionary` | `checklist-evaluation`, `strategy-custom-fields`, `strategy-management` | `Strategy`, `StrategyVersion`, `ChecklistConfig`, `ChecklistVersion`, `StrategyExperiment`, `StrategyDictionaryEntry` |
| **Trading Calendar & OCR** | `calendar-view.tsx` | Monthly P&L heatmap, Economic Calendar OCR modal, Watchlist Outcomes | `["calendar"]`, `["economic-calendar"]`, `["watchlist"]` | `/api/calendar`, `/api/economic-calendar/*`, `/api/watchlist-outcomes` | `economic-calendar`, `economic-calendar-ocr`, `timezones` | `Trade`, `EconomicCalendarImportBatch`, `EconomicCalendarScreenshot`, `EconomicCalendarEvent`, `WatchlistOutcome` |
| **Risk Calculator** | `risk-calculator-view.tsx` | Lot sizing calculator + deep-link to `TradeFormView` | `["accounts"]`, `["instruments"]` | `/api/instruments`, `/api/accounts` | `financial-engine`, `instrument-catalog`, `instrument-resolver` | `Instrument`, `TradingAccount` |
| **Trading To-Do** | `trading-todo-view.tsx` | Task list, subtasks, Telegram reminder toggles | `["tasks"]` | `/api/tasks` | `delivery-engine` (todo reminders) | `TradingTask`, `TelegramReminder` |
| **Telegram Integration** | `telegram-settings-tab.tsx`, `telegram-post-composer.tsx` | Bot setup, channel verification, news alerts, delivery outbox | `["telegram-settings"]`, `["telegram-templates"]`, `["telegram-deliveries"]` | `/api/telegram/*` | `delivery-engine`, `formatter`, `encryption`, `bot-api`, `news-alerts` | `TelegramIntegration`, `TelegramPublishingSettings`, `TelegramCustomTemplate`, `TelegramTradePost`, `TelegramDelivery`, `TelegramNewsAlert*` |
| **Settings, Preferences & Data** | `settings-view.tsx`, `preferences-center-tab.tsx`, `archived-view.tsx`, `backup-view.tsx` | Profile, Trading defaults, Theme/Density/Fonts, Clear Data, Archive, Backup/Restore, Imports | `["me"]`, `["settings"]`, `["backups"]`, `["imports"]` | `/api/settings`, `/api/clear-data`, `/api/delete-account`, `/api/archive`, `/api/backups`, `/api/imports` | `user-data-deletion`, `import-parser`, `broker-csv-presets`, `storage` | `UserSettings`, `Backup`, `Import`, `ImportRow`, `StorageCleanupJob` |

---

## 3. Shared Cross-Cutting Services

- **Financial Precision (`src/lib/decimal.ts`, `src/lib/money.ts`, `src/lib/financial-engine.ts`)**: Shared by Trade Creation/Edit APIs, Quick Entry live preview, Risk Calculator, Dashboard, Analytics, and Prop Challenge evaluation.
- **Instrument Resolution (`src/lib/instrument-catalog.ts`, `src/lib/instrument-resolver.ts`, `src/lib/instrument-bridge.ts`)**: Single canonical instrument specification catalog shared between client sizing UI and server trade persistence.
- **Navigation & Deep-Linking (`src/lib/navigation-config.ts`, `src/lib/nav-store.ts`)**: Shared by Desktop Sidebar, Mobile Drawer, Command Palette, Multi-Panel Workspace (`workspace-store.ts`), and Guided Product Walkthrough (`tour.tsx`).
- **Optimistic Cache & Offline Sync (`src/lib/optimistic.ts`, `src/lib/offline-sync-engine.ts`, `src/lib/offline-db.ts`)**: Coordinates optimistic UI mutations and offline trade queuing when `navigator.onLine === false`.
