import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import { audit } from "@/lib/audit";
import { getCached, setCached, invalidateCache } from "@/lib/server-cache";
import { normalizeTradeOutcome } from "@/lib/financial-engine";
import { isSyntheticSampleTrade } from "@/lib/prop-firm-engine";
import { hasUnverifiedEconomics } from "@/lib/instrument-bridge";

export async function GET(req: NextRequest) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const url = new URL(req.url);
  const isDefault = url.searchParams.get("default") === "true";
  const includeArchived = url.searchParams.get("includeArchived") === "true";

  const cacheKey = `accounts:${user.id}:${isDefault ? "default" : "all"}:${includeArchived ? "archived" : "active"}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return ok(cached);

  const where: any = {
    userId: user.id,
    ...(isDefault ? { isDefault: true } : {}),
    ...(includeArchived ? {} : { isArchived: false }),
  };
  const [rawItems, realizedTrades] = await Promise.all([
    db.tradingAccount.findMany({
      where,
      orderBy: { createdAt: "asc" },
    }),
    db.trade.findMany({
      where: { userId: user.id, isArchived: false, isDraft: false },
      select: { accountId: true, netPnlCents: true, status: true, isDraft: true, tagsJson: true, notes: true, setupJson: true },
    }),
  ]);
  const pnlByAccount = new Map<string, number>();
  for (const t of realizedTrades) {
    if (isSyntheticSampleTrade(t) || hasUnverifiedEconomics(t)) continue;
    const norm = normalizeTradeOutcome({ status: t.status, netPnlCents: t.netPnlCents, isDraft: t.isDraft });
    if (norm.status !== "closed" && norm.status !== "partial") continue;
    pnlByAccount.set(t.accountId, (pnlByAccount.get(t.accountId) ?? 0) + (t.netPnlCents || 0));
  }
  const items = rawItems.map((acc) => ({
    ...acc,
    currentBalanceCents: acc.startingBalanceCents + (pnlByAccount.get(acc.id) ?? 0),
  }));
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
