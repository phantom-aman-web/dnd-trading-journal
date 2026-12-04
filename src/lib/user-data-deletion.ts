/**
 * AlphaPips — Authoritative User-Owned Data Deletion Service & Ownership Registry
 *
 * FUTURE DEVELOPER REQUIREMENT:
 * Every new user-owned Prisma model (direct `userId` or owned via parent relation)
 * MUST be registered in `USER_OWNED_DATA_MANIFEST` below AND included in the
 * dependency-ordered deletion pipeline (`deleteWorkspaceRecords`).
 * Automated tests (`user-data-deletion.test.ts`) parse `prisma/schema.prisma`
 * and fail if any model is missing from either `USER_OWNED_DATA_MANIFEST` or
 * `NON_WORKSPACE_SCHEMA_MODELS`.
 */

import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { deleteStored } from "@/lib/storage";
import { invalidateCache } from "@/lib/server-cache";
import { invalidateUserSession } from "@/lib/auth";
import { decryptBotToken } from "@/lib/telegram/encryption";
import { deleteWebhook } from "@/lib/telegram/bot-api";

export interface DeletionManifestEntry {
  model: string;
  category:
    | "trading"
    | "strategy"
    | "prop_challenge"
    | "workflow_analytics"
    | "integrations"
    | "calendar_ocr"
    | "settings_preferences"
    | "files_storage"
    | "system_audit";
  ownershipPath: string;
  storageFields?: string[];
  clearWorkspaceAction: "delete" | "reset_defaults";
  deleteAccountAction: "delete";
}

/**
 * Models in prisma/schema.prisma that are NOT workspace-deleted during "Clear User Data".
 * Each has an explicit justification.
 */
export const NON_WORKSPACE_SCHEMA_MODELS: Record<
  string,
  { reason: string; deleteOnAccountDeletion: boolean }
> = {
  User: {
    reason: "Authentication identity preserved so the user stays registered and signed in.",
    deleteOnAccountDeletion: true,
  },
  LegalAcceptance: {
    reason: "Legally required terms/privacy acceptance records retained for compliance.",
    deleteOnAccountDeletion: true,
  },
  DeviceSession: {
    reason: "Active authentication session tracking.",
    deleteOnAccountDeletion: true,
  },
  TelegramWebhookUpdate: {
    reason: "Global Telegram update_id deduplication table with no userId.",
    deleteOnAccountDeletion: false,
  },
  StorageCleanupJob: {
    reason: "Tracks failed external object-storage deletions for retry until confirmed removed.",
    deleteOnAccountDeletion: false,
  },
};

/**
 * Authoritative registry of ALL user-owned models in dependency-safe deletion order
 * (children before parents).
 */
export const USER_OWNED_DATA_MANIFEST: DeletionManifestEntry[] = [
  // Daily News Alerts & Telegram
  {
    model: "TelegramNewsAlertDelivery",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramNewsAlertSettings",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramReminder",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramDelivery",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramTradePost",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramCustomTemplate",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramPublishingSettings",
    category: "integrations",
    ownershipPath: "integration.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramReminderSettings",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TelegramIntegration",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Native MetaTrader 5 (MT5) Read-Only Connector & Ingestion Engine
  {
    model: "Mt5BrokerTradeLink",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5OpenPosition",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5ExecutionDeal",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5OrderRecord",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5SymbolSpec",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5BackfillRun",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5IngestionBatch",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5TerminalConnection",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5Device",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Mt5PairingCode",
    category: "integrations",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Economic Calendar OCR & Watchlist
  {
    model: "EconomicCalendarEvent",
    category: "calendar_ocr",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "EconomicCalendarScreenshot",
    category: "calendar_ocr",
    ownershipPath: "userId",
    storageFields: ["storedPath"],
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "EconomicCalendarImportBatch",
    category: "calendar_ocr",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "WatchlistOutcome",
    category: "calendar_ocr",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Reviews & Action Items
  {
    model: "ReviewTradeLink",
    category: "workflow_analytics",
    ownershipPath: "review.userId / trade.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "ActionItem",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Review",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Trades, Media & Annotations
  {
    model: "TradeChecklistEvaluation",
    category: "trading",
    ownershipPath: "trade.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TradeExecution",
    category: "trading",
    ownershipPath: "trade.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TradeTarget",
    category: "trading",
    ownershipPath: "trade.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "MediaAnnotation",
    category: "files_storage",
    ownershipPath: "media.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TradeMedia",
    category: "files_storage",
    ownershipPath: "userId",
    storageFields: ["storedPath", "thumbnailPath"],
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Trade",
    category: "trading",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "NoTradeEntry",
    category: "trading",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "DailyPlan",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Tasks & Prop Challenges
  {
    model: "TradingTask",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "PropRuleEvent",
    category: "prop_challenge",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "PropChallengePayout",
    category: "prop_challenge",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "PropComplianceAttestation",
    category: "prop_challenge",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "PropChallengeRulebookVersion",
    category: "prop_challenge",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "PropRulebookTemplate",
    category: "prop_challenge",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "AccountEquitySnapshot",
    category: "prop_challenge",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "PropChallenge",
    category: "prop_challenge",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Strategies & Checklists
  {
    model: "StrategyDictionaryEntry",
    category: "strategy",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "StrategyExperiment",
    category: "strategy",
    ownershipPath: "strategy.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "StrategyVersion",
    category: "strategy",
    ownershipPath: "strategy.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Strategy",
    category: "strategy",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "ChecklistVersion",
    category: "strategy",
    ownershipPath: "checklist.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "ChecklistConfig",
    category: "strategy",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Presets, Instruments, Tags, Goals, Notifications
  {
    model: "FilterPreset",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Instrument",
    category: "trading",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Tag",
    category: "trading",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Goal",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Notification",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Imports, Backups, Accounts
  {
    model: "ImportRow",
    category: "workflow_analytics",
    ownershipPath: "import.userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Import",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "Backup",
    category: "files_storage",
    ownershipPath: "userId",
    storageFields: ["storedPath"],
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "TradingAccount",
    category: "trading",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // Derived Caches, Idempotency & Audit
  {
    model: "TradeIdempotency",
    category: "system_audit",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "AnalyticsCache",
    category: "workflow_analytics",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },
  {
    model: "AuditEvent",
    category: "system_audit",
    ownershipPath: "userId",
    clearWorkspaceAction: "delete",
    deleteAccountAction: "delete",
  },

  // User Settings & Notification Preferences (reset to clean defaults on Clear Data, deleted on Account Deletion)
  {
    model: "NotificationPreferences",
    category: "settings_preferences",
    ownershipPath: "userId",
    clearWorkspaceAction: "reset_defaults",
    deleteAccountAction: "delete",
  },
  {
    model: "UserSettings",
    category: "settings_preferences",
    ownershipPath: "userId",
    clearWorkspaceAction: "reset_defaults",
    deleteAccountAction: "delete",
  },
];

/**
 * Reads prisma/schema.prisma and verifies every declared Prisma model is
 * registered in either USER_OWNED_DATA_MANIFEST or NON_WORKSPACE_SCHEMA_MODELS.
 */
export function auditPrismaSchemaForManifestCoverage(schemaPath?: string): {
  schemaModels: string[];
  unregisteredModels: string[];
  unknownManifestModels: string[];
} {
  const resolved = schemaPath || path.join(process.cwd(), "prisma", "schema.prisma");
  const content = fs.readFileSync(/*turbopackIgnore: true*/ resolved, "utf8");
  const modelMatches = Array.from(content.matchAll(/^model\s+([A-Za-z0-9_]+)\s+\{/gm));
  const schemaModels = modelMatches.map((m) => m[1]);

  const registeredSet = new Set([
    ...USER_OWNED_DATA_MANIFEST.map((e) => e.model),
    ...Object.keys(NON_WORKSPACE_SCHEMA_MODELS),
  ]);

  const unregisteredModels = schemaModels.filter((m) => !registeredSet.has(m));
  const schemaSet = new Set(schemaModels);
  const unknownManifestModels = Array.from(registeredSet).filter((m) => !schemaSet.has(m));

  return { schemaModels, unregisteredModels, unknownManifestModels };
}

export interface DeletionExecutionOptions {
  storageDeleter?: (storedPath: string) => Promise<void>;
  webhookDeleter?: (botToken: string) => Promise<void>;
}

export interface StorageCleanupFailure {
  storedPath: string;
  error: string;
}

export interface DeletionVerificationReport {
  verified: boolean;
  remainingCounts: Record<string, number>;
  pendingStorageCleanupCount: number;
  failedStoragePaths: StorageCleanupFailure[];
}

export interface ClearWorkspaceResult {
  verified: boolean;
  deletedCounts: Record<string, number>;
  storageFilesTargeted: number;
  storageFilesDeleted: number;
  failedStoragePaths: StorageCleanupFailure[];
  remainingCounts: Record<string, number>;
  preservedCategories: string[];
  externalLimitations: string[];
}

export function invalidateAllUserCaches(userId: string): void {
  invalidateCache(`dashboard:${userId}`);
  invalidateCache(`analytics:${userId}`);
  invalidateCache(`trades:${userId}`);
  invalidateCache(`trade:${userId}`);
  invalidateCache(`calendar:${userId}`);
  invalidateCache(`me:${userId}`);
  invalidateUserSession(userId);
}

async function defaultStorageDeleter(storedPath: string): Promise<void> {
  if (!storedPath) return;
  if (storedPath.startsWith("http://") || storedPath.startsWith("https://")) {
    return;
  }
  // If a local file path exists on disk (e.g., dev/test local storage), unlink safely
  if (path.isAbsolute(storedPath) && fs.existsSync(storedPath)) {
    await fs.promises.unlink(storedPath);
    return;
  }
  await deleteStored(storedPath);
}

/**
 * Collects all stored file paths owned by the user across TradeMedia, Backup,
 * EconomicCalendarScreenshot, and any previously failed StorageCleanupJob rows.
 */
async function collectUserStoragePaths(userId: string): Promise<string[]> {
  const [media, backups, calScreenshots, pendingJobs] = await Promise.all([
    db.tradeMedia.findMany({
      where: { userId },
      select: { storedPath: true, thumbnailPath: true },
    }),
    db.backup.findMany({
      where: { userId },
      select: { storedPath: true },
    }),
    db.economicCalendarScreenshot.findMany({
      where: { userId },
      select: { storedPath: true },
    }),
    db.storageCleanupJob.findMany({
      where: { userId, status: { in: ["pending", "failed"] } },
      select: { storedPath: true },
    }),
  ]);

  const paths = new Set<string>();
  for (const m of media) {
    if (m.storedPath) paths.add(m.storedPath);
    if (m.thumbnailPath) paths.add(m.thumbnailPath);
  }
  for (const b of backups) {
    if (b.storedPath) paths.add(b.storedPath);
  }
  for (const s of calScreenshots) {
    if (s.storedPath) paths.add(s.storedPath);
  }
  for (const j of pendingJobs) {
    if (j.storedPath) paths.add(j.storedPath);
  }
  return Array.from(paths);
}

/**
 * Deletes external stored objects idempotently with one immediate retry.
 * Any path that still fails is persisted in `StorageCleanupJob` so deletion
 * never falsely reports 100% completion and can be retried safely.
 */
async function executeStorageCleanup(
  userId: string,
  paths: string[],
  storageDeleter: (storedPath: string) => Promise<void>
): Promise<{ deletedCount: number; failures: StorageCleanupFailure[] }> {
  let deletedCount = 0;
  const failures: StorageCleanupFailure[] = [];

  for (const storedPath of paths) {
    let success = false;
    let lastErr = "";

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await storageDeleter(storedPath);
        success = true;
        break;
      } catch (err: any) {
        lastErr = err?.message || "Unknown storage deletion error";
      }
    }

    if (success) {
      deletedCount++;
      await db.storageCleanupJob.deleteMany({
        where: { userId, storedPath },
      });
    } else {
      failures.push({ storedPath, error: lastErr });
      const existing = await db.storageCleanupJob.findFirst({
        where: { userId, storedPath },
      });
      if (existing) {
        await db.storageCleanupJob.update({
          where: { id: existing.id },
          data: {
            status: "failed",
            attempts: { increment: 1 },
            lastError: lastErr,
          },
        });
      } else {
        await db.storageCleanupJob.create({
          data: {
            userId,
            storedPath,
            status: "failed",
            attempts: 1,
            lastError: lastErr,
          },
        });
      }
    }
  }

  return { deletedCount, failures };
}

/**
 * Retries any previously failed storage cleanup jobs for a user.
 */
export async function retryPendingStorageCleanup(
  userId: string,
  options: DeletionExecutionOptions = {}
): Promise<{
  retried: number;
  deletedCount: number;
  failures: StorageCleanupFailure[];
  verified: boolean;
}> {
  const deleter = options.storageDeleter ?? defaultStorageDeleter;
  const pending = await db.storageCleanupJob.findMany({
    where: { userId, status: { in: ["pending", "failed"] } },
    select: { storedPath: true },
  });
  const paths = Array.from(new Set(pending.map((p) => p.storedPath)));
  const { deletedCount, failures } = await executeStorageCleanup(userId, paths, deleter);
  const verification = await verifyUserWorkspaceCleared(userId);
  return {
    retried: paths.length,
    deletedCount,
    failures,
    verified: verification.verified,
  };
}

/**
 * Best-effort cleanup of Telegram webhook for the user's integration before removing DB credentials.
 */
async function cleanupUserTelegramWebhook(
  userId: string,
  webhookDeleter?: (botToken: string) => Promise<void>
): Promise<void> {
  const integration = await db.telegramIntegration.findUnique({
    where: { userId },
    select: {
      encryptedBotToken: true,
      botTokenIv: true,
      botTokenTag: true,
    },
  });
  if (!integration?.encryptedBotToken) return;

  try {
    const token = decryptBotToken(
      integration.encryptedBotToken,
      integration.botTokenIv,
      integration.botTokenTag
    );
    if (webhookDeleter) {
      await webhookDeleter(token).catch(() => {});
    } else {
      await deleteWebhook(token).catch(() => {});
    }
  } catch {
    // Non-fatal: still delete DB credentials even if token decryption or Telegram API call fails
  }
}

/**
 * Executes dependency-ordered, user-scoped deletions for all workspace application models.
 */
async function deleteWorkspaceRecords(
  userId: string,
  mode: "clear_workspace" | "delete_account"
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};

  // Delete in dependency tiers (children first, parents last). Every query is strictly scoped to userId.
  // Each tier executes <= 5 concurrent queries to avoid Supabase PgBouncer connection pool exhaustion.
  const [
    rTelegramNewsAlertDelivery,
    rTelegramNewsAlertSettings,
    rTelegramReminder,
    rTelegramDelivery,
    rTelegramTradePost,
  ] = await Promise.all([
    db.telegramNewsAlertDelivery.deleteMany({ where: { userId } }),
    db.telegramNewsAlertSettings.deleteMany({ where: { userId } }),
    db.telegramReminder.deleteMany({ where: { userId } }),
    db.telegramDelivery.deleteMany({ where: { userId } }),
    db.telegramTradePost.deleteMany({ where: { userId } }),
  ]);
  counts.TelegramNewsAlertDelivery = rTelegramNewsAlertDelivery.count;
  counts.TelegramNewsAlertSettings = rTelegramNewsAlertSettings.count;
  counts.TelegramReminder = rTelegramReminder.count;
  counts.TelegramDelivery = rTelegramDelivery.count;
  counts.TelegramTradePost = rTelegramTradePost.count;

  // Delete MT5 children before Trade/TradingAccount/Connection parents
  const [
    rMt5BrokerTradeLink,
    rMt5OpenPosition,
    rMt5ExecutionDeal,
    rMt5OrderRecord,
    rMt5SymbolSpec,
  ] = await Promise.all([
    db.mt5BrokerTradeLink.deleteMany({ where: { userId } }),
    db.mt5OpenPosition.deleteMany({ where: { userId } }),
    db.mt5ExecutionDeal.deleteMany({ where: { userId } }),
    db.mt5OrderRecord.deleteMany({ where: { userId } }),
    db.mt5SymbolSpec.deleteMany({ where: { userId } }),
  ]);
  counts.Mt5BrokerTradeLink = rMt5BrokerTradeLink.count;
  counts.Mt5OpenPosition = rMt5OpenPosition.count;
  counts.Mt5ExecutionDeal = rMt5ExecutionDeal.count;
  counts.Mt5OrderRecord = rMt5OrderRecord.count;
  counts.Mt5SymbolSpec = rMt5SymbolSpec.count;

  // Delete MT5 children before parent connection & device to prevent Postgres FK cascade deadlocks
  const [rMt5BackfillRun, rMt5IngestionBatch] = await Promise.all([
    db.mt5BackfillRun.deleteMany({ where: { userId } }),
    db.mt5IngestionBatch.deleteMany({ where: { userId } }),
  ]);
  const rMt5TerminalConnection = await db.mt5TerminalConnection.deleteMany({ where: { userId } });
  const rMt5PairingCode = await db.mt5PairingCode.deleteMany({ where: { userId } });
  const rMt5Device = await db.mt5Device.deleteMany({ where: { userId } });
  counts.Mt5BackfillRun = rMt5BackfillRun.count;
  counts.Mt5IngestionBatch = rMt5IngestionBatch.count;
  counts.Mt5TerminalConnection = rMt5TerminalConnection.count;
  counts.Mt5Device = rMt5Device.count;
  counts.Mt5PairingCode = rMt5PairingCode.count;

  const [
    rTelegramCustomTemplate,
    rTelegramPublishingSettings,
    rTelegramReminderSettings,
    rEconomicCalendarEvent,
    rEconomicCalendarScreenshot,
  ] = await Promise.all([
    db.telegramCustomTemplate.deleteMany({ where: { userId } }),
    db.telegramPublishingSettings.deleteMany({ where: { integration: { userId } } }),
    db.telegramReminderSettings.deleteMany({ where: { userId } }),
    db.economicCalendarEvent.deleteMany({ where: { userId } }),
    db.economicCalendarScreenshot.deleteMany({ where: { userId } }),
  ]);
  counts.TelegramCustomTemplate = rTelegramCustomTemplate.count;
  counts.TelegramPublishingSettings = rTelegramPublishingSettings.count;
  counts.TelegramReminderSettings = rTelegramReminderSettings.count;
  counts.EconomicCalendarEvent = rEconomicCalendarEvent.count;
  counts.EconomicCalendarScreenshot = rEconomicCalendarScreenshot.count;

  const [
    rTelegramIntegration,
    rEconomicCalendarImportBatch,
    rWatchlistOutcome,
    rReviewTradeLink,
    rActionItem,
  ] = await Promise.all([
    db.telegramIntegration.deleteMany({ where: { userId } }),
    db.economicCalendarImportBatch.deleteMany({ where: { userId } }),
    db.watchlistOutcome.deleteMany({ where: { userId } }),
    db.reviewTradeLink.deleteMany({
      where: { OR: [{ review: { userId } }, { trade: { userId } }] },
    }),
    db.actionItem.deleteMany({ where: { userId } }),
  ]);
  counts.TelegramIntegration = rTelegramIntegration.count;
  counts.EconomicCalendarImportBatch = rEconomicCalendarImportBatch.count;
  counts.WatchlistOutcome = rWatchlistOutcome.count;
  counts.ReviewTradeLink = rReviewTradeLink.count;
  counts.ActionItem = rActionItem.count;

  const [
    rReview,
    rTradeChecklistEvaluation,
    rTradeExecution,
    rTradeTarget,
    rMediaAnnotation,
  ] = await Promise.all([
    db.review.deleteMany({ where: { userId } }),
    db.tradeChecklistEvaluation.deleteMany({ where: { trade: { userId } } }),
    db.tradeExecution.deleteMany({ where: { trade: { userId } } }),
    db.tradeTarget.deleteMany({ where: { trade: { userId } } }),
    db.mediaAnnotation.deleteMany({ where: { media: { userId } } }),
  ]);
  counts.Review = rReview.count;
  counts.TradeChecklistEvaluation = rTradeChecklistEvaluation.count;
  counts.TradeExecution = rTradeExecution.count;
  counts.TradeTarget = rTradeTarget.count;
  counts.MediaAnnotation = rMediaAnnotation.count;

  const [
    rTradeMedia,
    rNoTradeEntry,
    rTradeIdempotency,
    rStrategyExperiment,
    rImportRow,
  ] = await Promise.all([
    db.tradeMedia.deleteMany({ where: { userId } }),
    db.noTradeEntry.deleteMany({ where: { userId } }),
    db.tradeIdempotency.deleteMany({ where: { userId } }),
    db.strategyExperiment.deleteMany({ where: { strategy: { userId } } }),
    db.importRow.deleteMany({ where: { import: { userId } } }),
  ]);
  counts.TradeMedia = rTradeMedia.count;
  counts.NoTradeEntry = rNoTradeEntry.count;
  counts.TradeIdempotency = rTradeIdempotency.count;
  counts.StrategyExperiment = rStrategyExperiment.count;
  counts.ImportRow = rImportRow.count;

  const [rTrade, rStrategyDictionaryEntry] = await Promise.all([
    db.trade.deleteMany({ where: { userId } }),
    db.strategyDictionaryEntry.deleteMany({ where: { userId } }),
  ]);
  counts.Trade = rTrade.count;
  counts.StrategyDictionaryEntry = rStrategyDictionaryEntry.count;

  const [
    rPropRuleEvent,
    rPropChallengePayout,
    rPropComplianceAttestation,
    rPropChallengeRulebookVersion,
    rPropRulebookTemplate,
    rAccountEquitySnapshot,
  ] = await Promise.all([
    db.propRuleEvent.deleteMany({ where: { userId } }),
    db.propChallengePayout.deleteMany({ where: { userId } }),
    db.propComplianceAttestation.deleteMany({ where: { userId } }),
    db.propChallengeRulebookVersion.deleteMany({ where: { userId } }),
    db.propRulebookTemplate.deleteMany({ where: { userId } }),
    db.accountEquitySnapshot.deleteMany({ where: { userId } }),
  ]);
  counts.PropRuleEvent = rPropRuleEvent.count;
  counts.PropChallengePayout = rPropChallengePayout.count;
  counts.PropComplianceAttestation = rPropComplianceAttestation.count;
  counts.PropChallengeRulebookVersion = rPropChallengeRulebookVersion.count;
  counts.PropRulebookTemplate = rPropRulebookTemplate.count;
  counts.AccountEquitySnapshot = rAccountEquitySnapshot.count;

  const [
    rDailyPlan,
    rTradingTask,
    rPropChallenge,
    rStrategyVersion,
    rChecklistVersion,
  ] = await Promise.all([
    db.dailyPlan.deleteMany({ where: { userId } }),
    db.tradingTask.deleteMany({ where: { userId } }),
    db.propChallenge.deleteMany({ where: { userId } }),
    db.strategyVersion.deleteMany({ where: { strategy: { userId } } }),
    db.checklistVersion.deleteMany({ where: { checklist: { userId } } }),
  ]);
  counts.DailyPlan = rDailyPlan.count;
  counts.TradingTask = rTradingTask.count;
  counts.PropChallenge = rPropChallenge.count;
  counts.StrategyVersion = rStrategyVersion.count;
  counts.ChecklistVersion = rChecklistVersion.count;

  const [
    rStrategy,
    rChecklistConfig,
    rFilterPreset,
    rInstrument,
    rTag,
  ] = await Promise.all([
    db.strategy.deleteMany({ where: { userId } }),
    db.checklistConfig.deleteMany({ where: { userId } }),
    db.filterPreset.deleteMany({ where: { userId } }),
    db.instrument.deleteMany({ where: { userId } }),
    db.tag.deleteMany({ where: { userId } }),
  ]);
  counts.Strategy = rStrategy.count;
  counts.ChecklistConfig = rChecklistConfig.count;
  counts.FilterPreset = rFilterPreset.count;
  counts.Instrument = rInstrument.count;
  counts.Tag = rTag.count;

  const [rGoal, rNotification, rImport, rBackup, rAnalyticsCache] =
    await Promise.all([
      db.goal.deleteMany({ where: { userId } }),
      db.notification.deleteMany({ where: { userId } }),
      db.import.deleteMany({ where: { userId } }),
      db.backup.deleteMany({ where: { userId } }),
      db.analyticsCache.deleteMany({ where: { userId } }),
    ]);
  counts.Goal = rGoal.count;
  counts.Notification = rNotification.count;
  counts.Import = rImport.count;
  counts.Backup = rBackup.count;
  counts.AnalyticsCache = rAnalyticsCache.count;

  const [rTradingAccount, rAuditEvent] = await Promise.all([
    db.tradingAccount.deleteMany({ where: { userId } }),
    db.auditEvent.deleteMany({ where: { userId } }),
  ]);
  counts.TradingAccount = rTradingAccount.count;
  counts.AuditEvent = rAuditEvent.count;

  if (mode === "clear_workspace") {
    // Reset user-specific workspace preferences back to safe defaults rather than leaving stale IDs/instruments
    await db.userSettings.upsert({
      where: { userId },
      create: {
        userId,
        timezone: "UTC",
        displayTimezone: "UTC",
        tradingTimezone: "UTC",
        theme: "nordic",
        density: "comfortable",
      },
      update: {
        timezone: "UTC",
        displayTimezone: "UTC",
        tradingTimezone: "UTC",
        theme: "nordic",
        density: "comfortable",
        reducedMotion: false,
        largerText: false,
        defaultRiskPct: "0.5",
        baseCurrencySymbol: "$",
        normalRiskMaxPct: 1.5,
        warningRiskMaxPct: 3,
        criticalRiskMaxPct: 5,
        defaultAccountId: null,
        defaultSession: null,
        defaultInstrument: null,
        defaultTimeframe: "5m",
        dailyTradeLimit: null,
        maxTradesPerDay: null,
        maxRiskPerTradePct: null,
        dailyLossLimitPct: null,
        preferredInstruments: null,
        dateFormat: "MMM D, YYYY",
        timeFormat: "HH:mm",
        weekStartsOn: "monday",
        nyMarketOffset: "UTC-4",
        privacyModeEnabled: false,
        privacyPassphraseHash: null,
        onboardingVersion: 0,
        onboardingCompletedAt: null,
        walkthroughVersion: 0,
        walkthroughCompletedAt: null,
      },
    });

    await db.notificationPreferences.upsert({
      where: { userId },
      create: { userId, prefsJson: "{}" },
      update: { prefsJson: "{}" },
    });
  } else {
    counts.NotificationPreferences = (
      await db.notificationPreferences.deleteMany({ where: { userId } })
    ).count;
    counts.UserSettings = (
      await db.userSettings.deleteMany({ where: { userId } })
    ).count;
  }

  return counts;
}

/**
 * Verifies every registered user-owned workspace model has 0 remaining records
 * and no pending/failed storage cleanup jobs remain.
 */
export async function verifyUserWorkspaceCleared(
  userId: string
): Promise<DeletionVerificationReport> {
  // Run Prisma counts in chunks of <= 5 concurrent queries so Supabase PgBouncer never times out
  const [
    TelegramNewsAlertDelivery,
    TelegramNewsAlertSettings,
    TelegramReminder,
    TelegramDelivery,
    TelegramTradePost,
  ] = await Promise.all([
    db.telegramNewsAlertDelivery.count({ where: { userId } }),
    db.telegramNewsAlertSettings.count({ where: { userId } }),
    db.telegramReminder.count({ where: { userId } }),
    db.telegramDelivery.count({ where: { userId } }),
    db.telegramTradePost.count({ where: { userId } }),
  ]);

  const [
    Mt5BrokerTradeLink,
    Mt5OpenPosition,
    Mt5ExecutionDeal,
    Mt5OrderRecord,
    Mt5SymbolSpec,
  ] = await Promise.all([
    db.mt5BrokerTradeLink.count({ where: { userId } }),
    db.mt5OpenPosition.count({ where: { userId } }),
    db.mt5ExecutionDeal.count({ where: { userId } }),
    db.mt5OrderRecord.count({ where: { userId } }),
    db.mt5SymbolSpec.count({ where: { userId } }),
  ]);

  const [
    Mt5BackfillRun,
    Mt5IngestionBatch,
    Mt5TerminalConnection,
    Mt5Device,
    Mt5PairingCode,
  ] = await Promise.all([
    db.mt5BackfillRun.count({ where: { userId } }),
    db.mt5IngestionBatch.count({ where: { userId } }),
    db.mt5TerminalConnection.count({ where: { userId } }),
    db.mt5Device.count({ where: { userId } }),
    db.mt5PairingCode.count({ where: { userId } }),
  ]);

  const [
    TelegramCustomTemplate,
    TelegramPublishingSettings,
    TelegramReminderSettings,
    TelegramIntegration,
    EconomicCalendarEvent,
  ] = await Promise.all([
    db.telegramCustomTemplate.count({ where: { userId } }),
    db.telegramPublishingSettings.count({ where: { integration: { userId } } }),
    db.telegramReminderSettings.count({ where: { userId } }),
    db.telegramIntegration.count({ where: { userId } }),
    db.economicCalendarEvent.count({ where: { userId } }),
  ]);

  const [
    EconomicCalendarScreenshot,
    EconomicCalendarImportBatch,
    WatchlistOutcome,
    ReviewTradeLink,
    ActionItem,
  ] = await Promise.all([
    db.economicCalendarScreenshot.count({ where: { userId } }),
    db.economicCalendarImportBatch.count({ where: { userId } }),
    db.watchlistOutcome.count({ where: { userId } }),
    db.reviewTradeLink.count({
      where: { OR: [{ review: { userId } }, { trade: { userId } }] },
    }),
    db.actionItem.count({ where: { userId } }),
  ]);

  const [
    Review,
    TradeChecklistEvaluation,
    TradeExecution,
    TradeTarget,
    MediaAnnotation,
  ] = await Promise.all([
    db.review.count({ where: { userId } }),
    db.tradeChecklistEvaluation.count({ where: { trade: { userId } } }),
    db.tradeExecution.count({ where: { trade: { userId } } }),
    db.tradeTarget.count({ where: { trade: { userId } } }),
    db.mediaAnnotation.count({ where: { media: { userId } } }),
  ]);

  const [
    TradeMedia,
    Trade,
    NoTradeEntry,
    DailyPlan,
    TradingTask,
  ] = await Promise.all([
    db.tradeMedia.count({ where: { userId } }),
    db.trade.count({ where: { userId } }),
    db.noTradeEntry.count({ where: { userId } }),
    db.dailyPlan.count({ where: { userId } }),
    db.tradingTask.count({ where: { userId } }),
  ]);

  const [
    PropRuleEvent,
    PropChallengePayout,
    PropComplianceAttestation,
    PropChallengeRulebookVersion,
    PropRulebookTemplate,
    AccountEquitySnapshot,
  ] = await Promise.all([
    db.propRuleEvent.count({ where: { userId } }),
    db.propChallengePayout.count({ where: { userId } }),
    db.propComplianceAttestation.count({ where: { userId } }),
    db.propChallengeRulebookVersion.count({ where: { userId } }),
    db.propRulebookTemplate.count({ where: { userId } }),
    db.accountEquitySnapshot.count({ where: { userId } }),
  ]);

  const [
    PropChallenge,
    StrategyDictionaryEntry,
    StrategyExperiment,
    StrategyVersion,
    Strategy,
  ] = await Promise.all([
    db.propChallenge.count({ where: { userId } }),
    db.strategyDictionaryEntry.count({ where: { userId } }),
    db.strategyExperiment.count({ where: { strategy: { userId } } }),
    db.strategyVersion.count({ where: { strategy: { userId } } }),
    db.strategy.count({ where: { userId } }),
  ]);

  const [
    ChecklistVersion,
    ChecklistConfig,
    FilterPreset,
    Instrument,
    Tag,
  ] = await Promise.all([
    db.checklistVersion.count({ where: { checklist: { userId } } }),
    db.checklistConfig.count({ where: { userId } }),
    db.filterPreset.count({ where: { userId } }),
    db.instrument.count({ where: { userId } }),
    db.tag.count({ where: { userId } }),
  ]);

  const [
    Goal,
    Notification,
    ImportRow,
    Import,
    Backup,
  ] = await Promise.all([
    db.goal.count({ where: { userId } }),
    db.notification.count({ where: { userId } }),
    db.importRow.count({ where: { import: { userId } } }),
    db.import.count({ where: { userId } }),
    db.backup.count({ where: { userId } }),
  ]);

  const [
    TradingAccount,
    TradeIdempotency,
    AnalyticsCache,
    AuditEvent,
    pendingJobs,
  ] = await Promise.all([
    db.tradingAccount.count({ where: { userId } }),
    db.tradeIdempotency.count({ where: { userId } }),
    db.analyticsCache.count({ where: { userId } }),
    db.auditEvent.count({ where: { userId } }),
    db.storageCleanupJob.findMany({
      where: { userId, status: { in: ["pending", "failed"] } },
      select: { storedPath: true, lastError: true },
    }),
  ]);

  const remainingCounts: Record<string, number> = {
    Mt5BrokerTradeLink,
    Mt5OpenPosition,
    Mt5ExecutionDeal,
    Mt5OrderRecord,
    Mt5SymbolSpec,
    Mt5BackfillRun,
    Mt5IngestionBatch,
    Mt5TerminalConnection,
    Mt5Device,
    Mt5PairingCode,
    TelegramNewsAlertDelivery,
    TelegramNewsAlertSettings,
    TelegramReminder,
    TelegramDelivery,
    TelegramTradePost,
    TelegramCustomTemplate,
    TelegramPublishingSettings,
    TelegramReminderSettings,
    TelegramIntegration,
    EconomicCalendarEvent,
    EconomicCalendarScreenshot,
    EconomicCalendarImportBatch,
    WatchlistOutcome,
    ReviewTradeLink,
    ActionItem,
    Review,
    TradeChecklistEvaluation,
    TradeExecution,
    TradeTarget,
    MediaAnnotation,
    TradeMedia,
    Trade,
    NoTradeEntry,
    DailyPlan,
    TradingTask,
    PropRuleEvent,
    PropChallengePayout,
    PropComplianceAttestation,
    PropChallengeRulebookVersion,
    PropRulebookTemplate,
    AccountEquitySnapshot,
    PropChallenge,
    StrategyDictionaryEntry,
    StrategyExperiment,
    StrategyVersion,
    Strategy,
    ChecklistVersion,
    ChecklistConfig,
    FilterPreset,
    Instrument,
    Tag,
    Goal,
    Notification,
    ImportRow,
    Import,
    Backup,
    TradingAccount,
    TradeIdempotency,
    AnalyticsCache,
    AuditEvent,
  };

  const hasRemainingDbRows = Object.values(remainingCounts).some((c) => c > 0);
  const failedStoragePaths: StorageCleanupFailure[] = pendingJobs.map((j) => ({
    storedPath: j.storedPath,
    error: j.lastError || "Pending cleanup",
  }));

  return {
    verified: !hasRemainingDbRows && failedStoragePaths.length === 0,
    remainingCounts,
    pendingStorageCleanupCount: failedStoragePaths.length,
    failedStoragePaths,
  };
}

/**
 * Deletes ALL workspace application data and stored files for `userId` while
 * preserving the authentication User identity and legal consent records.
 */
export async function clearUserWorkspaceData(
  userId: string,
  options: DeletionExecutionOptions = {}
): Promise<ClearWorkspaceResult> {
  const storageDeleter = options.storageDeleter ?? defaultStorageDeleter;

  // 1. Collect storage paths and tear down Telegram webhook before deleting DB rows
  const storagePaths = await collectUserStoragePaths(userId);
  await cleanupUserTelegramWebhook(userId, options.webhookDeleter);

  // 2. Delete all user-owned workspace database records in dependency order
  const deletedCounts = await deleteWorkspaceRecords(userId, "clear_workspace");

  // 3. Remove all stored objects (with retry + failure tracking)
  const storageResult = await executeStorageCleanup(
    userId,
    storagePaths,
    storageDeleter
  );

  // 4. Invalidate server caches and session cache
  invalidateAllUserCaches(userId);

  // 5. Verify zero remaining workspace records and zero failed storage objects
  const verification = await verifyUserWorkspaceCleared(userId);

  return {
    verified: verification.verified,
    deletedCounts,
    storageFilesTargeted: storagePaths.length,
    storageFilesDeleted: storageResult.deletedCount,
    failedStoragePaths: verification.failedStoragePaths,
    remainingCounts: verification.remainingCounts,
    preservedCategories: [
      "Authentication identity (email, password hash, active login session)",
      "Legal acceptance history (Terms of Service & Privacy Policy compliance)",
      "Global market reference definitions",
    ],
    externalLimitations: [
      "Messages already delivered to external Telegram channels or private chats remain in Telegram.",
      "Historical broker records held on external broker servers are outside AlphaPips control.",
    ],
  };
}

/**
 * Permanently deletes a user's entire account including auth identity,
 * legal acceptances, device sessions, workspace records, and stored files.
 */
export async function deleteUserAccountData(
  userId: string,
  options: DeletionExecutionOptions = {}
): Promise<{
  deleted: boolean;
  storageFilesTargeted: number;
  storageFilesDeleted: number;
  failedStoragePaths: StorageCleanupFailure[];
}> {
  const storageDeleter = options.storageDeleter ?? defaultStorageDeleter;
  const storagePaths = await collectUserStoragePaths(userId);
  await cleanupUserTelegramWebhook(userId, options.webhookDeleter);

  await deleteWorkspaceRecords(userId, "delete_account");

  await db.deviceSession.deleteMany({ where: { userId } });
  await db.legalAcceptance.deleteMany({ where: { userId } });

  const storageResult = await executeStorageCleanup(
    userId,
    storagePaths,
    storageDeleter
  );

  await db.user.deleteMany({ where: { id: userId } });
  invalidateAllUserCaches(userId);

  return {
    deleted: true,
    storageFilesTargeted: storagePaths.length,
    storageFilesDeleted: storageResult.deletedCount,
    failedStoragePaths: storageResult.failures,
  };
}
