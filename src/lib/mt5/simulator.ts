import crypto from "crypto";
import { db } from "@/lib/db";
import { MT5_SCHEMA_VERSION, Mt5IngestBatchSchema } from "./types";
import { computeMt5RequestHmac, sha256Hex } from "./security";
import {
  confirmMt5AccountMapping,
  createMt5PairingCode,
  handleMt5Heartbeat,
  ingestMt5Batch,
  redeemMt5PairingCode,
} from "./service";

/**
 * AlphaPips — Deterministic Simulated Read-Only MT5 Adapter (Tests & Local QA Only)
 *
 * Strictly read-only fixture emitter that simulates Windows MT5 terminal polling,
 * order lifecycle transitions, multi-fill partial exits, broker revisions,
 * downtime gaps, and Prop Challenge equity telemetry against AlphaPips APIs.
 * Guarded so live production deployments refuse synthetic simulation actions.
 */

export function isMt5SimulationAllowed(): boolean {
  return (
    process.env.ALPHAPIPS_ISOLATED_TEST_DB === "true" ||
    process.env.NODE_ENV !== "production" ||
    process.env.ALPHAPIPS_ALLOW_MT5_SIMULATOR === "true"
  );
}

export async function runMt5SimulationScenario(params: {
  userId: string;
  action:
    | "pair_terminal"
    | "backfill_history"
    | "pending_to_open_partial_close"
    | "full_close_with_sl_history"
    | "simulate_downtime_and_recover"
    | "simulate_account_switch"
    | "simulate_manual_conflict";
  terminalLabel?: string;
  brokerCompany?: string;
  serverName?: string;
  accountLogin?: string;
  accountId?: string;
  connectionId?: string;
  startingBalanceCents?: number;
}) {
  if (!isMt5SimulationAllowed()) {
    throw new Error("MT5 synthetic simulator is disabled in live production environments.");
  }

  const now = new Date();
  const brokerCompany = params.brokerCompany || "Maven Markets Ltd";
  const serverName = params.serverName || "Maven-Live01";
  const accountLogin = params.accountLogin || "5510042";

  if (params.action === "pair_terminal") {
    const pair = await createMt5PairingCode(params.userId, params.terminalLabel || "Simulated Windows MT5");
    const redeem = await redeemMt5PairingCode({
      pairingCode: pair.pairingCode,
      deviceName: params.terminalLabel || "Sim-Windows-Workstation",
      machineId: `sim-machine-${accountLogin}`,
      osVersion: "Windows 11 (Simulated MT5 Fixture)",
      connectorVersion: "1.0.0-sim",
      schemaVersion: MT5_SCHEMA_VERSION,
      requestedScopes: ["mt5:read_only", "mt5:sync"],
      terminals: [
        {
          terminal: {
            terminalPath: `C:\\Program Files\\${brokerCompany.split(" ")[0]} MT5\\terminal64.exe`,
            terminalBuild: "4620",
            terminalVersion: "5.00 build 4620",
            connected: true,
          },
          account: {
            brokerCompany,
            serverName,
            accountLogin,
            accountName: params.terminalLabel || `${brokerCompany} #${accountLogin}`,
            accountMode: "demo",
            marginMode: "hedging",
            currency: "USD",
            leverage: 50,
            tradeAllowed: true,
            investorMode: true,
          },
        },
      ],
    });

    const connId = redeem.connections[0]?.id;
    let mappedConn: Awaited<ReturnType<typeof confirmMt5AccountMapping>> | null = null;
    if (connId && params.accountId) {
      mappedConn = await confirmMt5AccountMapping({
        userId: params.userId,
        connectionId: connId,
        accountId: params.accountId,
      });
    }

    return {
      scenario: "pair_terminal",
      deviceId: redeem.deviceId,
      tokenPrefix: redeem.tokenPrefix,
      connectionId: connId,
      mappedAccountId: mappedConn?.accountId ?? null,
    };
  }

  const conn = params.connectionId
    ? await db.mt5TerminalConnection.findFirst({
        where: { id: params.connectionId, userId: params.userId },
        include: { device: true, account: true },
      })
    : await db.mt5TerminalConnection.findFirst({
        where: { userId: params.userId },
        include: { device: true, account: true },
        orderBy: { createdAt: "desc" },
      });

  if (!conn) {
    throw new Error("No MT5 terminal connection found. Pair a simulated terminal first.");
  }
  const isSimulatedFixture =
    Boolean(conn.device?.osVersion?.includes("Simulated")) ||
    String(conn.terminalPath || "").includes("Simulated");
  if (!isSimulatedFixture) {
    throw new Error(
      "Cannot run MT5 simulator scenarios against a real paired Windows terminal connection. Queue a real connector backfill instead.",
    );
  }

  const identity = {
    brokerCompany: conn.brokerCompany,
    serverName: conn.serverName,
    accountLogin: conn.accountLogin,
    accountName: conn.accountName,
    accountMode: (conn.accountMode as "demo" | "contest" | "real") || "demo",
    marginMode: (conn.marginMode as "netting" | "hedging") || "hedging",
    currency: conn.currency || "USD",
    leverage: conn.leverage ?? 50,
    fifoFlag: conn.fifoFlag ?? false,
    tradeAllowed: true,
    investorMode: true,
  };

  if (params.action === "simulate_account_switch") {
    const switchedHb = await handleMt5Heartbeat({
      deviceId: conn.deviceId,
      userId: params.userId,
      payload: {
        schemaVersion: MT5_SCHEMA_VERSION,
        deviceStatus: "online",
        terminals: [
          {
            connectionId: conn.id,
            terminal: {
              terminalPath: conn.terminalPath,
              terminalHash: conn.terminalHash,
              connected: true,
            },
            account: {
              ...identity,
              accountLogin: `${conn.accountLogin}999`,
            },
            terminalConnected: true,
          },
        ],
      },
    });
    return { scenario: "simulate_account_switch", heartbeat: switchedHb };
  }

  const baseBal = params.startingBalanceCents ?? conn.account?.startingBalanceCents ?? 500000;

  const computeSimBalanceCents = async (
    batchDeals: Array<{ dealTicket: string; profitCents: number; commissionCents: number; swapCents: number; feeCents: number }>,
  ) => {
    const existingDeals = await db.mt5ExecutionDeal.findMany({
      where: { connectionId: conn.id, isDeletedOnBroker: false },
      select: { dealTicket: true, profitCents: true, commissionCents: true, swapCents: true, feeCents: true },
    });
    const batchTicketSet = new Set(batchDeals.map((d) => d.dealTicket));
    const priorNet = existingDeals
      .filter((d) => !batchTicketSet.has(d.dealTicket))
      .reduce((s, d) => s + d.profitCents + d.commissionCents + d.swapCents + d.feeCents, 0);
    const batchNet = batchDeals.reduce(
      (s, d) => s + d.profitCents + d.commissionCents + d.swapCents + d.feeCents,
      0,
    );
    return baseBal + priorNet + batchNet;
  };

  if (params.action === "backfill_history") {
    const tDay1Open = new Date(now.getTime() - 72 * 3600_000);
    const tDay1Close = new Date(tDay1Open.getTime() + 45 * 60_000); // 45m hold (> 150s!)
    const tDay2Open = new Date(now.getTime() - 48 * 3600_000);
    const tDay2Close = new Date(tDay2Open.getTime() + 90 * 1000); // 90s hold (< 150s Maven violation!)

    const batch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: `sim-bf-${crypto.randomBytes(6).toString("hex")}`,
      requestId: `sim-req-${crypto.randomBytes(6).toString("hex")}`,
      connectionId: conn.id,
      accountIdentity: identity,
      sentAtUtc: now.toISOString(),
      openPositionsAuthoritative: false,
      pendingOrdersAuthoritative: false,
      symbolSpecs: [
        {
          brokerSymbol: "EURUSD",
          description: "Euro vs US Dollar",
          baseCurrency: "EUR",
          profitCurrency: "USD",
          marginCurrency: "EUR",
          contractSize: "100000",
          tickSize: "0.00001",
          tickValue: "1",
          digits: 5,
          volumeMin: "0.01",
          volumeMax: "50",
          volumeStep: "0.01",
        },
        {
          brokerSymbol: "XAUUSDm",
          description: "Mini Gold vs USD (Custom Contract Spec)",
          baseCurrency: "XAU",
          profitCurrency: "USD",
          marginCurrency: "USD",
          contractSize: "10", // Differs from standard 100oz XAUUSD -> flagged as unmapped!
          tickSize: "0.01",
          digits: 2,
        },
      ],
      deals: [
        // Non-trading balance deposit deal -> MUST NOT count as profit
        {
          dealTicket: `90001-${conn.accountLogin}`,
          symbol: null,
          dealType: "balance",
          entryKind: "non_trading",
          volume: "0",
          price: "0",
          executionTimeUtc: new Date(now.getTime() - 96 * 3600_000).toISOString(),
          profitCents: 0,
          commissionCents: 0,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
          comment: "Initial prop deposit",
        },
        // Day 1: Buy 0.10 EURUSD 1.1000 -> Sell 1.1050 = +$50 gross - $3 comm = +$47 net, Initial SL 1.0975 ($25 risk -> +1.88R)
        {
          dealTicket: `90010-${conn.accountLogin}`,
          orderTicket: `80010-${conn.accountLogin}`,
          positionId: `70010-${conn.accountLogin}`,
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
          brokerInitialStopObservedAt: new Date(tDay1Open.getTime() + 10_000).toISOString(),
          brokerInitialStopEvidence: "exact_event",
          brokerCurrentStopLoss: "1.09750",
          brokerTakeProfit: "1.10500",
        },
        {
          dealTicket: `90011-${conn.accountLogin}`,
          orderTicket: `80011-${conn.accountLogin}`,
          positionId: `70010-${conn.accountLogin}`,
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
        // Day 2: Fast trade (90s) +$60 -> tests Maven voiding / Neo Nova exclusion
        {
          dealTicket: `90020-${conn.accountLogin}`,
          orderTicket: `80020-${conn.accountLogin}`,
          positionId: `70020-${conn.accountLogin}`,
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
          dealTicket: `90021-${conn.accountLogin}`,
          orderTicket: `80021-${conn.accountLogin}`,
          positionId: `70020-${conn.accountLogin}`,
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
      ],
      accountSnapshot: {
        recordedAtUtc: tDay2Close.toISOString(),
        sourceTimestampUtc: tDay2Close.toISOString(),
        balanceCents: baseBal + 4700 + 5800,
        equityCents: baseBal + 4700 + 5800,
        creditCents: 0,
        floatingPnlCents: 0,
        marginUsedCents: 0,
        freeMarginCents: baseBal + 4700 + 5800,
        openVolumeLots: 0,
        openPositionsCount: 0,
      },
      backfillProgress: {
        rangePreset: "90d",
        fromDateUtc: new Date(now.getTime() - 90 * 86_400_000).toISOString(),
        toDateUtc: now.toISOString(),
        cursorAtUtc: now.toISOString(),
        status: "completed",
        windowsTotal: 3,
        windowsCompleted: 3,
        recordsDiscovered: 5,
        recordsSkipped: 0,
        errorsCount: 0,
        earliestRecordAt: tDay1Open.toISOString(),
        latestRecordAt: tDay2Close.toISOString(),
      },
    });

    const rawText = JSON.stringify(batch);
    const res = await ingestMt5Batch({
      deviceId: conn.deviceId,
      userId: params.userId,
      batch,
      rawBodyText: rawText,
    });
    return { scenario: "backfill_history", ...res };
  }

  if (params.action === "pending_to_open_partial_close") {
    const tSetup = new Date(now.getTime() - 35 * 60_000);
    const tFill = new Date(now.getTime() - 30 * 60_000);
    const tPartExit = new Date(now.getTime() - 10 * 60_000);
    const posId = `70100-${conn.accountLogin}`;

    const liveBalCents = await computeSimBalanceCents([
      { dealTicket: `90100-${conn.accountLogin}`, profitCents: 0, commissionCents: -200, swapCents: 0, feeCents: 0 },
      { dealTicket: `90101-${conn.accountLogin}`, profitCents: 4000, commissionCents: -100, swapCents: 0, feeCents: 0 },
    ]);
    const batch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: `sim-live-${crypto.randomBytes(6).toString("hex")}`,
      requestId: `sim-req-${crypto.randomBytes(6).toString("hex")}`,
      connectionId: conn.id,
      accountIdentity: identity,
      sentAtUtc: now.toISOString(),
      openPositionsAuthoritative: true,
      pendingOrdersAuthoritative: true,
      pendingOrders: [
        {
          orderTicket: `80999-${conn.accountLogin}`,
          symbol: "GBPUSD",
          orderType: "buy_limit",
          side: "buy",
          isPending: true,
          state: "placed",
          volumeInitial: "0.20",
          volumeCurrent: "0.20",
          volumeFilled: "0",
          priceOpen: "1.26000",
          priceCurrent: "1.26400",
          stopLoss: "1.25600",
          takeProfit: "1.27000",
          timeSetupUtc: tSetup.toISOString(),
          comment: "Sim pending buy limit",
        },
      ],
      historicalOrders: [
        {
          orderTicket: `80100-${conn.accountLogin}`,
          positionId: posId,
          symbol: "EURUSD",
          orderType: "buy_limit",
          side: "buy",
          isPending: false,
          state: "filled",
          volumeInitial: "0.20",
          volumeCurrent: "0",
          volumeFilled: "0.20",
          priceOpen: "1.10000",
          stopLoss: "1.09500",
          takeProfit: "1.11000",
          timeSetupUtc: tSetup.toISOString(),
          timeDoneUtc: tFill.toISOString(),
        },
      ],
      deals: [
        {
          dealTicket: `90100-${conn.accountLogin}`,
          orderTicket: `80100-${conn.accountLogin}`,
          positionId: posId,
          symbol: "EURUSD",
          dealType: "buy",
          entryKind: "in",
          volume: "0.20",
          price: "1.10000",
          executionTimeUtc: tFill.toISOString(),
          profitCents: 0,
          commissionCents: -200,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
          brokerInitialStopLoss: "1.09500",
          brokerInitialStopObservedAt: new Date(tFill.getTime() + 4_000).toISOString(),
          brokerInitialStopEvidence: "exact_event",
          brokerCurrentStopLoss: "1.09800", // Trailed later -> must NOT overwrite initial 1.09500!
          brokerTakeProfit: "1.11000",
        },
        {
          dealTicket: `90101-${conn.accountLogin}`,
          orderTicket: `80101-${conn.accountLogin}`,
          positionId: posId,
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10", // Partial close 0.10 of 0.20!
          price: "1.10400",
          executionTimeUtc: tPartExit.toISOString(),
          profitCents: 4000,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
      ],
      openPositions: [
        {
          positionId: posId,
          ticket: posId,
          symbol: "EURUSD",
          direction: "long",
          volumeInitial: "0.20",
          volumeCurrent: "0.10",
          openPrice: "1.10000",
          currentPrice: "1.10500",
          stopLoss: "1.09800",
          takeProfit: "1.11000",
          initialStopLoss: "1.09500",
          initialStopObservedAt: new Date(tFill.getTime() + 4_000).toISOString(),
          initialStopEvidence: "exact_event",
          floatingPnlCents: 5000,
          swapCents: 0,
          openTimeUtc: tFill.toISOString(),
        },
      ],
      accountSnapshot: {
        recordedAtUtc: now.toISOString(),
        sourceTimestampUtc: now.toISOString(),
        balanceCents: liveBalCents,
        equityCents: liveBalCents + 5000, // +$50 floating equity gain
        creditCents: 0,
        floatingPnlCents: 5000,
        marginUsedCents: 2200,
        freeMarginCents: liveBalCents + 5000 - 2200,
        openVolumeLots: 0.10,
        openPositionsCount: 1,
      },
    });

    const res = await ingestMt5Batch({
      deviceId: conn.deviceId,
      userId: params.userId,
      batch,
      rawBodyText: JSON.stringify(batch),
    });
    return { scenario: "pending_to_open_partial_close", ...res };
  }

  if (params.action === "full_close_with_sl_history") {
    const posId = `70100-${conn.accountLogin}`;
    const tFinal = now;
    const closedBalCents = await computeSimBalanceCents([
      { dealTicket: `90102-${conn.accountLogin}`, profitCents: 6000, commissionCents: -100, swapCents: 0, feeCents: 0 },
    ]);
    const batch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: `sim-close-${crypto.randomBytes(6).toString("hex")}`,
      requestId: `sim-req-${crypto.randomBytes(6).toString("hex")}`,
      connectionId: conn.id,
      accountIdentity: identity,
      sentAtUtc: now.toISOString(),
      openPositionsAuthoritative: true,
      openPositions: [],
      pendingOrdersAuthoritative: true,
      pendingOrders: [],
      deals: [
        {
          dealTicket: `90102-${conn.accountLogin}`,
          orderTicket: `80102-${conn.accountLogin}`,
          positionId: posId,
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10",
          price: "1.10600",
          executionTimeUtc: tFinal.toISOString(),
          profitCents: 6000,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
      ],
      accountSnapshot: {
        recordedAtUtc: tFinal.toISOString(),
        sourceTimestampUtc: tFinal.toISOString(),
        balanceCents: closedBalCents,
        equityCents: closedBalCents,
        creditCents: 0,
        floatingPnlCents: 0,
        marginUsedCents: 0,
        freeMarginCents: closedBalCents,
        openVolumeLots: 0,
        openPositionsCount: 0,
      },
    });

    const res = await ingestMt5Batch({
      deviceId: conn.deviceId,
      userId: params.userId,
      batch,
      rawBodyText: JSON.stringify(batch),
    });
    return { scenario: "full_close_with_sl_history", ...res };
  }

  if (params.action === "simulate_downtime_and_recover") {
    const gapFrom = new Date(now.getTime() - 25 * 60_000);
    const gapTo = new Date(now.getTime() - 5 * 60_000);
    const posId = `70200-${conn.accountLogin}`;
    const batch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: `sim-rec-${crypto.randomBytes(6).toString("hex")}`,
      requestId: `sim-req-${crypto.randomBytes(6).toString("hex")}`,
      connectionId: conn.id,
      accountIdentity: identity,
      sentAtUtc: now.toISOString(),
      openPositionsAuthoritative: false,
      pendingOrdersAuthoritative: false,
      recoveredGapWindow: {
        fromUtc: gapFrom.toISOString(),
        toUtc: gapTo.toISOString(),
      },
      deals: [
        {
          dealTicket: `90200-${conn.accountLogin}`,
          orderTicket: `80200-${conn.accountLogin}`,
          positionId: posId,
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "in",
          volume: "0.05",
          price: "1.10800",
          executionTimeUtc: gapFrom.toISOString(),
          profitCents: 0,
          commissionCents: -50,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
          brokerInitialStopEvidence: "none",
        },
        {
          dealTicket: `90201-${conn.accountLogin}`,
          orderTicket: `80201-${conn.accountLogin}`,
          positionId: posId,
          symbol: "EURUSD",
          dealType: "buy",
          entryKind: "out",
          volume: "0.05",
          price: "1.10600",
          executionTimeUtc: gapTo.toISOString(),
          profitCents: 1000,
          commissionCents: -50,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
      ],
      backfillProgress: {
        rangePreset: "custom",
        fromDateUtc: gapFrom.toISOString(),
        toDateUtc: gapTo.toISOString(),
        cursorAtUtc: gapTo.toISOString(),
        status: "completed_with_gaps",
        windowsTotal: 1,
        windowsCompleted: 1,
        recordsDiscovered: 2,
        recordsSkipped: 0,
        errorsCount: 0,
        gaps: [
          {
            fromUtc: gapFrom.toISOString(),
            toUtc: gapTo.toISOString(),
            reason: "Connector offline during trade duration; intraday equity ticks missing",
          },
        ],
      },
    });
    const res = await ingestMt5Batch({
      deviceId: conn.deviceId,
      userId: params.userId,
      batch,
      rawBodyText: JSON.stringify(batch),
    });
    return { scenario: "simulate_downtime_and_recover", ...res };
  }

  if (params.action === "simulate_manual_conflict") {
    if (!conn.accountId) throw new Error("Confirm account mapping first.");
    const tEntry = new Date(now.getTime() - 12 * 60_000);
    const tExit = new Date(now.getTime() - 6 * 60_000);
    const manualTrade = await db.trade.create({
      data: {
        userId: params.userId,
        accountId: conn.accountId,
        instrumentSymbol: "EURUSD",
        market: "forex",
        direction: "long",
        status: "win",
        sourceType: "manual",
        entryPriceAvg: "1.10200",
        exitPriceAvg: "1.10500",
        positionSize: "0.10",
        grossPnlCents: 3000,
        netPnlCents: 3000,
        entryTime: tEntry,
        exitTime: tExit,
        notes: "Manual journal notes that MUST survive linking",
        tagsJson: JSON.stringify(["london_sweep", "high_conviction"]),
        executions: {
          create: [
            { kind: "entry", seq: 0, price: "1.10200", quantity: "0.10", timestamp: tEntry },
            { kind: "exit", seq: 1, price: "1.10500", quantity: "0.10", timestamp: tExit },
          ],
        },
      },
    });

    const posId = `70300-${conn.accountLogin}-${crypto.randomBytes(2).toString("hex")}`;
    const batch = Mt5IngestBatchSchema.parse({
      schemaVersion: MT5_SCHEMA_VERSION,
      batchId: `sim-mcf-${crypto.randomBytes(6).toString("hex")}`,
      requestId: `sim-req-${crypto.randomBytes(6).toString("hex")}`,
      connectionId: conn.id,
      accountIdentity: identity,
      sentAtUtc: now.toISOString(),
      openPositionsAuthoritative: false,
      pendingOrdersAuthoritative: false,
      deals: [
        {
          dealTicket: `90300-${posId}`,
          orderTicket: `80300-${posId}`,
          positionId: posId,
          symbol: "EURUSD",
          dealType: "buy",
          entryKind: "in",
          volume: "0.10",
          price: "1.10205",
          executionTimeUtc: new Date(tEntry.getTime() + 15_000).toISOString(),
          profitCents: 0,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
        {
          dealTicket: `90301-${posId}`,
          orderTicket: `80301-${posId}`,
          positionId: posId,
          symbol: "EURUSD",
          dealType: "sell",
          entryKind: "out",
          volume: "0.10",
          price: "1.10500",
          executionTimeUtc: new Date(tExit.getTime() + 10_000).toISOString(),
          profitCents: 2950,
          commissionCents: -100,
          swapCents: 0,
          feeCents: 0,
          currency: "USD",
        },
      ],
    });

    const res = await ingestMt5Batch({
      deviceId: conn.deviceId,
      userId: params.userId,
      batch,
      rawBodyText: JSON.stringify(batch),
    });

    return {
      scenario: "simulate_manual_conflict",
      manualTradeId: manualTrade.id,
      ...res,
    };
  }

  return { scenario: params.action, ok: true };
}

export function buildSignedConnectorHeaders(params: {
  deviceId: string;
  deviceToken: string;
  signingSecret: string;
  rawBodyText: string;
  requestId?: string;
  timestampSec?: number;
}) {
  const ts = String(params.timestampSec ?? Math.floor(Date.now() / 1000));
  const reqId = params.requestId ?? `req_${crypto.randomBytes(8).toString("hex")}`;
  const sig = computeMt5RequestHmac(params.signingSecret, ts, reqId, params.rawBodyText);
  return {
    Authorization: `Bearer ${params.deviceToken}`,
    "X-AlphaPips-Device-Id": params.deviceId,
    "X-AlphaPips-Timestamp": ts,
    "X-AlphaPips-Request-Id": reqId,
    "X-AlphaPips-Signature": sig,
    "X-AlphaPips-Payload-Sha256": sha256Hex(params.rawBodyText),
  };
}
