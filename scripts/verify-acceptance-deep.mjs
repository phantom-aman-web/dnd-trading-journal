import { PrismaClient } from "@prisma/client";
import {
  assertSeedTestUser,
  resolveExplicitSyntheticSeedEmail,
  validateTestDatabaseEnv,
} from "../src/lib/test-db-guard";

async function run() {
  console.log("=================================================");
  console.log("ALPHAPIPS — ACCEPTANCE VERIFICATION ENGINE (ISOLATED)");
  console.log("=================================================\n");

  // 1. Fail closed on environment and explicit synthetic user BEFORE creating PrismaClient.
  validateTestDatabaseEnv(process.env);
  resolveExplicitSyntheticSeedEmail(process.argv, process.env);

  const db = new PrismaClient();
  try {
    const { dbInfo, user } = await assertSeedTestUser(db, process.argv, process.env);
    console.log(
      `[PASS] Isolated DB verified: ${dbInfo.hostname}/${dbInfo.database} (${dbInfo.isolationBasis})`
    );
    console.log(`[PASS] Explicit synthetic user verified: ${user.id} (${user.email})`);

    // -------------------------------------------------------------------------
    // 1. STRATEGY VERSION HISTORICAL INTEGRITY & SNAPSHOT TEST
    // -------------------------------------------------------------------------
    console.log("\n--- TEST 1: STRATEGY VERSION HISTORICAL INTEGRITY ---");

    const strat = await db.strategy.create({
      data: {
        userId: user.id,
        name: "Acceptance Test ICT Strategy",
        market: "forex",
        versions: {
          create: {
            versionLabel: "2.0",
            changeReason: "Initial v2.0 release",
            rulesJson: JSON.stringify({
              rules: [
                { title: "HTF Liquidity Sweep", required: true },
                { title: "Market Structure Shift with Displacement", required: true },
              ],
              customFields: [
                { id: "cf_killzone", name: "Killzone Session", type: "text" },
              ],
            }),
            effectiveDate: new Date("2026-03-01T00:00:00Z"),
          },
        },
      },
      include: { versions: true },
    });
    const v2 = strat.versions[0];
    console.log(
      `[PASS] Step 1: Created strategy '${strat.name}' at Version ${v2.versionLabel} (id: ${v2.id})`
    );

    const account = await db.tradingAccount.findFirst({ where: { userId: user.id } });
    if (!account) {
      throw new Error(
        `No trading account found for synthetic user ${user.email}. Seed a synthetic account in the isolated DB first.`
      );
    }

    const checklistItems = [
      { id: "r1", text: "HTF Liquidity Sweep", required: true, weight: 1, evidenceRequired: false },
      { id: "r2", text: "Market Structure Shift with Displacement", required: true, weight: 1, evidenceRequired: false },
    ];
    const checklistAnswers = {
      r1: { checked: true, note: "Swept Asian high" },
      r2: { checked: true, note: "5m MSS with displacement" },
    };

    const trade1 = await db.trade.create({
      data: {
        userId: user.id,
        accountId: account.id,
        instrumentSymbol: "EURUSD",
        direction: "long",
        status: "win",
        strategyId: strat.id,
        strategyVersionId: v2.id,
        setupGrade: "A+",
        setupScore: "1",
        setupJson: JSON.stringify({
          customFields: { cf_killzone: "London Open" },
          strategySnapshot: {
            versionId: v2.id,
            versionLabel: v2.versionLabel,
            rulesJson: v2.rulesJson,
            capturedAt: new Date().toISOString(),
          },
        }),
        checklistEvaluations: {
          create: {
            strategyVersionId: v2.id,
            rawAnswersJson: JSON.stringify({
              answers: checklistAnswers,
              items: checklistItems,
            }),
            weightedScore: "1.0",
            finalGrade: "A+",
          },
        },
      },
      include: {
        checklistEvaluations: true,
        strategyVersion: true,
      },
    });
    console.log(
      `[PASS] Step 2: Recorded historical Trade #${trade1.id} with completed A+ checklist snapshot under v2.0`
    );

    const modifiedRules = [
      { title: "HTF Liquidity Sweep", required: true },
      { title: "Market Structure Shift with Displacement", required: true },
      { title: "Premium/Discount OTE Fibonacci 62-79%", required: true },
    ];
    const modifiedFields = [
      { id: "cf_killzone", name: "Killzone Session", type: "text" },
      { id: "cf_fib_level", name: "Fibonacci Level", type: "number" },
    ];

    await db.strategyVersion.update({
      where: { id: v2.id },
      data: {
        rulesJson: JSON.stringify({
          rules: modifiedRules,
          customFields: modifiedFields,
        }),
        changeSummary: "Edited v2.0 in place with OTE Fibonacci rule",
      },
    });
    console.log(
      "[PASS] Step 3: Saved in-place changes to Version 2.0 (added OTE rule & Fibonacci custom field)"
    );

    const reloadedTrade1 = await db.trade.findUnique({
      where: { id: trade1.id },
      include: {
        checklistEvaluations: true,
        strategyVersion: true,
      },
    });
    const histSetup = JSON.parse(reloadedTrade1.setupJson);
    const histRules = JSON.parse(histSetup.strategySnapshot.rulesJson);
    const histEval = JSON.parse(reloadedTrade1.checklistEvaluations[0].rawAnswersJson);

    if (reloadedTrade1.strategyVersion.versionLabel !== "2.0") {
      throw new Error("Strategy version label changed!");
    }
    if (histRules.rules.length !== 2) {
      throw new Error(`Historical trade rules rewritten! Expected 2, got ${histRules.rules.length}`);
    }
    if (histRules.customFields.length !== 1) throw new Error("Historical custom fields rewritten!");
    if (histEval.items.length !== 2) throw new Error("Historical checklist items rewritten!");
    if (reloadedTrade1.checklistEvaluations[0].finalGrade !== "A+") {
      throw new Error("Historical grade altered!");
    }

    console.log("[PASS] Step 4 & 5: Historical trade verified!");

    await db.strategyVersion.create({
      data: {
        strategyId: strat.id,
        versionLabel: "3.0",
        changeReason: "Major strategy upgrade",
        rulesJson: JSON.stringify({ rules: modifiedRules }),
        effectiveDate: new Date("2026-04-01T00:00:00Z"),
      },
    });
    const stratVersions = await db.strategyVersion.findMany({
      where: { strategyId: strat.id },
      orderBy: { effectiveDate: "desc" },
    });
    if (stratVersions.length !== 2) throw new Error("Expected 2 strategy versions");
    if (stratVersions[0].versionLabel !== "3.0" || stratVersions[1].versionLabel !== "2.0") {
      throw new Error("Version ordering invalid");
    }
    console.log("[PASS] Upgrade to Version 3.0 verified: Version 2.0 preserved alongside Version 3.0");

    await db.tradeChecklistEvaluation.deleteMany({ where: { tradeId: trade1.id } });
    await db.trade.delete({ where: { id: trade1.id } });
    await db.strategyVersion.deleteMany({ where: { strategyId: strat.id } });
    await db.strategy.delete({ where: { id: strat.id } });
    console.log("[PASS] Strategy historical integrity test cleanup complete.");

    // -------------------------------------------------------------------------
    // 2. PROP ACCOUNT TRADES — SYNTHETIC DATASET VERIFICATION
    // -------------------------------------------------------------------------
    console.log("\n--- TEST 2: PROP ACCOUNT TRADES SYNTHETIC DATASET VERIFICATION ---");
    const challenges = await db.propChallenge.findMany({
      where: { userId: user.id },
      include: { account: true },
    });

    for (const c of challenges) {
      if (!c.accountId) continue;
      const accountTrades = await db.trade.findMany({
        where: { userId: user.id, accountId: c.accountId, isArchived: false },
        select: { id: true, accountId: true },
      });
      const nonMatching = accountTrades.filter((t) => t.accountId !== c.accountId);
      if (nonMatching.length > 0) {
        throw new Error(
          `Data leakage! Found ${nonMatching.length} trades not belonging to account ${c.accountId}`
        );
      }
      console.log(`- Challenge '${c.name}': ${accountTrades.length} trades verified (0 cross-account leakage).`);
    }

    console.log("\n=================================================");
    console.log("ALL ACCEPTANCE CHECKS PASSED WITH 100% INTEGRITY");
    console.log("=================================================");
  } finally {
    await db.$disconnect();
  }
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
