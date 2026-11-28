# AlphaPips — Route, Page & View Catalog

**App Router Entry:** `src/app/page.tsx` · **Navigation Store:** `src/lib/nav-store.ts` · **Nav Config:** `src/lib/navigation-config.ts`

AlphaPips uses a single App Router entry point (`/`) with client-side Zustand view routing (`ViewKey`) backed by REST API routes under `/api/*`.

---

## 1. Public & Legal Routes / ViewKeys

| ViewKey | Component | Purpose |
|---|---|---|
| `landing` | `src/components/views/landing-view.tsx` | Public product landing page with feature overview and auth entry |
| `signin` / `signup` | `src/components/views/auth-view.tsx` | Credentials sign-in & registration (`POST /api/auth`) |
| `terms` / `privacy` / `cookies` | `src/components/views/settings-view.tsx` / legal modal | Legal documentation (`/api/legal/[doc]`) |

---

## 2. Authenticated Application Views (`ALL_APP_VIEWS`)

### Navigation Groups (`APP_NAV_GROUPS` in `src/lib/navigation-config.ts`)

| Group | User-Facing Name | ViewKey | Shortcut | Component Path | Primary Purpose & Sub-Views |
|---|---|---|---|---|---|
| **OVERVIEW** | Dashboard | `dashboard` | `G D` | `src/components/views/dashboard-view.tsx` | KPI summary, equity curve, prop challenge status, customizable dashboard widgets |
| **JOURNAL** | Trades Log | `tradesLog` | `G T` | `src/components/views/trades-log-view.tsx` | 3 tabs (`Executed Trades`, `Observations`, `Favorites` via `trades-log-tabs.ts`), search, saved filter presets, pagination, post-save Telegram composer trigger |
| **JOURNAL** | Trading Calendar | `calendar` | `G C` | `src/components/views/calendar-view.tsx` | Monthly P&L heatmap, Forex Factory Economic Calendar OCR importer & verified schedule, Watchlist Outcomes |
| **ANALYZE** | Analytics Engine | `analytics` | `G A` | `src/components/views/analytics-view.tsx` | Performance metrics, Drawdown curve, Process vs Outcome matrix, Checklist adherence, Data Quality scanner, Report Builder |
| **ANALYZE** | Setups & Checklists | `setups` | `G S` | `src/components/views/playbooks-view.tsx` | Versioned strategies, checklist builder, strategy glossary dictionary, A/B experiments |
| **RISK & ACCOUNTS** | Accounts | `accounts` | — | `src/components/views/accounts-view.tsx` | Prop/Live/Demo trading accounts, multi-currency balances, read-only broker sync |
| **RISK & ACCOUNTS** | Prop Challenges | `propChallenges` | `G P` | `src/components/views/prop-challenges-view.tsx` | Multi-phase prop rules, daily/max drawdown gauges, breach diagnosis, payout tracking, simulator |
| **RISK & ACCOUNTS** | Risk Calculator | `riskCalculator` | `G R` | `src/components/views/risk-calculator-view.tsx` | Lot sizing calculator with deep-link handoff (`?symbol=...&entry=...`) to `tradeNew` |
| **TASKS** | Trading To-Do | `tradingTodo` | `G W` | `src/components/views/trading-todo-view.tsx` | Daily prep & review tasks, subtasks, priorities, Telegram reminder scheduling |
| **MANAGE** | Preferences | `settings` | `G ,` | `src/components/views/settings-view.tsx` | Tabs: `profile`, `trading`, `preferences` (Themes/Typography/Density), `telegram` (Connection/Alerts/Outbox), `legal` |
| **MANAGE** | Archived Records | `archived` | — | `src/components/views/archived-view.tsx` | Safely restore or permanently delete archived trades & observations |
| **MANAGE** | Backup / Restore | `backup` | — | `src/components/views/backup-view.tsx` | Export workspace snapshots, preview backups (`/api/backups/preview`), restore workspace |

### Nested & Secondary Views (Not in Primary Sidebar)
| ViewKey | Component Path | Purpose |
|---|---|---|
| `tradeNew` | `src/components/views/trade-form-view.tsx` | Quick Entry & 5-Step Advanced Trade Wizard (`trade-info`, `checklist`, `risk`, `exits`, `review`) with embedded `#publish-telegram-toggle` and `TelegramPostComposer` |
| `tradeDetail` | `src/components/views/trade-detail-view.tsx` | Full trade inspection, P&L breakdown, `ImageViewer`/annotations, `TradeReplay`, post-save `TradeTelegramComposerDialog` |
| `noTrades` | `src/components/views/no-trades-view.tsx` | Standalone No-Trade Observation form/list (also surfaced under Trades Log → `Observations` tab) |

---

## 3. Global Chrome, Modals, Drawers & Navigation
- **Desktop Sidebar** (`src/components/sidebar.tsx`): Collapsible grouped navigation + brand logo + keyboard shortcut badges.
- **Top Bar** (`src/components/top-bar.tsx`): Account selector filter, global search (`Ctrl/Cmd+K`), Multi-Panel Workspace toggle, Floating Widgets manager button, Market Clock, Offline Sync indicator, Profile menu (Theme switcher, Keyboard Shortcuts, Privacy Mask toggle, Preferences, Backup, Sign Out).
- **Mobile Navigation** (`src/components/mobile-nav.tsx`): Bottom bar + slide-out drawer synced with `APP_NAV_GROUPS`.
- **Onboarding & Tour** (`src/components/onboarding/welcome-screen.tsx`, `setup-wizard.tsx`, `tour.tsx`): Triggered automatically for new registrations (and replay controls in `Settings → Profile`).
