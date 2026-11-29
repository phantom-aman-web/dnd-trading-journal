import { PrismaClient } from "@prisma/client";
import {
  assertSeedTestUser,
  resolveExplicitSyntheticSeedEmail,
  validateTestDatabaseEnv,
} from "../src/lib/test-db-guard";

async function main() {
  // 1. Fail closed on environment and explicit synthetic user BEFORE creating a DB connection.
  validateTestDatabaseEnv(process.env);
  resolveExplicitSyntheticSeedEmail(process.argv, process.env);

  const prisma = new PrismaClient();
  try {
    // 2. Verify live DB isolation (sentinel check) and exact synthetic user existence (no findFirst fallback).
    const { dbInfo, user } = await assertSeedTestUser(prisma, process.argv, process.env);
    console.log(
      `[seed-test-trades] Verified isolated DB (${dbInfo.hostname}/${dbInfo.database}; ${dbInfo.isolationBasis}).`
    );
    console.log(`[seed-test-trades] Using explicit synthetic user: ${user.email} (${user.id})`);

    let account = await prisma.tradingAccount.findFirst({ where: { userId: user.id } });
    if (!account) {
      account = await prisma.tradingAccount.create({
        data: {
          userId: user.id,
          name: "Test Account",
          accountType: "live",
        },
      });
    }

    let strategy = await prisma.strategy.findFirst({ where: { userId: user.id } });
    if (!strategy) {
      strategy = await prisma.strategy.create({
        data: {
          userId: user.id,
          name: "Test Strategy",
        },
      });
    }

    const symbols = ["EURUSD", "GBPUSD", "XAUUSD", "NQ100"];
    const directions = ["long", "short"];
    const statuses = ["win", "loss", "win", "loss", "win", "breakeven", "partial_win"];
    const sessions = ["london", "ny_am", "ny_pm", "asia"];
    const newsEvents = ["none", "none", "cpi", "nfp"];

    const trades: Array<{
      userId: string;
      accountId: string;
      instrumentSymbol: string;
      direction: string;
      status: string;
      session: string;
      newsEvent: string;
      strategyId: string;
      setupGrade: string;
      plannedRR: string;
      actualR: string;
      grossPnlCents: number;
      netPnlCents: number;
      entryTime: Date;
      exitTime: Date;
    }> = [];

    for (let i = 0; i < 14; i++) {
      const status = statuses[i % statuses.length];
      const isWin = status === "win" || status === "partial_win";
      const isLoss = status === "loss";
      const r = isWin ? (Math.random() * 2 + 1).toFixed(2) : isLoss ? "-1.00" : "0.00";

      const baseRiskCents = 20000; // $200 risk
      const netPnlCents =
        status === "win"
          ? baseRiskCents * parseFloat(r)
          : status === "loss"
            ? -baseRiskCents
            : status === "partial_win"
              ? (baseRiskCents * parseFloat(r)) / 2
              : 0;

      const entryTime = new Date();
      entryTime.setDate(entryTime.getDate() - (14 - i));

      trades.push({
        userId: user.id,
        accountId: account.id,
        instrumentSymbol: symbols[i % symbols.length],
        direction: directions[i % directions.length],
        status,
        session: sessions[i % sessions.length],
        newsEvent: newsEvents[i % newsEvents.length],
        strategyId: strategy.id,
        setupGrade: ["A+", "A", "B", "C"][i % 4],
        plannedRR: (Math.random() * 2 + 2).toFixed(2),
        actualR: r,
        grossPnlCents: Math.round(netPnlCents + 100),
        netPnlCents: Math.round(netPnlCents),
        entryTime,
        exitTime: new Date(entryTime.getTime() + 1000 * 60 * 60 * 2),
      });
    }

    console.log("Creating 14 trades...");
    const created = await prisma.trade.createMany({
      data: trades,
    });

    console.log(
      `Successfully created ${created.count} trades for ${user.email} on ${dbInfo.hostname}/${dbInfo.database}.`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
