const { openGuardedDiagnosticSession } = require("./scripts/diagnostic-guard.cjs");

async function main() {
  const { prisma, user } = await openGuardedDiagnosticSession();
  try {
    const trades = await prisma.trade.findMany({
      where: { userId: user.id, isArchived: false },
      select: { id: true, instrumentSymbol: true, status: true, netPnlCents: true },
      take: 25,
    });
    console.log(JSON.stringify({ user: user.email, count: trades.length, trades }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
