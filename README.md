# AlphaPips — Trading Journal & Performance Analytics Platform

AlphaPips is a full-stack trading journal, financial analytics engine, prop-firm challenge tracker, and Telegram automation platform built with Next.js 16, React 19, Prisma, PostgreSQL, and Supabase Storage.

## Main Capabilities
- **Trade Capture & Journal**: Quick Entry & 5-step Trade Wizard, planned-vs-actual adherence, versioned strategies & checklists, No-Trade Observations, Favorites, and annotated screenshots.
- **Financial & Behavioral Analytics**: Cents/decimal-safe P&L, R-multiples, drawdown curves, Process vs Outcome matrix, checklist adherence, and data quality scanning.
- **Prop Firm Challenge Tracking**: Multi-phase rules, daily/max drawdown monitoring, breach diagnosis, and payout history.
- **Telegram Integration**: Embedded per-trade custom composer & screenshot album publishing directly inside New Trade creation, To-Do reminders, and Daily Major Economic News Alerts.
- **Economic Calendar OCR**: Screenshot-based Forex Factory importer (`sharp` + `tesseract.js`) with human review and DST-aware timezone conversion.
- **Workspaces & Themes**: 3 themes (**Nordic**, hybrid **Sleek Terminal**, **Slate Contrast**), multi-panel split workspace, 7 floating widgets, backup/restore, and complete user data deletion.

## Technology Stack
- **Framework**: Next.js `^16.1.1` (App Router) · React `^19.0.0` · TypeScript `^5`
- **Styling**: Tailwind CSS `^4` · Radix UI · Recharts `^2.15.4` · Lucide Icons
- **Data & Storage**: Prisma `^6.11.1` · PostgreSQL · Supabase Storage (`@supabase/supabase-js`)
- **State & Testing**: Zustand `^5.0.6` · TanStack Query `^5.82.0` · `decimal.js` · `tesseract.js` · `sharp` · `bun test`

## Local Startup
```bash
bun install
bun run dev
```

## Documentation
- **Start Here:** [ALPHAPIPS_MASTER_PROJECT_REFERENCE.md](./ALPHAPIPS_MASTER_PROJECT_REFERENCE.md)
- **Full Documentation Index:** [docs/DOCUMENTATION_INDEX.md](./docs/DOCUMENTATION_INDEX.md)
