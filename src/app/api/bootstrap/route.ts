import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, toApiError } from "@/lib/api";
import { getUserMt5CacheVersion } from "@/lib/server-cache";
import { listAccountsForUser } from "@/lib/accounts-service";
import { buildDashboardForUser, resolveDashboardRange } from "@/lib/dashboard-service";
import { getDurableOperationsForUser } from "@/lib/operations-service";

export const dynamic = "force-dynamic";

/**
 * Consolidated Tier 0 + Tier 1 Startup Bootstrap endpoint.
 * Prepares essential user workspace config, accounts, initial Dashboard aggregate,
 * compact recent trades, active operations, and integration readiness in ONE parallelized
 * authenticated roundtrip — eliminating startup waterfalls and duplicate queries.
 */
export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const url = new URL(req.url);
  const presetParam = url.searchParams.get("preset") || "thisMonth";
  const accountIdParam = url.searchParams.get("accountId")?.trim() || undefined;
  const includeDashboard = url.searchParams.get("includeDashboard") !== "0";

  const mt5Ver = await getUserMt5CacheVersion(db, user.id);
  const { from, to, preset } = resolveDashboardRange(presetParam);

  const [
    settingsRow,
    notifPrefsRow,
    accountsEnvelope,
    strategies,
    instruments,
    tags,
    tradeCount,
    draftCount,
    mt5Counts,
    operations,
    dashboard,
    recentTrades,
  ] = await Promise.all([
    db.userSettings.findUnique({ where: { userId: user.id } }),
    db.notificationPreferences.findUnique({ where: { userId: user.id } }),
    listAccountsForUser({ userId: user.id, mt5Ver }),
    db.strategy.findMany({
      where: { userId: user.id },
      include: { versions: { orderBy: { effectiveDate: "desc" }, take: 1 } },
    }),
    db.instrument.findMany({ where: { userId: user.id } }),
    db.tag.findMany({ where: { userId: user.id, archived: false } }),
    db.trade.count({ where: { userId: user.id, isArchived: false } }),
    db.trade.count({ where: { userId: user.id, isDraft: true } }),
    db.mt5TerminalConnection.count({ where: { userId: user.id, identityStatus: { not: "revoked" } } }),
    getDurableOperationsForUser(user.id),
    includeDashboard
      ? buildDashboardForUser({ userId: user.id, preset, from, to, accountId: accountIdParam, mt5Ver })
      : Promise.resolve(null),
    includeDashboard
      ? db.trade.findMany({
          where: {
            userId: user.id,
            isArchived: false,
            ...(accountIdParam ? { accountId: accountIdParam } : {}),
          },
          orderBy: [{ entryTime: "desc" }, { id: "desc" }],
          take: 10,
          select: {
            id: true,
            instrumentSymbol: true,
            direction: true,
            status: true,
            isDraft: true,
            setupGrade: true,
            setupJson: true,
            netPnlCents: true,
            actualR: true,
            plannedRR: true,
            entryTime: true,
            behaviorFlagsJson: true,
            strategy: { select: { id: true, name: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  const [settings, notifPrefs] = await Promise.all([
    settingsRow
      ? Promise.resolve(settingsRow)
      : db.userSettings.create({ data: { userId: user.id, timezone: "UTC", theme: "nordic" } }),
    notifPrefsRow
      ? Promise.resolve(notifPrefsRow)
      : db.notificationPreferences.create({ data: { userId: user.id, prefsJson: "{}" } }),
  ]);

  return ok({
    tier: "0+1",
    user: { id: user.id, email: user.email, name: user.name },
    settings: { settings, notificationPreferences: notifPrefs, user: { name: user.name } },
    accounts: accountsEnvelope,
    me: {
      user: { id: user.id, email: user.email, name: user.name },
      accounts: accountsEnvelope.items,
      instruments,
      strategies,
      tags,
      tradeCount,
      draftCount,
      onboardingVersion: settings?.onboardingVersion ?? 0,
      onboardingCompletedAt: settings?.onboardingCompletedAt ?? null,
      walkthroughVersion: settings?.walkthroughVersion ?? 0,
      walkthroughCompletedAt: settings?.walkthroughCompletedAt ?? null,
    },
    integrations: {
      mt5ConnectionsCount: mt5Counts,
    },
    operations,
    dashboard,
    recentTrades: { items: recentTrades },
  });
}
