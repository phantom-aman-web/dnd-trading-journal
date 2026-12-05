# AlphaPips — Canonical UX, Interaction & Performance Standards

**Status:** Mandatory Project-Wide Engineering Standard  
**Effective Date:** December 5, 2026  
**Scope:** All existing and future UI views, dialogs, mutations, API routes, background jobs, and navigation flows in AlphaPips.

Every developer and AI agent working on AlphaPips MUST follow every rule in this standard alongside the root rules in [AGENTS.md](../../AGENTS.md). No feature is complete merely because its happy-path functionality works; it must also pass every criterion in this standard and the [Mandatory Feature Acceptance Checklist](#mandatory-feature-acceptance-checklist).

---

## 1. Immediate Action-Button Feedback

1. Every interactive action button (`Save`, `Create`, `Complete`, `Delete`, `Recalculate`, `Backfill`, `Link`, `Sync`, `Restore`, etc.) MUST respond visibly in the next frame (`< 50ms`) when triggered via mouse, touch, or keyboard.
2. Standardize interactive buttons using `<ActionButton />` (`src/components/ui/action-button.tsx`) and `useOptimisticAction` / `useActionFeedback` (`src/lib/use-action-mutation.ts`) instead of ad-hoc loading flags.
3. Standard button states are strictly defined:
   - **Idle:** Default AlphaPips button styling.
   - **Pressed:** Immediate tactile subtle scale feedback (`active:scale-[0.98]`).
   - **Pending:** Inline spinner icon + explicit truthful progressive label (`Saving…`, `Updating…`, `Queued…`, `Synchronizing…`, `Recalculating…`, `Removing…`, `Processing…`).
   - **Success:** Brief non-blocking confirmation icon/label where appropriate (`Saved`, `Updated`) only **after** server persistence succeeds.
   - **Error:** Visible error state + understandable concise explanation + preserved user input + **Retry** recovery action.
4. **Never** block the entire screen with a full-page spinner for an ordinary action, and **never** disable unrelated controls across the app when one mutation is running.
5. Guard submission controls against double clicks (`in-flight` lock + `X-Idempotency-Key` where record creation could duplicate).

---

## 2. Safety Classification & Optimistic UI Policy

All mutations belong to one of four strict safety classes:

| Class | Operations | Required Behavior |
|---|---|---|
| **Class A — Low-Risk Reversible UI / Display** | Task completion toggle, priority/due-date/pin edits, tags, notes, theme/appearance/font/layout toggles, MT5 device display name, MT5 connection label, sync pause/resume | **Optimistic by default.** Update the UI immediately via `src/lib/optimistic.ts`, keep previous snapshot, sync asynchronously, silently reconcile or show brief toast on confirm, and roll back cleanly on failure. |
| **Class B — Create, Edit & Archive Metadata** | Create To-Do, create/edit Strategy/checklist metadata, create/edit Trading Account non-financial fields, create Prop Challenge settings, archive/restore list items | Represent safe optimistic UI state (temporary ID via `generateTempId` clearly flagged `_isProvisional: true` when inserted into lists), keep user form state intact on failure, reconcile authoritative server ID via `reconcileTempId`, and roll back on rejection. **Never** fabricate server IDs or financial outcomes. |
| **Class C — Financial & Compliance-Sensitive** | Create/close trade (realized P&L / outcome), partial exits, initial risk changes, broker-fact overrides, Prop Challenge rulebook updates, Prop Challenge status reconciliation (`Pass`/`Breach`/`Fail`), payout logging, MT5 account re-mapping | **Immediate pending UI feedback ONLY.** Never optimistically declare a closed win/loss, `Actual R`, initial-risk snapshot, broker fill, or Prop Challenge pass/breach result before the canonical server engine confirms it. Provisional rows may display submitted entry metadata cleanly marked `Saving…` / `Pending Confirmation` while server persistence runs. |
| **Class D — Destructive & Security-Sensitive** | Delete Trade, Delete Account, Delete Prop Challenge, `"DELETE MT5 DATA"`, Revoke Connector Device, Backup Restore | **Always retain explicit confirmation dialogs** (and server impact preview where established). Show `Removing…` / `Processing…` only after confirmation; remove/restore safely when confirmed or rollback immediately on failure. |

**Truthful Language Rule:** Immediate visual feedback is NOT fake success. Use `Queued…`, `Synchronizing…`, `Recalculating…`, or `Saving…` while in flight; only display `Saved`, `Completed`, or `Reconciled` once durably persisted.

---

## 3. Background Processing & Global Operation Center

1. Long-running work — MT5 history backfills, Prop Challenge recalculations, Economic Calendar JSON imports, Broker CSV/backup imports, full backups, restores, and exports — MUST execute asynchronously and allow the user to navigate away freely.
2. Track multi-step and long-running work through `useBackgroundOpsStore` (`src/lib/background-ops-store.ts`) surfaced inside the unified TopBar `<BackgroundOperationsPill />` (`src/components/navigation/background-operations-pill.tsx`).
3. Server-durable jobs (`Mt5BackfillRun`, `EconomicCalendarImportBatch`, `Import`) MUST reconcile via `/api/operations` so active status survives navigation and full browser reloads.
4. Show only honest measurable progress (`processedCount / totalCount`) or an honest indeterminate pulse indicator — **never** fabricate percentages.
5. **Floating Widget Limit:** **Never** add an 8th floating widget. Top-bar operation indicators handle background tasks cleanly.

---

## 4. Branded Dashboard First-Load Experience

1. Authenticated initial Dashboard loads use `<StartupSplash />` (`src/components/brand/startup-splash.tsx`), built exclusively with the existing `<BrandLogoMark />` / `"AlphaPips"` identity, `PRO` badge, theme tokens (`Nordic`, `Sleek Terminal`, `Slate Contrast`), balanced slogan (**"Clarity in every trade."**), and a single lightweight progress line.
2. **Authentication Safety:** Never render the authenticated splash or expose user-scoped data before session authentication resolves (`Landing`, `Sign In`, and `Sign Up` bypass it cleanly).
3. **No Flash / No Artificial Delay:** Wait `80ms` before showing the splash so fast warm loads skip directly to the Dashboard without flashing; once displayed, apply only a minimal smooth reveal (`~280ms`) without delaying startup data availability.
4. **Never show on sub-navigation:** Page switches inside `AppShell` must never display the full-screen splash.
5. Respect `@media (prefers-reduced-motion: reduce)` and `data-reduced-motion="true"`.

---

## 5. Tiered Startup Bootstrap & Data Prefetching

Startup data loading uses four deliberate tiers rather than blind eager fetching:

- **Tier 0 — Essential Bootstrap (`GET /api/bootstrap`):** Authenticated user identity, workspace settings (theme, density, fonts, timezones, onboarding version), accounts list, active background operations, and integration flags — resolved in parallel from compact indexed projections in one initial roundtrip and seeded directly into React Query caches.
- **Tier 1 — Initial Visible Dashboard:** Period aggregate metrics (`thisMonth` / active preset), recent trades compact summary (top 10), and active prop-account alerts — loaded strictly from canonical backend engines with narrow `select` projections.
- **Tier 2 — High-Value Background Preloading (`src/lib/prefetch-manager.ts`):** After Dashboard is interactive (via `requestIdleCallback`), warm page 1 (`limit=20`) of Trades Log, To-Do tasks, Strategies summary, and Accounts — **never** full trade archives, unlimited calendar ranges, all execution fills, or all equity snapshots.
- **Tier 3 — Intent Prefetching:** Prefetch compact essential route payloads on sidebar/drawer/link hover or keyboard focus (debounced `90ms`, deduped per freshness window).

**React Query Cache Freshness Policies (`src/lib/query-policies.ts`):**
- `MT5_LIVE` (`staleTime: 4s`) — live positions, pending orders, terminal telemetry.
- `DASHBOARD_METRICS` (`staleTime: 25s`), `PROP_CHALLENGES` (`staleTime: 20s`), `TRADES_LIST` (`staleTime: 30s`), `ACCOUNTS` (`staleTime: 30s`) — invalidated deterministically on mutations.
- `ANALYTICS` (`staleTime: 60s`), `PREFERENCES` / `REFERENCE_CATALOG` (`staleTime: 5m`) — avoid redundant refetches on window focus (`refetchOnWindowFocus: false` by default).

---

## 6. Navigation, Transitions, Loading Skeletons & State Preservation

1. Preserve the existing client SPA model (`useNav` + URL query sync `?v=...` + user-scoped `sessionStorage` state & `<main>` scroll restoration). Never use full-page reloads (`window.location.href` / `.reload()`) for internal route navigation.
2. Code-split heavy non-initial routes in `AppShell` via `next/dynamic` with structure-matching skeletons (`<ViewSkeleton />`) to minimize initial JS parse/long tasks and eliminate CLS.
3. Apply subtle `.alphapips-view-enter` CSS opacity/translate transitions (`140ms ease-out`, disabled under reduced motion). Never animate individual table cells or delay pointer interaction.
4. Transient modals/dialogs/popovers MUST NOT reopen automatically after refresh.
5. Error states inside any card or view MUST preserve surrounding workspace chrome and offer a concise Retry action rather than leaving infinite skeletons.

---

## 7. Confirmation Dialogs, Error Recovery, Accessibility & Responsive UI

1. **Error Recovery:** Every failed optimistic update MUST roll back only the affected item(s) (`rollbackOptimisticInsert` / `rollbackOptimisticUpdate`), preserve all user-entered form/filter values, retain the active idempotency key for safe retries, and surface the actual failure message.
2. **Concise Copy:** Preserve AlphaPips' text-reduction standard. Keep button labels, helper text, and empty/error states brief and actionable — avoid filler paragraphs.
3. **Responsive & Overflow Safety:** Multi-action card toolbars MUST wrap freely (`flex-wrap` WITHOUT `shrink-0`) or stack cleanly above/below metadata (`min-w-0`, `break-words`, `break-all` on terminal paths) across `1440px`, `1024px–1280px`, `390px`, and `360px` viewports with zero overlapping controls and `0px` horizontal page overflow.
4. **Accessibility:** Full keyboard operability (`Enter`/`Space`/Focus ring visible), `aria-busy` on pending controls, `role="status"` / polite live announcements where useful, non-color-only status indicators, and strict reduced-motion compliance.
5. **Visual Identity:** Honor the three canonical themes (**Nordic**, **Sleek Terminal**, **Slate Contrast**), existing typography (`Inter`, `Plus Jakarta Sans`, `JetBrains Mono`, `Playfair Display`, `Cinzel`), and existing layout proportions.

---

## 8. Backend Query & Performance Discipline

1. Use narrow Prisma `select` projections on list, bootstrap, dashboard, and analytics endpoints — never transfer unused large JSON columns (`setupJson`, `thesisJson`, `lessons`, `planAdherenceJson`, `draftJson`) unless needed by the handler's domain checks or detail view.
2. Maintain composite database indexes on hot tenant queries (`[userId, isArchived, exitTime]`, `[userId, isArchived, isDraft, entryTime]`, `[userId, accountId, isArchived]`).
3. Avoid duplicate identical fetches across layout shell widgets (share canonical React Query keys such as `["accounts", userId]`, `["settings"]`, `["me", userId]`).
4. Gate conditional widgets (`FavoriteTradesWidget` only queries when `favoriteCount > 0`) so idle startup does not fetch unused records.

---

## Mandatory Feature Acceptance Checklist

Before marking ANY new feature, enhancement, or bugfix complete, verify every item:

1. **Immediate Action Feedback:** Does the button/control respond within the next frame (`idle -> pending` spinner + progressive label) without blocking unrelated UI?
2. **Safe Optimistic UI:** Is a safe Class A/B optimistic update applied where reversible, while Class C financial/compliance results remain server-authoritative?
3. **Truthful States:** Does the UI distinguish `Queued…` / `Synchronizing…` / `Recalculating…` / `Saving…` from confirmed completion (never faking progress % or P&L/pass results)?
4. **Asynchronous Execution & Navigation Freedom:** Can the user navigate elsewhere while slow/background operations finish cleanly via `<BackgroundOperationsPill />`?
5. **Authoritative Reconciliation:** Do affected React Query caches and UI views automatically update with confirmed server results on completion?
6. **Context & Scroll Preservation:** Are active view/sub-tabs, filters, pagination, account selection, and scroll position preserved across navigation, Back/Forward, and refresh?
7. **Duplicate-Submission Safety:** Are rapid double-clicks and failed retries safe against creating duplicate trades, challenges, tasks, or background jobs?
8. **Error Recovery & Rollback:** Does a rejected request roll back affected optimistic UI cleanly, keep form inputs intact, and offer retry without page reload?
9. **No Unnecessary Full-Page Reloads / Splashes:** Does navigation stay within the SPA without triggering full reloads or re-flashing the startup splash?
10. **Bounded Data Loading:** Does the feature avoid eagerly fetching full history or unused datasets on startup, using tier-appropriate `staleTime` and pagination?
11. **Responsive & Mobile Fit:** Verified clean without horizontal overflow, crushed columns, or button collisions at `1440×900`, `1024–1180px`, `390×844`, and `360×800`?
12. **Concise Copy & Accessibility:** Minimal clear labels/messages, keyboard operable, screen-reader friendly, and compliant with reduced motion?
13. **Design Integrity:** Consistent across Nordic, Sleek Terminal, and Slate Contrast using existing AlphaPips brand tokens and preserving the 7-floating-widget limit?
