const { PrismaClient } = require("@prisma/client");

const SHARED_REF = "trgmcnjnggtuhwdwhhjc";
const SENTINEL_EMAILS = [
  "bijisterbosch@gmail.com",
  "ayfokruleul1@gmail.com",
  "trader@alphapips.io",
  "phantom@aman.com",
  "audit_tester@alphapips.internal",
];

function validateDiagnosticEnv(argv = process.argv, env = process.env) {
  if (env.ALPHAPIPS_ISOLATED_TEST_DB !== "true") {
    throw new Error(
      '[diagnostic-guard] Refusing to run diagnostic query: ALPHAPIPS_ISOLATED_TEST_DB must be "true".'
    );
  }
  const url = (env.DATABASE_URL || "").trim();
  if (!url || (!url.startsWith("postgresql://") && !url.startsWith("postgres://"))) {
    throw new Error("[diagnostic-guard] Refusing to run: invalid or missing DATABASE_URL.");
  }
  if (
    url.toLowerCase().includes(SHARED_REF) ||
    (env.DIRECT_URL || "").toLowerCase().includes(SHARED_REF) ||
    (env.PROJECT_URL || "").toLowerCase().includes(SHARED_REF)
  ) {
    throw new Error(
      `[diagnostic-guard] Refusing to run: shared Supabase project (${SHARED_REF}) detected.`
    );
  }

  const cliArg = argv.find((a) => a.startsWith("--user-email="));
  const email = (
    cliArg ? cliArg.slice("--user-email=".length) : env.ALPHAPIPS_TEST_USER_EMAIL || ""
  )
    .trim()
    .toLowerCase();

  if (!email) {
    throw new Error(
      "[diagnostic-guard] Refusing to run: provide ALPHAPIPS_TEST_USER_EMAIL or --user-email=<synthetic-email>."
    );
  }
  if (SENTINEL_EMAILS.includes(email) || email === "test@gmail.com") {
    throw new Error(`[diagnostic-guard] Refusing to inspect protected account "${email}".`);
  }
  const isSynthetic =
    email.endsWith("@alphapips-test.internal") ||
    email.endsWith("@example.com") ||
    /^(test[-_.]|seed[-_.]|qa[-_.])/i.test(email);
  if (!isSynthetic) {
    throw new Error(
      `[diagnostic-guard] Refusing to inspect non-synthetic email "${email}".`
    );
  }
  return email;
}

async function openGuardedDiagnosticSession(argv = process.argv, env = process.env) {
  const email = validateDiagnosticEnv(argv, env);
  const prisma = new PrismaClient();
  try {
    const sentinelCount = await prisma.user.count({
      where: { email: { in: SENTINEL_EMAILS } },
    });
    if (sentinelCount > 0) {
      throw new Error(
        `[diagnostic-guard] Refusing to run: found ${sentinelCount} shared-DB sentinel user(s).`
      );
    }
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true },
    });
    if (!user) {
      throw new Error(
        `[diagnostic-guard] Explicit synthetic user "${email}" not found in isolated DB.`
      );
    }
    return { prisma, user };
  } catch (err) {
    await prisma.$disconnect();
    throw err;
  }
}

module.exports = {
  validateDiagnosticEnv,
  openGuardedDiagnosticSession,
};
