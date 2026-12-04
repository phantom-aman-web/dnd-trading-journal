import { PrismaClient } from "@prisma/client";

// ─── DATABASE CONFIGURATION GUARD (PERMANENT FIX) ─────────────────────────
// SPEC: Neon PostgreSQL is the AUTHORITATIVE database. NO SQLite fallback.
//
// Root cause of recurring .env reversion:
//   The Z.ai sandbox platform's initialization writes .env with the template
//   default DATABASE_URL=file:/home/z/my-project/db/custom.db at container
//   start. This guard detects that and fails LOUDLY with a clear error,
//   rather than silently falling back to SQLite.
//
// This guard runs BEFORE PrismaClient instantiation. If DATABASE_URL is
// missing or not postgresql://, the app refuses to start.

if (typeof window === "undefined") {
  const DATABASE_URL = process.env.DATABASE_URL;

  if (!DATABASE_URL) {
    throw new Error(
      "FATAL: DATABASE_URL is not set. The application requires Neon PostgreSQL. " +
      "Set DATABASE_URL=postgresql://... in your .env file. " +
      "The application will NOT start without a valid PostgreSQL connection.",
    );
  }

  if (
    !DATABASE_URL.startsWith("postgresql://") &&
    !DATABASE_URL.startsWith("postgres://")
  ) {
    throw new Error(
      "FATAL: DATABASE_URL must be a PostgreSQL connection string (postgresql://... or postgres://...). " +
      `Received: "${DATABASE_URL.slice(0, 30)}..." ` +
      "The application does NOT support SQLite fallback. " +
      "Set DATABASE_URL to a valid Neon PostgreSQL URL in your .env file.",
    );
  }
}

// ─── PrismaClient ────────────────────────────────────────────────────────

function getTunedDatabaseUrl(): string | undefined {
  const url = process.env.DATABASE_URL;
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("connect_timeout")) {
      parsed.searchParams.set("connect_timeout", "30");
    }
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", "30");
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function hasCurrentPrismaDelegates(client: PrismaClient | undefined): boolean {
  if (!client) return false;
  const anyClient = client as unknown as Record<string, Record<string, unknown> | undefined>;
  return (
    typeof anyClient.propChallengeRulebookVersion?.findFirst === "function" &&
    typeof anyClient.propRulebookTemplate?.findMany === "function" &&
    typeof anyClient.propRuleEvent?.findMany === "function" &&
    typeof anyClient.accountEquitySnapshot?.findMany === "function" &&
    typeof anyClient.mt5Device?.findMany === "function" &&
    typeof anyClient.mt5TerminalConnection?.findMany === "function"
  );
}

const existingClient = globalForPrisma.prisma;
const usableExistingClient = hasCurrentPrismaDelegates(existingClient) ? existingClient : undefined;

if (existingClient && !usableExistingClient) {
  // Discard stale Next.js hot-reload Prisma singleton created before schema regeneration.
  existingClient.$disconnect().catch(() => {});
}

export const db =
  usableExistingClient ??
  new PrismaClient({
    datasources: {
      db: {
        url: getTunedDatabaseUrl(),
      },
    },
    log: process.env.NODE_ENV === "production" ? ["error"] : ["error", "warn"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;
