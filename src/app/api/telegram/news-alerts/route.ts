import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import { processDailyEconomicNewsAlerts } from "@/lib/telegram/news-alert-scheduler";
import { getLocalDateString, resolveIanaTimezone } from "@/lib/economic-calendar";

export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const userSettings = await db.userSettings.findUnique({
    where: { userId: user.id },
    select: { timezone: true },
  });

  const settings = await db.telegramNewsAlertSettings.upsert({
    where: { userId: user.id },
    create: {
      userId: user.id,
      timezone: userSettings?.timezone || "America/New_York",
    },
    update: {},
  });

  const tz = resolveIanaTimezone(settings.timezone);
  const todayLocal = getLocalDateString(new Date(), tz);

  const [recentDeliveries, todayEventsCount, integration] = await Promise.all([
    db.telegramNewsAlertDelivery.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: {
        id: true,
        localDate: true,
        timezone: true,
        status: true,
        eventCount: true,
        lastError: true,
        isCatchUp: true,
        deliveredAt: true,
        createdAt: true,
      },
    }),
    db.economicCalendarEvent.count({
      where: {
        userId: user.id,
        isConfirmed: true,
        eventDate: todayLocal,
      },
    }),
    db.telegramIntegration.findUnique({
      where: { userId: user.id },
      select: { channelId: true, channelVerified: true, channelTitle: true },
    }),
  ]);

  return ok({
    settings: {
      ...settings,
      currencies: (() => {
        try {
          const parsed = JSON.parse(settings.currencyFilterJson || "[]");
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      })(),
    },
    todayLocal,
    todayEventsCount,
    channelConnected: Boolean(integration?.channelId && integration?.channelVerified),
    channelTitle: integration?.channelTitle ?? null,
    recentDeliveries,
  });
}

export async function PATCH(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body) return bad("Invalid JSON body.");

  const updates: Record<string, unknown> = {};
  if (typeof body.enabled === "boolean") updates.enabled = body.enabled;
  if (typeof body.alertTime === "string" && /^\d{2}:\d{2}$/.test(body.alertTime.trim())) {
    updates.alertTime = body.alertTime.trim();
  }
  if (typeof body.timezone === "string" && body.timezone.trim()) {
    updates.timezone = body.timezone.trim();
  }
  if (
    body.impactThreshold === "high" ||
    body.impactThreshold === "medium_and_high" ||
    body.impactThreshold === "all"
  ) {
    updates.impactThreshold = body.impactThreshold;
  }
  if (Array.isArray(body.currencies)) {
    const clean = body.currencies
      .filter((c): c is string => typeof c === "string")
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    updates.currencyFilterJson = JSON.stringify(clean);
  }
  if (typeof body.sendNoNewsNotice === "boolean") updates.sendNoNewsNotice = body.sendNoNewsNotice;
  if (typeof body.catchUpLateImports === "boolean") updates.catchUpLateImports = body.catchUpLateImports;
  if (typeof body.notifyOnCalendarUpdate === "boolean") {
    updates.notifyOnCalendarUpdate = body.notifyOnCalendarUpdate;
  }

  const settings = await db.telegramNewsAlertSettings.upsert({
    where: { userId: user.id },
    create: {
      userId: user.id,
      timezone: typeof updates.timezone === "string" ? updates.timezone : "America/New_York",
      ...updates,
    },
    update: updates,
  });

  return ok({ settings });
}

export async function POST() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const runResult = await processDailyEconomicNewsAlerts({
    scopedUserId: user.id,
    forceSend: true,
  });

  return ok({ result: runResult });
}
