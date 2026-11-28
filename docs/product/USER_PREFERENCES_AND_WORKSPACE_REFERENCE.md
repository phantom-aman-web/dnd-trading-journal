# AlphaPips — User Preferences & Workspace Reference

---

## 1. Database-Persisted Preferences (`UserSettings` via `/api/settings`)

- **Appearance**: `theme` (`nordic`, `terminal`, `institutional`), `density` (`compact`, `comfortable`, `spacious`).
- **Regional & Trading Defaults**: `timezone`, `defaultRiskPct`, `maxTradesPerDay`, `dailyLossLimitPct`, `defaultSession`.
- **Onboarding & Notifications**: `onboardingVersion`, `onboardingState`, `walkthroughVersion`, `dailySummaryEnabled`, `telegramReminders`, `NotificationPreferences`.
- **Saved Filter Presets**: `FilterPreset` records persisted in PostgreSQL (`/api/filter-presets`).

---

## 2. Local / Client-Persisted Workspace State (Zustand + `localStorage`)

| Store | File | Persisted State |
|---|---|---|
| **Theme & Typography** | `src/components/theme-provider.tsx` | Theme (`dnd-theme`), interface/display/financial font selections, font size, density, tabular mono numbers |
| **Navigation** | `src/lib/nav-store.ts` | Active `view`, `selectedAccountId` filter, `sidebarCollapsed`, scroll positions |
| **Multi-Panel Workspace** | `src/lib/workspace-store.ts` | Split workspace active flag, `layout` (`2-col`, `2-row`, `3-col`, `4-grid`), `panels[]`, `linkedTradeId`, `linkedNoTradeId` |
| **7 Floating Widgets** | `src/lib/floating-widgets-store.ts` | Position (`x`, `y`), size (`width`, `height`), visibility, pinned/minimized state for `drawdown_monitor`, `quick_risk_calculator`, `daily_risk_limit`, `quick_notes`, `focus_timer`, `trading_tip`, `sticky_notes` |
| **Privacy Mask** | `src/lib/privacy-store.ts` | Global sensitive-figure masking (`isPrivate`) |
| **Trade Form Drafts** | `src/components/views/trade-form-view.tsx` | Unsaved trade fields + `publishToTelegram` + `telegramPost` (`alphapips-trade-draft-*`) |
| **Offline Queue** | `src/lib/offline-db.ts`, `offline-sync-engine.ts` | Queued offline mutations when `navigator.onLine === false` |
