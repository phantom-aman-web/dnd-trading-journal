import { PrismaClient } from "@prisma/client";
import {
  assertSeedTestUser,
  resolveExplicitSyntheticSeedEmail,
  validateTestDatabaseEnv,
} from "./src/lib/test-db-guard";

async function main() {
  validateTestDatabaseEnv(process.env);
  resolveExplicitSyntheticSeedEmail(process.argv, process.env);

  const db = new PrismaClient();
  try {
    const { dbInfo, user } = await assertSeedTestUser(db, process.argv, process.env);
    console.log(
      `[inspect-trade] Isolated DB (${dbInfo.hostname}/${dbInfo.database}) | Synthetic user: ${user.email}\n`
    );

    const trades = await db.trade.findMany({
      where: { userId: user.id },
      include: {
        executions: true,
        account: true,
        instrument: true,
        checklistEvaluations: true,
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    });

    console.log(`=== Found ${trades.length} trades for ${user.email} ===\n`);
    for (const t of trades) {
      console.log("--- TRADE ---");
      console.log(`  id:                 ${t.id}`);
      console.log(`  account.name:       ${t.account?.name}`);
      console.log(`  instrumentSymbol:   ${t.instrumentSymbol}`);
      console.log(`  direction:          ${t.direction}`);
      console.log(`  status:             ${t.status}`);
      console.log(`  netPnlCents:        ${t.netPnlCents}`);
      console.log(`  executions:         ${t.executions.length}`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
