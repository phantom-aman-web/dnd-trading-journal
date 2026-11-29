import { PrismaClient } from "@prisma/client";
import { evaluatePropLifecycle, parsePropLifecycleMetadata } from "../src/lib/prop-lifecycle-engine";
import {
  assertSeedTestUser,
  resolveExplicitSyntheticSeedEmail,
  validateTestDatabaseEnv,
} from "../src/lib/test-db-guard";

async function main() {
  // Read-only QA check: require isolated test DB + explicit synthetic test user
  // to prevent accidental exposure of real users' trading or account information.
  validateTestDatabaseEnv(process.env);
  resolveExplicitSyntheticSeedEmail(process.argv, process.env);

  const db = new PrismaClient();
  try {
    const { dbInfo, user } = await assertSeedTestUser(db, process.argv, process.env);
    console.log(
      `[verify-existing-challenges] Isolated DB verified (${dbInfo.hostname}/${dbInfo.database}) for synthetic user ${user.email}.`
    );

    const challenges = await db.propChallenge.findMany({
      where: { userId: user.id },
      include: {
        account: {
          include: {
            trades: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    console.log(`Found ${challenges.length} Prop Challenge records for ${user.email}.`);

    for (const c of challenges) {
      console.log("--------------------------------------------------");
      console.log(`Challenge ID: ${c.id}`);
      console.log(`Firm: ${c.propFirm} | Name: ${c.name}`);
      console.log(`Account: ${c.account?.name} (${c.account?.id}) | Type: ${c.account?.accountType}`);
      console.log(`Starting Balance: $${((c.account?.startingBalanceCents ?? 0) / 100).toFixed(2)}`);
      console.log(`Current Balance: $${((c.account?.currentBalanceCents ?? 0) / 100).toFixed(2)}`);
      console.log(`Trade Count: ${c.account?.trades.length ?? 0}`);

      if (!c.account) continue;

      const realizedTrades = c.account.trades.filter((t) => t.status !== "open" && t.exitTime !== null);
      const openTrades = c.account.trades.filter((t) => t.status === "open" || t.exitTime === null);
      const realizedPnL = realizedTrades.reduce((acc, t) => acc + (t.netPnlCents || 0), 0);
      const openPnL = openTrades.reduce((acc, t) => acc + (t.netPnlCents || 0), 0);

      console.log(`Realized Trades: ${realizedTrades.length} | Realized PnL: $${(realizedPnL / 100).toFixed(2)}`);
      console.log(`Open Trades: ${openTrades.length} | Floating PnL: $${(openPnL / 100).toFixed(2)}`);

      const lifecycleMeta = parsePropLifecycleMetadata(c.notes, {
        startingBalanceCents: c.account.startingBalanceCents,
        profitTargetCents: c.profitTargetCents,
        dailyLossLimitCents: c.dailyLossLimitCents,
        maxDrawdownCents: c.maxDrawdownCents,
        maxTradingDays: c.maxTradingDays,
        startDate: c.startDate.toISOString(),
        accountModel: "two_step",
      });

      const evaluation = evaluatePropLifecycle(
        {
          id: c.id,
          propFirm: c.propFirm || "Prop Firm",
          resetTimezone: c.resetTimezone || "America/New_York",
          resetHour: c.resetHour ?? 17,
          startDate: c.startDate,
          endDate: c.endDate,
        },
        lifecycleMeta,
        c.account.trades
      );

      console.log(`Lifecycle Status: ${evaluation.status}`);
      console.log(`Active Phase: ${evaluation.activePhase.name} (sequence ${evaluation.activePhase.sequence})`);
      console.log(`Evaluation Balance: $${(evaluation.currentBalanceCents / 100).toFixed(2)}`);
      console.log(`Evaluation Equity: $${(evaluation.currentEquityCents / 100).toFixed(2)}`);
      console.log(`High-Water Mark: $${(evaluation.highWaterMarkCents / 100).toFixed(2)}`);
      console.log(`Today Loss Measured: $${(evaluation.todayLossCents / 100).toFixed(2)}`);
      console.log(`Current Drawdown Measured: $${(evaluation.currentDrawdownCents / 100).toFixed(2)}`);
      console.log(
        `Profit Target Progress: ${evaluation.profitTargetProgressPct !== null ? evaluation.profitTargetProgressPct.toFixed(1) + "%" : "N/A"}`
      );
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
