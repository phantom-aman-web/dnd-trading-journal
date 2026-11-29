import { PrismaClient } from "@prisma/client";
import {
  assertAccountOwnedBySyntheticUser,
  assertSyntheticTradeFixtures,
  resolveExplicitSyntheticSeedEmail,
  validateTestDatabaseEnv,
} from "../src/lib/test-db-guard";

async function main() {
  // 1. Fail closed on environment and explicit synthetic user BEFORE constructing PrismaClient.
  validateTestDatabaseEnv(process.env);
  resolveExplicitSyntheticSeedEmail(process.argv, process.env);

  const prisma = new PrismaClient();
  try {
    // 2. Verify isolated DB, synthetic user ownership, and explicit --account-id / ALPHAPIPS_TEST_ACCOUNT_ID.
    const { dbInfo, user, account } = await assertAccountOwnedBySyntheticUser(
      prisma,
      process.argv,
      process.env
    );
    console.log(
      `[isolate-synthetic-apex-trades] Verified isolated DB (${dbInfo.hostname}/${dbInfo.database}) for synthetic user ${user.email}, account ${account.id}.`
    );

    const trades = await prisma.trade.findMany({
      where: { accountId: account.id, userId: user.id },
      orderBy: { createdAt: "asc" },
    });

    // 3. Verify every target trade is an explicitly marked synthetic fixture before mutating.
    assertSyntheticTradeFixtures(trades);

    console.log(`Found ${trades.length} verified synthetic trades for account ${account.id}.`);

    for (const t of trades) {
      let tags: string[] = [];
      try {
        tags = JSON.parse(t.tagsJson || "[]");
        if (!Array.isArray(tags)) tags = [];
      } catch {
        tags = [];
      }

      const tagsToAdd = ["synthetic_sample", "demo", "apex_repair_isolation"];
      for (const tag of tagsToAdd) {
        if (!tags.includes(tag)) {
          tags.push(tag);
        }
      }

      const auditNotice =
        "[AUDIT: SYNTHETIC_SAMPLE_RECORD - Isolated from genuine prop challenge statistics]";
      let updatedNotes = t.notes || "";
      if (!updatedNotes.includes("SYNTHETIC_SAMPLE_RECORD")) {
        updatedNotes = updatedNotes ? `${updatedNotes}\n${auditNotice}` : auditNotice;
      }

      await prisma.trade.update({
        where: { id: t.id },
        data: {
          tagsJson: JSON.stringify(tags),
          notes: updatedNotes,
        },
      });

      await prisma.auditEvent.create({
        data: {
          userId: t.userId,
          action: "trade.isolated_synthetic",
          entity: "Trade",
          entityId: t.id,
          diffJson: JSON.stringify({
            accountId: account.id,
            tags,
            reason: "Isolated synthesized demo trade from genuine prop challenge statistics",
          }),
        },
      });

      console.log(`Isolated synthetic trade ${t.id} (${t.instrumentSymbol} ${t.direction})`);
    }

    console.log("Successfully tagged and isolated all verified synthetic trades.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
