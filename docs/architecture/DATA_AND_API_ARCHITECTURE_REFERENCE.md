# AlphaPips — Data & API Architecture Reference

**Base Path:** `/api/*` (Next.js App Router Route Handlers) · **Database:** PostgreSQL via Prisma (`src/lib/db.ts`)

---

## 1. Backend Request & Response Conventions

```mermaid
flowchart LR
  UI["React / TanStack Query"] --> API["Next.js Route Handler (/api/*)"]
  API --> Auth["requireUser() (JWT Cookie)"]
  Auth --> Val["Zod / Payload Validation"]
  Val --> Engine["Domain & Financial Engines (src/lib/*)"]
  Engine --> DB["Prisma ORM -> PostgreSQL"]
  DB --> Cache["invalidateCache() / Response JSON"]
  DB -.-> Outbox["Telegram Outbox / Background Worker"]
```

- **Auth & Ownership**: Every authenticated handler calls `requireUser()` (`src/lib/auth.ts`), verifies `user.id` ownership on every query (`where: { id, userId: user.id }`), and returns standardized JSON helpers (`ok`, `bad`, `notFound`, `toApiError`, `parseJson`) from `src/lib/api.ts`.
- **Caching**: `src/lib/server-cache.ts` caches hot reads (`dashboard:${userId}`, `analytics:${userId}`, `trades:${userId}`) and invalidates them on writes.
- **Idempotency**: `POST /api/trades` uses `TradeIdempotency` (`src/lib/trade-idempotency.ts`) and `telegramRequestId` (`pub:trade:<id>:custom:<reqId>`) to prevent duplicate trades or duplicate Telegram dispatches.
- **Non-Fatal Integration Isolation**: Telegram save-then-publish (`persistAndQueueTradeTelegramPost`) and Prop Challenge rule alerts execute strictly **after** primary `Trade` persistence inside `try/catch` blocks so external API errors never roll back saved trades.

---

## 2. Complete API Route Inventory (67 Route Files)

### 2.1 System & Authentication
| Route | Methods | Purpose & Key Dependencies |
|---|---|---|
| `/api` | `GET` | Health/status probe |
| `/api/auth` | `POST`, `DELETE` | Sign up, sign in (bcrypt + `dnd_session` JWT cookie), sign out |
| `/api/me` | `GET` | Current authenticated user, accounts, strategies, tags, onboarding state |
| `/api/legal/[doc]` | `GET`, `POST` | Fetch legal document versions & record `LegalAcceptance` |
| `/api/clear-data` | `POST` | Workspace-only data deletion (`deleteAllUserData(..., { deleteAccount: false })`) |
| `/api/delete-account` | `POST` | Full account + workspace deletion (`deleteAccount: true`) |
| `/api/demo-data` | `POST` | Seeds realistic demo workspace records for testing/exploration |

### 2.2 Trading Accounts, Instruments & Prop Challenges
| Route | Methods | Purpose & Key Dependencies |
|---|---|---|
| `/api/accounts` | `GET`, `POST` | List/create `TradingAccount` records (`prop`, `live`, `demo`) |
| `/api/accounts/[id]` | `GET`, `PATCH`, `DELETE` | Account details, balance/settings update, deletion |
| `/api/instruments` | `GET`, `POST` | Merged static catalog (`instrument-catalog.ts`) + user custom `Instrument` rows |
| `/api/instruments/[id]` | `PATCH`, `DELETE` | Update/delete user custom instrument definitions |
| `/api/prop-challenges` | `GET`, `POST` | List/create `PropChallenge` evaluations (`prop-lifecycle-engine.ts`) |
| `/api/prop-challenges/[id]` | `GET`, `PATCH`, `DELETE` | Update phases, record payouts, evaluate compliance & breaches |

### 2.3 Trades, No-Trade Observations, Media & Watchlist
| Route | Methods | Purpose & Key Dependencies |
|---|---|---|
| `/api/trades` | `GET`, `POST` | Paginated/filtered trade queries (`trades-log-tabs.ts`) & trade creation via `calculateTradeMetrics`, `evaluateChecklist`, `mediaIds` attachment, and `persistAndQueueTradeTelegramPost` |
| `/api/trades/[id]` | `GET`, `PATCH`, `DELETE` | Trade detail, financial recalculation, closure update, custom Telegram publish, deletion |
| `/api/trades/[id]/duplicate` | `POST` | Duplicates an existing trade template safely |
| `/api/no-trades` | `GET`, `POST` | List/create `NoTradeEntry` observations |
| `/api/no-trades/[id]` | `GET`, `PATCH`, `DELETE` | Update/favorite/archive/delete observation |
| `/api/media` | `GET`, `POST` | Upload trade screenshots/videos to Supabase Storage (`storage.ts`) with magic-byte validation |
| `/api/media/[id]` | `GET`, `PATCH`, `PUT`, `DELETE` | Signed URL retrieval, caption/timeframe updates, `MediaAnnotation` persistence, file deletion |
| `/api/watchlist-outcomes` | `GET`, `POST` | Track watchlist setups |
| `/api/watchlist-outcomes/[id]` | `PATCH`, `DELETE` | Convert watchlist setup to trade or update status |

### 2.4 Analytics, Calendar, Strategies & Checklists
| Route | Methods | Purpose & Key Dependencies |
|---|---|---|
| `/api/dashboard` | `GET` | Aggregated KPI summary, equity curve, recent trades, prop status |
| `/api/analytics` | `GET` | Full analytics suite (`financial-engine.ts`, `drawdown-analytics-engine.ts`, `behavioral-engine.ts`, `checklist-adherence.ts`, `data-quality-engine.ts`, `duration-analytics.ts`) |
| `/api/calendar` | `GET` | Daily P&L heatmap aggregation by timezone |
| `/api/strategies` | `GET`, `POST` | List/create versioned `Strategy` & `StrategyVersion` |
| `/api/strategies/[id]` | `GET`, `PATCH`, `DELETE` | Strategy rules, versioning, archive |
| `/api/strategies/[id]/compare` | `GET` | Strategy version & experiment comparison metrics |
| `/api/checklists` | `GET`, `POST` | `ChecklistConfig` & `ChecklistVersion` CRUD |
| `/api/checklists/[id]` | `GET`, `PATCH`, `DELETE` | Update/delete checklist configurations |
| `/api/dictionary` | `GET`, `POST` | Playbook/strategy glossary (`StrategyDictionaryEntry`) |
| `/api/dictionary/[id]` | `PATCH`, `DELETE` | Edit/delete dictionary terms |
| `/api/tags` | `GET`, `POST` | User trade tags |
| `/api/tags/[id]` | `PATCH`, `DELETE` | Edit/delete tags |
| `/api/filter-presets` | `GET`, `POST` | Saved Trades Log filter presets |
| `/api/filter-presets/[id]` | `PATCH`, `DELETE` | Update/pin/delete filter preset |

### 2.5 Economic Calendar OCR & Telegram Integration
| Route | Methods | Purpose & Key Dependencies |
|---|---|---|
| `/api/economic-calendar/batches` | `GET`, `POST` | Upload screenshots (`sharp` + `tesseract.js` OCR in `economic-calendar-ocr.ts`), list import batches |
| `/api/economic-calendar/batches/[id]` | `GET`, `PATCH`, `DELETE` | Review OCR drafts, confirm import into `EconomicCalendarEvent`, delete batch + screenshots |
| `/api/economic-calendar/events` | `GET`, `POST` | Query verified events with IANA timezone/DST conversion (`economic-calendar.ts`) |
| `/api/economic-calendar/events/[id]` | `PATCH`, `DELETE` | Manual edit/delete of confirmed events |
| `/api/economic-calendar/screenshots/[id]` | `GET` | Signed URL for uploaded calendar screenshot |
| `/api/telegram/connection` | `GET`, `POST`, `DELETE` | Connect/encrypt bot token (AES-256-GCM), set webhook, disconnect |
| `/api/telegram/verify-channel` | `POST` | Verify target channel membership/permissions |
| `/api/telegram/link-token` | `POST` | Generate private chat link code (`/start <token>`) |
| `/api/telegram/settings` | `GET`, `PATCH` | Read/update global Telegram publishing switches & reminder settings |
| `/api/telegram/templates` | `GET`, `POST`, `PATCH`, `DELETE` | CRUD for user `TelegramCustomTemplate` rows used inside the Trade Composer |
| `/api/telegram/trade-post` | `GET`, `PUT` | Load/save per-trade `TelegramTradePost` draft, ordered `selectedMediaIds`, and placeholder values |
| `/api/telegram/publish` | `POST` | Manually queue/dispatch custom or standard trade post (`delivery-engine.ts`) |
| `/api/telegram/deliveries` | `GET`, `POST` | View delivery history, retry failed deliveries |
| `/api/telegram/news-alerts` | `GET`, `PATCH`, `POST` | Configure `TelegramNewsAlertSettings`, view history, trigger manual/test digest |
| `/api/telegram/webhook` | `POST` | Receive Telegram inline callbacks (`Mark Complete`, `Snooze 15m/1h`) & `/start` linking |
| `/api/telegram/worker` | `GET`, `POST` | Cron/worker endpoint processing due outbox jobs, task reminders, and daily news alerts |

### 2.6 Workflow, Tasks, Notifications, Settings & Data Operations
| Route | Methods | Purpose & Key Dependencies |
|---|---|---|
| `/api/tasks` | `GET`, `POST` | `TradingTask` CRUD + Telegram reminder scheduling |
| `/api/tasks/[id]` | `PATCH`, `DELETE` | Complete, snooze, edit, or delete task |
| `/api/goals` | `GET`, `POST`, `PATCH`, `DELETE` | Performance & discipline goals |
| `/api/notifications` | `GET`, `PATCH` | In-app notifications & mark-all-read |
| `/api/notifications/[id]` | `PATCH`, `DELETE` | Mark read or dismiss single notification |
| `/api/settings` | `GET`, `PATCH` | `UserSettings` (theme, onboarding, preferences, trading defaults) |
| `/api/search` | `GET` | Global fuzzy search across trades, observations, strategies, accounts, tasks (`fuzzy-search.ts`) |
| `/api/archive` | `GET`, `POST` | List/restore/permanently delete archived records |
| `/api/imports` | `GET`, `POST` | Parse & import CSV/XLSX broker statements (`import-parser.ts`, `broker-csv-presets.ts`) |
| `/api/imports/[id]` | `GET`, `DELETE` | Import row inspection & cleanup |
| `/api/broker-sync` | `GET`, `POST` | Read-only broker account/trade sync (`broker-sync.ts`) |
| `/api/exports` | `GET`, `POST` | Export filtered trades/reports (CSV/JSON/PDF-ready payloads) |
| `/api/backups` | `GET`, `POST`, `DELETE` | Create/download/restore full workspace backups |
| `/api/backups/preview` | `POST` | Preview backup archive contents & schema compatibility before restore |
| `/api/audit` | `GET` | Query user `AuditEvent` history |
