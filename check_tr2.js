const { openGuardedDiagnosticSession } = require("./scripts/diagnostic-guard.cjs");

async function main() {
  const { prisma, user } = await openGuardedDiagnosticSession();
  try {
    const trades = await prisma.trade.findMany({
      where: { userId: user.id },
      include: { executions: true },
      take: 10,
    });
    console.log(
      JSON.stringify(
        {
          user: user.email,
          count: trades.length,
          trades: trades.map((t) => ({ id: t.id, executions: t.executions.length })),
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
