# AlphaPips — Onboarding & Product Walkthrough Reference

**Stores & Components:** `src/lib/onboarding-store.ts` · `src/lib/navigation-config.ts` · `src/components/onboarding/welcome-screen.tsx` · `src/components/onboarding/setup-wizard.tsx` · `src/components/onboarding/tour.tsx`

---

## 1. Versioning & Trigger Behavior

- `CURRENT_ONBOARDING_VERSION = 2`, `CURRENT_WALKTHROUGH_VERSION = 2` (`src/lib/onboarding-store.ts`).
- Shown automatically to newly registered users (`state: "not_started" -> "welcome" -> "setup" -> "tour" -> "completed"`), persisted both in Zustand (`localStorage`) and `UserSettings` (`/api/settings`).
- **Replay Controls**: Available inside `Settings → Profile` (`Run 5-Step Setup Wizard` / `Replay Product Walkthrough` in `src/components/views/settings-view.tsx`). *(Removed from the top-right profile dropdown in `src/components/top-bar.tsx`.)*

---

## 2. Five-Step Setup Wizard (`TOTAL_SETUP_STEPS = 5`)

1. **`welcome`**: Theme (`Nordic`, `Sleek Terminal` with `["#BBE6E4", "#FFFFFF", "#3C6E71"]` swatches, `Slate Contrast`), layout density (`comfortable` / `compact`), and timezone.
2. **`instruments`**: Preferred trading symbols (`selectedSymbols`, default `["EURUSD", "XAUUSD"]`).
3. **`account`**: Optional initial trading account creation (`createAccount`, `accountName`, `accountType`, `accountBroker`, `accountCurrency`, `accountBalance`).
4. **`preferences`**: Default session (`asia` / `london` / `ny_am` / `ny_pm`), `defaultRiskPct`, `maxTradesPerDay`, `dailyLossLimitPct`.
5. **`alerts`**: Daily summary toggle (`enableDailySummary`) and Telegram reminder opt-in (`telegramReminders`).

All optional steps can be skipped or resumed cleanly via persisted `setupDraft` and `completedSteps`.

---

## 3. Product Walkthrough (`TOTAL_TOUR_STEPS = 12`)

- Steps in `src/components/onboarding/tour.tsx` are synchronized dynamically with `APP_NAV_GROUPS` (`src/lib/navigation-config.ts`) via `data-tour` attributes across Desktop Sidebar and Mobile Nav.
- Verified by `src/lib/onboarding-and-walkthrough.test.ts` to exclude deprecated `"All Entries"` / `"All Trades"` labels and outdated Settings Telegram template descriptions.
