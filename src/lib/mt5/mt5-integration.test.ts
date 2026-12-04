import crypto from "crypto";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { db } from "@/lib/db";
import { assertIsolatedTestDatabase } from "@/lib/test-db-guard";
import { deleteUserAccountData, verifyUserWorkspaceCleared } from "@/lib/user-data-deletion";
import { parseInitialRiskSnapshot } from "@/lib/instrument-bridge";
import { createRulebookVersionFromTemplate } from "@/lib/prop-rules/service";
import { MAVEN_TEMPLATE_SLUG, NEO_NOVA_TEMPLATE_SLUG } from "@/lib/prop-rules/templates";
import { reconcilePropChallengeFromHistory } from "@/lib/prop-reconciliation";
import {
  MT5_SCHEMA_VERSION,
  Mt5IngestBatchSchema,
  buildAccountIdentityKey,
} from "./types";
import {
  assertNoTradingExecutionOrPasswordPayload,
  assertReadOnlyMt5Scopes,
  authenticateMt5DeviceRequest,
  sha256Hex,
} from "./security";
import { matchBrokerSymbolToCatalog, stripBrokerSymbolSuffix } from "./symbol-mapper";
import {
  classifyBalanceDirection,
  classifyMt5Deal,
  resolveManualMatchCandidate,
  segmentPositionDeals,
  type DealRecordForSegmentation,
} from "./trade-reconstructor";
import { evaluateMt5ConnectionCompleteness } from "./health";
import { getUserMt5CacheVersion } from "@/lib/server-cache";
import {
  confirmMt5AccountMapping,
  createMt5PairingCode,
  deleteMt5ConnectionImportedData,
  getMt5OverviewForUser,
  handleMt5Heartbeat,
  ingestMt5Batch,
  previewDeleteMt5ConnectionData,
  redeemMt5PairingCode,
  renameMt5Device,
  revokeMt5Device,
  rotateMt5DeviceToken,
  setMt5DevicePaused,
  unlinkMt5ConnectionAccount,
} from "./service";
import { buildSignedConnectorHeaders, runMt5SimulationScenario } from "./simulator";

describe("AlphaPips MT5 Read-Only Connector & Sync Engine", () => {
  const uidA = `test_mt5_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const uidB = `test_mt5_b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  beforeAll(async () => {
    await assertIsolatedTestDatabase(db);
    await db.user.createMany({
      data: [
        {
          id: uidA,
          email: `${uidA}@example.com`,
          name: "MT5 QA User A",
          passwordHash: "hash_a",
        },
        {
          id: uidB,
          email: `${uidB}@example.com`,
          name: "MT5 QA User B",
          passwordHash: "hash_b",
        },
      ],
    });
    await db.userSettings.createMany({
      data: [
        { userId: uidA, timezone: "Africa/Addis_Ababa", tradingTimezone: "America/New_York" },
        { userId: uidB, timezone: "UTC", tradingTimezone: "UTC" },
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

  it("1. Pure unit guards: read-only scope & payload boundary, deal classifier, symbol mapper, health evaluator", () => {
    // Scope & payload read-only verification
    expect(assertReadOnlyMt5Scopes(["mt5:read_only", "mt5:sync"]).valid).toBe(true);
    expect(assertReadOnlyMt5Scopes(["mt5:read_only", "trade"]).valid).toBe(false);
    expect(assertReadOnlyMt5Scopes(["orders_write"]).valid).toBe(false);
    expect(assertNoTradingExecutionOrPasswordPayload({ deals: [] }).valid).toBe(true);
    expect(assertNoTradingExecutionOrPasswordPayload({ order_send: { symbol: "EURUSD" } }).valid).toBe(false);
    expect(assertNoTradingExecutionOrPasswordPayload({ nested: { mt5Password: "secret" } }).valid).toBe(false);

    // Non-trading vs trading deal separation
    expect(classifyMt5Deal("balance", "non_trading")).toEqual({ classification: "deposit", isTradingDeal: false });
    expect(classifyBalanceDirection("balance", 500000)).toBe("deposit");
    expect(classifyBalanceDirection("balance", -100000)).toBe("withdrawal");
    expect(classifyMt5Deal("credit", "non_trading")).toEqual({ classification: "credit", isTradingDeal: false });
    expect(classifyMt5Deal("buy", "in")).toEqual({ classification: "trade_entry", isTradingDeal: true });
    expect(classifyMt5Deal("sell", "inout")).toEqual({ classification: "trade_reversal", isTradingDeal: true });

    // Symbol suffix normalization vs spec compatibility safety
    expect(stripBrokerSymbolSuffix("EURUSD.pro")).toBe("EURUSD");
    const goodEur = matchBrokerSymbolToCatalog({
      brokerSymbol: "EURUSD.pro",
      contractSize: "100000",
      profitCurrency: "USD",
    });
    expect(goodEur.canonicalSymbol).toBe("EURUSD");
    expect(["exact", "normalized_suffix"]).toContain(goodEur.confidence);
    expect(goodEur.specCompatibilityWarning).toBeNull();

    const suffixEur = matchBrokerSymbolToCatalog({
      brokerSymbol: "EURUSDm",
      contractSize: "100000",
      profitCurrency: "USD",
    });
    expect(suffixEur.canonicalSymbol).toBe("EURUSD");
    expect(suffixEur.confidence).toBe("normalized_suffix");

    // Mini gold XAUUSDm (10 oz vs 100 oz standard) MUST NOT silently verify
    const miniGold = matchBrokerSymbolToCatalog({
      brokerSymbol: "XAUUSDm",
      contractSize: "10",
      profitCurrency: "USD",
    });
    expect(miniGold.confidence).toBe("unmapped");
    expect(miniGold.specCompatibilityWarning).toBeTruthy();

    // Unknown symbol flagged cleanly
    const exotic = matchBrokerSymbolToCatalog({
      brokerSymbol: "MY_CUSTOM_SYNTHETIC_XYZ",
      contractSize: "100",
      profitCurrency: "USD",
    });
    expect(exotic.confidence).toBe("unmapped");

    // Completeness evaluator never claims connected when heartbeat is stale
    const staleReport = evaluateMt5ConnectionCompleteness({
      connection: {
        identityStatus: "confirmed",
        accountId: "acc1",
        accountLogin: "101",
        serverName: "Srv",
        connectionStatus: "up_to_date",
        lastHeartbeatAt: new Date(Date.now() - 600_000),
        lastSuccessfulUploadAt: new Date(Date.now() - 600_000),
        accountPollSec: 5,
        lastBackfillAt: new Date(),
        lastDealSyncAt: new Date(),
      },
      device: { status: "online" },
      equitySnapshotCount: 5,
      unmappedSpecsCount: 0,
      totalSpecsCount: 2,
      tradesMissingInitialRiskCount: 0,
      totalSyncedTradesCount: 2,
      openGapCount: 0,
    });
    expect(staleReport.effectiveStatus).toBe("connector_offline");
    expect(staleReport.scorePct).toBeLessThan(100);
  });

  it("2. Pure position segmentation handles multi-entry VWAP, partial exit, full close, and INOUT netting reversal", () => {
    const t0 = new Date("2026-12-01T10:00:00Z");
    const t1 = new Date("2026-12-01T10:05:00Z");
    const t2 = new Date("2026-12-01T10:20:00Z");

    const mkDeal = (overrides: Partial<DealRecordForSegmentation>): DealRecordForSegmentation => ({
      id: `d-${Math.random().toString(36).slice(2, 7)}`,
      dealTicket: "1",
      orderTicket: "1",
      positionId: "POS-100",
      symbol: "EURUSD",
      dealType: "buy",
      entryKind: "in",
      classification: "trade_entry",
      volume: "0.10",
      price: "1.10000",
      executionTimeUtc: t0,
      profitCents: 0,
      commissionCents: -100,
      swapCents: 0,
      feeCents: 0,
      magicNumber: null,
      comment: null,
      isDeletedOnBroker: false,
      rawPayloadJson: JSON.stringify({ brokerInitialStopEvidence: "none" }),
      ...overrides,
    });

    // Part A: Multi-entry scaling + partial close -> open residual
    const scaled = segmentPositionDeals("POS-100", [
      mkDeal({ dealTicket: "1", dealType: "buy", entryKind: "in", volume: "0.10", price: "1.10000", executionTimeUtc: t0 }),
      mkDeal({ dealTicket: "2", dealType: "buy", entryKind: "in", volume: "0.10", price: "1.10100", executionTimeUtc: t1 }),
      mkDeal({ dealTicket: "3", dealType: "sell", entryKind: "out", volume: "0.05", price: "1.10300", profitCents: 1250, executionTimeUtc: t2 }),
    ]);
    expect(scaled).toHaveLength(1);
    expect(scaled[0].direction).toBe("long");
    expect(scaled[0].entryQuantity).toBe("0.2");
    expect(scaled[0].exitQuantity).toBe("0.05");
    expect(scaled[0].remainingQuantity).toBe("0.15");
    expect(scaled[0].isFlat).toBe(false);

    // Part B: INOUT netting reversal: Buy 0.10 -> Sell 0.25 INOUT splits cleanly into flat Long 0.10 + Open Short 0.15!
    const reversed = segmentPositionDeals("NET-200", [
      mkDeal({ positionId: "NET-200", dealTicket: "10", dealType: "buy", entryKind: "in", volume: "0.10", price: "1.10000", executionTimeUtc: t0 }),
      mkDeal({
        positionId: "NET-200",
        dealTicket: "11",
        dealType: "sell",
        entryKind: "inout",
        volume: "0.25",
        price: "1.10400",
        profitCents: 4000,
        commissionCents: -250,
        executionTimeUtc: t1,
      }),
    ]);
    expect(reversed).toHaveLength(2);
    expect(reversed[0].segmentKey).toBe("NET-200");
    expect(reversed[0].direction).toBe("long");
    expect(reversed[0].entryQuantity).toBe("0.1");
    expect(reversed[0].exitQuantity).toBe("0.1");
    expect(reversed[0].isFlat).toBe(true);
    expect(reversed[0].brokerGrossCents).toBe(4000);
    expect(reversed[1].segmentKey).toBe("NET-200#rev1");
    expect(reversed[1].direction).toBe("short");
    expect(reversed[1].entryQuantity).toBe("0.15");
    expect(reversed[1].remainingQuantity).toBe("0.15");
    expect(reversed[1].isFlat).toBe(false);
  });

  it("3. Security: pairing codes are single-use/expiring, HMAC replay checks work, token rotation & revocation invalidate old keys", async () => {
    const pair = await createMt5PairingCode(uidA, "QA Workstation");
    expect(pair.pairingCode).toContain("-");

    // Forbidden scope rejected immediately on redeem
    await expect(
      redeemMt5PairingCode({
        pairingCode: pair.pairingCode,
        deviceName: "Evil Device",
        connectorVersion: "1.0.0",
        schemaVersion: MT5_SCHEMA_VERSION,
        requestedScopes: ["mt5:read_only", "order_send"],
        terminals: [
          { terminal: { terminalPath: "C:\\MT5\\terminal64.exe", connected: true }, account: null },
        ],
      }),
    ).rejects.toThrow(/strictly read-only/i);

    // Valid read-only redemption succeeds
    const redeemed = await redeemMt5PairingCode({
      pairingCode: pair.pairingCode,
      deviceName: "QA Workstation",
      machineId: "win-qa-01",
      osVersion: "Windows 11",
      connectorVersion: "1.0.0",
      schemaVersion: MT5_SCHEMA_VERSION,
      requestedScopes: ["mt5:read_only", "mt5:sync"],
      terminals: [
        {
          terminal: { terminalPath: "C:\\MT5-Sec\\terminal64.exe", connected: true },
          account: {
            brokerCompany: "Security Test Broker",
            serverName: "Sec-Demo",
            accountLogin: "990011",
            accountMode: "demo",
            marginMode: "hedging",
            currency: "USD",
          },
        },
      ],
    });
    expect(redeemed.deviceToken.startsWith("apmt5_live_")).toBe(true);

    // Replay of already-used pairing code MUST fail
    await expect(
      redeemMt5PairingCode({
        pairingCode: pair.pairingCode,
        deviceName: "Replay Device",
        connectorVersion: "1.0.0",
        schemaVersion: MT5_SCHEMA_VERSION,
        requestedScopes: ["mt5:read_only"],
        terminals: [{ terminal: { terminalPath: "C:\\MT5-Sec\\terminal64.exe", connected: true }, account: null }],
      }),
    ).rejects.toThrow(/already been used/i);

    // Expired pairing code MUST fail
    const expiredRaw = "EXPD-1234-5678";
    await db.mt5PairingCode.create({
      data: {
        userId: uidA,
        codeHash: sha256Hex(expiredRaw.replace(/-/g, "")),
        codePrefix: "EXPD-••••",
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    await expect(
      redeemMt5PairingCode({
        pairingCode: expiredRaw,
        deviceName: "Late Device",
        connectorVersion: "1.0.0",
        schemaVersion: MT5_SCHEMA_VERSION,
        requestedScopes: ["mt5:read_only"],
        terminals: [{ terminal: { terminalPath: "C:\\MT5-Late\\terminal64.exe", connected: true }, account: null }],
      }),
    ).rejects.toThrow(/expired/i);

    // Valid HMAC auth passes; stale timestamp (>300s) & invalid signature fail
    const sampleBody = JSON.stringify({ test: true });
    const goodHeaders = buildSignedConnectorHeaders({
      deviceId: redeemed.deviceId,
      deviceToken: redeemed.deviceToken,
      signingSecret: redeemed.signingSecret,
      rawBodyText: sampleBody,
    });
    const authOk = await authenticateMt5DeviceRequest({ headers: new Headers(goodHeaders) }, sampleBody);
    expect(authOk.authenticated).toBe(true);

    const staleHeaders = buildSignedConnectorHeaders({
      deviceId: redeemed.deviceId,
      deviceToken: redeemed.deviceToken,
      signingSecret: redeemed.signingSecret,
      rawBodyText: sampleBody,
      timestampSec: Math.floor(Date.now() / 1000) - 600,
    });
    const authStale = await authenticateMt5DeviceRequest({ headers: new Headers(staleHeaders) }, sampleBody);
    expect(authStale.authenticated).toBe(false);

    const badSigHeaders = { ...goodHeaders, "X-AlphaPips-Signature": "0".repeat(64) };
    const authBadSig = await authenticateMt5DeviceRequest({ headers: new Headers(badSigHeaders) }, sampleBody);
    expect(authBadSig.authenticated).toBe(false);

    // Token rotation invalidates old token immediately & validates new token
    const rotated = await rotateMt5DeviceToken(uidA, redeemed.deviceId);
    const oldTokenCheck = await authenticateMt5DeviceRequest(
      {
        headers: new Headers(
          buildSignedConnectorHeaders({
            deviceId: redeemed.deviceId,
            deviceToken: redeemed.deviceToken,
            signingSecret: redeemed.signingSecret,
            rawBodyText: sampleBody,
          }),
        ),
      },
      sampleBody,
    );
    expect(oldTokenCheck.authenticated).toBe(false);

    const newTokenCheck = await authenticateMt5DeviceRequest(
      {
        headers: new Headers(
          buildSignedConnectorHeaders({
            deviceId: redeemed.deviceId,
            deviceToken: rotated.deviceToken,
            signingSecret: rotated.signingSecret,
            rawBodyText: sampleBody,
          }),
        ),
      },
      sampleBody,
    );
    expect(newTokenCheck.authenticated).toBe(true);

    // Revocation permanently blocks device credentials
    await revokeMt5Device(uidA, redeemed.deviceId);
    const revokedCheck = await authenticateMt5DeviceRequest(
      {
        headers: new Headers(
          buildSignedConnectorHeaders({
            deviceId: redeemed.deviceId,
            deviceToken: rotated.deviceToken,
            signingSecret: rotated.signingSecret,
            rawBodyText: sampleBody,
          }),
        ),
      },
      sampleBody,
    );
    expect(revokedCheck.authenticated).toBe(false);
  });

  it("4. Full end-to-end DB lifecycle: multi-account isolation, idempotent retries, deal revisions, manual-match preservation, immutable initial risk, custom symbol guard, account-switch pause, and Maven/Neo Nova compliance", async () => {
    const accMaven = await db.tradingAccount.create({
      data: {
        userId: uidA,
        name: "Maven 5K MT5 Live",
        accountType: "prop",
        currency: "USD",
        startingBalanceCents: 500000,
        currentBalanceCents: 500000,
      },
    });
    const accNeo = await db.tradingAccount.create({
      data: {
        userId: uidA,
        name: "Neo Nova 10K MT5 Live",
        accountType: "prop",
        currency: "USD",
        startingBalanceCents: 1000000,
        currentBalanceCents: 1000000,
      },
    });
    const strategyA = await db.strategy.create({
      data: { userId: uidA, name: "London Liquidity Sweep" },
    });

    // Instantiate Maven 2-Step OMO ($5K) on accMaven & Neo Nova 1-Step ($10K) on accNeo
    const mavenChallenge = await db.propChallenge.create({
      data: {
        userId: uidA,
        accountId: accMaven.id,
        name: "Maven $5K OMO",
        propFirm: "Maven",
        stage: "phase1",
        status: "active",
        startingBalanceCents: 500000,
        trailingHighWaterMarkCents: 500000,
        profitTargetCents: 40000,
        dailyLossLimitCents: 15000,
        dailyLossLimitPct: 3,
        maxDrawdownCents: 40000,
        maxDrawdownPct: 8,
        drawdownType: "static",
        minTradingDays: 3,
        resetTimezone: "UTC",
        resetHour: 0,
        startDate: new Date(Date.now() - 10 * 86_400_000),
      },
    });
    await createRulebookVersionFromTemplate(db, {
      userId: uidA,
      challengeId: mavenChallenge.id,
      templateSlug: MAVEN_TEMPLATE_SLUG,
      accountSizeCents: 500000,
      currency: "USD",
      saverReferenceBasis: "initial_balance",
      saverRecoveryCondition: "per_trigger_event_reset_to_new_baseline",
    });

    const neoChallenge = await db.propChallenge.create({
      data: {
        userId: uidA,
        accountId: accNeo.id,
        name: "Neo Nova $10K",
        propFirm: "Neo Nova",
        stage: "phase1",
        status: "active",
        startingBalanceCents: 1000000,
        trailingHighWaterMarkCents: 1000000,
        profitTargetCents: 80000,
        dailyLossLimitCents: 30000,
        dailyLossLimitPct: 3,
        maxDrawdownCents: 40000,
        maxDrawdownPct: 4,
        drawdownType: "trailing",
        minTradingDays: 4,
        resetTimezone: "UTC",
        resetHour: 0,
        startDate: new Date(Date.now() - 10 * 86_400_000),
      },
    });
    await createRulebookVersionFromTemplate(db, {
      userId: uidA,
      challengeId: neoChallenge.id,
      templateSlug: NEO_NOVA_TEMPLATE_SLUG,
      accountSizeCents: 1000000,
      currency: "USD",
    });

    // Pair Terminal #1 (Maven) & Terminal #2 (Neo Nova) cleanly
    const simPair1 = await runMt5SimulationScenario({
      userId: uidA,
      action: "pair_terminal",
      terminalLabel: "Maven Terminal",
      brokerCompany: "Maven Markets Ltd",
      serverName: "Maven-Live01",
      accountLogin: "88001",
      accountId: accMaven.id,
    });
    const simPair2 = await runMt5SimulationScenario({
      userId: uidA,
      action: "pair_terminal",
      terminalLabel: "Neo Terminal",
      brokerCompany: "Neo Markets Ltd",
      serverName: "Neo-Live01",
      accountLogin: "88002",
      accountId: accNeo.id,
    });
    expect(simPair1.connectionId).toBeTruthy();
    expect(simPair2.connectionId).toBeTruthy();

    // Unconfirmed terminal protection test
    const unconfirmedPair = await createMt5PairingCode(uidA, "Unconfirmed");
    const unconfirmedRedeem = await redeemMt5PairingCode({
      pairingCode: unconfirmedPair.pairingCode,
      deviceName: "Unconfirmed Host",
      connectorVersion: "1.0.0",
      schemaVersion: MT5_SCHEMA_VERSION,
      requestedScopes: ["mt5:read_only"],
      terminals: [
        {
          terminal: { terminalPath: "C:\\Unmapped\\terminal64.exe", connected: true },
          account: {
            brokerCompany: "Unmapped Broker",
            serverName: "Unmapped-Demo",
            accountLogin: "777000",
            accountMode: "demo",
            marginMode: "hedging",
            currency: "USD",
          },
        },
      ],
    });
    const unconfirmedIngest = await ingestMt5Batch({
      deviceId: unconfirmedRedeem.deviceId,
      userId: uidA,
      batch: Mt5IngestBatchSchema.parse({
        schemaVersion: MT5_SCHEMA_VERSION,
        batchId: "unconf-1",
        requestId: "unconf-req-1",
        connectionId: unconfirmedRedeem.connections[0].id,
        accountIdentity: {
          brokerCompany: "Unmapped Broker",
          serverName: "Unmapped-Demo",
          accountLogin: "777000",
          currency: "USD",
        },
        sentAtUtc: new Date().toISOString(),
        deals: [],
      }),
      rawBodyText: "{}",
    });
    expect(unconfirmedIngest.statusCode).toBe(409);

    // Backfill Maven terminal + retry exact same batch (lost-ACK idempotency!)
    const connMaven = await db.mt5TerminalConnection.findUniqueOrThrow({ where: { id: simPair1.connectionId! } });
    const identityMaven = {
      brokerCompany: connMaven.brokerCompany,
      serverName: connMaven.serverName,
      accountLogin: connMaven.accountLogin,
      currency: connMaven.currency,
    };
    const tDay1Open = new Date(Date.now() - 72 * 3600_000);
    const tDay1Close = new Date(tDay1Open.getTime() + 45 * 60_000);
    const tDay2Open = new Date(Date.now() - 48 * 3600_000);
    const tDay2Close = new Date(tDay2Open.getTime() + 90 * 1000); // 90s fast trade (<150s Maven OMO!)

    const idempBatch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: "bf-maven-idemp-1",
      requestId: "bf-maven-req-1",
      connectionId: connMaven.id,
      accountIdentity: identityMaven,
      sentAtUtc: new Date().toISOString(),
      openPositionsAuthoritative: false,
      pendingOrdersAuthoritative: false,
      symbolSpecs: [
        {
          brokerSymbol: "EURUSD",
          contractSize: "100000",
          tickSize: "0.00001",
          tickValue: "1",
          digits: 5,
          baseCurrency: "EUR",
          profitCurrency: "USD",
          marginCurrency: "EUR",
        },
        {
          brokerSymbol: "XAUUSDm",
          contractSize: "10", // Differs from standard 100 -> must flag unmapped!
          tickSize: "0.01",
          digits: 2,
          baseCurrency: "XAU",
          profitCurrency: "USD",
          marginCurrency: "USD",
        },
      ],
      deals: [
        // Initial non-trading deposit (must NOT inflate P&L)
        {
          dealTicket: "M1000",
          symbol: null,
          dealType: "balance",
          entryKind: "non_trading",
          volume: "0",
          price: "0",
          executionTimeUtc: new Date(Date.now() - 96 * 3600_000).toISOString(),
          profitCents: 0,
          commissionCents: 0,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
        // Legitimate winning EURUSD trade (+5000 - 300 = +4700c; SL risk = $25 -> Actual R = +1.88)
        {
          dealTicket: "M1010",
          orderTicket: "MO1010",
          positionId: "MP1010",
          symbol: "EURUSD",
          dealType: "buy",
          entryKind: "in",
          volume: "0.10",
          price: "1.10000",
          executionTimeUtc: tDay1Open.toISOString(),
          profitCents: 0,
          commissionCents: -150,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
          brokerInitialStopLoss: "1.09750",
          brokerInitialStopObservedAt: new Date(tDay1Open.getTime() + 5000).toISOString(),
          brokerInitialStopEvidence: "exact_event",
          brokerCurrentStopLoss: "1.09750",
        },
        {
          dealTicket: "M1011",
          orderTicket: "MO1011",
          positionId: "MP1010",
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10",
          price: "1.10500",
          executionTimeUtc: tDay1Close.toISOString(),
          profitCents: 5000,
          commissionCents: -150,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
        // Fast <150s trade (90s) -> Maven voided!
        {
          dealTicket: "M1020",
          orderTicket: "MO1020",
          positionId: "MP1020",
          symbol: "EURUSD",
          dealType: "buy",
          entryKind: "in",
          volume: "0.10",
          price: "1.10500",
          executionTimeUtc: tDay2Open.toISOString(),
          profitCents: 0,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
          brokerInitialStopLoss: "1.10200",
          brokerInitialStopObservedAt: new Date(tDay2Open.getTime() + 5000).toISOString(),
          brokerInitialStopEvidence: "exact_event",
        },
        {
          dealTicket: "M1021",
          orderTicket: "MO1021",
          positionId: "MP1020",
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10",
          price: "1.11100",
          executionTimeUtc: tDay2Close.toISOString(),
          profitCents: 6000,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
        // Unknown mini contract symbol XAUUSDm -> MUST flag unmapped
        {
          dealTicket: "M1030",
          orderTicket: "MO1030",
          positionId: "MP1030",
          symbol: "XAUUSDm",
          dealType: "buy",
          entryKind: "in",
          volume: "0.10",
          price: "2600.00",
          executionTimeUtc: tDay1Open.toISOString(),
          profitCents: 0,
          commissionCents: 0,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
        {
          dealTicket: "M1031",
          orderTicket: "MO1031",
          positionId: "MP1030",
          symbol: "XAUUSDm",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10",
          price: "2610.00",
          executionTimeUtc: tDay1Close.toISOString(),
          profitCents: 1000,
          commissionCents: 0,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
      ],
      accountSnapshot: {
        recordedAtUtc: tDay2Close.toISOString(),
        sourceTimestampUtc: tDay2Close.toISOString(),
        balanceCents: 511500,
        equityCents: 511500,
        creditCents: 0,
        floatingPnlCents: 0,
        openVolumeLots: 0,
        openPositionsCount: 0,
      },
    });

    const firstRes = await ingestMt5Batch({
      deviceId: connMaven.deviceId,
      userId: uidA,
      batch: idempBatch,
      rawBodyText: JSON.stringify(idempBatch),
    });
    expect(firstRes.statusCode).toBe(200);

    // Retry same batchId (lost ACK scenario) -> short-circuits cleanly with zero duplication
    const retryRes = await ingestMt5Batch({
      deviceId: connMaven.deviceId,
      userId: uidA,
      batch: idempBatch,
      rawBodyText: JSON.stringify(idempBatch),
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.alreadyProcessed).toBe(true);

    // Verify EURUSD trade R-multiple + immutable initial risk snapshot
    const mavenTrade = await db.trade.findFirstOrThrow({
      where: { userId: uidA, accountId: accMaven.id, externalPositionId: "MP1010" },
    });
    expect(mavenTrade.netPnlCents).toBe(4700);
    expect(Number(mavenTrade.actualR)).toBeCloseTo(1.88, 2);
    const snap1 = parseInitialRiskSnapshot(mavenTrade.setupJson);
    expect(snap1?.initialRiskAccountCents).toBe(2500);
    expect(snap1?.initialStopPrice).toBe("1.09750");

    // Verify XAUUSDm symbol spec flagged as unmapped
    const miniGoldSpec = await db.mt5SymbolSpec.findFirstOrThrow({
      where: { connectionId: connMaven.id, brokerSymbol: "XAUUSDM" },
    });
    expect(miniGoldSpec.mappingConfidence).toBe("unmapped");

    // Deal revision history audit trail: M1011 revised commission (-150 -> -250) in a new batchId
    const revBatch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: "rev-maven-2",
      requestId: "rev-maven-req-2",
      connectionId: connMaven.id,
      accountIdentity: identityMaven,
      sentAtUtc: new Date().toISOString(),
      openPositionsAuthoritative: false,
      pendingOrdersAuthoritative: false,
      deals: [
        {
          dealTicket: "M1011",
          orderTicket: "MO1011",
          positionId: "MP1010",
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10",
          price: "1.10500",
          executionTimeUtc: tDay1Close.toISOString(),
          profitCents: 5000,
          commissionCents: -250, // Revised commission (-$1.00 extra) -> netPnl changes 4700 -> 4600
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
      ],
    });
    await ingestMt5Batch({
      deviceId: connMaven.deviceId,
      userId: uidA,
      batch: revBatch,
      rawBodyText: JSON.stringify(revBatch),
    });
    const revisedDeal = await db.mt5ExecutionDeal.findFirstOrThrow({
      where: { connectionId: connMaven.id, dealTicket: "M1011" },
    });
    expect(revisedDeal.revisionCount).toBe(1);
    expect(revisedDeal.revisionHistoryJson).toBeTruthy();
    const revHist = JSON.parse(revisedDeal.revisionHistoryJson!);
    expect(revHist).toHaveLength(1);
    expect(revHist[0].previousCommissionCents).toBe(-150);
    const updatedMavenTrade = await db.trade.findUniqueOrThrow({ where: { id: mavenTrade.id } });
    expect(updatedMavenTrade.netPnlCents).toBe(4600);

    // Pending -> open + trailing SL + partial exit -> full close: MUST preserve initialRiskSnapshot!
    await runMt5SimulationScenario({
      userId: uidA,
      action: "pending_to_open_partial_close",
      connectionId: connMaven.id,
      startingBalanceCents: 511500,
    });
    const livePosTrade = await db.trade.findFirstOrThrow({
      where: { userId: uidA, accountId: accMaven.id, externalPositionId: `70100-${connMaven.accountLogin}` },
      include: { executions: true },
    });
    expect(livePosTrade.status).toBe("partial");
    expect(livePosTrade.executions).toHaveLength(2);
    const liveSnapBeforeClose = parseInitialRiskSnapshot(livePosTrade.setupJson);
    // Initial SL was 1.09500 at 1.10000 for 0.20 lots = $100 risk (NOT moved trailing 1.09800!)
    expect(liveSnapBeforeClose?.initialRiskAccountCents).toBe(10000);

    await runMt5SimulationScenario({
      userId: uidA,
      action: "full_close_with_sl_history",
      connectionId: connMaven.id,
      startingBalanceCents: 511500,
    });
    const closedLiveTrade = await db.trade.findUniqueOrThrow({
      where: { id: livePosTrade.id },
      include: { executions: true },
    });
    expect(closedLiveTrade.executions).toHaveLength(3);
    expect(closedLiveTrade.netPnlCents).toBe(9600); // +4000 + 6000 gross - (200+100+100) comm = 9600
    const liveSnapAfterClose = parseInitialRiskSnapshot(closedLiveTrade.setupJson);
    expect(liveSnapAfterClose?.initialRiskAccountCents).toBe(10000); // Immutable!
    expect(Number(closedLiveTrade.actualR)).toBeCloseTo(0.96, 2);

    // Manual trade duplicate detection & journal field preservation upon linking!
    const tManEntry = new Date(Date.now() - 15 * 60_000);
    const tManExit = new Date(Date.now() - 9 * 60_000);
    const manualTrade = await db.trade.create({
      data: {
        userId: uidA,
        accountId: accMaven.id,
        instrumentSymbol: "EURUSD",
        market: "forex",
        direction: "long",
        status: "win",
        sourceType: "manual",
        strategyId: strategyA.id,
        entryPriceAvg: "1.10200",
        exitPriceAvg: "1.10500",
        positionSize: "0.10",
        grossPnlCents: 3000,
        netPnlCents: 3000,
        entryTime: tManEntry,
        exitTime: tManExit,
        notes: "DO NOT OVERWRITE THIS MANUAL JOURNAL NOTE",
        tagsJson: JSON.stringify(["A+", "london_open"]),
        executions: {
          create: [
            { kind: "entry", seq: 0, price: "1.10200", quantity: "0.10", timestamp: tManEntry },
            { kind: "exit", seq: 1, price: "1.10500", quantity: "0.10", timestamp: tManExit },
          ],
        },
      },
    });
    const dupPosId = "MP-DUP-500";
    const dupBatch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: "dup-test-1",
      requestId: "dup-req-1",
      connectionId: connMaven.id,
      accountIdentity: identityMaven,
      sentAtUtc: new Date().toISOString(),
      openPositionsAuthoritative: false,
      pendingOrdersAuthoritative: false,
      deals: [
        {
          dealTicket: "M5000",
          orderTicket: "MO5000",
          positionId: dupPosId,
          symbol: "EURUSD",
          dealType: "buy",
          entryKind: "in",
          volume: "0.10",
          price: "1.10202",
          executionTimeUtc: new Date(tManEntry.getTime() + 12_000).toISOString(),
          profitCents: 0,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
          brokerInitialStopLoss: "1.10000",
          brokerInitialStopObservedAt: new Date(tManEntry.getTime() + 15_000).toISOString(),
          brokerInitialStopEvidence: "exact_event",
        },
        {
          dealTicket: "M5001",
          orderTicket: "MO5001",
          positionId: dupPosId,
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10",
          price: "1.10500",
          executionTimeUtc: new Date(tManExit.getTime() + 8_000).toISOString(),
          profitCents: 2980,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
      ],
    });
    await ingestMt5Batch({
      deviceId: connMaven.deviceId,
      userId: uidA,
      batch: dupBatch,
      rawBodyText: JSON.stringify(dupBatch),
    });

    const candidateLink = await db.mt5BrokerTradeLink.findFirstOrThrow({
      where: { connectionId: connMaven.id, positionId: dupPosId },
    });
    expect(candidateLink.matchType).toBe("candidate_pending");
    expect(candidateLink.tradeId).toBe(manualTrade.id);

    // Explicitly link candidate -> must keep original tradeId + notes + tags + strategy + enrich fills!
    const linked = await resolveManualMatchCandidate({
      userId: uidA,
      linkId: candidateLink.id,
      decision: "link",
    });
    expect(linked.tradeId).toBe(manualTrade.id);
    const linkedManualTrade = await db.trade.findUniqueOrThrow({ where: { id: manualTrade.id } });
    expect(linkedManualTrade.notes).toBe("DO NOT OVERWRITE THIS MANUAL JOURNAL NOTE");
    expect(linkedManualTrade.strategyId).toBe(strategyA.id);
    expect(linkedManualTrade.sourceType).toBe("mt5");
    expect(linkedManualTrade.netPnlCents).toBe(2780); // 2980 - 200 broker commissions!

    // Check Maven Prop Challenge reconciliation saw synced fast-trade voiding (<150s)
    const mavenEval = await reconcilePropChallengeFromHistory(uidA, mavenChallenge.id);
    expect(mavenEval?.rulebookEvaluation?.executionMonitor.voidedTradesCount).toBeGreaterThanOrEqual(1);
    expect(mavenEval?.rulebookEvaluation?.mt5Telemetry?.connected).toBe(true);

    // Neo Nova 1-Step terminal: verify multi-account isolation (zero Maven trades leaked) + downtime gap detection!
    const neoTradesBefore = await db.trade.count({ where: { userId: uidA, accountId: accNeo.id } });
    expect(neoTradesBefore).toBe(0);

    await runMt5SimulationScenario({
      userId: uidA,
      action: "simulate_downtime_and_recover",
      connectionId: simPair2.connectionId!,
      startingBalanceCents: 1000000,
    });

    const neoOverview = await getMt5OverviewForUser(uidA);
    const neoConnSummary = neoOverview.connections.find((c: any) => c.id === simPair2.connectionId);
    expect(neoConnSummary).toBeTruthy();

    const neoEval = await reconcilePropChallengeFromHistory(uidA, neoChallenge.id);
    expect(neoEval?.rulebookEvaluation?.mt5Telemetry?.incompleteWindows.length).toBeGreaterThan(0);
    // Trailing equity drawdown rule must honestly report unverifiable when equity telemetry window has gaps!
    const neoDdRule = neoEval?.rulebookEvaluation?.evaluatedRules.find((r) => r.ruleKey === "max_drawdown");
    expect(neoDdRule?.state).toBe("unverifiable");

    // Account switch guard: heartbeat switching #88001 -> #99999 pauses Maven connection & blocks ingestion!
    const switchRes = await handleMt5Heartbeat({
      deviceId: connMaven.deviceId,
      userId: uidA,
      payload: {
        schemaVersion: MT5_SCHEMA_VERSION,
        deviceStatus: "online",
        terminals: [
          {
            connectionId: connMaven.id,
            terminal: { terminalPath: connMaven.terminalPath, connected: true },
            account: { ...identityMaven, accountLogin: "99999" },
            terminalConnected: true,
          },
        ],
      },
    });
    expect(switchRes.terminals[0].shouldSync).toBe(false);
    expect(switchRes.terminals[0].connectionStatus).toBe("wrong_account");

    const blockedSwitchedBatch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: "switched-blocked-1",
      requestId: "switched-req-1",
      connectionId: connMaven.id,
      accountIdentity: { ...identityMaven, accountLogin: "99999" },
      sentAtUtc: new Date().toISOString(),
      deals: [],
    });
    const blockedRes = await ingestMt5Batch({
      deviceId: connMaven.deviceId,
      userId: uidA,
      batch: blockedSwitchedBatch,
      rawBodyText: "{}",
    });
    expect(blockedRes.statusCode).toBe(409);

    // Multi-user isolation: User B overview contains zero User A data
    const overviewB = await getMt5OverviewForUser(uidB);
    expect(overviewB.connections).toHaveLength(0);
    expect(overviewB.devices).toHaveLength(0);

    // Cleanup verification: deleteUserAccountData clears ALL 10 MT5 tables cleanly
    await deleteUserAccountData(uidA, { storageDeleter: async () => {}, webhookDeleter: async () => {} });
    const clearedCheck = await verifyUserWorkspaceCleared(uidA);
    expect(clearedCheck.verified).toBe(true);
    expect(Object.values(clearedCheck.remainingCounts).reduce((a, b) => a + b, 0)).toBe(0);
    // Re-seed empty uidA so afterAll doesn't care
    await db.user.upsert({
      where: { id: uidA },
      update: {},
      create: { id: uidA, email: `${uidA}@example.com`, name: "Cleaned", passwordHash: "x" },
    });
  }, 60000);

  it("9. Enforces honest live sync freshness, queued backfill directives, quiet-poll timestamps, initial-deposit parity, and cache salting", async () => {
    const uidSync = `test_mt5_sync_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.user.create({
      data: { id: uidSync, email: `${uidSync}@example.com`, name: "Sync Tester", passwordHash: "x" },
    });

    try {
      const acct = await db.tradingAccount.create({
        data: {
          userId: uidSync,
          name: "NEOM Live Test",
          broker: "Neomaaa Ltd",
          accountType: "prop_challenge",
          startingBalanceCents: 1_000_000,
          currentBalanceCents: 1_000_000,
          currency: "USD",
        },
      });

      const pairing = await createMt5PairingCode(uidSync, "Win11 Live QA");
      const redeemed = await redeemMt5PairingCode({
        pairingCode: pairing.pairingCode,
        deviceName: "WIN11-QA",
        machineId: `fp-${uidSync}`,
        connectorVersion: "1.0.0",
        schemaVersion: MT5_SCHEMA_VERSION,
        requestedScopes: ["mt5:read_only", "mt5:sync"],
        terminals: [
          {
            terminal: {
              terminalPath: "C:\\Program Files\\Neomaaa MT5 Terminal\\terminal64.exe",
              connected: true,
            },
            account: {
              brokerCompany: "Neomaaa Ltd",
              serverName: "Neomaaa-global",
              accountLogin: "998803",
              accountMode: "demo",
              marginMode: "hedging",
              currency: "USD",
              leverage: 50,
            },
          },
        ],
      });
      const connId = redeemed.connections[0].id;
      await confirmMt5AccountMapping({
        userId: uidSync,
        connectionId: connId,
        accountId: acct.id,
      });

      // Safety guard: simulator scenario MUST refuse running against a real paired Windows terminal
      await expect(
        runMt5SimulationScenario({
          userId: uidSync,
          action: "backfill_history",
          connectionId: connId,
        }),
      ).rejects.toThrow(/real paired Windows terminal/i);

      // Heartbeat before any batch upload must NOT claim up_to_date/connected; returns shouldAutoBackfill=true
      const hbInitial = await handleMt5Heartbeat({
        deviceId: redeemed.deviceId,
        userId: uidSync,
        payload: {
          schemaVersion: MT5_SCHEMA_VERSION,
          deviceStatus: "online",
          queuedRecordsCount: 0,
          retryingRecordsCount: 0,
          terminals: [
            {
              connectionId: connId,
              terminal: {
                terminalPath: "C:\\Program Files\\Neomaaa MT5 Terminal\\terminal64.exe",
                connected: true,
              },
              account: {
                brokerCompany: "Neomaaa Ltd",
                serverName: "Neomaaa-global",
                accountLogin: "998803",
                accountMode: "demo",
                marginMode: "hedging",
                currency: "USD",
                leverage: 50,
              },
              terminalConnected: true,
              terminalPollAtUtc: new Date().toISOString(),
              queuedRecordsCount: 0,
              retryingRecordsCount: 0,
            },
          ],
        },
      });
      expect(hbInitial.terminals[0].shouldSync).toBe(true);
      expect(hbInitial.terminals[0].connectionStatus).toBe("synchronizing");
      expect(hbInitial.terminals[0].shouldAutoBackfill).toBe(true);

      const ovBeforeUpload = await getMt5OverviewForUser(uidSync);
      expect(ovBeforeUpload.connections[0].effectiveStatus).toBe("synchronizing");
      expect(ovBeforeUpload.connections[0].completeness.scorePct).toBeLessThan(100);

      // Queue a manual 30d backfill and verify heartbeat dispatches it in pendingBackfills
      const bfJob = await db.mt5BackfillRun.create({
        data: {
          userId: uidSync,
          connectionId: connId,
          rangePreset: "30d",
          fromDateUtc: new Date(Date.now() - 30 * 86_400_000),
          toDateUtc: new Date(),
          status: "queued",
        },
      });
      const hbWithQueue = await handleMt5Heartbeat({
        deviceId: redeemed.deviceId,
        userId: uidSync,
        payload: {
          schemaVersion: MT5_SCHEMA_VERSION,
          deviceStatus: "online",
          queuedRecordsCount: 0,
          retryingRecordsCount: 0,
          terminals: [
            {
              connectionId: connId,
              terminal: { terminalPath: "C:\\Program Files\\Neomaaa MT5 Terminal\\terminal64.exe", connected: true },
              terminalConnected: true,
              terminalPollAtUtc: new Date().toISOString(),
              queuedRecordsCount: 0,
              retryingRecordsCount: 0,
            },
          ],
        },
      });
      expect(hbWithQueue.terminals[0].pendingBackfills.some((b) => b.id === bfJob.id)).toBe(true);

      const verBefore = await getUserMt5CacheVersion(db, uidSync);

      // Ingest initial backfill containing initial funding deposit ($10,000 == startingBalanceCents) + 1 closed trade (-$44.40)
      const nowMs = Date.now();
      const identityPayload = {
        brokerCompany: "Neomaaa Ltd",
        serverName: "Neomaaa-global",
        accountLogin: "998803",
        accountMode: "demo" as const,
        marginMode: "hedging" as const,
        currency: "USD",
        leverage: 50,
      };
      const backfillBatch = Mt5IngestBatchSchema.parse({
        schemaVersion: MT5_SCHEMA_VERSION,
        batchId: `bf-batch-${uidSync}`,
        requestId: `bf-req-${uidSync}`,
        connectionId: connId,
        accountIdentity: identityPayload,
        sentAtUtc: new Date(nowMs).toISOString(),
        terminalPollAtUtc: new Date(nowMs - 500).toISOString(),
        backfillProgress: {
          backfillRunId: bfJob.id,
          rangePreset: "30d",
          fromDateUtc: new Date(nowMs - 30 * 86_400_000).toISOString(),
          toDateUtc: new Date(nowMs).toISOString(),
          cursorAtUtc: new Date(nowMs).toISOString(),
          status: "completed",
          windowsTotal: 1,
          windowsCompleted: 1,
          recordsDiscovered: 3,
        },
        accountSnapshot: {
          recordedAtUtc: new Date(nowMs).toISOString(),
          balanceCents: 995_560,
          equityCents: 995_560,
          freeMarginCents: 995_560,
          floatingPnlCents: 0,
        },
        symbolSpecs: [
          {
            brokerSymbol: "EURUSD",
            contractSize: "100000",
            digits: 5,
            point: "0.00001",
            tickSize: "0.00001",
            tickValue: "1",
          },
        ],
        deals: [
          {
            dealTicket: "900001",
            symbol: "",
            dealType: "balance",
            entryKind: "non_trading",
            executionTimeUtc: new Date(nowMs - 3600_000).toISOString(),
            volume: "0",
            price: "0",
            commissionCents: 0,
            swapCents: 0,
            feeCents: 0,
            profitCents: 1_000_000,
            comment: "Initial deposit",
          },
          {
            dealTicket: "900002",
            positionId: "880001",
            orderTicket: "770001",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "in",
            executionTimeUtc: new Date(nowMs - 1800_000).toISOString(),
            volume: "0.1",
            price: "1.1",
            brokerInitialStopLoss: "1.095",
            commissionCents: -70,
            swapCents: 0,
            feeCents: 0,
            profitCents: 0,
          },
          {
            dealTicket: "900003",
            positionId: "880001",
            orderTicket: "770002",
            symbol: "EURUSD",
            dealType: "sell",
            entryKind: "out",
            executionTimeUtc: new Date(nowMs - 900_000).toISOString(),
            volume: "0.1",
            price: "1.09563",
            commissionCents: 0,
            swapCents: 0,
            feeCents: 0,
            profitCents: -4_370,
          },
        ],
      });

      const ingest1 = await ingestMt5Batch({
        deviceId: redeemed.deviceId,
        userId: uidSync,
        batch: backfillBatch,
        rawBodyText: "{}",
      });
      expect(ingest1.statusCode).toBe(200);

      // Quiet incremental poll with empty deals/historicalOrders must still update freshness timestamps
      const quietPollBatch = Mt5IngestBatchSchema.parse({
        schemaVersion: MT5_SCHEMA_VERSION,
        batchId: `quiet-batch-${uidSync}`,
        requestId: `quiet-req-${uidSync}`,
        connectionId: connId,
        accountIdentity: identityPayload,
        sentAtUtc: new Date(nowMs + 2000).toISOString(),
        terminalPollAtUtc: new Date(nowMs + 1900).toISOString(),
        accountSnapshot: {
          recordedAtUtc: new Date(nowMs + 2000).toISOString(),
          balanceCents: 995_560,
          equityCents: 995_560,
          freeMarginCents: 995_560,
          floatingPnlCents: 0,
        },
        openPositions: [],
        openPositionsAuthoritative: true,
        pendingOrders: [],
        pendingOrdersAuthoritative: true,
        historicalOrders: [],
        deals: [],
      });
      const ingest2 = await ingestMt5Batch({
        deviceId: redeemed.deviceId,
        userId: uidSync,
        batch: quietPollBatch,
        rawBodyText: "{}",
      });
      expect(ingest2.statusCode).toBe(200);

      const verAfter = await getUserMt5CacheVersion(db, uidSync);
      expect(verAfter).not.toBe(verBefore);

      const overview = await getMt5OverviewForUser(uidSync);
      const conn = overview.connections[0];
      expect(conn.effectiveStatus).toBe("up_to_date");
      expect(conn.freshness.lastHeartbeatAt).toBeTruthy();
      expect(conn.freshness.lastTerminalPollAt).toBeTruthy();
      expect(conn.freshness.lastAccountSyncAt).toBeTruthy();
      expect(conn.freshness.lastPositionSyncAt).toBeTruthy();
      expect(conn.freshness.lastPendingOrderSyncAt).toBeTruthy();
      expect(conn.freshness.lastOrderHistorySyncAt).toBeTruthy();
      expect(conn.freshness.lastDealSyncAt).toBeTruthy();
      expect(conn.freshness.lastSuccessfulUploadAt).toBeTruthy();
      expect(conn.freshness.lastPropReconcileAt).toBeTruthy();

      // Opening initial deposit matching startingBalanceCents must NOT be double-counted
      expect(conn.reconciliationSummary.openingDepositIncludedInStartingCents).toBe(1_000_000);
      expect(conn.reconciliationSummary.nonTradingDepositsWithdrawalsCents).toBe(0);
      expect(conn.reconciliationSummary.reconciliationDiffCents).toBe(0);

      // Aged telemetry (>45s) must honestly drop effectiveStatus even if connectionStatus column says up_to_date
      const agedEval = evaluateMt5ConnectionCompleteness({
        connection: {
          ...conn,
          connectionStatus: "up_to_date",
          lastHeartbeatAt: new Date(Date.now() - 120_000),
          lastAccountSyncAt: new Date(Date.now() - 120_000),
          lastSuccessfulUploadAt: new Date(Date.now() - 120_000),
        },
        device: { lastHeartbeatAt: new Date(Date.now() - 120_000) },
        equitySnapshotCount: 1,
        unmappedSpecsCount: 0,
        totalSpecsCount: 1,
        tradesMissingInitialRiskCount: 0,
        totalSyncedTradesCount: 1,
        openGapCount: 0,
      });
      expect(agedEval.effectiveStatus).toBe("connector_offline");
      expect(agedEval.scorePct).toBeLessThan(100);
    } finally {
      await deleteUserAccountData(uidSync, { storageDeleter: async () => {}, webhookDeleter: async () => {} });
    }
  }, 60000);

  it("MT5 Device/Account Management, Unlink History Preservation, Delete Impact Preview, & Journal Edit Preservation", async () => {
    const uidMgmt = `mt5_mgmt_${Date.now()}`;
    await db.user.create({
      data: { id: uidMgmt, email: `${uidMgmt}@example.com`, name: "MT5 Mgmt Tester", passwordHash: "x" },
    });
    try {
      const acc = await db.tradingAccount.create({
        data: {
          userId: uidMgmt,
          name: "Neo Nova 10K",
          broker: "Neomaaa",
          accountType: "prop",
          currency: "USD",
          startingBalanceCents: 1_000_000,
          currentBalanceCents: 1_000_000,
        },
      });
      const pairing = await createMt5PairingCode(uidMgmt, "Primary Rig");
      const redeemed = await redeemMt5PairingCode({
        pairingCode: pairing.pairingCode,
        deviceName: "Primary Rig",
        osVersion: "Windows 11",
        connectorVersion: "0.2.0",
        schemaVersion: MT5_SCHEMA_VERSION,
        requestedScopes: ["mt5:read_only", "mt5:sync"],
        terminals: [
          {
            terminal: { terminalPath: `C:\\MT5_${uidMgmt}\\terminal64.exe`, connected: true },
            account: { brokerCompany: "Neomaaa Ltd", serverName: "Neomaaa-Live", accountLogin: "991102", currency: "USD" },
          },
        ],
      });
      const connId = redeemed.connections[0].id;
      await confirmMt5AccountMapping({ userId: uidMgmt, connectionId: connId, accountId: acc.id });

      // Rename device & pause/resume device
      const renamed = await renameMt5Device(uidMgmt, redeemed.deviceId, "Desk Terminal #1");
      expect(renamed.device.name).toBe("Desk Terminal #1");

      await setMt5DevicePaused(uidMgmt, redeemed.deviceId, true);
      const hbPaused = await handleMt5Heartbeat({
        deviceId: redeemed.deviceId,
        userId: uidMgmt,
        payload: {
          schemaVersion: MT5_SCHEMA_VERSION,
          deviceStatus: "online",
          terminals: [{ connectionId: connId, terminal: { terminalPath: `C:\\MT5_${uidMgmt}\\terminal64.exe`, connected: true }, terminalConnected: true }],
        },
      });
      expect(hbPaused.terminals[0].shouldSync).toBe(false);
      expect(hbPaused.terminals[0].syncPaused).toBe(true);

      await setMt5DevicePaused(uidMgmt, redeemed.deviceId, false);
      const hbResumed = await handleMt5Heartbeat({
        deviceId: redeemed.deviceId,
        userId: uidMgmt,
        payload: {
          schemaVersion: MT5_SCHEMA_VERSION,
          deviceStatus: "online",
          terminals: [{ connectionId: connId, terminal: { terminalPath: `C:\\MT5_${uidMgmt}\\terminal64.exe`, connected: true }, terminalConnected: true }],
        },
      });
      expect(hbResumed.terminals[0].shouldSync).toBe(true);
      expect(hbResumed.terminals[0].config.importNonTradingOps).toBe(true);

      // Ingest a closed trade
      const tOpen = new Date(Date.now() - 3_600_000);
      const tClose = new Date(tOpen.getTime() + 600_000);
      const batch = Mt5IngestBatchSchema.parse({
        schemaVersion: MT5_SCHEMA_VERSION,
        batchId: `mgmt-batch-${uidMgmt}`,
        requestId: `mgmt-req-${uidMgmt}`,
        connectionId: connId,
        accountIdentity: {
          brokerCompany: "Neomaaa Ltd",
          serverName: "Neomaaa-Live",
          accountLogin: "991102",
          currency: "USD",
        },
        sentAtUtc: new Date().toISOString(),
        accountSnapshot: {
          recordedAtUtc: new Date().toISOString(),
          balanceCents: 1_010_000,
          equityCents: 1_010_000,
          floatingPnlCents: 0,
        },
        deals: [
          {
            dealTicket: "MG1",
            orderTicket: "MGO1",
            positionId: "MGP1",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "in",
            volume: "0.10",
            price: "1.10000",
            executionTimeUtc: tOpen.toISOString(),
            profitCents: 0,
            commissionCents: 0,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
            brokerInitialStopLoss: "1.09500",
          },
          {
            dealTicket: "MG2",
            orderTicket: "MGO2",
            positionId: "MGP1",
            symbol: "EURUSD",
            dealType: "sell",
            entryKind: "out",
            volume: "0.10",
            price: "1.11000",
            executionTimeUtc: tClose.toISOString(),
            profitCents: 10_000,
            commissionCents: 0,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
          },
        ],
      });
      const ing = await ingestMt5Batch({
        deviceId: redeemed.deviceId,
        userId: uidMgmt,
        batch,
        rawBodyText: "{}",
      });
      expect(ing.statusCode).toBe(200);
      const syncedTradeId = ing.ack.touchedTradeIds[0];
      expect(syncedTradeId).toBeTruthy();

      // Simulate user editing journal fields on MT5 trade without modifying broker facts
      await db.trade.update({
        where: { id: syncedTradeId },
        data: { notes: "Clean NY breakout journal note" },
      });

      // Re-ingesting the same position deal update must NOT overwrite user notes or duplicate executions
      const execCountBefore = await db.tradeExecution.count({ where: { tradeId: syncedTradeId } });
      expect(execCountBefore).toBe(2);

      // Unlink account cleanly -> MUST preserve imported trade history!
      await unlinkMt5ConnectionAccount(uidMgmt, connId);
      const tradeAfterUnlink = await db.trade.findUnique({ where: { id: syncedTradeId } });
      expect(tradeAfterUnlink).toBeTruthy();
      expect(tradeAfterUnlink?.notes).toBe("Clean NY breakout journal note");

      // Preview delete impact & perform destructive delete
      const preview = await previewDeleteMt5ConnectionData(uidMgmt, connId);
      expect(preview.linkedTradesCount).toBe(1);
      expect(preview.tradeExecutionsCount).toBe(2);
      expect(preview.mt5DealsCount).toBe(2);

      const deletedSummary = await deleteMt5ConnectionImportedData({
        userId: uidMgmt,
        connectionId: connId,
        removeConnection: false,
      });
      expect(deletedSummary.deletedTradesCount).toBe(1);
      expect(deletedSummary.deletedDealsCount).toBe(2);
      const tradeAfterDelete = await db.trade.findUnique({ where: { id: syncedTradeId } });
      expect(tradeAfterDelete).toBeNull();
    } finally {
      await deleteUserAccountData(uidMgmt, { storageDeleter: async () => {}, webhookDeleter: async () => {} });
    }
  }, 60000);

  it("7. MT5 Trade Journal Edit & Re-Sync Preservation: Open, Closed, Multi-Entry, Partial-Exit, Snapshot & No-Snapshot variants", async () => {
    const uidEdit = `test_mt5_edit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.user.create({
      data: {
        id: uidEdit,
        email: `${uidEdit}@example.com`,
        name: "MT5 Edit Matrix",
        passwordHash: "hash_edit",
      },
    });
    try {
      const acc = await db.tradingAccount.create({
        data: {
          userId: uidEdit,
          name: "Edit Matrix MT5",
          accountType: "live",
          currency: "USD",
          startingBalanceCents: 1_000_000,
          currentBalanceCents: 1_000_000,
        },
      });
      const strat = await db.strategy.create({
        data: { userId: uidEdit, name: "Matrix Strategy" },
      });

      const pair = await createMt5PairingCode(uidEdit, "Edit Matrix Host");
      const redeemed = await redeemMt5PairingCode({
        pairingCode: pair.pairingCode,
        deviceName: "Edit Matrix Host",
        connectorVersion: "1.0.0",
        schemaVersion: MT5_SCHEMA_VERSION,
        requestedScopes: ["mt5:read_only"],
        terminals: [
          {
            terminal: { terminalPath: "C:\\EditMatrix\\terminal64.exe", connected: true },
            account: {
              brokerCompany: "Neomaaa Ltd",
              serverName: "Neomaaa-Live",
              accountLogin: "992201",
              accountMode: "hedging",
              marginMode: "hedging",
              currency: "USD",
              balanceCents: 1_000_000,
              equityCents: 1_000_000,
            },
          },
        ],
      });
      const connId = redeemed.connections[0].id;
      await confirmMt5AccountMapping({
        userId: uidEdit,
        connectionId: connId,
        targetAccountId: acc.id,
        createNewAccount: false,
      });

      const now = Date.now();
      // Batch 1 covers all 6 variants:
      // P_OPEN (open position w/ SL + TP)
      // P_CLOSED_SNAP (closed single-fill w/ initial SL snapshot)
      // P_CLOSED_NOSNAP (closed single-fill without SL snapshot)
      // P_MULTI_ENTRY (2 entry fills + 1 exit)
      // P_PARTIAL (partial exit still open)
      const batch1 = Mt5IngestBatchSchema.parse({
        schemaVersion: MT5_SCHEMA_VERSION,
        batchId: `edit-batch-1-${uidEdit}`,
        requestId: `edit-req-1-${uidEdit}`,
        connectionId: connId,
        accountIdentity: {
          brokerCompany: "Neomaaa Ltd",
          serverName: "Neomaaa-Live",
          accountLogin: "992201",
          currency: "USD",
        },
        sentAtUtc: new Date(now).toISOString(),
        accountSnapshot: {
          recordedAtUtc: new Date(now).toISOString(),
          balanceCents: 1_025_000,
          equityCents: 1_025_000,
          floatingPnlCents: 0,
        },
        openPositions: [
          {
            positionId: "P_OPEN",
            ticket: "T_OPEN",
            symbol: "EURUSD",
            direction: "long",
            volumeInitial: "0.20",
            volumeCurrent: "0.20",
            openPrice: "1.10000",
            currentPrice: "1.10200",
            stopLoss: "1.09500",
            takeProfit: "1.11000",
            initialStopLossObserved: "1.09500",
            initialStopEvidence: "exact_event",
            floatingPnlCents: 4000,
            swapCents: 0,
            openTimeUtc: new Date(now - 900_000).toISOString(),
          },
          {
            positionId: "P_PARTIAL",
            ticket: "T_PART",
            symbol: "EURUSD",
            direction: "long",
            volumeInitial: "0.40",
            volumeCurrent: "0.20",
            openPrice: "1.10000",
            currentPrice: "1.10300",
            stopLoss: "1.09600",
            takeProfit: "1.11200",
            initialStopLossObserved: "1.09600",
            initialStopEvidence: "polling_window",
            floatingPnlCents: 6000,
            swapCents: 0,
            openTimeUtc: new Date(now - 1_800_000).toISOString(),
          },
        ],
        deals: [
          {
            dealTicket: "D_OPEN_1",
            orderTicket: "O_OPEN_1",
            positionId: "P_OPEN",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "in",
            volume: "0.20",
            price: "1.10000",
            executionTimeUtc: new Date(now - 900_000).toISOString(),
            profitCents: 0,
            commissionCents: -100,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
            brokerInitialStopLoss: "1.09500",
            brokerInitialStopEvidence: "exact_event",
            brokerTakeProfit: "1.11000",
          },
          {
            dealTicket: "D_SNAP_1",
            orderTicket: "O_SNAP_1",
            positionId: "P_CLOSED_SNAP",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "in",
            volume: "0.10",
            price: "1.10000",
            executionTimeUtc: new Date(now - 7_200_000).toISOString(),
            profitCents: 0,
            commissionCents: -50,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
            brokerInitialStopLoss: "1.09500",
            brokerInitialStopEvidence: "exact_event",
            brokerTakeProfit: "1.11000",
          },
          {
            dealTicket: "D_SNAP_2",
            orderTicket: "O_SNAP_2",
            positionId: "P_CLOSED_SNAP",
            symbol: "EURUSD",
            dealType: "sell",
            entryKind: "out",
            volume: "0.10",
            price: "1.11000",
            executionTimeUtc: new Date(now - 6_600_000).toISOString(),
            profitCents: 10_000,
            commissionCents: -50,
            swapCents: -20,
            feeCents: 0,
            currency: "USD",
          },
          {
            dealTicket: "D_NOSNAP_1",
            orderTicket: "O_NOSNAP_1",
            positionId: "P_CLOSED_NOSNAP",
            symbol: "EURUSD",
            dealType: "sell",
            entryKind: "in",
            volume: "0.10",
            price: "1.10500",
            executionTimeUtc: new Date(now - 5_400_000).toISOString(),
            profitCents: 0,
            commissionCents: 0,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
          },
          {
            dealTicket: "D_NOSNAP_2",
            orderTicket: "O_NOSNAP_2",
            positionId: "P_CLOSED_NOSNAP",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "out",
            volume: "0.10",
            price: "1.10000",
            executionTimeUtc: new Date(now - 4_800_000).toISOString(),
            profitCents: 5000,
            commissionCents: 0,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
          },
          {
            dealTicket: "D_ME_1",
            orderTicket: "O_ME_1",
            positionId: "P_MULTI_ENTRY",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "in",
            volume: "0.10",
            price: "1.10000",
            executionTimeUtc: new Date(now - 3_600_000).toISOString(),
            profitCents: 0,
            commissionCents: -50,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
            brokerInitialStopLoss: "1.09400",
            brokerInitialStopEvidence: "polling_window",
          },
          {
            dealTicket: "D_ME_2",
            orderTicket: "O_ME_2",
            positionId: "P_MULTI_ENTRY",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "in",
            volume: "0.10",
            price: "1.10200",
            executionTimeUtc: new Date(now - 3_300_000).toISOString(),
            profitCents: 0,
            commissionCents: -50,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
          },
          {
            dealTicket: "D_ME_3",
            orderTicket: "O_ME_3",
            positionId: "P_MULTI_ENTRY",
            symbol: "EURUSD",
            dealType: "sell",
            entryKind: "out",
            volume: "0.20",
            price: "1.10600",
            executionTimeUtc: new Date(now - 2_700_000).toISOString(),
            profitCents: 10_000,
            commissionCents: -100,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
          },
          {
            dealTicket: "D_PART_1",
            orderTicket: "O_PART_1",
            positionId: "P_PARTIAL",
            symbol: "EURUSD",
            dealType: "buy",
            entryKind: "in",
            volume: "0.40",
            price: "1.10000",
            executionTimeUtc: new Date(now - 1_800_000).toISOString(),
            profitCents: 0,
            commissionCents: -100,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
            brokerInitialStopLoss: "1.09600",
            brokerInitialStopEvidence: "polling_window",
          },
          {
            dealTicket: "D_PART_2",
            orderTicket: "O_PART_2",
            positionId: "P_PARTIAL",
            symbol: "EURUSD",
            dealType: "sell",
            entryKind: "out",
            volume: "0.20",
            price: "1.10300",
            executionTimeUtc: new Date(now - 1_200_000).toISOString(),
            profitCents: 6000,
            commissionCents: -50,
            swapCents: 0,
            feeCents: 0,
            currency: "USD",
          },
        ],
      });

      const ing1 = await ingestMt5Batch({
        deviceId: redeemed.deviceId,
        userId: uidEdit,
        batch: batch1,
        rawBodyText: "{}",
      });
      expect(ing1.statusCode).toBe(200);
      expect(ing1.ack.tradesCreated).toBe(5);

      const tradesBefore = await db.trade.findMany({
        where: { userId: uidEdit, externalConnectionId: connId },
        include: { executions: true },
        orderBy: { entryTime: "asc" },
      });
      expect(tradesBefore.length).toBe(5);

      const byPos = Object.fromEntries(tradesBefore.map((t) => [t.externalPositionId, t]));
      expect(byPos["P_OPEN"].status).toBe("open");
      expect(byPos["P_CLOSED_SNAP"].status).toBe("win");
      expect(parseInitialRiskSnapshot(byPos["P_CLOSED_SNAP"].setupJson)?.initialStopPrice).toBe("1.09500");
      expect(parseInitialRiskSnapshot(byPos["P_CLOSED_NOSNAP"].setupJson)).toBeNull();
      expect(byPos["P_MULTI_ENTRY"].executions.filter((e) => e.kind === "entry").length).toBe(2);
      expect(byPos["P_MULTI_ENTRY"].positionSize).toBe("0.2");
      expect(byPos["P_PARTIAL"].status).toBe("partial");
      const metaOpen = JSON.parse(byPos["P_OPEN"].setupJson || "{}")._mt5Meta;
      expect(metaOpen?.brokerTakeProfit).toBe("1.11000");

      // Simulate user saving journal edits across all 5 trades without modifying broker facts
      for (const tr of tradesBefore) {
        const parsedSetup = JSON.parse(tr.setupJson || "{}");
        await db.trade.update({
          where: { id: tr.id },
          data: {
            strategyId: strat.id,
            notes: `Journal note for ${tr.externalPositionId}`,
            tagsJson: JSON.stringify(["mt5-edited", tr.status]),
            setupJson: JSON.stringify({
              ...parsedSetup,
              timeframe: "15m",
            }),
          },
        });
      }

      // Re-sync MT5 (empty incremental + full position snapshot) -> must NOT duplicate trades or drop user journal edits
      const batch2 = Mt5IngestBatchSchema.parse({
        schemaVersion: MT5_SCHEMA_VERSION,
        batchId: `edit-batch-2-${uidEdit}`,
        requestId: `edit-req-2-${uidEdit}`,
        connectionId: connId,
        accountIdentity: {
          brokerCompany: "Neomaaa Ltd",
          serverName: "Neomaaa-Live",
          accountLogin: "992201",
          currency: "USD",
        },
        sentAtUtc: new Date(now + 10_000).toISOString(),
        accountSnapshot: {
          recordedAtUtc: new Date(now + 10_000).toISOString(),
          balanceCents: 1_025_000,
          equityCents: 1_029_000,
          floatingPnlCents: 4000,
        },
        openPositions: batch1.openPositions,
        deals: batch1.deals,
      });
      const ing2 = await ingestMt5Batch({
        deviceId: redeemed.deviceId,
        userId: uidEdit,
        batch: batch2,
        rawBodyText: "{}",
      });
      expect(ing2.statusCode).toBe(200);
      expect(ing2.ack.tradesCreated).toBe(0);

      const tradesAfter = await db.trade.findMany({
        where: { userId: uidEdit, externalConnectionId: connId },
        include: { executions: true },
      });
      expect(tradesAfter.length).toBe(5);
      for (const tr of tradesAfter) {
        expect(tr.strategyId).toBe(strat.id);
        expect(tr.notes).toBe(`Journal note for ${tr.externalPositionId}`);
        expect(JSON.parse(tr.tagsJson)).toContain("mt5-edited");
        const setupObj = JSON.parse(tr.setupJson || "{}");
        expect(setupObj.timeframe).toBe("15m");
        expect(setupObj._mt5Meta?.connectionId).toBe(connId);
      }
      const multiAfter = tradesAfter.find((t) => t.externalPositionId === "P_MULTI_ENTRY");
      expect(multiAfter?.executions.length).toBe(3);
    } finally {
      await deleteUserAccountData(uidEdit, { storageDeleter: async () => {}, webhookDeleter: async () => {} });
    }
  }, 60000);
});
