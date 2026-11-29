import { PrismaClient } from "@prisma/client";
import { createSessionToken } from "../src/lib/auth";
import {
  assertIsolatedTestDatabase,
  resolveExplicitSyntheticSeedEmail,
  validateTestDatabaseEnv,
} from "../src/lib/test-db-guard";

async function main() {
  // 1. Fail closed on isolated test DB and explicit synthetic identity BEFORE creating PrismaClient.
  validateTestDatabaseEnv(process.env);
  const targetEmail = resolveExplicitSyntheticSeedEmail(process.argv, process.env);
  const allowCreate =
    process.argv.includes("--create") ||
    process.env.ALPHAPIPS_ALLOW_SYNTHETIC_USER_CREATE === "true";

  const prisma = new PrismaClient();
  try {
    const dbInfo = await assertIsolatedTestDatabase(prisma, process.env);

    // Never use findFirst(); look up ONLY the explicitly requested synthetic identity.
    let user = await prisma.user.findUnique({
      where: { email: targetEmail },
      select: { id: true, email: true, name: true },
    });

    if (!user) {
      if (!allowCreate) {
        throw new Error(
          `[get-session] Synthetic user "${targetEmail}" does not exist on ${dbInfo.hostname}/${dbInfo.database}. Pass --create (or ALPHAPIPS_ALLOW_SYNTHETIC_USER_CREATE=true) to create ONLY this explicit synthetic user.`
        );
      }

      user = await prisma.user.create({
        data: {
          email: targetEmail,
          name: `Synthetic Test User (${targetEmail.split("@")[0]})`,
          passwordHash: "synthetic-test-hash-not-for-login",
        },
        select: { id: true, email: true, name: true },
      });
    }

    // Generate token in memory to verify auth wiring without exposing secrets/cookies in stdout.
    const token = await createSessionToken({ sub: user.id, email: user.email });
    console.log(
      JSON.stringify({
        ok: true,
        database: `${dbInfo.hostname}/${dbInfo.database}`,
        user,
        sessionTokenGenerated: Boolean(token),
      })
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
