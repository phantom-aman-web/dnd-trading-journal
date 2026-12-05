# AlphaPips — Documentation Index

Central navigation index for the AlphaPips technical knowledge base. Reviewed: **2026-11-29**.

---

## Master Project
| Title | Purpose | Audience | Location |
|---|---|---|---|
| **Master Project Reference** | Complete architectural, product, financial, integration, and security overview | All engineers & AI agents | [ALPHAPIPS_MASTER_PROJECT_REFERENCE.md](../ALPHAPIPS_MASTER_PROJECT_REFERENCE.md) |
| **Canonical UX & Interaction Standards** | Mandatory UI responsiveness, Class A–D optimistic rules, background ops, splash, prefetch & cache policies | All engineers & AI agents | [ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md](./architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md) |
| **Repository README** | Concise quick-start & stack summary | New contributors | [README.md](../README.md) |

## Architecture & Database
| Title | Purpose | Audience | Location |
|---|---|---|---|
| **Data & API Architecture** | 67 API route handlers, validation, caching, idempotency, data flows | Backend & full-stack engineers | [DATA_AND_API_ARCHITECTURE_REFERENCE.md](./architecture/DATA_AND_API_ARCHITECTURE_REFERENCE.md) |
| **Database Schema & Data Ownership** | All 51 Prisma models, relations, financial units, `user-data-deletion.ts` manifest | Database & backend engineers | [DATABASE_SCHEMA_AND_DATA_OWNERSHIP_REFERENCE.md](./architecture/DATABASE_SCHEMA_AND_DATA_OWNERSHIP_REFERENCE.md) |
| **Module Dependency & Shared Services** | View-to-API-to-Engine-to-Model dependency matrix | Full-stack architects | [MODULE_DEPENDENCY_AND_SHARED_SERVICES_MAP.md](./architecture/MODULE_DEPENDENCY_AND_SHARED_SERVICES_MAP.md) |
| **Route, Page & View Catalog** | All ViewKeys, navigation groups, Trades Log 3-tab layout, nested views | Frontend engineers & QA | [ROUTE_PAGE_AND_VIEW_CATALOG.md](./architecture/ROUTE_PAGE_AND_VIEW_CATALOG.md) |
| **Authentication & Security** | JWT sessions, tenant isolation, AES-256-GCM secrets, upload checks, data deletion | Security & backend engineers | [AUTHENTICATION_AND_SECURITY_REFERENCE.md](./architecture/AUTHENTICATION_AND_SECURITY_REFERENCE.md) |

## Financial Logic
| Title | Purpose | Audience | Location |
|---|---|---|---|
| **Financial Algorithms & Business Logic** | P&L, sizing, R-multiples, drawdown, prop rules, Process vs Outcome, adherence, data quality | Financial & QA engineers | [FINANCIAL_ALGORITHMS_AND_BUSINESS_LOGIC_MASTER_REFERENCE.md](./finance/FINANCIAL_ALGORITHMS_AND_BUSINESS_LOGIC_MASTER_REFERENCE.md) |

## Design System
| Title | Purpose | Audience | Location |
|---|---|---|---|
| **Design System & Visual Identity** | Nordic, Hybrid Sleek Terminal (`#BBE6E4`/`#FFFFFF`/`#3C6E71`), Slate Contrast, typography, components | Frontend & design engineers | [DESIGN_SYSTEM_AND_VISUAL_IDENTITY_REFERENCE.md](./design/DESIGN_SYSTEM_AND_VISUAL_IDENTITY_REFERENCE.md) |

## Product & Integrations
| Title | Purpose | Audience | Location |
|---|---|---|---|
| **Major Product Functionality Upgrade Report** | Verified status of all core journal, prop, analytics, OCR, Telegram, and UX features | Product & engineering leads | [MAJOR_PRODUCT_FUNCTIONALITY_UPGRADE_REPORT.md](./product/MAJOR_PRODUCT_FUNCTIONALITY_UPGRADE_REPORT.md) |
| **Telegram Integration & Automation** | Embedded New Trade composer, save-then-publish, albums, placeholders, outbox | Integration & full-stack engineers | [TELEGRAM_INTEGRATION_AND_AUTOMATION_REFERENCE.md](./product/TELEGRAM_INTEGRATION_AND_AUTOMATION_REFERENCE.md) |
| **Economic Calendar OCR & News Alerts** | `sharp` + `tesseract.js` OCR importer, DST conversion, daily Telegram news digests | Backend & integration engineers | [ECONOMIC_CALENDAR_OCR_AND_NEWS_ALERTS_REFERENCE.md](./product/ECONOMIC_CALENDAR_OCR_AND_NEWS_ALERTS_REFERENCE.md) |
| **Onboarding & Product Walkthrough** | 5-step Setup Wizard, 12-step Product Tour, versioning, replay controls | Frontend & product engineers | [ONBOARDING_AND_PRODUCT_WALKTHROUGH_REFERENCE.md](./product/ONBOARDING_AND_PRODUCT_WALKTHROUGH_REFERENCE.md) |
| **User Preferences & Workspace** | `UserSettings` vs Zustand local state, split panels, 7 floating widgets, privacy mask | Frontend engineers | [USER_PREFERENCES_AND_WORKSPACE_REFERENCE.md](./product/USER_PREFERENCES_AND_WORKSPACE_REFERENCE.md) |

## Engineering, Operations & Maintenance
| Title | Purpose | Audience | Location |
|---|---|---|---|
| **Testing, QA & Release** | Test suites, verification commands, observed results, safe DB/Telegram testing rules | QA & release engineers | [TESTING_QA_AND_RELEASE_REFERENCE.md](./engineering/TESTING_QA_AND_RELEASE_REFERENCE.md) |
| **Background Jobs & Scheduling** | `/api/telegram/worker`, cron auth, job leases, retries, `StorageCleanupJob` | Backend & DevOps engineers | [BACKGROUND_JOBS_AND_SCHEDULING_REFERENCE.md](./engineering/BACKGROUND_JOBS_AND_SCHEDULING_REFERENCE.md) |
| **File Storage & Media** | Supabase `media` bucket, magic-byte validation, signed URLs, cleanup retries | Backend & storage engineers | [FILE_STORAGE_AND_MEDIA_REFERENCE.md](./engineering/FILE_STORAGE_AND_MEDIA_REFERENCE.md) |
| **Project Maintenance & Development Guide** | Startup commands, env variable names (no values), safety rules | All developers | [PROJECT_MAINTENANCE_AND_DEVELOPMENT_GUIDE.md](./maintenance/PROJECT_MAINTENANCE_AND_DEVELOPMENT_GUIDE.md) |
| **Documentation Cleanup & History** | Complete inventory of deleted, retained, and newly created Markdown documents | Technical documentation auditors | [DOCUMENTATION_CLEANUP_AND_HISTORY.md](./maintenance/DOCUMENTATION_CLEANUP_AND_HISTORY.md) |
| **Global UX, Performance & Loading Review** | Baseline vs After metrics, Chrome E2E verification results, and defect resolutions | Engineers & QA auditors | [ALPHAPIPS_GLOBAL_UX_PERFORMANCE_AND_LOADING_REVIEW.md](./quality/ALPHAPIPS_GLOBAL_UX_PERFORMANCE_AND_LOADING_REVIEW.md) |
