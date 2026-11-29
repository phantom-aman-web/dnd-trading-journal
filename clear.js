const { PrismaClient } = require("@prisma/client");

const SHARED_REF = "trgmcnjnggtuhwdwhhjc";
const SENTINEL_EMAILS = [
  "bijisterbosch@gmail.com",
  "ayfokruleul1@gmail.com",
  "trader@alphapips.io",
  "phantom@aman.com",
  "audit_tester@alphapips.internal",
];

function assertSafeIsolatedEnv() {
  if (process.env.ALPHAPIPS_ISOLATED_TEST_DB !== "true") {
    throw new Error(
      '[clear-guard] Refusing to delete trades: ALPHAPIPS_ISOLATED_TEST_DB must be "true".'
    );
  }
  const url = (process.env.DATABASE_URL || "").trim();
  if (!url || (!url.startsWith("postgresql://") && !url.startsWith("postgres://"))) {
    throw new Error("[clear-guard] Refusing to delete trades: invalid or missing DATABASE_URL.");
  }
  if (
    url.toLowerCase().includes(SHARED_REF) ||
    (process.env.DIRECT_URL || "").toLowerCase().includes(SHARED_REF) ||
    (process.env.PROJECT_URL || "").toLowerCase().includes(SHARED_REF)
  ) {
    throw new Error(
      `[clear-guard] Refusing to delete trades: shared Supabase project (${SHARED_REF}) detected.`
    );
  }
}

async function main() {
  assertSafeIsolatedEnv();
  const prisma = new PrismaClient();
  try {
    const sentinelCount = await prisma.user.count({
      where: { email: { in: SENTINEL_EMAILS } },
    });
    if (sentinelCount > 0) {
      throw new Error(
        `[clear-guard] Refusing to delete trades: found ${sentinelCount} shared-DB sentinel user(s).`
      );
    }
    const res = await prisma.trade.deleteMany({});
    console.log(`Cleared ${res.count} trades from isolated test DB.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
