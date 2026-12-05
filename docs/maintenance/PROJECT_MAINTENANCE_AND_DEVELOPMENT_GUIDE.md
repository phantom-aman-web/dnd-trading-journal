# AlphaPips — Project Maintenance & Development Guide

---

## 1. Local Startup & Package Manager

- **Package Manager / Runtime**: `bun` (tests, scripts) + Node.js (`scripts/ensure-neon-env.mjs`, `next dev`, `next build`).
- **Commands** (`package.json`):
  - `bun run dev`: Runs `predev` (`node scripts/ensure-neon-env.mjs`) and starts `next dev -p 3000`.
  - `bun run build`: Runs `prebuild`, `next build`, and `node scripts/copy-standalone-assets.mjs`.
  - `bun run start`: Launches standalone production server (`NODE_ENV=production bun .next/standalone/server.js`).
  - `bun run lint`: Runs `eslint .`.
  - `bunx tsc --noEmit`: Strict TypeScript check.
  - `bun run test` / `bun test <path>`: Runs Bun test suites.
  - `bun run db:generate`: Regenerates Prisma Client (`prisma generate`).

---

## 2. Environment Variable Names (No Values)

- **Database**: `DATABASE_URL`, `DIRECT_URL` (PostgreSQL / Neon)
- **Auth & Crypto**: `SESSION_SECRET` (>= 32 chars in production), `TELEGRAM_ENCRYPTION_KEY` (or bot encryption key)
- **Supabase Storage**: `PROJECT_URL` / `NEXT_PUBLIC_SUPABASE_URL`, `SERVICE_ROLE_KEY` / `SUPABASE_SERVICE_ROLE_KEY`
- **Background Workers**: `CRON_SECRET`, `TELEGRAM_WORKER_SECRET`

---

## 3. Mandatory Developer Safety Rules

1. **New Prisma Models**: Every new user-owned model **must** be added to `USER_OWNED_DATA_MANIFEST` (or `NON_WORKSPACE_SCHEMA_MODELS` with justification) in `src/lib/user-data-deletion.ts`. Verify with `bun test src/lib/user-data-deletion.test.ts`.
2. **Financial Math**: Never compute P&L or balances in floating-point dollars; route calculations through `src/lib/financial-engine.ts` and `src/lib/money.ts`.
3. **Database & Git Safety**: Never run `prisma db push --accept-data-loss` or `prisma migrate reset` against shared/production databases; never commit `.env` or secret values.
4. **UX, Interaction & Performance Compliance**: Every UI feature must adhere to `docs/architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md` (mandatory immediate button feedback, Class A–D safety rules, background operation tracking, tiered caching, mobile responsiveness, and concise copy).
