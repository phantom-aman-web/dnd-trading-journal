const { openGuardedDiagnosticSession } = require("./scripts/diagnostic-guard.cjs");

async function main() {
  const { prisma, user } = await openGuardedDiagnosticSession();
  try {
    const accounts = await prisma.tradingAccount.findMany({
      where: { userId: user.id },
      select: { id: true, name: true, accountType: true, currency: true, isDefault: true },
    });
    console.log(JSON.stringify({ user: user.email, count: accounts.length, accounts }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
