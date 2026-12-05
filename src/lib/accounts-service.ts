import { db } from "@/lib/db";
import { getCached, setCached, getUserMt5CacheVersion } from "@/lib/server-cache";
import { normalizeTradeOutcome } from "@/lib/financial-engine";
import { isSyntheticSampleTrade } from "@/lib/prop-firm-engine";
import { hasUnverifiedEconomics } from "@/lib/instrument-bridge";

export async function listAccountsForUser(options: {
  userId: string;
  isDefault?: boolean;
  includeArchived?: boolean;
  mt5Ver?: string;
}) {
  const { userId, isDefault = false, includeArchived = false } = options;
  const mt5Ver = options.mt5Ver ?? (await getUserMt5CacheVersion(db, userId));
  const cacheKey = `accounts:${userId}:${mt5Ver}:${isDefault ? "default" : "all"}:${includeArchived ? "archived" : "active"}`;
  const cached = getCached<{ items: any[] }>(cacheKey);
  if (cached) return cached;

  const where: any = {
    userId,
    ...(isDefault ? { isDefault: true } : {}),
    ...(includeArchived ? {} : { isArchived: false }),
  };

  const [rawItems, realizedTrades, mt5Connections] = await Promise.all([
    db.tradingAccount.findMany({
      where,
      orderBy: { createdAt: "asc" },
    }),
    db.trade.findMany({
      where: { userId, isArchived: false, isDraft: false },
      select: {
        accountId: true,
        netPnlCents: true,
        status: true,
        isDraft: true,
        tagsJson: true,
        notes: true,
        setupJson: true,
      },
    }),
    db.mt5TerminalConnection.findMany({
      where: { userId, identityStatus: "confirmed", accountId: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        accountId: true,
        accountLogin: true,
        brokerCompany: true,
        connectionStatus: true,
        lastBalanceCents: true,
        lastEquityCents: true,
        lastFloatingPnlCents: true,
        lastHeartbeatAt: true,
        lastAccountSyncAt: true,
        lastSuccessfulUploadAt: true,
      },
    }),
  ]);

  const pnlByAccount = new Map<string, number>();
  for (const t of realizedTrades) {
    if (isSyntheticSampleTrade(t) || hasUnverifiedEconomics(t)) continue;
    const norm = normalizeTradeOutcome({
      status: t.status,
      netPnlCents: t.netPnlCents,
      isDraft: t.isDraft,
    });
    if (norm.status !== "closed" && norm.status !== "partial") continue;
    pnlByAccount.set(t.accountId, (pnlByAccount.get(t.accountId) ?? 0) + (t.netPnlCents || 0));
  }

  const mt5ByAccount = new Map<string, (typeof mt5Connections)[number]>();
  for (const c of mt5Connections) {
    if (c.accountId && !mt5ByAccount.has(c.accountId)) {
      mt5ByAccount.set(c.accountId, c);
    }
  }

  const nonTradingByAccount = new Map<string, number>();
  if (mt5ByAccount.size > 0) {
    const connIds = Array.from(mt5ByAccount.values()).map((c) => c.id);
    const [cashDeals, tradingDeals] = await Promise.all([
      db.mt5ExecutionDeal.findMany({
        where: {
          userId,
          connectionId: { in: connIds },
          classification: { in: ["deposit", "withdrawal"] },
        },
        orderBy: { executionTimeUtc: "asc" },
        select: { connectionId: true, classification: true, profitCents: true, executionTimeUtc: true },
      }),
      db.mt5ExecutionDeal.findMany({
        where: {
          userId,
          connectionId: { in: connIds },
          classification: { in: ["trade_entry", "trade_exit", "trade_reversal", "close_by"] },
        },
        orderBy: { executionTimeUtc: "asc" },
        select: { connectionId: true, executionTimeUtc: true },
      }),
    ]);

    const earliestByConn = new Map<string, Date>();
    for (const td of tradingDeals) {
      if (!earliestByConn.has(td.connectionId)) earliestByConn.set(td.connectionId, td.executionTimeUtc);
    }

    const rawAccById = new Map(rawItems.map((a) => [a.id, a]));
    for (const [accId, conn] of mt5ByAccount.entries()) {
      const acc = rawAccById.get(accId);
      if (!acc) continue;
      const deals = cashDeals.filter((d) => d.connectionId === conn.id);
      const rawSum = deals.reduce((s, d) => s + d.profitCents, 0);
      const firstDep = deals.find((d) => d.classification === "deposit" && d.profitCents > 0);
      const earliestTrade = earliestByConn.get(conn.id);
      const openingIncluded =
        acc.startingBalanceCents > 0 &&
        Boolean(firstDep) &&
        firstDep!.profitCents === acc.startingBalanceCents &&
        (!earliestTrade || firstDep!.executionTimeUtc.getTime() <= earliestTrade.getTime() + 60_000);
      nonTradingByAccount.set(
        accId,
        openingIncluded && firstDep ? rawSum - firstDep.profitCents : rawSum,
      );
    }
  }

  const items = rawItems.map((acc) => {
    const mt5 = mt5ByAccount.get(acc.id);
    const nonTradingCashflowCents = nonTradingByAccount.get(acc.id) ?? 0;
    return {
      ...acc,
      currentBalanceCents: acc.startingBalanceCents + (pnlByAccount.get(acc.id) ?? 0) + nonTradingCashflowCents,
      mt5Summary: mt5
        ? {
            connectionId: mt5.id,
            accountLogin: mt5.accountLogin,
            brokerCompany: mt5.brokerCompany,
            connectionStatus: mt5.connectionStatus,
            lastBalanceCents: mt5.lastBalanceCents,
            lastEquityCents: mt5.lastEquityCents,
            lastFloatingPnlCents: mt5.lastFloatingPnlCents,
            lastHeartbeatAt: mt5.lastHeartbeatAt,
            lastAccountSyncAt: mt5.lastAccountSyncAt,
            lastSuccessfulUploadAt: mt5.lastSuccessfulUploadAt,
          }
        : null,
    };
  });

  const result = { items };
  setCached(cacheKey, result, 30_000);
  return result;
}
