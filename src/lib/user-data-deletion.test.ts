import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { db } from "@/lib/db";
import { assertIsolatedTestDatabase } from "@/lib/test-db-guard";
import {
  auditPrismaSchemaForManifestCoverage,
  clearUserWorkspaceData,
  deleteUserAccountData,
  retryPendingStorageCleanup,
  verifyUserWorkspaceCleared,
} from "./user-data-deletion";

describe("Comprehensive User-Owned Data Deletion & Ownership Manifest", () => {
  const uidA = `test_del_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const uidB = `test_del_b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const deletedStoragePaths: string[] = [];

  beforeAll(async () => {
    await assertIsolatedTestDatabase(db);
    await db.user.createMany({
      data: [
        {
          id: uidA,
          email: `${uidA}@example.com`,
          name: "Delete Test User A",
          passwordHash: "hash_a",
        },
        {
          id: uidB,
          email: `${uidB}@example.com`,
          name: "Untouched User B",
          passwordHash: "hash_b",
        },
      ],
    });
  }, 30000);

  afterAll(async () => {
    await deleteUserAccountData(uidA, {
      storageDeleter: async () => {},
      webhookDeleter: async () => {},
    }).catch(() => {});
    await deleteUserAccountData(uidB, {
      storageDeleter: async () => {},
      webhookDeleter: async () => {},
    }).catch(() => {});
  }, 90000);

  it("ensures every model in prisma/schema.prisma is registered in the deletion manifest", () => {
    const audit = auditPrismaSchemaForManifestCoverage();
    expect(audit.unregisteredModels).toEqual([]);
    expect(audit.unknownManifestModels).toEqual([]);
    expect(audit.schemaModels.length).toBeGreaterThanOrEqual(45);
  });

  it("deletes all user-owned workspace records across all categories, clears files, preserves auth/legal & user B", async () => {
    // Seed User B data that MUST remain untouched
    const accB = await db.tradingAccount.create({
      data: { userId: uidB, name: "User B Account", startingBalanceCents: 5000000 },
    });
    const tradeB = await db.trade.create({
      data: {
        userId: uidB,
        accountId: accB.id,
        instrumentSymbol: "EURUSD",
        direction: "long",
        status: "win",
        netPnlCents: 25000,
      },
    });
    const calEventB = await db.economicCalendarEvent.create({
      data: {
        userId: uidB,
        eventDate: "2026-11-30",
        eventTime: "08:30",
        sourceTimezone: "America/New_York",
        currency: "USD",
        impact: "high",
        title: "User B CPI",
        normalizedTitle: "user b cpi",
        isConfirmed: true,
        dedupKey: `${uidB}:2026-11-30:08:30:USD:user b cpi`,
      },
    });

    // Seed User A across EVERY category
    await Promise.all([
      db.legalAcceptance.create({
        data: { userId: uidA, docType: "terms", version: "1.0" },
      }),
      db.userSettings.create({
        data: {
          userId: uidA,
          timezone: "America/New_York",
          theme: "terminal",
          defaultInstrument: "XAUUSD",
          preferredInstruments: JSON.stringify(["XAUUSD", "EURUSD"]),
          onboardingVersion: 2,
        },
      }),
      db.notificationPreferences.create({
        data: { userId: uidA, prefsJson: JSON.stringify({ trading: { dailyLoss: true } }) },
      }),
    ]);

    const [accA, instrA, checklistA, planA] = await Promise.all([
      db.tradingAccount.create({
        data: { userId: uidA, name: "User A Account", startingBalanceCents: 1000000 },
      }),
      db.instrument.create({
        data: { userId: uidA, symbol: "XAUUSD", market: "gold" },
      }),
      db.checklistConfig.create({
        data: { userId: uidA, name: "A+ Checklist" },
      }),
      db.dailyPlan.create({
        data: { userId: uidA, date: new Date("2026-11-28T00:00:00Z"), dailyBias: "Bullish" },
      }),
    ]);
    const [checklistVerA, stratA] = await Promise.all([
      db.checklistVersion.create({
        data: {
          checklistId: checklistA.id,
          versionLabel: "1.0",
          itemsJson: "[]",
          effectiveDate: new Date(),
        },
      }),
      db.strategy.create({
        data: { userId: uidA, name: "User A Strategy", checklistConfigId: checklistA.id },
      }),
    ]);
    const stratVerA = await db.strategyVersion.create({
      data: {
        strategyId: stratA.id,
        versionLabel: "1.0",
        rulesJson: "[]",
        effectiveDate: new Date(),
      },
    });
    const [,, tradeA] = await Promise.all([
      db.strategyExperiment.create({
        data: {
          strategyId: stratA.id,
          versionId: stratVerA.id,
          title: "Experiment 1",
          startDate: new Date(),
        },
      }),
      db.strategyDictionaryEntry.create({
        data: { userId: uidA, strategyId: stratA.id, term: "FVG", definition: "Fair Value Gap" },
      }),
      db.trade.create({
        data: {
          userId: uidA,
          accountId: accA.id,
          instrumentId: instrA.id,
          instrumentSymbol: "XAUUSD",
          direction: "long",
          strategyId: stratA.id,
          strategyVersionId: stratVerA.id,
          dailyPlanId: planA.id,
          checklistVersionId: checklistVerA.id,
          executions: {
            create: [{ kind: "entry", price: "2650", quantity: "1", timestamp: new Date() }],
          },
          targets: {
            create: [{ label: "TP1", price: "2680", quantityPct: "1" }],
          },
        },
      }),
    ]);
    const [, mediaA,, reviewA] = await Promise.all([
      db.tradeChecklistEvaluation.create({
        data: {
          tradeId: tradeA.id,
          checklistVersionId: checklistVerA.id,
          strategyVersionId: stratVerA.id,
          rawAnswersJson: "{}",
          weightedScore: "1",
          finalGrade: "A+",
        },
      }),
      db.tradeMedia.create({
        data: {
          userId: uidA,
          tradeId: tradeA.id,
          kind: "image",
          filename: "chart.png",
          storedPath: `${uidA}/images/chart.png`,
          thumbnailPath: `${uidA}/images/chart_thumb.png`,
          mimeType: "image/png",
          sizeBytes: 1234,
        },
      }),
      db.noTradeEntry.create({
        data: { userId: uidA, instrumentSymbol: "EURUSD", accountId: accA.id },
      }),
      db.review.create({
        data: {
          userId: uidA,
          kind: "weekly",
          periodStart: new Date("2026-11-21T00:00:00Z"),
          periodEnd: new Date("2026-11-28T00:00:00Z"),
        },
      }),
    ]);
    const [,,,, taskA] = await Promise.all([
      db.mediaAnnotation.create({
        data: { mediaId: mediaA.id, kind: "line", payloadJson: "{}" },
      }),
      db.reviewTradeLink.create({
        data: { reviewId: reviewA.id, tradeId: tradeA.id },
      }),
      db.actionItem.create({
        data: { userId: uidA, reviewId: reviewA.id, title: "Stay patient" },
      }),
      db.propChallenge.create({
        data: {
          userId: uidA,
          accountId: accA.id,
          name: "FTMO 100K",
          propFirm: "FTMO",
          startingBalanceCents: 10000000,
        },
      }),
      db.tradingTask.create({
        data: { userId: uidA, title: "Review NY session" },
      }),
    ]);
    await Promise.all([
      db.tag.create({ data: { userId: uidA, name: "A+" } }),
      db.goal.create({ data: { userId: uidA, title: "Follow rules", kind: "process" } }),
      db.notification.create({ data: { userId: uidA, category: "system", title: "Hello" } }),
      db.filterPreset.create({
        data: { userId: uidA, name: "Wins", filtersJson: "{}" },
      }),
    ]);
    const [impA,,,,] = await Promise.all([
      db.import.create({
        data: {
          userId: uidA,
          source: "csv",
          filename: "trades.csv",
          rows: { create: [{ rowIndex: 0, rawJson: "{}" }] },
        },
      }),
      db.backup.create({
        data: {
          userId: uidA,
          filename: "backup.json",
          storedPath: `${uidA}/backups/backup.json`,
          sizeBytes: 512,
        },
      }),
      db.analyticsCache.create({
        data: { userId: uidA, bucket: "dashboard:30d", payloadJson: "{}" },
      }),
      db.tradeIdempotency.create({
        data: {
          id: `idem_${uidA}`,
          userId: uidA,
          key: "key_1",
          payloadHash: "hash",
          tradeId: tradeA.id,
        },
      }),
      db.auditEvent.create({
        data: { userId: uidA, action: "trade.created", entity: "trade", entityId: tradeA.id },
      }),
    ]);
    expect(impA.id).toBeTruthy();
    await db.watchlistOutcome.create({
      data: { userId: uidA, symbol: "EURUSD", direction: "long" },
    });

    // Telegram models + new custom templates + per-trade post + news alerts
    const tgA = await db.telegramIntegration.create({
      data: {
        userId: uidA,
        encryptedBotToken: "enc",
        botTokenIv: "iv",
        botTokenTag: "tag",
        channelId: "-100123",
        publishingSettings: { create: { enabled: true } },
      },
    });
    await db.telegramReminderSettings.create({ data: { userId: uidA } });
    await db.telegramCustomTemplate.create({
      data: { userId: uidA, name: "My Template", content: "{{symbol}}" },
    });
    await db.telegramTradePost.create({
      data: { userId: uidA, tradeId: tradeA.id, messageText: "Custom trade post" },
    });
    await db.telegramDelivery.create({
      data: {
        userId: uidA,
        integrationId: tgA.id,
        jobType: "trade_publish",
        idempotencyKey: `pub_${uidA}_${Date.now()}`,
        tradeId: tradeA.id,
      },
    });
    await db.telegramReminder.create({
      data: {
        userId: uidA,
        taskId: taskA.id,
        reminderTime: new Date(),
        dedupKey: `rem_${uidA}_${Date.now()}`,
      },
    });
    await db.telegramNewsAlertSettings.create({
      data: { userId: uidA, enabled: true, alertTime: "07:00", timezone: "America/New_York" },
    });
    await db.telegramNewsAlertDelivery.create({
      data: {
        userId: uidA,
        localDate: "2026-11-28",
        timezone: "America/New_York",
        scopeKey: "high:ALL",
        dedupKey: `news_${uidA}_2026-11-28`,
      },
    });

    // Economic Calendar OCR batch, screenshot & events
    const batchA = await db.economicCalendarImportBatch.create({
      data: { userId: uidA, status: "confirmed", sourceTimezone: "America/New_York" },
    });
    const ssA = await db.economicCalendarScreenshot.create({
      data: {
        userId: uidA,
        batchId: batchA.id,
        filename: "mon.png",
        storedPath: `${uidA}/economic-calendar/mon.png`,
        mimeType: "image/png",
        sizeBytes: 2048,
      },
    });
    await db.economicCalendarEvent.create({
      data: {
        userId: uidA,
        batchId: batchA.id,
        screenshotId: ssA.id,
        eventDate: "2026-11-30",
        eventTime: "08:30",
        sourceTimezone: "America/New_York",
        currency: "USD",
        impact: "high",
        title: "Core CPI m/m",
        normalizedTitle: "core cpi m/m",
        isConfirmed: true,
        dedupKey: `${uidA}:2026-11-30:08:30:USD:core cpi m/m`,
      },
    });

    // Execute workspace deletion with mocked storage & webhook deleters
    deletedStoragePaths.length = 0;
    const result = await clearUserWorkspaceData(uidA, {
      storageDeleter: async (p) => {
        deletedStoragePaths.push(p);
      },
      webhookDeleter: async () => {},
    });

    if (!result.verified) {
      console.error("UNVERIFIED DETAIL:", JSON.stringify({
        remainingCounts: Object.fromEntries(
          Object.entries(result.remainingCounts).filter(([, v]) => v > 0)
        ),
        failedStoragePaths: result.failedStoragePaths,
      }));
    }
    expect(result.verified).toBe(true);
    expect(result.failedStoragePaths).toEqual([]);
    expect(result.storageFilesTargeted).toBe(4);
    expect(result.storageFilesDeleted).toBe(4);
    expect(deletedStoragePaths).toContain(`${uidA}/images/chart.png`);
    expect(deletedStoragePaths).toContain(`${uidA}/images/chart_thumb.png`);
    expect(deletedStoragePaths).toContain(`${uidA}/backups/backup.json`);
    expect(deletedStoragePaths).toContain(`${uidA}/economic-calendar/mon.png`);

    // Every workspace count for User A must be 0
    for (const [model, count] of Object.entries(result.remainingCounts)) {
      expect(count).toBe(0);
    }

    // Auth identity & LegalAcceptance preserved for User A
    const preservedUserA = await db.user.findUnique({ where: { id: uidA } });
    expect(preservedUserA).not.toBeNull();
    const preservedLegalA = await db.legalAcceptance.count({ where: { userId: uidA } });
    expect(preservedLegalA).toBe(1);

    // UserSettings reset to safe defaults
    const resetSettingsA = await db.userSettings.findUnique({ where: { userId: uidA } });
    expect(resetSettingsA?.defaultAccountId).toBeNull();
    expect(resetSettingsA?.defaultInstrument).toBeNull();
    expect(resetSettingsA?.theme).toBe("nordic");
    expect(resetSettingsA?.onboardingVersion).toBe(0);

    // User B's records MUST be completely untouched
    expect(await db.tradingAccount.count({ where: { id: accB.id } })).toBe(1);
    expect(await db.trade.count({ where: { id: tradeB.id } })).toBe(1);
    expect(await db.economicCalendarEvent.count({ where: { id: calEventB.id } })).toBe(1);

    // Repeated deletion is safe & idempotent
    const repeat = await clearUserWorkspaceData(uidA, {
      storageDeleter: async () => {},
      webhookDeleter: async () => {},
    });
    expect(repeat.verified).toBe(true);
  }, 120000);

  it("tracks failed storage deletions honestly and clears them on retry", async () => {
    const acc = await db.tradingAccount.create({
      data: { userId: uidA, name: "Retry Acc" },
    });
    await db.tradeMedia.create({
      data: {
        userId: uidA,
        kind: "image",
        filename: "fail.png",
        storedPath: `${uidA}/images/fail_me.png`,
        mimeType: "image/png",
        sizeBytes: 100,
      },
    });
    expect(acc.id).toBeTruthy();

    // First attempt: storage deleter throws error
    const first = await clearUserWorkspaceData(uidA, {
      storageDeleter: async () => {
        throw new Error("Simulated S3 timeout");
      },
      webhookDeleter: async () => {},
    });

    expect(first.verified).toBe(false);
    expect(first.failedStoragePaths.length).toBe(1);
    expect(first.failedStoragePaths[0].storedPath).toBe(`${uidA}/images/fail_me.png`);

    // Verification check still reports unverified until cleanup succeeds
    const check = await verifyUserWorkspaceCleared(uidA);
    expect(check.verified).toBe(false);
    expect(check.pendingStorageCleanupCount).toBe(1);

    // Retry succeeds
    const retried = await retryPendingStorageCleanup(uidA, {
      storageDeleter: async () => {},
    });
    expect(retried.verified).toBe(true);
    expect(retried.deletedCount).toBe(1);
    expect(retried.failures).toEqual([]);
  }, 60000);
});
