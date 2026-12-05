import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { db } from "./db";
import { assertIsolatedTestDatabase } from "./test-db-guard";
import { buildDashboardForUser, resolveDashboardRange } from "./dashboard-service";
import { listAccountsForUser } from "./accounts-service";
import { getDurableOperationsForUser } from "./operations-service";
import { getUserMt5CacheVersion, invalidateCache } from "./server-cache";

describe("Tiered Bootstrap, Dashboard Service & Durable Operations (Isolated DB)", () => {
  const runId = Date.now();
  const userAEmail = `ux-boot-a-${runId}@alphapips-test.internal`;
  const userBEmail = `ux-boot-b-${runId}@alphapips-test.internal`;

  let userAId = "";
  let userBId = "";

  beforeAll(async () => {
    await assertIsolatedTestDatabase(db);

    const [userA, userB] = await Promise.all([
      db.user.create({
        data: {
          email: userAEmail,
          passwordHash: "ux-test-hash-a",
          name: "UX Boot User A",
        },
      }),
      db.user.create({
        data: {
          email: userBEmail,
          passwordHash: "ux-test-hash-b",
          name: "UX Boot User B",
        },
      }),
    ]);
    userAId = userA.id;
    userBId = userB.id;

    const accA = await db.tradingAccount.create({
      data: {
        userId: userAId,
        name: "UX Eval 100K",
        currency: "USD",
        startingBalanceCents: 10000000,
        currentBalanceCents: 10000000,
      },
    });
    const accB = await db.tradingAccount.create({
      data: {
        userId: userBId,
        name: "User B Private",
        currency: "EUR",
        startingBalanceCents: 5000000,
        currentBalanceCents: 5000000,
      },
    });

    const now = new Date();
    const exitA = new Date(now.getTime() - 60_000);
    const entryA = new Date(now.getTime() - 120_000);

    await Promise.all([
      db.trade.create({
        data: {
          userId: userAId,
          accountId: accA.id,
          instrumentSymbol: "EURUSD",
          direction: "long",
          status: "win",
          entryPriceAvg: "1.1000",
          exitPriceAvg: "1.1050",
          positionSize: "1.00",
          netPnlCents: 50000,
          grossPnlCents: 50000,
          actualR: "2.0",
          entryTime: entryA,
          exitTime: exitA,
          isDraft: false,
          isArchived: false,
        },
      }),
      db.trade.create({
        data: {
          userId: userBId,
          accountId: accB.id,
          instrumentSymbol: "XAUUSD",
          direction: "short",
          status: "loss",
          entryPriceAvg: "2500.0",
          exitPriceAvg: "2510.0",
          positionSize: "1.00",
          netPnlCents: -100000,
          grossPnlCents: -100000,
          actualR: "-1.0",
          entryTime: entryA,
          exitTime: exitA,
          isDraft: false,
          isArchived: false,
        },
      }),
    ]);

    const deviceA = await db.mt5Device.create({
      data: {
        userId: userAId,
        name: "UX Desktop Terminal",
        tokenHash: `ux-hash-${runId}`,
        tokenPrefix: "ap_ux",
        signingKeyHash: `ux-sig-${runId}`,
      },
    });
    const connA = await db.mt5TerminalConnection.create({
      data: {
        userId: userAId,
        deviceId: deviceA.id,
        accountId: accA.id,
        terminalPath: "C:\\MT5\\terminal64.exe",
        terminalHash: `ux-thash-${runId}`,
        brokerCompany: "TestBroker",
        serverName: "TestBroker-Demo",
        accountLogin: "7761803",
        accountName: "UX Eval Terminal",
        expectedIdentityKey: `ux-ident-${runId}`,
        identityStatus: "confirmed",
        connectionStatus: "backfill_in_progress",
      },
    });

    await Promise.all([
      db.mt5BackfillRun.create({
        data: {
          userId: userAId,
          connectionId: connA.id,
          rangePreset: "90d",
          status: "running",
          windowsTotal: 10,
          windowsCompleted: 4,
          recordsDiscovered: 28,
          tradesReconstructed: 12,
        },
      }),
      db.economicCalendarImportBatch.create({
        data: {
          userId: userAId,
          title: "Week 50 News",
          filename: "week50.json",
          status: "processing",
          stage: "importing_events",
          progressPct: 60,
          totalCount: 50,
          processedCount: 30,
        },
      }),
      db.import.create({
        data: {
          userId: userAId,
          source: "csv",
          filename: "broker-export.csv",
          status: "validated",
          rowCount: 15,
        },
      }),
    ]);
  }, 30000);

  afterAll(async () => {
    try {
      invalidateCache(`accounts:${userAId}`);
      invalidateCache(`accounts:${userBId}`);
      invalidateCache(`dashboard:${userAId}`);
      invalidateCache(`dashboard:${userBId}`);
      if (userAId) await db.user.deleteMany({ where: { id: userAId } });
      if (userBId) await db.user.deleteMany({ where: { id: userBId } });
    } catch (e) {
      console.warn("UX bootstrap DB cleanup warning:", e);
    }
  }, 30000);

  it("computes user-isolated Dashboard KPIs and Accounts list consistently", async () => {
    const mt5VerA = await getUserMt5CacheVersion(db, userAId);
    const { preset, from, to } = resolveDashboardRange("thisMonth");

    const [dashA, accountsA, accountsB] = await Promise.all([
      buildDashboardForUser({ userId: userAId, preset, from, to, mt5Ver: mt5VerA }),
      listAccountsForUser({ userId: userAId, mt5Ver: mt5VerA }),
      listAccountsForUser({ userId: userBId }),
    ]);

    expect(dashA.totalTrades).toBe(1);
    expect(dashA.aggregate.closedTrades).toBe(1);
    expect(dashA.aggregate.netPnlCents).toBe(50000);

    expect(accountsA.items.length).toBe(1);
    expect(accountsA.items[0].name).toBe("UX Eval 100K");
    expect(accountsA.items[0].currentBalanceCents).toBe(10050000);

    expect(accountsB.items.length).toBe(1);
    expect(accountsB.items[0].name).toBe("User B Private");
    expect(accountsB.items[0].currentBalanceCents).toBe(4900000);
  });

  it("aggregates active durable operations with truthful progress and user isolation", async () => {
    const [opsA, opsB] = await Promise.all([
      getDurableOperationsForUser(userAId),
      getDurableOperationsForUser(userBId),
    ]);

    expect(opsB.operations.length).toBe(0);
    expect(opsB.activeCount).toBe(0);

    expect(opsA.operations.length).toBe(3);
    expect(opsA.activeCount).toBe(3);

    const backfill = opsA.operations.find((o) => o.kind === "mt5_backfill");
    expect(backfill?.status).toBe("running");
    expect(backfill?.progressPct).toBe(40);
    expect(backfill?.targetView).toBe("settings");

    const cal = opsA.operations.find((o) => o.kind === "calendar_import");
    expect(cal?.status).toBe("running");
    expect(cal?.progressPct).toBe(60);
    expect(cal?.targetView).toBe("calendar");

    const csv = opsA.operations.find((o) => o.kind === "broker_import");
    expect(csv?.status).toBe("running");
    expect(csv?.progressPct).toBeNull();
    expect(csv?.targetView).toBe("backup");
  });
});
