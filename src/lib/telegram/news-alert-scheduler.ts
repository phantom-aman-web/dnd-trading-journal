/**
 * AlphaPips — Daily Major Economic News Telegram Alert Scheduler
 * Sends timezone/DST-aware daily morning briefings to the user's verified Telegram channel
 * based EXCLUSIVELY on confirmed imported/curated `EconomicCalendarEvent` rows.
 */

import { db } from "@/lib/db";
import { decryptBotToken } from "./encryption";
import { sendMessage, type TelegramMessage } from "./bot-api";
import { escapeHtml } from "./formatter";
import {
  formatEventTimeForTimezone,
  getLocalDateString,
  getLocalTimeString,
  resolveIanaTimezone,
} from "@/lib/economic-calendar";

export interface DailyNewsAlertEventItem {
  id: string;
  eventDate: string;
  eventTime: string;
  sourceTimezone: string;
  scheduledAtUtc: Date | null;
  isAllDay: boolean;
  isTentative: boolean;
  currency: string;
  impact: string;
  title: string;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
}

export interface ProcessNewsAlertsResult {
  evaluatedUsers: number;
  delivered: number;
  skippedNoEvents: number;
  skippedBeforeTime: number;
  skippedAlreadySent: number;
  failed: number;
}

export function buildNewsScopeKey(
  impactThreshold: string,
  currencies: string[],
): string {
  const normCurrencies =
    currencies.length === 0
      ? "ALL"
      : [...new Set(currencies.map((c) => c.trim().toUpperCase()))]
          .sort()
          .join(",");
  return `${impactThreshold}:${normCurrencies}`;
}

export function filterEventsForNewsAlert(
  events: DailyNewsAlertEventItem[],
  localDate: string,
  displayTimezone: string,
  impactThreshold: string,
  currencies: string[],
): DailyNewsAlertEventItem[] {
  const allowedImpacts =
    impactThreshold === "all"
      ? new Set(["high", "medium", "low"])
      : impactThreshold === "medium_and_high"
        ? new Set(["high", "medium"])
        : new Set(["high"]);

  const currencySet = new Set(
    currencies.map((c) => c.trim().toUpperCase()).filter(Boolean),
  );

  return events
    .filter((ev) => {
      if (!allowedImpacts.has(ev.impact)) return false;
      if (currencySet.size > 0 && !currencySet.has(ev.currency.toUpperCase())) {
        return false;
      }

      // Compute event's local date in the user's alert timezone (accounting for DST)
      const displayInfo = ev.scheduledAtUtc
        ? formatEventTimeForTimezone(ev.scheduledAtUtc.toISOString(), displayTimezone)
        : { dateStr: ev.eventDate, timeStr: ev.eventTime };

      return displayInfo.dateStr === localDate;
    })
    .sort((a, b) => {
      const ta = a.scheduledAtUtc ? a.scheduledAtUtc.getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.scheduledAtUtc ? b.scheduledAtUtc.getTime() : Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.currency.localeCompare(b.currency);
    });
}

export function formatDailyEconomicNewsBriefing(
  events: DailyNewsAlertEventItem[],
  localDate: string,
  timezone: string,
  options: { isCatchUp?: boolean } = {},
): string {
  const resolvedTz = resolveIanaTimezone(timezone);
  const headerTag = options.isCatchUp
    ? "🗞 <b>ALPHAPIPS — TODAY'S MAJOR NEWS (LATE IMPORT)</b>"
    : "🗞 <b>ALPHAPIPS — TODAY'S MAJOR NEWS</b>";

  if (events.length === 0) {
    return [
      headerTag,
      `📅 <b>${escapeHtml(localDate)}</b> (${escapeHtml(resolvedTz)})`,
      "",
      "No matching major economic events scheduled today from your verified calendar.",
    ].join("\n");
  }

  const lines: string[] = [
    headerTag,
    `📅 <b>${escapeHtml(localDate)}</b> · ${events.length} event${events.length === 1 ? "" : "s"} (${escapeHtml(resolvedTz)})`,
    "",
  ];

  for (const ev of events) {
    const icon =
      ev.impact === "high"
        ? "🔴"
        : ev.impact === "medium"
          ? "🟠"
          : ev.impact === "low"
            ? "🟡"
            : "⚪";

    const timeDisplay = ev.scheduledAtUtc
      ? formatEventTimeForTimezone(ev.scheduledAtUtc.toISOString(), resolvedTz).timeStr
      : ev.eventTime;

    lines.push(
      `${icon} <b>${escapeHtml(timeDisplay)} · ${escapeHtml(ev.currency.toUpperCase())}</b> — ${escapeHtml(ev.title)}`,
    );

    const metrics: string[] = [];
    if (ev.forecast) metrics.push(`Forecast: ${escapeHtml(ev.forecast)}`);
    if (ev.previous) metrics.push(`Prev: ${escapeHtml(ev.previous)}`);
    if (ev.actual) metrics.push(`Actual: ${escapeHtml(ev.actual)}`);
    if (metrics.length > 0) {
      lines.push(`    <i>${metrics.join(" | ")}</i>`);
    }
  }

  return lines.join("\n").trim();
}

export async function processDailyEconomicNewsAlerts(options: {
  scopedUserId?: string;
  now?: Date;
  isCatchUpTrigger?: boolean;
  forceSend?: boolean;
  sender?: (
    token: string,
    chatId: string | number,
    text: string,
  ) => Promise<TelegramMessage>;
} = {}): Promise<ProcessNewsAlertsResult> {
  const now = options.now ?? new Date();
  const sendFn =
    options.sender ??
    ((token: string, chatId: string | number, text: string) =>
      sendMessage(token, chatId, text, { parse_mode: "HTML" }));

  const result: ProcessNewsAlertsResult = {
    evaluatedUsers: 0,
    delivered: 0,
    skippedNoEvents: 0,
    skippedBeforeTime: 0,
    skippedAlreadySent: 0,
    failed: 0,
  };

  const settingsRows = await db.telegramNewsAlertSettings.findMany({
    where: {
      ...(options.scopedUserId ? { userId: options.scopedUserId } : {}),
      enabled: true,
    },
  });

  for (const settings of settingsRows) {
    result.evaluatedUsers++;

    const tz = resolveIanaTimezone(settings.timezone);
    const localDate = getLocalDateString(now, tz);
    const localTime = getLocalTimeString(now, tz);

    if (!options.forceSend && localTime < settings.alertTime) {
      result.skippedBeforeTime++;
      continue;
    }

    if (options.isCatchUpTrigger && !settings.catchUpLateImports && !options.forceSend) {
      result.skippedBeforeTime++;
      continue;
    }

    let currencies: string[] = [];
    try {
      const parsed = JSON.parse(settings.currencyFilterJson || "[]");
      if (Array.isArray(parsed)) currencies = parsed;
    } catch {
      currencies = [];
    }

    const scopeKey = buildNewsScopeKey(settings.impactThreshold, currencies);
    const dedupKey = options.forceSend
      ? `news:${settings.userId}:${localDate}:${scopeKey}:manual:${now.getTime()}`
      : `news:${settings.userId}:${localDate}:${scopeKey}`;

    if (!options.forceSend) {
      const existing = await db.telegramNewsAlertDelivery.findUnique({
        where: { dedupKey },
        select: { status: true },
      });
      if (existing && (existing.status === "delivered" || existing.status === "skipped_no_events")) {
        result.skippedAlreadySent++;
        continue;
      }
    }

    // Fetch ONLY verified/confirmed events within +/- 1 day window of localDate (covers all TZ offsets safely)
    const dAnchor = new Date(`${localDate}T12:00:00Z`);
    const prevDate = new Date(dAnchor.getTime() - 86400000).toISOString().slice(0, 10);
    const nextDate = new Date(dAnchor.getTime() + 86400000).toISOString().slice(0, 10);

    const confirmedEvents = await db.economicCalendarEvent.findMany({
      where: {
        userId: settings.userId,
        isConfirmed: true,
        eventDate: { in: [prevDate, localDate, nextDate] },
      },
      select: {
        id: true,
        eventDate: true,
        eventTime: true,
        sourceTimezone: true,
        scheduledAtUtc: true,
        isAllDay: true,
        isTentative: true,
        currency: true,
        impact: true,
        title: true,
        actual: true,
        forecast: true,
        previous: true,
      },
    });

    const matchingEvents = filterEventsForNewsAlert(
      confirmedEvents,
      localDate,
      tz,
      settings.impactThreshold,
      currencies,
    );

    if (matchingEvents.length === 0 && !settings.sendNoNewsNotice && !options.forceSend) {
      await db.telegramNewsAlertDelivery.upsert({
        where: { dedupKey },
        create: {
          userId: settings.userId,
          localDate,
          timezone: tz,
          scopeKey,
          dedupKey,
          status: "skipped_no_events",
          eventCount: 0,
          eventIdsJson: "[]",
          isCatchUp: Boolean(options.isCatchUpTrigger),
        },
        update: {
          status: "skipped_no_events",
          lastError: null,
        },
      });
      result.skippedNoEvents++;
      continue;
    }

    const messageText = formatDailyEconomicNewsBriefing(matchingEvents, localDate, tz, {
      isCatchUp: Boolean(options.isCatchUpTrigger && localTime > settings.alertTime),
    });

    const integration = await db.telegramIntegration.findUnique({
      where: { userId: settings.userId },
      select: {
        encryptedBotToken: true,
        botTokenIv: true,
        botTokenTag: true,
        channelId: true,
        channelVerified: true,
      },
    });

    if (!integration || !integration.channelId || !integration.channelVerified) {
      await db.telegramNewsAlertDelivery.upsert({
        where: { dedupKey },
        create: {
          userId: settings.userId,
          localDate,
          timezone: tz,
          scopeKey,
          dedupKey,
          status: "failed",
          eventCount: matchingEvents.length,
          eventIdsJson: JSON.stringify(matchingEvents.map((e) => e.id)),
          messageText,
          lastError: "Telegram bot or channel is not connected and verified.",
          isCatchUp: Boolean(options.isCatchUpTrigger),
        },
        update: {
          status: "failed",
          eventCount: matchingEvents.length,
          eventIdsJson: JSON.stringify(matchingEvents.map((e) => e.id)),
          messageText,
          lastError: "Telegram bot or channel is not connected and verified.",
        },
      });
      result.failed++;
      continue;
    }

    let botToken = "";
    try {
      botToken = decryptBotToken(
        integration.encryptedBotToken,
        integration.botTokenIv,
        integration.botTokenTag,
      );
      const sent = await sendFn(botToken, integration.channelId, messageText);
      await db.telegramNewsAlertDelivery.upsert({
        where: { dedupKey },
        create: {
          userId: settings.userId,
          localDate,
          timezone: tz,
          scopeKey,
          dedupKey,
          status: "delivered",
          eventCount: matchingEvents.length,
          eventIdsJson: JSON.stringify(matchingEvents.map((e) => e.id)),
          messageText,
          telegramMessageIds: JSON.stringify([sent.message_id]),
          lastError: null,
          isCatchUp: Boolean(options.isCatchUpTrigger),
          deliveredAt: now,
        },
        update: {
          status: "delivered",
          eventCount: matchingEvents.length,
          eventIdsJson: JSON.stringify(matchingEvents.map((e) => e.id)),
          messageText,
          telegramMessageIds: JSON.stringify([sent.message_id]),
          lastError: null,
          deliveredAt: now,
        },
      });
      result.delivered++;
    } catch (err) {
      const safeError =
        err instanceof Error
          ? err.message.replace(botToken || "__NEVER__", "[REDACTED]")
          : "Telegram send failed.";

      await db.telegramNewsAlertDelivery.upsert({
        where: { dedupKey },
        create: {
          userId: settings.userId,
          localDate,
          timezone: tz,
          scopeKey,
          dedupKey,
          status: "failed",
          eventCount: matchingEvents.length,
          eventIdsJson: JSON.stringify(matchingEvents.map((e) => e.id)),
          messageText,
          lastError: safeError,
          isCatchUp: Boolean(options.isCatchUpTrigger),
        },
        update: {
          status: "failed",
          lastError: safeError,
        },
      });
      result.failed++;
    }
  }

  return result;
}
