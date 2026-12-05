<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# AlphaPips Mandatory UX, Interaction & Performance Rules

Before implementing or modifying any UI component, workflow, API endpoint, or state flow in AlphaPips, read and follow the canonical project standard in full:

- [`docs/architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md`](docs/architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md)

Core non-negotiables enforced across every task:
1. **Immediate Action Feedback & Shared Primitives:** Use `<ActionButton />` (`src/components/ui/action-button.tsx`), `useOptimisticAction` / `useActionFeedback` (`src/lib/use-action-mutation.ts`), `src/lib/optimistic.ts`, and `useBackgroundOpsStore` (`src/lib/background-ops-store.ts`) + `<BackgroundOperationsPill />` (`src/components/navigation/background-operations-pill.tsx`). Never add an 8th floating widget.
2. **Safety Classes A–D:** Apply safe optimistic UI on Class A/B actions with atomic rollback and preserved form state; never optimistically fabricate trade P&L/outcomes/fills/Actual R or Prop Challenge pass/breach results (Class C); preserve confirmations and impact previews for Class D destructive actions.
3. **Truthful Status & Idempotency:** Distinguish `Saving…` / `Queued…` / `Synchronizing…` / `Recalculating…` from confirmed persistence; protect create/retry flows against duplicate clicks and duplicate records.
4. **Tiered Loading & Freshness:** Respect `/api/bootstrap` Tier 0–1 startup, `<StartupSplash />` threshold rules (authenticated initial load only), Tier 2–3 bounded prefetch (`src/lib/prefetch-manager.ts`), and domain `staleTime` policies (`src/lib/query-policies.ts`). Never eagerly load unlimited trade history on startup.
5. **State, Responsive Fit & Design Integrity:** Preserve URL + user-scoped navigation/scroll state (`src/lib/view-state.ts`, `src/lib/nav-store.ts`), keep UI copy concise, avoid wrapping-preventing `shrink-0` on multi-button toolbars, maintain `0px` horizontal overflow across desktop/laptop/mobile (`1440px`, `1024–1280px`, `390px`, `360px`), and honor all three themes (`Nordic`, `Sleek Terminal`, `Slate Contrast`).
6. **Sign-Off Gate:** Verify every change against all 13 items in the **Mandatory Feature Acceptance Checklist** inside `docs/architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md`.
