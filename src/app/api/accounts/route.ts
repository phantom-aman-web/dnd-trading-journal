import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import { audit } from "@/lib/audit";
import { getCached, setCached, invalidateCache, getUserMt5CacheVersion } from "@/lib/server-cache";
import { normalizeTradeOutcome } from "@/lib/financial-engine";
import { isSyntheticSampleTrade } from "@/lib/prop-firm-engine";
import { hasUnverifiedEconomics } from "@/lib/instrument-bridge";

export async function GET(req: NextRequest) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const url = new URL(req.url);
  const isDefault = url.searchParams.get("default") === "true";
  const includeArchived = url.searchParams.get("includeArchived") === "true";

  const mt5Ver = await getUserMt5CacheVersion(db, user.id);
  const cacheKey = `accounts:${user.id}:${mt5Ver}:${isDefault ? "default" : "all"}:${includeArchived ? "archived" : "active"}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return ok(cached);

  const where: any = {
    userId: user.id,
    ...(isDefault ? { isDefault: true } : {}),
    ...(includeArchived ? {} : { isArchived: false }),
  };
  const [rawItems, realizedTrades, mt5Connections] = await Promise.all([
    db.tradingAccount.findMany({
      where,
      orderBy: { createdAt: "asc" },
    }),
    db.trade.findMany({
      where: { userId: user.id, isArchived: false, isDraft: false },
      select: { accountId: true, netPnlCents: true, status: true, isDraft: true, tagsJson: true, notes: true, setupJson: true },
    }),
    db.mt5TerminalConnection.findMany({
      where: { userId: user.id, identityStatus: "confirmed", accountId: { not: null } },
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
    const norm = normalizeTradeOutcome({ status: t.status, netPnlCents: t.netPnlCents, isDraft: t.isDraft });
    if (norm.status !== "closed" && norm.status !== "partial") continue;
    pnlByAccount.set(t.accountId, (pnlByAccount.get(t.accountId) ?? 0) + (t.netPnlCents || 0));
  }

  const mt5ByAccount = new Map<string, typeof mt5Connections[number]>();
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
          userId: user.id,
          connectionId: { in: connIds },
          classification: { in: ["deposit", "withdrawal"] },
        },
        orderBy: { executionTimeUtc: "asc" },
        select: { connectionId: true, classification: true, profitCents: true, executionTimeUtc: true },
      }),
      db.mt5ExecutionDeal.findMany({
        where: {
          userId: user.id,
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
  return ok(result);
}

export async function POST(req: NextRequest) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const body = await parseJson(req);
  if (!body) return bad("Invalid JSON body");
  const {
    name, broker, accountType, currency, startingBalanceCents, isDefault,
    consistencyRate, dailyLossLimitPct, maxDrawdownPct,
  } = body;
  if (!name) return bad("Name is required");
  if (isDefault) {
    await db.tradingAccount.updateMany({ where: { userId: user.id, isDefault: true }, data: { isDefault: false } });
  }
  const account = await db.tradingAccount.create({
    data: {
      userId: user.id,
      name,
      broker,
      accountType: accountType ?? "live",
      currency: currency ?? "USD",
      startingBalanceCents: startingBalanceCents ?? 0,
      currentBalanceCents: startingBalanceCents ?? 0,
      isDefault: isDefault ?? false,
      ...(consistencyRate !== undefined && consistencyRate !== null && consistencyRate !== ""
        ? { consistencyRate: Number(consistencyRate) }
        : {}),
      ...(dailyLossLimitPct !== undefined && dailyLossLimitPct !== null && dailyLossLimitPct !== ""
        ? { dailyLossLimitPct: Number(dailyLossLimitPct) }
        : {}),
      ...(maxDrawdownPct !== undefined && maxDrawdownPct !== null && maxDrawdownPct !== ""
        ? { maxDrawdownPct: Number(maxDrawdownPct) }
        : {}),
    },
  });
  await audit("account.created", "trading_account", account.id);
  invalidateCache(`accounts:${user.id}`);
  return ok(account);
}
