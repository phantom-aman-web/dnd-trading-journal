# AlphaPips — Database Schema & Data Ownership Reference

**Source of Truth:** `prisma/schema.prisma` (51 Prisma models) · `src/lib/user-data-deletion.ts`  
**Database Provider:** PostgreSQL (Neon / Supabase via `DATABASE_URL` & `DIRECT_URL` in `prisma/schema.prisma`)

---

## 1. Financial Storage Conventions

- **Monetary Amounts**: Stored as integer minor units (`Int` cents, e.g., `netPnlCents`, `grossPnlCents`, `feesCents`, `startingBalanceCents`, `currentBalanceCents`, `plannedRiskAmountCents`). Never stored as floating-point dollars.
- **Prices, Quantities & Ratios**: Stored as decimal strings (`String`) and evaluated via `decimal.js` (`src/lib/decimal.ts`) or `BigInt` scaled rounding (`src/lib/financial-engine.ts`) to prevent IEEE-754 drift.
- **JSON Snapshots**: Structured sub-documents (e.g., `setupJson`, `thesisJson`, `checklistAnswersJson`, `strategySnapshot` inside `setupJson`, `rulesJson`, `subtasksJson`, `selectedMediaIdsJson`) preserve point-in-time evaluation context.

---

## 2. Complete Prisma Model Inventory (51 Models)

### 2.1 Identity, Auth & Preferences
| Model | Ownership | Key Fields & Relations | Cascade / Notes |
|---|---|---|---|
| `User` | Root Identity | `id` (PK), `email` (unique), `passwordHash`, `name`, `role` | Preserved during workspace clear; deleted on full account deletion |
| `UserSettings` | `userId` (unique) | `theme`, `density`, `defaultRiskPct`, `timezone`, `onboardingVersion`, `onboardingState`, `walkthroughVersion`, `telegramReminders`, `dailySummaryEnabled` | Reset to defaults on workspace clear; deleted on account deletion |
| `LegalAcceptance` | `userId` | `docType`, `version`, `acceptedAt`, `ipHash` | Retained on workspace clear for compliance; deleted on account deletion |
| `DeviceSession` | `userId` | `sessionTokenHash`, `userAgent`, `lastActiveAt`, `expiresAt` | Preserved on workspace clear; deleted on account deletion |
| `NotificationPreferences` | `userId` (unique) | `inAppAlerts`, `ruleWarnings`, `dailyReminder` | Reset/deleted per deletion pipeline |
| `Notification` | `userId` | `type`, `title`, `message`, `read`, `actionView` | Deleted on workspace clear & account deletion |

### 2.2 Trading Accounts, Instruments & Prop Challenges
| Model | Ownership | Key Fields & Relations | Cascade / Notes |
|---|---|---|---|
| `TradingAccount` | `userId` | `id`, `name`, `broker`, `accountType`, `currency`, `startingBalanceCents`, `currentBalanceCents`, `isDefault`, `isArchived` | Parent to `Trade[]`, `PropChallenge[]`, `NoTradeEntry[]` |
| `Instrument` | `userId` (nullable for system) | `symbol`, `market`, `pipSize`, `pointValueCents`, `tickSize`, `contractSize`, `isCustom` | User-owned custom instruments deleted on clear; system defaults preserved |
| `PropChallenge` | `userId` | `accountId`, `firmName`, `modelType`, `phaseType`, `status`, `rulesJson`, `phaseHistoryJson`, `payoutHistoryJson`, `breachDiagnosisJson` | Links to `TradingAccount` |

### 2.3 Trades, Executions, Targets, Media & Annotations
| Model | Ownership | Key Fields & Relations | Cascade / Notes |
|---|---|---|---|
| `Trade` | `userId` | `accountId`, `strategyId`, `strategyVersionId`, `instrumentSymbol`, `direction`, `status`, `isDraft`, `isArchived`, `isFavorite`, `netPnlCents`, `grossPnlCents`, `actualR`, `entryTime`, `exitTime` | Core immutable execution/financial record |
| `TradeExecution` | `trade.userId` | `tradeId`, `kind` (`entry`/`exit`), `seq`, `price`, `quantity`, `timestamp` | Child of `Trade` |
| `TradeTarget` | `trade.userId` | `tradeId`, `label`, `price`, `quantityPct` | Planned partial take-profit targets |
| `TradeMedia` | `userId` + `tradeId` | `kind` (`image`/`video`), `filename`, `mimeType`, `sizeBytes`, `storedPath`, `thumbnailPath`, `stage`, `timeframe`, `caption` | Storage keys cleaned from Supabase `media` bucket on delete |
| `MediaAnnotation` | `media.userId` | `mediaId`, `kind`, `payloadJson` | Chart drawings & notes attached to `TradeMedia` |
| `TradeChecklistEvaluation` | `trade.userId` | `tradeId`, `checklistVersionId`, `strategyVersionId`, `rawAnswersJson`, `weightedScore`, `finalGrade` | Immutable point-in-time setup evaluation snapshot |
| `TradeIdempotency` | `userId` | `key`, `payloadHash`, `tradeId`, `status`, `expiresAt` | Prevents duplicate trade POST submissions |
| `NoTradeEntry` | `userId` | `accountId`, `strategyId`, `instrumentSymbol`, `reason`, `observedAt`, `notes`, `isFavorite`, `isArchived` | Tracks skipped/missed setups (`Observations` tab) |
| `Tag` | `userId` | `name`, `color`, `category` | User trade tagging taxonomy |
| `FilterPreset` | `userId` | `name`, `scope`, `filtersJson`, `isPinned` | Saved Trades Log filter presets |

### 2.4 Strategies, Checklists & Playbook Experiments
| Model | Ownership | Key Fields & Relations | Notes |
|---|---|---|---|
| `Strategy` | `userId` | `name`, `description`, `isArchived` | Parent to `StrategyVersion[]`, `ChecklistConfig` |
| `StrategyVersion` | `strategy.userId` | `strategyId`, `versionLabel`, `rulesJson`, `isActive`, `effectiveDate` | Versioned rules referenced by trades |
| `StrategyExperiment` | `userId` | `strategyId`, `name`, `hypothesis`, `resultsJson` | Strategy A/B comparison records |
| `StrategyDictionaryEntry` | `userId` | `term`, `category`, `definition`, `example` | User trading glossary/playbook terms |
| `ChecklistConfig` | `userId` | `strategyId`, `name` | Links strategy to checklist versions |
| `ChecklistVersion` | `checklist.userId` | `checklistId`, `itemsJson`, `gradingThresholdsJson`, `effectiveDate` | Versioned checklist definition |

### 2.5 Workflow, Reviews, Goals, Tasks & Watchlist
| Model | Ownership | Key Fields & Relations | Notes |
|---|---|---|---|
| `DailyPlan` | `userId` | `planDate`, `bias`, `watchlistJson`, `maxRiskPct`, `notes` | Daily pre-market plans |
| `Review` | `userId` | `periodType`, `startDate`, `endDate`, `summary`, `lessons` | Periodic trading reviews |
| `ReviewTradeLink` | `review.userId` / `trade.userId` | `reviewId`, `tradeId` | Join table linking reviews and trades |
| `ActionItem` | `userId` | `reviewId`, `title`, `status`, `dueDate` | Review follow-up actions |
| `Goal` | `userId` | `title`, `metric`, `targetValue`, `deadline`, `status` | Performance & process goals |
| `TradingTask` | `userId` | `title`, `priority`, `status`, `dueDate`, `dueTime`, `listName`, `subtasksJson`, `reminderEnabled` | Trading To-Do tasks |
| `WatchlistOutcome` | `userId` | `symbol`, `direction`, `status`, `convertedTradeId`, `notes` | Watchlist setups convertible to trades |

### 2.6 Telegram Integration, Outbox & Custom Posts
| Model | Ownership | Key Fields & Relations | Notes |
|---|---|---|---|
| `TelegramIntegration` | `userId` (unique) | `botId`, `botUsername`, `encryptedBotToken`, `botTokenIv`, `botTokenTag`, `channelId`, `channelTitle`, `channelVerified`, `chatId`, `status` | AES-256-GCM encrypted bot token (`src/lib/telegram/encryption.ts`) |
| `TelegramPublishingSettings` | `integration.userId` | `integrationId`, `enabled`, `templateType`, `includeScreenshots`, `includeRisk`, `includePerformance`, `publishTradeClosure` | Global publishing flags |
| `TelegramReminderSettings` | `userId` (unique) | `enabled`, `leadMinutes`, `overdueBehavior` | Task reminder rules |
| `TelegramCustomTemplate` | `userId` | `name`, `category`, `content` | Reusable custom templates managed inline inside the New Trade composer |
| `TelegramTradePost` | `userId` + `tradeId` (unique composite) | `sourceTemplate`, `messageText`, `parseMode`, `selectedMediaIdsJson`, `status`, `deliveryId`, `publishedAt`, `lastError` | Per-trade custom Telegram post & ordered media selection |
| `TelegramDelivery` | `userId` | `integrationId`, `jobType`, `status`, `idempotencyKey`, `tradeId`, `taskId`, `channelId`, `chatId`, `payloadJson`, `attempts`, `leaseExpiresAt`, `nextAttemptAt`, `telegramMessageIds` | Durable outbox queue |
| `TelegramReminder` | `userId` | `taskId`, `scheduledFor`, `status`, `deliveryId` | Scheduled task reminders |
| `TelegramWebhookUpdate` | Global (no `userId`) | `updateId` (unique), `processedAt` | Deduplicates incoming Telegram bot webhooks |
| `TelegramNewsAlertSettings` | `userId` (unique) | `enabled`, `sendTime`, `timezone`, `impactsJson`, `currenciesJson`, `skipIfNoEvents` | Daily Major Economic News Alert preferences |
| `TelegramNewsAlertDelivery` | `userId` | `alertDate`, `status`, `eventsCount`, `idempotencyKey`, `telegramMessageId` | Daily news alert history & dedup |

### 2.7 Economic Calendar OCR
| Model | Ownership | Key Fields & Relations | Notes |
|---|---|---|---|
| `EconomicCalendarImportBatch` | `userId` | `status`, `sourceTimezone`, `screenshotsCount`, `importedEventsCount` | Parent batch for screenshot OCR imports |
| `EconomicCalendarScreenshot` | `userId` | `batchId`, `filename`, `storedPath`, `ocrStatus`, `ocrConfidence`, `rawOcrText` | Stored screenshot in Supabase `media` bucket |
| `EconomicCalendarEvent` | `userId` | `batchId`, `screenshotId`, `eventDate`, `eventTime`, `sourceTimezone`, `scheduledAtUtc`, `currency`, `impact`, `title`, `actual`, `forecast`, `previous`, `isConfirmed`, `isManuallyEdited`, `dedupKey` | Confirmed user-owned economic events |

### 2.8 Imports, Backups, Cache, Audit & Storage Cleanup
| Model | Ownership | Key Fields & Relations | Notes |
|---|---|---|---|
| `Import` | `userId` | `filename`, `brokerPreset`, `status`, `rowsTotal`, `rowsImported` | CSV/XLSX import history |
| `ImportRow` | `import.userId` | `importId`, `rowIndex`, `rawJson`, `status`, `tradeId` | Individual imported row audit |
| `Backup` | `userId` | `filename`, `storedPath`, `sizeBytes`, `format` | Workspace snapshot exports |
| `AnalyticsCache` | `userId` | `cacheKey`, `payloadJson`, `expiresAt` | User-scoped analytics cache |
| `AuditEvent` | `userId` | `action`, `entityType`, `entityId`, `metadataJson`, `createdAt` | Security & domain audit log |
| `StorageCleanupJob` | System (no `userId`) | `storedPath`, `attempts`, `lastError`, `status` | Retries failed external Supabase object deletions |

---

## 3. Centralized User Data Deletion & Ownership Manifest

Implemented authoritatively in `src/lib/user-data-deletion.ts` and exposed via `POST /api/clear-data` and `POST /api/delete-account`:

1. **Manifest Coverage Guarantee**: `USER_OWNED_DATA_MANIFEST` and `NON_WORKSPACE_SCHEMA_MODELS` together account for **every single model** in `prisma/schema.prisma`. Automated test `src/lib/user-data-deletion.test.ts` parses `prisma/schema.prisma` and fails if any new model is omitted.
2. **Dependency-Safe Order**: Children are deleted strictly before parents (e.g., `TelegramNewsAlertDelivery` → `TelegramDelivery` → `TelegramTradePost` → `TelegramIntegration`; `MediaAnnotation` → `TradeMedia` → `Trade` → `TradingAccount`).
3. **External File & Webhook Cleanup**:
   - Collects all `storedPath` / `thumbnailPath` values from `TradeMedia`, `EconomicCalendarScreenshot`, and `Backup` before removing DB rows, and deletes them from Supabase Storage (`deleteStored()`). Failures enqueue `StorageCleanupJob` records for retry.
   - Calls Telegram `deleteWebhook` (best-effort) using decrypted bot token before deleting `TelegramIntegration`.
4. **Workspace Clear vs. Account Deletion**:
   - **Workspace Clear (`POST /api/clear-data`)**: Deletes all workspace records and stored media, resets `UserSettings` & `NotificationPreferences` to defaults, preserves `User`, `LegalAcceptance`, and active `DeviceSession` so the user stays signed in with an empty workspace.
   - **Account Deletion (`POST /api/delete-account`)**: Deletes all workspace records **plus** `LegalAcceptance`, `DeviceSession`, and `User`, and invalidates the session cookie.
