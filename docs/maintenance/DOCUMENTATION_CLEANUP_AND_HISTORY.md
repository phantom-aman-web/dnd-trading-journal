# AlphaPips — Documentation Cleanup & History

**Cleanup Date:** 2026-11-29 · **Scope:** Markdown-only documentation audit and rebuild (zero non-Markdown files modified).

---

## A. Documentation Audit Summary

- **Pre-existing Project Markdown Files Discovered**: 43 project-owned `.md` files (excluding `node_modules` / `.next` / `.git`, and excluding 26 prior `D` deletions already present in the working tree before this task began).
- **Identified Documentation Issues**:
  - Duplicate copies of 7 `ALPHAPIPS_*.md` files existed simultaneously in `/` and `docs/`.
  - Legacy DnD phase specifications, build worklogs (`worklog.md`, `upload/DnD.md`), old upgrade plans (`five-phase-upgrade.md`), and 18 `agent-ctx/*.md` task scratchpads described superseded SQLite/local-storage architectures, removed Trades Log tabs, old dark-only Sleek Terminal tokens, and removed Settings Telegram template editors.
  - Missing root `README.md` and missing unified master documentation index.

---

## B. Deleted Obsolete / Redundant Documents (41 Files)

| Original Location | Reason for Deletion | Replacement Reference |
|---|---|---|
| `ALPHAPIPS_PROJECT_ATLAS.md` & `docs/ALPHAPIPS_PROJECT_ATLAS.md` | Duplicate & superseded by Master Project Reference | `ALPHAPIPS_MASTER_PROJECT_REFERENCE.md` |
| `ALPHAPIPS_DATA_AND_API_REFERENCE.md` & `docs/ALPHAPIPS_DATA_AND_API_REFERENCE.md` | Duplicate & missing newest routes/split DB schema doc | `docs/architecture/DATA_AND_API_ARCHITECTURE_REFERENCE.md`, `DATABASE_SCHEMA_AND_DATA_OWNERSHIP_REFERENCE.md` |
| `ALPHAPIPS_DESIGN_SYSTEM_REFERENCE.md` & `docs/ALPHAPIPS_DESIGN_SYSTEM_REFERENCE.md` | Duplicate & outdated Sleek Terminal styling | `docs/design/DESIGN_SYSTEM_AND_VISUAL_IDENTITY_REFERENCE.md` |
| `ALPHAPIPS_FINANCIAL_ALGORITHMS_REFERENCE.md` & `docs/ALPHAPIPS_FINANCIAL_ALGORITHMS_REFERENCE.md` | Duplicate & superseded | `docs/finance/FINANCIAL_ALGORITHMS_AND_BUSINESS_LOGIC_MASTER_REFERENCE.md` |
| `ALPHAPIPS_MODULE_DEPENDENCY_MAP.md` & `docs/ALPHAPIPS_MODULE_DEPENDENCY_MAP.md` | Duplicate & superseded | `docs/architecture/MODULE_DEPENDENCY_AND_SHARED_SERVICES_MAP.md` |
| `ALPHAPIPS_ROUTE_AND_PAGE_CATALOG.md` & `docs/ALPHAPIPS_ROUTE_AND_PAGE_CATALOG.md` | Duplicate & outdated profile/settings controls | `docs/architecture/ROUTE_PAGE_AND_VIEW_CATALOG.md` |
| `ALPHAPIPS_TEST_COVERAGE_AND_KNOWN_ISSUES.md` & `docs/ALPHAPIPS_TEST_COVERAGE_AND_KNOWN_ISSUES.md` | Duplicate & stale test counts | `docs/engineering/TESTING_QA_AND_RELEASE_REFERENCE.md` |
| `ALPHAPIPS_MAJOR_PRODUCT_UPGRADE_REPORT.md`, `ALPHAPIPS_PRODUCT_EXPANSION_REPORT.md`, `ALPHAPIPS_STAGE_1_FINANCIAL_INTEGRITY_REPAIR_REPORT.md`, `ALPHAPIPS_TELEGRAM_AND_TERMINAL_CORRECTION_REPORT.md` | Point-in-time historical execution reports consolidated | `docs/product/MAJOR_PRODUCT_FUNCTIONALITY_UPGRADE_REPORT.md`, `TELEGRAM_INTEGRATION_AND_AUTOMATION_REFERENCE.md` |
| `TELEGRAM_INTEGRATION_GUIDE.md` | Outdated (described removed Settings template UI) | `docs/product/TELEGRAM_INTEGRATION_AND_AUTOMATION_REFERENCE.md` |
| `TRADING_JOURNAL_AUDIT.md`, `five-phase-upgrade.md`, `worklog.md`, `upload/DnD.md` | Legacy DnD/SQLite pre-rebuild specs & logs | `ALPHAPIPS_MASTER_PROJECT_REFERENCE.md` |
| `agent-ctx/*.md` (18 files) | Internal historical task context notes | Superseded by structured `docs/` knowledge base |

---

## C. Preserved Documents (2 Files)

| File | Reason Preserved |
|---|---|
| `AGENTS.md` | Active Next.js 16 agent rules referenced by tooling and `next dev` |
| `CLAUDE.md` | Project instruction pointer (`@AGENTS.md`) |

---

## D. Created Authoritative Documentation (20 Files)

1. `README.md` — Repository entry point.
2. `ALPHAPIPS_MASTER_PROJECT_REFERENCE.md` — Primary project overview & navigation hub.
3. `docs/DOCUMENTATION_INDEX.md` — Categorized master index.
4. `docs/architecture/DATA_AND_API_ARCHITECTURE_REFERENCE.md` — Complete 67-route API inventory & request lifecycle.
5. `docs/architecture/DATABASE_SCHEMA_AND_DATA_OWNERSHIP_REFERENCE.md` — All 51 Prisma models & `user-data-deletion.ts` ownership manifest.
6. `docs/architecture/MODULE_DEPENDENCY_AND_SHARED_SERVICES_MAP.md` — View/Store/API/Engine/Model dependency map.
7. `docs/architecture/ROUTE_PAGE_AND_VIEW_CATALOG.md` — ViewKeys, navigation groups, Trades Log 3-tab catalog.
8. `docs/architecture/AUTHENTICATION_AND_SECURITY_REFERENCE.md` — JWT auth, isolation, encryption, upload checks, deletion scopes.
9. `docs/design/DESIGN_SYSTEM_AND_VISUAL_IDENTITY_REFERENCE.md` — 3 themes, Hybrid Sleek Terminal tokens, typography, components.
10. `docs/finance/FINANCIAL_ALGORITHMS_AND_BUSINESS_LOGIC_MASTER_REFERENCE.md` — Precision formulas & business rules.
11. `docs/product/MAJOR_PRODUCT_FUNCTIONALITY_UPGRADE_REPORT.md` — Verified status across all product areas.
12. `docs/product/TELEGRAM_INTEGRATION_AND_AUTOMATION_REFERENCE.md` — Embedded Trade Composer, save-then-publish, albums.
13. `docs/product/ECONOMIC_CALENDAR_OCR_AND_NEWS_ALERTS_REFERENCE.md` — `sharp` + `tesseract.js` OCR, DST conversion, daily alerts.
14. `docs/product/ONBOARDING_AND_PRODUCT_WALKTHROUGH_REFERENCE.md` — 5-step wizard & 12-step tour v2.
15. `docs/product/USER_PREFERENCES_AND_WORKSPACE_REFERENCE.md` — DB vs local Zustand state, split workspace, 7 widgets.
16. `docs/engineering/TESTING_QA_AND_RELEASE_REFERENCE.md` — Test commands, latest observed results, safety rules.
17. `docs/engineering/BACKGROUND_JOBS_AND_SCHEDULING_REFERENCE.md` — Worker auth, optimistic leases, retries, cleanup jobs.
18. `docs/engineering/FILE_STORAGE_AND_MEDIA_REFERENCE.md` — Supabase `media` bucket, signed URLs, magic bytes.
19. `docs/maintenance/PROJECT_MAINTENANCE_AND_DEVELOPMENT_GUIDE.md` — Startup, commands, env variable names, safety rules.
20. `docs/maintenance/DOCUMENTATION_CLEANUP_AND_HISTORY.md` — This audit & cleanup report.

---

## E. Using the Knowledge Base

Start with [ALPHAPIPS_MASTER_PROJECT_REFERENCE.md](../../ALPHAPIPS_MASTER_PROJECT_REFERENCE.md) for system orientation, then jump to specialized domain documents via [docs/DOCUMENTATION_INDEX.md](../DOCUMENTATION_INDEX.md).

## F. Accuracy, Coverage & Git Verification

- **Verified from Source**: All 51 Prisma models, 67 API route files, 17 views, `package.json` dependencies, `globals.css` theme tokens, `financial-engine.ts`, `user-data-deletion.ts`, `delivery-engine.ts`, `economic-calendar-ocr.ts`, and `top-bar.tsx` were inspected directly.
- **Unverified Live Areas**: Runtime UI rendering in Chrome was not executed due to the host `DevToolsActivePort` blocker noted in `TESTING_QA_AND_RELEASE_REFERENCE.md`.
- **Git Verification**: Confirmed via `git status --short` after final edit that **only** `.md` files were added/deleted (preserving pre-existing working-tree deletions and modifying zero `.ts`/`.tsx`/`.json`/`.css`/`.prisma` files).
