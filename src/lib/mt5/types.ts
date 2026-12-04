import { z } from "zod";

/**
 * AlphaPips — Native MT5 Read-Only Integration Protocol & Domain Types
 */

export const MT5_SCHEMA_VERSION = "2026-12-mt5-v1";
export const SUPPORTED_MT5_SCHEMA_VERSIONS = [MT5_SCHEMA_VERSION] as const;

export const MT5_CONNECTION_STATUSES = [
  "pairing_required",
  "connected",
  "synchronizing",
  "backfill_in_progress",
  "up_to_date",
  "connector_offline",
  "mt5_disconnected",
  "wrong_account",
  "auth_expired",
  "sync_paused",
  "error",
  "upload_failed",
  "data_stale",
] as const;

export type Mt5ConnectionStatus = (typeof MT5_CONNECTION_STATUSES)[number];

export type Mt5StopEvidenceLevel =
  | "exact_event"
  | "polling_window"
  | "final_stop_only"
  | "none"
  | "unverifiable";

export type Mt5DealClassification =
  | "trade_entry"
  | "trade_exit"
  | "trade_reversal"
  | "close_by"
  | "deposit"
  | "withdrawal"
  | "credit"
  | "fee_adjustment"
  | "balance_correction"
  | "other";

export const Mt5AccountIdentitySchema = z.object({
  brokerCompany: z.string().min(1).max(200),
  serverName: z.string().min(1).max(200),
  accountLogin: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  accountName: z.string().max(200).optional().nullable(),
  accountMode: z.enum(["demo", "contest", "real"]).default("demo"),
  marginMode: z.enum(["netting", "hedging"]).default("hedging"),
  currency: z.string().min(3).max(10).default("USD"),
  leverage: z.number().int().positive().max(10000).optional().nullable(),
  fifoFlag: z.boolean().optional().nullable(),
  tradeAllowed: z.boolean().optional().nullable(),
  investorMode: z.boolean().optional().nullable(),
});

export const Mt5TerminalInfoSchema = z.object({
  terminalPath: z.string().min(1).max(500),
  terminalHash: z.string().min(4).max(128).optional(),
  terminalBuild: z.string().max(64).optional().nullable(),
  terminalVersion: z.string().max(64).optional().nullable(),
  connected: z.boolean().optional(),
});

export const Mt5AccountSnapshotInputSchema = z.object({
  recordedAtUtc: z.string().datetime({ offset: true }),
  sourceTimestampUtc: z.string().datetime({ offset: true }).optional().nullable(),
  balanceCents: z.number().int(),
  equityCents: z.number().int(),
  creditCents: z.number().int().default(0),
  floatingPnlCents: z.number().int().default(0),
  marginUsedCents: z.number().int().optional().nullable(),
  freeMarginCents: z.number().int().optional().nullable(),
  marginLevelPct: z.number().finite().optional().nullable(),
  initialMarginCents: z.number().int().optional().nullable(),
  maintenanceMarginCents: z.number().int().optional().nullable(),
  openVolumeLots: z.number().nonnegative().optional().nullable(),
  openPositionsCount: z.number().int().nonnegative().optional().nullable(),
  isHeartbeatSnapshot: z.boolean().optional(),
});

export const Mt5StopModEventSchema = z.object({
  observedAtUtc: z.string().datetime({ offset: true }),
  previousStopLoss: z.string().optional().nullable(),
  newStopLoss: z.string().optional().nullable(),
  evidence: z
    .enum(["exact_event", "polling_window", "final_stop_only", "none", "unverifiable"])
    .default("polling_window"),
});

export const Mt5OpenPositionInputSchema = z.object({
  positionId: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  ticket: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  symbol: z.string().min(1).max(64),
  direction: z.enum(["long", "short"]),
  volumeInitial: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  volumeCurrent: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  openPrice: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  currentPrice: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  stopLoss: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  takeProfit: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  initialStopLoss: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  initialStopObservedAt: z.string().datetime({ offset: true }).optional().nullable(),
  initialStopEvidence: z
    .enum(["exact_event", "polling_window", "final_stop_only", "none", "unverifiable"])
    .optional(),
  floatingPnlCents: z.number().int().default(0),
  swapCents: z.number().int().default(0),
  marginRequiredCents: z.number().int().optional().nullable(),
  exposureNotionalCents: z.number().int().optional().nullable(),
  openTimeUtc: z.string().datetime({ offset: true }),
  magicNumber: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  comment: z.string().max(255).optional().nullable(),
  slModifications: z.array(Mt5StopModEventSchema).optional(),
});

export const Mt5OrderInputSchema = z.object({
  orderTicket: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  positionId: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || String(v) === "0" ? null : String(v).trim())),
  symbol: z.string().min(1).max(64),
  orderType: z.string().min(1).max(32), // buy | sell | buy_limit | sell_limit | buy_stop | sell_stop | buy_stop_limit | sell_stop_limit | close_by
  side: z.enum(["buy", "sell"]),
  isPending: z.boolean().default(false),
  state: z.string().min(1).max(32), // placed | started | partial | filled | canceled | expired | rejected
  volumeInitial: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  volumeCurrent: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  volumeFilled: z
    .union([z.string(), z.number()])
    .optional()
    .default("0")
    .transform((v) => String(v).trim()),
  priceOpen: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  priceCurrent: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  priceStopLimit: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  stopLoss: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  takeProfit: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  timeSetupUtc: z.string().datetime({ offset: true }),
  timeExpirationUtc: z.string().datetime({ offset: true }).optional().nullable(),
  timeDoneUtc: z.string().datetime({ offset: true }).optional().nullable(),
  brokerSourceTimestampRaw: z.string().max(64).optional().nullable(),
  magicNumber: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  comment: z.string().max(255).optional().nullable(),
  reason: z.string().max(64).optional().nullable(),
});

export const Mt5DealInputSchema = z.object({
  dealTicket: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  orderTicket: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || String(v) === "0" ? null : String(v).trim())),
  positionId: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || String(v) === "0" ? null : String(v).trim())),
  symbol: z.string().max(64).optional().nullable(),
  dealType: z.string().min(1).max(32), // buy | sell | balance | credit | charge | correction | bonus | commission
  entryKind: z.string().min(1).max(24), // in | out | inout | out_by | non_trading
  volume: z
    .union([z.string(), z.number()])
    .optional()
    .default("0")
    .transform((v) => String(v).trim()),
  price: z
    .union([z.string(), z.number()])
    .optional()
    .default("0")
    .transform((v) => String(v).trim()),
  executionTimeUtc: z.string().datetime({ offset: true }),
  executionTimeMs: z.union([z.number().int(), z.string()]).optional().nullable(),
  brokerSourceTimestampRaw: z.string().max(64).optional().nullable(),
  profitCents: z.number().int().default(0),
  commissionCents: z.number().int().default(0), // signed MT5 raw cents (negative = cost)
  swapCents: z.number().int().default(0), // signed MT5 raw cents (negative = cost, positive = credit)
  feeCents: z.number().int().default(0), // signed MT5 raw cents (negative = cost)
  currency: z.string().min(3).max(10).default("USD"),
  magicNumber: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  comment: z.string().max(255).optional().nullable(),
  reason: z.string().max(64).optional().nullable(),
  externalId: z.string().max(128).optional().nullable(),
  brokerInitialStopLoss: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  brokerInitialStopObservedAt: z.string().datetime({ offset: true }).optional().nullable(),
  brokerInitialStopEvidence: z
    .enum(["exact_event", "polling_window", "final_stop_only", "none", "unverifiable"])
    .optional(),
  brokerCurrentStopLoss: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  brokerTakeProfit: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null || String(v).trim() === "" || Number(v) === 0 ? null : String(v).trim())),
  isDeletedOnBroker: z.boolean().optional(),
});

export const Mt5SymbolSpecInputSchema = z.object({
  brokerSymbol: z.string().min(1).max(64),
  description: z.string().max(255).optional().nullable(),
  baseCurrency: z.string().max(16).optional().nullable(),
  profitCurrency: z.string().max(16).optional().nullable(),
  marginCurrency: z.string().max(16).optional().nullable(),
  contractSize: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  tickSize: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  tickValue: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  tickValueProfit: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  tickValueLoss: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  point: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  digits: z.number().int().min(0).max(12).default(5),
  volumeMin: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  volumeMax: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  volumeStep: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v).trim())),
  calcMode: z.union([z.string(), z.number()]).optional().nullable().transform((v) => (v == null ? null : String(v))),
  tradeMode: z.union([z.string(), z.number()]).optional().nullable().transform((v) => (v == null ? null : String(v))),
  marginInitial: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v))),
  marginMaintenance: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((v) => (v == null ? null : String(v))),
});

export const Mt5BackfillProgressSchema = z.object({
  backfillRunId: z.string().optional().nullable(),
  rangePreset: z.enum(["all", "30d", "90d", "180d", "365d", "custom"]).default("90d"),
  fromDateUtc: z.string().datetime({ offset: true }).optional().nullable(),
  toDateUtc: z.string().datetime({ offset: true }).optional().nullable(),
  cursorAtUtc: z.string().datetime({ offset: true }).optional().nullable(),
  status: z
    .enum(["queued", "running", "completed", "completed_with_gaps", "interrupted", "failed", "cancelled"])
    .default("running"),
  windowsTotal: z.number().int().nonnegative().default(0),
  windowsCompleted: z.number().int().nonnegative().default(0),
  recordsDiscovered: z.number().int().nonnegative().default(0),
  recordsSkipped: z.number().int().nonnegative().default(0),
  errorsCount: z.number().int().nonnegative().default(0),
  earliestRecordAt: z.string().datetime({ offset: true }).optional().nullable(),
  latestRecordAt: z.string().datetime({ offset: true }).optional().nullable(),
  gaps: z
    .array(
      z.object({
        fromUtc: z.string().datetime({ offset: true }),
        toUtc: z.string().datetime({ offset: true }),
        reason: z.string().max(300),
      }),
    )
    .optional(),
  errorSummary: z.string().max(500).optional().nullable(),
});

export const Mt5IngestBatchSchema = z.object({
  schemaVersion: z.string().min(1).max(64),
  batchId: z.string().min(1).max(128),
  requestId: z.string().min(1).max(128),
  connectionId: z.string().min(1).max(128),
  accountIdentity: Mt5AccountIdentitySchema,
  terminalInfo: Mt5TerminalInfoSchema.optional(),
  sentAtUtc: z.string().datetime({ offset: true }),
  terminalPollAtUtc: z.string().datetime({ offset: true }).optional().nullable(),
  payloadChecksum: z.string().max(128).optional().nullable(),
  cursors: z
    .object({
      lastDealCursorAt: z.string().datetime({ offset: true }).optional().nullable(),
      lastDealTicketCursor: z.string().max(64).optional().nullable(),
      lastOrderCursorAt: z.string().datetime({ offset: true }).optional().nullable(),
      lastOrderTicketCursor: z.string().max(64).optional().nullable(),
      queuedRecordsCount: z.number().int().nonnegative().optional(),
      retryingRecordsCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
  accountSnapshot: Mt5AccountSnapshotInputSchema.optional().nullable(),
  openPositions: z.array(Mt5OpenPositionInputSchema).max(500).optional(),
  openPositionsAuthoritative: z.boolean().default(false),
  pendingOrders: z.array(Mt5OrderInputSchema).max(500).optional(),
  pendingOrdersAuthoritative: z.boolean().default(false),
  historicalOrders: z.array(Mt5OrderInputSchema).max(500).optional(),
  deals: z.array(Mt5DealInputSchema).max(500).optional(),
  symbolSpecs: z.array(Mt5SymbolSpecInputSchema).max(200).optional(),
  backfillProgress: Mt5BackfillProgressSchema.optional().nullable(),
  recoveredGapWindow: z
    .object({
      fromUtc: z.string().datetime({ offset: true }),
      toUtc: z.string().datetime({ offset: true }),
    })
    .optional()
    .nullable(),
});

export const Mt5PairingRedeemSchema = z.object({
  pairingCode: z.string().min(6).max(64),
  deviceName: z.string().min(1).max(120).default("Windows MT5 Connector"),
  machineId: z.string().max(128).optional().nullable(),
  osVersion: z.string().max(128).optional().nullable(),
  connectorVersion: z.string().max(32).default("1.0.0"),
  schemaVersion: z.string().default(MT5_SCHEMA_VERSION),
  requestedScopes: z.array(z.string()).default(["mt5:read_only", "mt5:sync"]),
  terminals: z
    .array(
      z.object({
        terminal: Mt5TerminalInfoSchema,
        account: Mt5AccountIdentitySchema.optional().nullable(),
      }),
    )
    .max(20)
    .default([]),
});

export const Mt5HeartbeatSchema = z.object({
  schemaVersion: z.string().min(1).max(64),
  deviceStatus: z.enum(["online", "offline", "degraded"]).default("online"),
  connectorVersion: z.string().max(32).optional(),
  queuedRecordsCount: z.number().int().nonnegative().default(0),
  retryingRecordsCount: z.number().int().nonnegative().default(0),
  lastError: z.string().max(500).optional().nullable(),
  terminals: z
    .array(
      z.object({
        connectionId: z.string().optional().nullable(),
        terminal: Mt5TerminalInfoSchema,
        account: Mt5AccountIdentitySchema.optional().nullable(),
        terminalConnected: z.boolean().default(true),
        terminalPollAtUtc: z.string().datetime({ offset: true }).optional().nullable(),
        syncError: z.string().max(500).optional().nullable(),
        queuedRecordsCount: z.number().int().nonnegative().default(0),
        retryingRecordsCount: z.number().int().nonnegative().default(0),
      }),
    )
    .max(20)
    .default([]),
});

export type Mt5IngestBatchInput = z.infer<typeof Mt5IngestBatchSchema>;
export type Mt5AccountIdentity = z.infer<typeof Mt5AccountIdentitySchema>;
export type Mt5DealInput = z.infer<typeof Mt5DealInputSchema>;
export type Mt5OrderInput = z.infer<typeof Mt5OrderInputSchema>;
export type Mt5OpenPositionInput = z.infer<typeof Mt5OpenPositionInputSchema>;
export type Mt5SymbolSpecInput = z.infer<typeof Mt5SymbolSpecInputSchema>;

export function buildAccountIdentityKey(identity: {
  brokerCompany: string;
  serverName: string;
  accountLogin: string | number;
}): string {
  const company = identity.brokerCompany.trim().toLowerCase().replace(/\s+/g, " ");
  const server = identity.serverName.trim().toLowerCase().replace(/\s+/g, " ");
  const login = String(identity.accountLogin).trim();
  return `${company}|${server}|${login}`;
}

export function computeTerminalHash(terminalPath: string): string {
  const norm = terminalPath.trim().replace(/\\/g, "/").toLowerCase();
  // Lightweight deterministic FNV-1a hex when caller needs a pure sync fallback
  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `term_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
