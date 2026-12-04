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
import {
  confirmMt5AccountMapping,
  createMt5PairingCode,
  getMt5OverviewForUser,
  handleMt5Heartbeat,
  ingestMt5Batch,
  redeemMt5PairingCode,
  revokeMt5Device,
  rotateMt5DeviceToken,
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
});
