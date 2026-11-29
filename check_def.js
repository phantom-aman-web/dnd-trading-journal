const { openGuardedDiagnosticSession } = require("./scripts/diagnostic-guard.cjs");

async function main() {
  const { prisma, user } = await openGuardedDiagnosticSession();
  try {
    const defaultAccounts = await prisma.tradingAccount.findMany({
      where: { userId: user.id, isDefault: true },
      select: { id: true, name: true, accountType: true, isDefault: true },
    });
    console.log(JSON.stringify({ user: user.email, count: defaultAccounts.length, defaultAccounts }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
