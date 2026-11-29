const { PrismaClient } = require("@prisma/client");

const SHARED_REF = "trgmcnjnggtuhwdwhhjc";
const SENTINEL_EMAILS = [
  "bijisterbosch@gmail.com",
  "ayfokruleul1@gmail.com",
  "trader@alphapips.io",
  "phantom@aman.com",
  "audit_tester@alphapips.internal",
];

function assertSafeSeedEnv() {
  if (process.env.ALPHAPIPS_ISOLATED_TEST_DB !== "true") {
    throw new Error(
      '[seed-30-days-guard] Refusing to seed: ALPHAPIPS_ISOLATED_TEST_DB must be "true".'
    );
  }
  const url = (process.env.DATABASE_URL || "").trim();
  if (!url || (!url.startsWith("postgresql://") && !url.startsWith("postgres://"))) {
    throw new Error("[seed-30-days-guard] Refusing to seed: invalid or missing DATABASE_URL.");
  }
  if (
    url.toLowerCase().includes(SHARED_REF) ||
    (process.env.DIRECT_URL || "").toLowerCase().includes(SHARED_REF) ||
    (process.env.PROJECT_URL || "").toLowerCase().includes(SHARED_REF)
  ) {
    throw new Error(
      `[seed-30-days-guard] Refusing to seed: shared Supabase project (${SHARED_REF}) detected.`
    );
  }

  const cliArg = process.argv.find((a) => a.startsWith("--user-email="));
  const email = (
    cliArg ? cliArg.slice("--user-email=".length) : process.env.ALPHAPIPS_TEST_USER_EMAIL || ""
  )
    .trim()
    .toLowerCase();

  if (!email) {
    throw new Error(
      "[seed-30-days-guard] Refusing to seed: provide ALPHAPIPS_TEST_USER_EMAIL or --user-email=<synthetic-email>."
    );
  }
  if (SENTINEL_EMAILS.includes(email) || email === "test@gmail.com") {
    throw new Error(`[seed-30-days-guard] Refusing to seed protected email "${email}".`);
  }
  const isSynthetic =
    email.endsWith("@alphapips-test.internal") ||
    email.endsWith("@example.com") ||
    /^(test[-_.]|seed[-_.]|qa[-_.])/i.test(email);
  if (!isSynthetic) {
    throw new Error(
      `[seed-30-days-guard] Refusing to seed non-synthetic email "${email}".`
    );
  }
  return email;
}

const INSTRUMENTS = ["EURUSD", "GBPUSD", "XAUUSD", "US30", "NAS100", "BTCUSD", "ETHUSD"];
const SESSIONS = ["asia", "london", "ny_am", "ny_pm", "custom"];
const TAGS = [["#fomo"], ["#patient"], ["#tilt", "#revenge"], ["#A+"], ["#bored"], ["#textbook", "#A+"]];
const FLAGS = [["chased_entry"], ["moved_stop"], ["exited_early"], [], [], [], ["forced_trade"]];
const BEHAVIOR_TAGS = [{ Focus: "High", Sleep: "Good" }, { Focus: "Low", Sleep: "Poor" }, { Stress: "High" }];
const DIRECTIONS = ["long", "short"];
const OUTCOMES = [
  { status: "win", rr: 2.5, prob: 0.4 },
  { status: "loss", rr: -1.0, prob: 0.35 },
  { status: "breakeven", rr: 0, prob: 0.1 },
  { status: "partial_win", rr: 1.2, prob: 0.1 },
  { status: "partial_loss", rr: -0.5, prob: 0.05 },
];

function getRandomOutcome() {
  const r = Math.random();
  let acc = 0;
  for (const o of OUTCOMES) {
    acc += o.prob;
    if (r <= acc) return o;
  }
  return OUTCOMES[0];
}

async function main() {
  const email = assertSafeSeedEnv();
  const prisma = new PrismaClient();

  try {
    const sentinelCount = await prisma.user.count({
      where: { email: { in: SENTINEL_EMAILS } },
    });
    if (sentinelCount > 0) {
      throw new Error(
        `[seed-30-days-guard] Refusing to seed: found ${sentinelCount} shared-DB sentinel user(s).`
      );
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      throw new Error(
        `[seed-30-days-guard] Explicit synthetic user "${email}" not found in isolated DB.`
      );
    }

    const accounts = await Promise.all([
      prisma.tradingAccount.create({
        data: { userId: user.id, name: "Main Margin", currentBalanceCents: 10000000, startingBalanceCents: 10000000, currency: "USD" },
      }),
      prisma.tradingAccount.create({
        data: { userId: user.id, name: "Prop Firm A", currentBalanceCents: 5000000, startingBalanceCents: 5000000, currency: "USD" },
      }),
      prisma.tradingAccount.create({
        data: { userId: user.id, name: "Crypto Spot", currentBalanceCents: 2000000, startingBalanceCents: 2000000, currency: "USD" },
      }),
    ]);

    const strategies = await Promise.all([
      prisma.strategy.create({
        data: {
          userId: user.id,
          name: "Breakout",
          description: "Break of structure",
          status: "active",
          versions: { create: [{ versionLabel: "v1", rulesJson: "[]", effectiveDate: new Date() }] },
        },
        include: { versions: true },
      }),
      prisma.strategy.create({
        data: {
          userId: user.id,
          name: "Mean Reversion",
          description: "Fade the extremes",
          status: "active",
          versions: { create: [{ versionLabel: "v1", rulesJson: "[]", effectiveDate: new Date() }] },
        },
        include: { versions: true },
      }),
      prisma.strategy.create({
        data: {
          userId: user.id,
          name: "Trend Continuation",
          description: "Pullback to EMA",
          status: "active",
          versions: { create: [{ versionLabel: "v1", rulesJson: "[]", effectiveDate: new Date() }] },
        },
        include: { versions: true },
      }),
    ]);

    const now = new Date();
    const tradesData = [];

    for (let i = 0; i < 60; i++) {
      const daysAgo = Math.floor(Math.random() * 30);
      const date = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000);
      date.setHours(8 + Math.floor(Math.random() * 8));

      const exitDate = new Date(date.getTime() + (Math.random() * 120 + 15) * 60 * 1000);
      const account = accounts[Math.floor(Math.random() * accounts.length)];
      const strategy = strategies[Math.floor(Math.random() * strategies.length)];
      const instrument = INSTRUMENTS[Math.floor(Math.random() * INSTRUMENTS.length)];
      const session = SESSIONS[Math.floor(Math.random() * SESSIONS.length)];
      const direction = DIRECTIONS[Math.floor(Math.random() * DIRECTIONS.length)];
      const outcome = getRandomOutcome();
      const riskCents = 10000;
      const pnlCents = Math.round(riskCents * outcome.rr);

      tradesData.push({
        userId: user.id,
        accountId: account.id,
        strategyId: strategy.id,
        strategyVersionId: strategy.versions[0]?.id,
        instrumentSymbol: instrument,
        direction,
        status: outcome.status,
        session,
        entryTime: date,
        exitTime: exitDate,
        plannedRiskAmountCents: riskCents,
        grossPnlCents: pnlCents,
        netPnlCents: pnlCents,
        actualR: String(outcome.rr),
        tagsJson: JSON.stringify(TAGS[i % TAGS.length]),
        mistakesJson: JSON.stringify(FLAGS[i % FLAGS.length]),
        setupJson: JSON.stringify({ behavior: BEHAVIOR_TAGS[i % BEHAVIOR_TAGS.length] }),
      });
    }

    const result = await prisma.trade.createMany({ data: tradesData });
    console.log(`Seeded ${result.count} trades for synthetic user ${user.email}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
