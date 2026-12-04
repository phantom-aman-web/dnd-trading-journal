import crypto from "crypto";
import DecimalJs from "decimal.js";
import { db } from "@/lib/db";
import { calculateTradeMetrics, type ExecutionFill } from "@/lib/financial-engine";
import {
  buildInitialRiskSnapshot,
  buildTradeProvenanceRecord,
  derivePersistedTradeStatus,
  parseInitialRiskSnapshot,
  resolveBrokerReportedPnl,
  resolveQuoteToAccountConversion,
  shouldTrustEconomicsForFinalizedMetrics,
  toInstrumentEconomics,
} from "@/lib/instrument-bridge";
import { normalizeSymbol } from "@/lib/instrument-catalog";
import { classifyTradingSession } from "@/lib/trading-session";
import { computePositionExposure } from "@/lib/trade-outcome";
import { resolveMt5InstrumentForCalculation } from "./symbol-mapper";
import type { Mt5DealClassification, Mt5DealInput, Mt5StopEvidenceLevel } from "./types";

/**
 * AlphaPips — MT5 Execution Deal Classifier & Logical Position Reconstructor
 *
 * Strictly separates non-trading balance/credit deals from trading executions,
 * handles multi-entry/partial-exit/reversal netting & hedging positions,
 * protects existing manual trades from silent duplication or journal overwrite,
 * and preserves immutable initial-risk snapshots.
 */

export function classifyMt5Deal(dealType: string, entryKind: string): {
  classification: Mt5DealClassification;
  isTradingDeal: boolean;
} {
  const dt = (dealType || "").trim().toLowerCase();
  const ek = (entryKind || "").trim().toLowerCase();

  if (dt === "balance" || dt === "deposit" || dt === "withdrawal") {
    return {
      classification: dt === "withdrawal" ? "withdrawal" : "deposit",
      isTradingDeal: false,
    };
  }
  if (dt === "credit") {
    return { classification: "credit", isTradingDeal: false };
  }
  if (dt === "charge" || dt.startsWith("commission") || dt === "tax" || dt === "fee") {
    return { classification: "fee_adjustment", isTradingDeal: false };
  }
  if (dt === "correction" || dt === "bonus" || dt === "interest" || dt === "dividend") {
    return { classification: "balance_correction", isTradingDeal: false };
  }
  if (dt === "buy" || dt === "sell") {
    if (ek === "inout") return { classification: "trade_reversal", isTradingDeal: true };
    if (ek === "out_by") return { classification: "close_by", isTradingDeal: true };
    if (ek === "out") return { classification: "trade_exit", isTradingDeal: true };
    return { classification: "trade_entry", isTradingDeal: true };
  }
  return { classification: "other", isTradingDeal: false };
}

export function classifyBalanceDirection(dealType: string, profitCents: number): Mt5DealClassification {
  const dt = (dealType || "").trim().toLowerCase();
  if (dt === "balance") {
    return profitCents < 0 ? "withdrawal" : "deposit";
  }
  return classifyMt5Deal(dealType, "non_trading").classification;
}

export function computeMt5DealDigest(deal: {
  dealTicket: string;
  orderTicket?: string | null;
  positionId?: string | null;
  symbol?: string | null;
  dealType: string;
  entryKind: string;
  volume: string;
  price: string;
  executionTimeUtc: string | Date;
  profitCents: number;
  commissionCents: number;
  swapCents: number;
  feeCents: number;
  isDeletedOnBroker?: boolean;
}): string {
  const canonical = JSON.stringify({
    dealTicket: deal.dealTicket,
    orderTicket: deal.orderTicket ?? null,
    positionId: deal.positionId ?? null,
    symbol: deal.symbol ?? null,
    dealType: deal.dealType.toLowerCase(),
    entryKind: deal.entryKind.toLowerCase(),
    volume: String(deal.volume),
    price: String(deal.price),
    executionTimeUtc: new Date(deal.executionTimeUtc).toISOString(),
    profitCents: deal.profitCents,
    commissionCents: deal.commissionCents,
    swapCents: deal.swapCents,
    feeCents: deal.feeCents,
    isDeletedOnBroker: Boolean(deal.isDeletedOnBroker),
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export interface SegmentedDealLeg {
  sourceDealId: string;
  dealTicket: string;
  externalTicket: string;
  orderTicket: string | null;
  kind: "entry" | "exit";
  price: string;
  quantity: string;
  executionTimeUtc: Date;
  profitCents: number;
  commissionCents: number; // MT5 signed raw cents (negative = cost)
  swapCents: number;
  feeCents: number;
  magicNumber: string | null;
  comment: string | null;
  isReversalSplit: boolean;
  brokerInitialStopLoss: string | null;
  brokerInitialStopObservedAt: Date | null;
  brokerInitialStopEvidence: Mt5StopEvidenceLevel;
  brokerCurrentStopLoss: string | null;
  brokerTakeProfit: string | null;
}

export interface ReconstructedPositionSegment {
  segmentKey: string;
  rawPositionId: string;
  symbol: string;
  direction: "long" | "short";
  legs: SegmentedDealLeg[];
  entryQuantity: string;
  exitQuantity: string;
  remainingQuantity: string;
  isFlat: boolean;
  firstEntryTime: Date;
  finalExitTime: Date | null;
  brokerGrossCents: number;
  mt5CommissionSignedCents: number;
  mt5SwapSignedCents: number;
  mt5FeeSignedCents: number;
  brokerNetCents: number;
  magicNumber: string | null;
  comment: string | null;
  observedInitialStopLoss: string | null;
  observedInitialStopAt: Date | null;
  observedInitialStopEvidence: Mt5StopEvidenceLevel;
  observedCurrentStopLoss: string | null;
  observedTakeProfit: string | null;
}

export interface DealRecordForSegmentation {
  id: string;
  dealTicket: string;
  orderTicket: string | null;
  positionId: string | null;
  symbol: string | null;
  dealType: string;
  entryKind: string;
  classification: string;
  volume: string;
  price: string;
  executionTimeUtc: Date;
  profitCents: number;
  commissionCents: number;
  swapCents: number;
  feeCents: number;
  magicNumber: string | null;
  comment: string | null;
  isDeletedOnBroker: boolean;
  rawPayloadJson: string | null;
}

function cleanDecStr(d: DecimalJs): string {
  if (d.isZero()) return "0";
  return d.toFixed(8).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/**
 * Pure deterministic splitter that turns chronological execution deals of ONE
 * MT5 `positionId` (hedging or netting) into clean logical trade segments,
 * handling multi-entries, partial exits, full closures, and `INOUT` reversals.
 */
export function segmentPositionDeals(
  rawPositionId: string,
  dealsInput: DealRecordForSegmentation[],
): ReconstructedPositionSegment[] {
  const tradingDeals = dealsInput
    .filter((d) => !d.isDeletedOnBroker && (d.dealType === "buy" || d.dealType === "sell"))
    .slice()
    .sort((a, b) => {
      const tDiff = a.executionTimeUtc.getTime() - b.executionTimeUtc.getTime();
      if (tDiff !== 0) return tDiff;
      return a.dealTicket.localeCompare(b.dealTicket, undefined, { numeric: true });
    });

  if (tradingDeals.length === 0) return [];

  const segments: ReconstructedPositionSegment[] = [];
  const eps = new DecimalJs("0.00000001");
  let netSignedQty = new DecimalJs(0);
  let segmentIndex = 0;
  let current: {
    segmentKey: string;
    symbol: string;
    direction: "long" | "short";
    legs: SegmentedDealLeg[];
  } | null = null;

  const ensureSegment = (symbol: string, direction: "long" | "short") => {
    if (!current) {
      current = {
        segmentKey: segmentIndex === 0 ? rawPositionId : `${rawPositionId}#rev${segmentIndex}`,
        symbol,
        direction,
        legs: [],
      };
    }
    return current;
  };

  const flushSegment = (remainingAbs: DecimalJs) => {
    if (!current || current.legs.length === 0) {
      current = null;
      return;
    }
    const entries = current.legs.filter((l) => l.kind === "entry");
    const exits = current.legs.filter((l) => l.kind === "exit");
    const entrySum = entries.reduce((acc, l) => acc.plus(new DecimalJs(l.quantity)), new DecimalJs(0));
    const exitSum = exits.reduce((acc, l) => acc.plus(new DecimalJs(l.quantity)), new DecimalJs(0));
    const isFlat = remainingAbs.lte(eps) && exits.length > 0;

    let brokerGrossCents = 0;
    let mt5CommissionSignedCents = 0;
    let mt5SwapSignedCents = 0;
    let mt5FeeSignedCents = 0;
    let observedInitialStopLoss: string | null = null;
    let observedInitialStopAt: Date | null = null;
    let observedInitialStopEvidence: Mt5StopEvidenceLevel = "none";
    let observedCurrentStopLoss: string | null = null;
    let observedTakeProfit: string | null = null;

    for (const leg of current.legs) {
      brokerGrossCents += leg.profitCents;
      mt5CommissionSignedCents += leg.commissionCents;
      mt5SwapSignedCents += leg.swapCents;
      mt5FeeSignedCents += leg.feeCents;
      if (
        !observedInitialStopLoss &&
        leg.brokerInitialStopLoss &&
        (leg.brokerInitialStopEvidence === "exact_event" ||
          leg.brokerInitialStopEvidence === "polling_window")
      ) {
        observedInitialStopLoss = leg.brokerInitialStopLoss;
        observedInitialStopAt = leg.brokerInitialStopObservedAt;
        observedInitialStopEvidence = leg.brokerInitialStopEvidence;
      }
      if (leg.brokerCurrentStopLoss) observedCurrentStopLoss = leg.brokerCurrentStopLoss;
      if (leg.brokerTakeProfit) observedTakeProfit = leg.brokerTakeProfit;
    }

    const firstEntryTime = entries[0]?.executionTimeUtc ?? current.legs[0].executionTimeUtc;
    const finalExitTime = isFlat ? exits[exits.length - 1]?.executionTimeUtc ?? null : null;

    segments.push({
      segmentKey: current.segmentKey,
      rawPositionId,
      symbol: current.symbol,
      direction: current.direction,
      legs: current.legs,
      entryQuantity: cleanDecStr(entrySum),
      exitQuantity: cleanDecStr(exitSum),
      remainingQuantity: cleanDecStr(remainingAbs.gt(eps) ? remainingAbs : new DecimalJs(0)),
      isFlat,
      firstEntryTime,
      finalExitTime,
      brokerGrossCents,
      mt5CommissionSignedCents,
      mt5SwapSignedCents,
      mt5FeeSignedCents,
      brokerNetCents:
        brokerGrossCents + mt5CommissionSignedCents + mt5SwapSignedCents + mt5FeeSignedCents,
      magicNumber: current.legs.find((l) => l.magicNumber)?.magicNumber ?? null,
      comment: current.legs.find((l) => l.comment)?.comment ?? null,
      observedInitialStopLoss,
      observedInitialStopAt,
      observedInitialStopEvidence,
      observedCurrentStopLoss,
      observedTakeProfit,
    });

    current = null;
  };

  for (const deal of tradingDeals) {
    let rawMeta: Partial<Mt5DealInput> = {};
    if (deal.rawPayloadJson) {
      try {
        rawMeta = JSON.parse(deal.rawPayloadJson);
      } catch {}
    }

    const dealSign = deal.dealType.toLowerCase() === "buy" ? 1 : -1;
    const dealDirection: "long" | "short" = dealSign > 0 ? "long" : "short";
    const qty = new DecimalJs(deal.volume || "0");
    if (!qty.isFinite() || qty.lte(0)) continue;

    const dealStopLoss = rawMeta.brokerInitialStopLoss ?? null;
    const dealStopAt = rawMeta.brokerInitialStopObservedAt
      ? new Date(rawMeta.brokerInitialStopObservedAt)
      : null;
    const dealStopEvidence: Mt5StopEvidenceLevel = rawMeta.brokerInitialStopEvidence ?? (dealStopLoss ? "polling_window" : "none");
    const dealCurSl = rawMeta.brokerCurrentStopLoss ?? null;
    const dealTp = rawMeta.brokerTakeProfit ?? null;

    if (netSignedQty.abs().lte(eps)) {
      const seg = ensureSegment(deal.symbol || "UNKNOWN", dealDirection);
      seg.legs.push({
        sourceDealId: deal.id,
        dealTicket: deal.dealTicket,
        externalTicket: deal.dealTicket,
        orderTicket: deal.orderTicket,
        kind: "entry",
        price: deal.price,
        quantity: cleanDecStr(qty),
        executionTimeUtc: deal.executionTimeUtc,
        profitCents: deal.profitCents,
        commissionCents: deal.commissionCents,
        swapCents: deal.swapCents,
        feeCents: deal.feeCents,
        magicNumber: deal.magicNumber,
        comment: deal.comment,
        isReversalSplit: false,
        brokerInitialStopLoss: dealStopLoss,
        brokerInitialStopObservedAt: dealStopAt,
        brokerInitialStopEvidence: dealStopEvidence,
        brokerCurrentStopLoss: dealCurSl,
        brokerTakeProfit: dealTp,
      });
      netSignedQty = qty.times(dealSign);
    } else if ((netSignedQty.gt(0) && dealSign > 0) || (netSignedQty.lt(0) && dealSign < 0)) {
      // Adding / scaling in on same side
      const seg = ensureSegment(deal.symbol || "UNKNOWN", netSignedQty.gt(0) ? "long" : "short");
      seg.legs.push({
        sourceDealId: deal.id,
        dealTicket: deal.dealTicket,
        externalTicket: deal.dealTicket,
        orderTicket: deal.orderTicket,
        kind: "entry",
        price: deal.price,
        quantity: cleanDecStr(qty),
        executionTimeUtc: deal.executionTimeUtc,
        profitCents: deal.profitCents,
        commissionCents: deal.commissionCents,
        swapCents: deal.swapCents,
        feeCents: deal.feeCents,
        magicNumber: deal.magicNumber,
        comment: deal.comment,
        isReversalSplit: false,
        brokerInitialStopLoss: dealStopLoss,
        brokerInitialStopObservedAt: dealStopAt,
        brokerInitialStopEvidence: dealStopEvidence,
        brokerCurrentStopLoss: dealCurSl,
        brokerTakeProfit: dealTp,
      });
      netSignedQty = netSignedQty.plus(qty.times(dealSign));
    } else {
      // Closing / partial exit / reversal
      const absOpen = netSignedQty.abs();
      const seg = ensureSegment(deal.symbol || "UNKNOWN", netSignedQty.gt(0) ? "long" : "short");

      if (qty.lte(absOpen.plus(eps))) {
        const clampedExitQty = DecimalJs.min(qty, absOpen);
        seg.legs.push({
          sourceDealId: deal.id,
          dealTicket: deal.dealTicket,
          externalTicket: deal.dealTicket,
          orderTicket: deal.orderTicket,
          kind: "exit",
          price: deal.price,
          quantity: cleanDecStr(clampedExitQty),
          executionTimeUtc: deal.executionTimeUtc,
          profitCents: deal.profitCents,
          commissionCents: deal.commissionCents,
          swapCents: deal.swapCents,
          feeCents: deal.feeCents,
          magicNumber: deal.magicNumber,
          comment: deal.comment,
          isReversalSplit: false,
          brokerInitialStopLoss: null,
          brokerInitialStopObservedAt: null,
          brokerInitialStopEvidence: "none",
          brokerCurrentStopLoss: dealCurSl,
          brokerTakeProfit: dealTp,
        });
        netSignedQty = netSignedQty.plus(qty.times(dealSign));
        if (netSignedQty.abs().lte(eps)) {
          netSignedQty = new DecimalJs(0);
          flushSegment(new DecimalJs(0));
          segmentIndex++;
        }
      } else {
        // Reversal (qty > absOpen): close prior side cleanly, then open flipped side!
        const closeRatio = absOpen.div(qty);
        const closeComm = Math.round(deal.commissionCents * closeRatio.toNumber());
        const openComm = deal.commissionCents - closeComm;
        const closeFee = Math.round(deal.feeCents * closeRatio.toNumber());
        const openFee = deal.feeCents - closeFee;
        const remainderQty = qty.minus(absOpen);

        seg.legs.push({
          sourceDealId: deal.id,
          dealTicket: deal.dealTicket,
          externalTicket: `${deal.dealTicket}#close`,
          orderTicket: deal.orderTicket,
          kind: "exit",
          price: deal.price,
          quantity: cleanDecStr(absOpen),
          executionTimeUtc: deal.executionTimeUtc,
          profitCents: deal.profitCents,
          commissionCents: closeComm,
          swapCents: deal.swapCents,
          feeCents: closeFee,
          magicNumber: deal.magicNumber,
          comment: deal.comment,
          isReversalSplit: true,
          brokerInitialStopLoss: null,
          brokerInitialStopObservedAt: null,
          brokerInitialStopEvidence: "none",
          brokerCurrentStopLoss: dealCurSl,
          brokerTakeProfit: dealTp,
        });

        flushSegment(new DecimalJs(0));
        segmentIndex++;

        const newSeg = ensureSegment(deal.symbol || "UNKNOWN", dealDirection);
        newSeg.legs.push({
          sourceDealId: deal.id,
          dealTicket: deal.dealTicket,
          externalTicket: `${deal.dealTicket}#open`,
          orderTicket: deal.orderTicket,
          kind: "entry",
          price: deal.price,
          quantity: cleanDecStr(remainderQty),
          executionTimeUtc: deal.executionTimeUtc,
          profitCents: 0,
          commissionCents: openComm,
          swapCents: 0,
          feeCents: openFee,
          magicNumber: deal.magicNumber,
          comment: deal.comment,
          isReversalSplit: true,
          brokerInitialStopLoss: dealStopLoss,
          brokerInitialStopObservedAt: dealStopAt,
          brokerInitialStopEvidence: dealStopEvidence,
          brokerCurrentStopLoss: dealCurSl,
          brokerTakeProfit: dealTp,
        });
        netSignedQty = remainderQty.times(dealSign);
      }
    }
  }

  if (current) {
    flushSegment(netSignedQty.abs());
  }

  return segments;
}

export interface ConnectionSyncPolicy {
  autoCreateTrades: boolean;
  defaultStrategyId: string | null;
  appTimezone: string;
  excludedSymbols: string[];
  excludedMagicNumbers: string[];
  excludedComments: string[];
  preserveUserNotes: boolean;
  preserveUserStrategy: boolean;
  preserveInitialRiskSnapshot: boolean;
}

export function isMt5DealExcluded(
  deal: { symbol?: string | null; magicNumber?: string | null; comment?: string | null },
  policy: ConnectionSyncPolicy,
): boolean {
  const sym = (deal.symbol || "").trim().toUpperCase();
  if (sym && policy.excludedSymbols.some((s) => s.trim().toUpperCase() === sym)) {
    return true;
  }
  const magic = (deal.magicNumber || "").trim();
  if (magic && policy.excludedMagicNumbers.some((m) => m.trim() === magic)) {
    return true;
  }
  const comment = (deal.comment || "").toLowerCase();
  if (comment && policy.excludedComments.some((c) => c.trim() && comment.includes(c.trim().toLowerCase()))) {
    return true;
  }
  return false;
}

/**
 * Reconstructs / updates AlphaPips `Trade` and `TradeExecution` records for all
 * touched `positionId`s in a connection without creating duplicates or clobbering
 * user-authored journal data or immutable initial-risk snapshots.
 */
export async function reconstructMt5PositionsForConnection(params: {
  tx: any;
  userId: string;
  connection: {
    id: string;
    accountId: string | null;
    brokerCompany: string;
    serverName: string;
    accountLogin: string;
    currency: string;
  };
  touchedPositionIds: string[];
  policy: ConnectionSyncPolicy;
}): Promise<{
  tradesCreated: number;
  tradesUpdated: number;
  positionsReconstructed: number;
  candidateDuplicates: number;
  touchedTradeIds: string[];
}> {
  const { tx, userId, connection, touchedPositionIds, policy } = params;
  if (!connection.accountId || touchedPositionIds.length === 0) {
    return {
      tradesCreated: 0,
      tradesUpdated: 0,
      positionsReconstructed: 0,
      candidateDuplicates: 0,
      touchedTradeIds: [],
    };
  }

  const account = await tx.tradingAccount.findFirst({
    where: { id: connection.accountId, userId },
  });
  if (!account) {
    return {
      tradesCreated: 0,
      tradesUpdated: 0,
      positionsReconstructed: 0,
      candidateDuplicates: 0,
      touchedTradeIds: [],
    };
  }

  const accountCurrency = (account.currency || connection.currency || "USD").toUpperCase();
  const uniquePositionIds = Array.from(new Set(touchedPositionIds.filter(Boolean)));

  let tradesCreated = 0;
  let tradesUpdated = 0;
  let positionsReconstructed = 0;
  let candidateDuplicates = 0;
  const touchedTradeIds: string[] = [];

  for (const rawPosId of uniquePositionIds) {
    const [dealsForPos, openPosRow] = await Promise.all([
      tx.mt5ExecutionDeal.findMany({
        where: {
          userId,
          connectionId: connection.id,
          positionId: rawPosId,
          ingestionStatus: { not: "ignored" },
        },
        orderBy: [{ executionTimeUtc: "asc" }, { dealTicket: "asc" }],
      }),
      tx.mt5OpenPosition.findUnique({
        where: { connectionId_positionId: { connectionId: connection.id, positionId: rawPosId } },
      }),
    ]);

    const segments = segmentPositionDeals(rawPosId, dealsForPos);
    for (const seg of segments) {
      positionsReconstructed++;

      const { resolved, mappingConfidence } = await resolveMt5InstrumentForCalculation({
        userId,
        connectionId: connection.id,
        brokerSymbol: seg.symbol,
      });

      const canonicalSym = resolved.def.symbol;
      const economics = toInstrumentEconomics(resolved.def, accountCurrency);
      const fxResolution = resolveQuoteToAccountConversion(economics.quoteCurrency, accountCurrency);

      const fills: ExecutionFill[] = seg.legs.map((l) => ({
        kind: l.kind,
        price: l.price,
        quantity: l.quantity,
        timestamp: l.executionTimeUtc.toISOString(),
      }));

      // Normalize MT5 signed costs to AlphaPips cost-deduction integers:
      // net = gross - (fees + commission + swap)  <=>  gross + rawComm + rawSwap + rawFee
      const commissionCostCents = -seg.mt5CommissionSignedCents;
      const swapCostCents = -seg.mt5SwapSignedCents;
      const feeCostCents = -seg.mt5FeeSignedCents;
      const totalCostsCents = commissionCostCents + swapCostCents + feeCostCents;

      // Check existing Trade link BEFORE creating / choosing stop snapshot
      const existingLink = await tx.mt5BrokerTradeLink.findFirst({
        where: {
          userId,
          connectionId: connection.id,
          positionId: seg.segmentKey,
          matchType: { in: ["auto_created", "user_linked"] },
        },
        include: { trade: true },
      });

      const existingDirectTrade = existingLink?.trade
        ? existingLink.trade
        : await tx.trade.findFirst({
            where: {
              userId,
              accountId: account.id,
              externalConnectionId: connection.id,
              externalPositionId: seg.segmentKey,
              isArchived: false,
            },
          });

      const targetTrade = existingDirectTrade;

      // Determine confirmed Initial Protective Stop without overwriting any existing immutable snapshot
      const existingSnapshot = targetTrade ? parseInitialRiskSnapshot(targetTrade.setupJson) : null;
      let existingSetupParsed: Record<string, any> = {};
      if (targetTrade?.setupJson) {
        try {
          existingSetupParsed = JSON.parse(targetTrade.setupJson) || {};
        } catch {}
      }

      // Live position row applies only to active/final segment
      const livePosApplies =
        Boolean(openPosRow?.isOpen) &&
        !seg.isFlat;

      let candidateInitialStop: string | null = existingSnapshot?.initialStopPrice ?? null;
      let candidateInitialStopAt: Date | null = targetTrade?.stopPlacedAt ?? null;
      let candidateInitialStopEvidence: Mt5StopEvidenceLevel =
        (existingSetupParsed._mt5Meta?.initialStopEvidence as Mt5StopEvidenceLevel) ||
        (existingSnapshot ? "polling_window" : "none");

      if (!candidateInitialStop) {
        if (seg.observedInitialStopLoss && (seg.observedInitialStopEvidence === "exact_event" || seg.observedInitialStopEvidence === "polling_window")) {
          candidateInitialStop = seg.observedInitialStopLoss;
          candidateInitialStopAt = seg.observedInitialStopAt;
          candidateInitialStopEvidence = seg.observedInitialStopEvidence;
        } else if (
          openPosRow?.initialStopLossObserved &&
          (openPosRow.initialStopEvidence === "exact_event" || openPosRow.initialStopEvidence === "polling_window")
        ) {
          candidateInitialStop = openPosRow.initialStopLossObserved;
          candidateInitialStopAt = openPosRow.initialStopObservedAt ?? null;
          candidateInitialStopEvidence = openPosRow.initialStopEvidence as Mt5StopEvidenceLevel;
        }
      }

      const calc = calculateTradeMetrics({
        instrument: economics,
        accountCurrency,
        direction: seg.direction,
        plannedEntryPrice: targetTrade?.plannedEntryPrice ?? calcDefaultPrice(fills),
        plannedStopPrice: targetTrade?.plannedStopPrice ?? null,
        plannedTargetPrice: targetTrade?.plannedTargetPrice ?? seg.observedTakeProfit ?? openPosRow?.takeProfit ?? null,
        actualStopPrice: candidateInitialStop,
        requireActualStopForR: true,
        fills,
        feesCents: feeCostCents,
        commissionCents: commissionCostCents,
        swapCents: swapCostCents,
        slippageCents: 0,
        conversionRate: fxResolution.conversionRate,
        conversionDirection: fxResolution.conversionDirection,
      });

      const hasClosedLegs = seg.legs.some((l) => l.kind === "exit");
      // If position still has open quantity on MT5 (either net remaining > 0 or live openPosRow active), never mark closed
      const exposure = computePositionExposure(fills);
      const stillOpen = !exposure.hasExitExecutions || !exposure.isFullyClosed || livePosApplies;

      const brokerPnlResult = hasClosedLegs
        ? resolveBrokerReportedPnl({
            brokerProvider: `mt5:${connection.brokerCompany}`,
            rawProfitCents: seg.brokerNetCents,
            rawProfitKind: "net",
            sourceCurrency: connection.currency || accountCurrency,
            targetAccountCurrency: accountCurrency,
            instrumentQuoteCurrency: economics.quoteCurrency,
            totalCostsCents,
            costsIncluded: true,
            explicitConversionRate:
              (connection.currency || accountCurrency).toUpperCase() === accountCurrency ? 1 : null,
          })
        : null;

      const hasBrokerReportedPnl = Boolean(brokerPnlResult?.hasBrokerReportedPnl);
      const brokerPnlResolved = Boolean(brokerPnlResult?.isResolved);
      const instrumentMappedAndTrusted =
        mappingConfidence !== "unmapped" && shouldTrustEconomicsForFinalizedMetrics(resolved.economicsStatus);
      const economicsTrusted = hasBrokerReportedPnl
        ? brokerPnlResolved
        : instrumentMappedAndTrusted;

      const economicsProvenance = buildTradeProvenanceRecord({
        economicsStatus:
          hasBrokerReportedPnl && brokerPnlResolved
            ? "broker_imported"
            : resolved.economicsStatus ?? "estimated_default",
        instrumentSource: resolved.source,
        quoteCurrency: economics.quoteCurrency,
        pointValueCents: economics.pointValueCents,
        fxResolution: brokerPnlResult ? brokerPnlResult.fxResolution : fxResolution,
        hasBrokerReportedPnl,
        brokerPnlResolved,
      });

      // Only persist _initialRiskSnapshot when stop came from verified initial observation AND economics are trusted
      let nextInitialRiskSnapshot = existingSnapshot;
      if (
        !nextInitialRiskSnapshot &&
        candidateInitialStop &&
        economicsTrusted &&
        fxResolution.rateSource !== "unavailable" &&
        calc.actualInitialRiskNativeCents != null &&
        calc.convertedActualInitialRiskCents != null &&
        calc.convertedActualInitialRiskCents > 0
      ) {
        nextInitialRiskSnapshot = buildInitialRiskSnapshot({
          initialStopPrice: candidateInitialStop,
          actualEntryPrice: calc.entryPriceAvg,
          actualQuantity: calc.entryQuantity,
          initialRiskNativeCents: calc.actualInitialRiskNativeCents,
          initialRiskAccountCents: calc.convertedActualInitialRiskCents,
          accountCurrency,
          fxResolution,
          source: "execution_stop",
        });
      }

      const finalGrossCents = !hasClosedLegs
        ? 0
        : !economicsTrusted
          ? 0
          : brokerPnlResult && brokerPnlResolved
            ? seg.brokerGrossCents
            : (calc.convertedGrossPnlCents ?? calc.grossPnlNativeCents);

      const finalNetCents = !hasClosedLegs
        ? 0
        : !economicsTrusted
          ? 0
          : brokerPnlResult && brokerPnlResolved
            ? brokerPnlResult.netPnlCents
            : (calc.convertedNetPnlCents ?? calc.netPnlNativeCents);

      let finalActualR: string | null = null;
      if (
        hasClosedLegs &&
        !stillOpen &&
        economicsTrusted &&
        nextInitialRiskSnapshot &&
        nextInitialRiskSnapshot.initialRiskAccountCents > 0
      ) {
        finalActualR = new DecimalJs(finalNetCents)
          .div(nextInitialRiskSnapshot.initialRiskAccountCents)
          .toDecimalPlaces(6, DecimalJs.ROUND_HALF_EVEN)
          .toString()
          .replace(/(\.\d*?)0+$/, "$1")
          .replace(/\.$/, "");
      } else if (economicsTrusted && calc.actualR) {
        finalActualR = calc.actualR;
      }

      // Compute canonical vs broker discrepancy honestly
      const canonicalNetCents = calc.convertedNetPnlCents ?? calc.netPnlNativeCents;
      const pnlDiscrepancyCents =
        hasClosedLegs && calc.pnlAvailability === "AVAILABLE"
          ? seg.brokerNetCents - canonicalNetCents
          : 0;
      const reconciliationStatus =
        !economicsTrusted || calc.pnlAvailability === "UNAVAILABLE"
          ? "unresolved"
          : Math.abs(pnlDiscrepancyCents) <= 5
            ? "matched"
            : Math.abs(pnlDiscrepancyCents) <= 200
              ? "minor_diff"
              : "discrepancy";

      const effectiveStatus = stillOpen
        ? exposure.hasExitExecutions
          ? "partial"
          : "open"
        : derivePersistedTradeStatus({
            engineStatus: calc.status,
            engineOutcome: calc.outcome,
            economicsTrusted,
          });

      const currentStopForDisplay = livePosApplies
        ? openPosRow?.stopLoss ?? seg.observedCurrentStopLoss ?? existingSetupParsed.activeStopPrice ?? null
        : seg.observedCurrentStopLoss ?? existingSetupParsed.activeStopPrice ?? null;
      const takeProfitForDisplay = livePosApplies
        ? openPosRow?.takeProfit ?? seg.observedTakeProfit ?? existingSetupParsed._mt5Meta?.brokerTakeProfit ?? null
        : seg.observedTakeProfit ?? existingSetupParsed._mt5Meta?.brokerTakeProfit ?? null;

      const orderTickets = Array.from(
        new Set(seg.legs.map((l) => l.orderTicket).filter((x): x is string => Boolean(x))),
      );
      const dealTickets = Array.from(new Set(seg.legs.map((l) => l.dealTicket)));

      const mt5MetaPayload = {
        connectionId: connection.id,
        brokerCompany: connection.brokerCompany,
        serverName: connection.serverName,
        accountLogin: connection.accountLogin,
        positionId: seg.rawPositionId,
        segmentKey: seg.segmentKey,
        brokerSymbol: seg.symbol,
        mappingConfidence,
        orderTickets,
        dealTickets,
        magicNumber: seg.magicNumber,
        comment: seg.comment,
        initialStopEvidence: candidateInitialStopEvidence,
        brokerCurrentStopLoss: currentStopForDisplay,
        brokerTakeProfit: takeProfitForDisplay,
        remainingQuantity: seg.remainingQuantity,
        brokerReportedGrossCents: seg.brokerGrossCents,
        brokerReportedNetCents: seg.brokerNetCents,
        canonicalNetCents,
        pnlDiscrepancyCents,
        reconciliationStatus,
        lastSyncedAt: new Date().toISOString(),
      };

      const nextSetupObj: Record<string, any> = {
        ...existingSetupParsed,
        _economicsProvenance: economicsProvenance,
        ...(nextInitialRiskSnapshot ? { _initialRiskSnapshot: nextInitialRiskSnapshot } : {}),
        ...(brokerPnlResult?.provenance ? { _brokerPnlProvenance: brokerPnlResult.provenance } : {}),
        ...(currentStopForDisplay ? { activeStopPrice: currentStopForDisplay } : {}),
        _mt5Meta: mt5MetaPayload,
      };

      // Step A: If NOT linked yet, check if a manual trade appears to match (avoid duplicate / overwrite!)
      if (!targetTrade) {
        const keptSeparate = await tx.mt5BrokerTradeLink.findFirst({
          where: {
            userId,
            connectionId: connection.id,
            positionId: seg.segmentKey,
            matchType: "kept_separate",
          },
        });

        if (!keptSeparate) {
          const windowStart = new Date(seg.firstEntryTime.getTime() - 20 * 60_000);
          const windowEnd = new Date(seg.firstEntryTime.getTime() + 20 * 60_000);
          const manualCandidates = await tx.trade.findMany({
            where: {
              userId,
              accountId: account.id,
              direction: seg.direction,
              isArchived: false,
              isDraft: false,
              externalPositionId: null,
              OR: [
                { entryTime: { gte: windowStart, lte: windowEnd } },
                { entryTime: null, createdAt: { gte: windowStart, lte: windowEnd } },
              ],
            },
            include: { mt5BrokerLinks: true },
            take: 10,
          });

          const normSegSym = normalizeSymbol(canonicalSym);
          const matchingManual = manualCandidates.find((cand: any) => {
            if (cand.mt5BrokerLinks && cand.mt5BrokerLinks.length > 0) return false;
            return normalizeSymbol(cand.instrumentSymbol) === normSegSym;
          });

          if (matchingManual) {
            const candEntryMs = (matchingManual.entryTime || matchingManual.createdAt).getTime();
            const timeDiffSec = Math.round(Math.abs(candEntryMs - seg.firstEntryTime.getTime()) / 1000);
            const candPrice = Number(matchingManual.entryPriceAvg || matchingManual.plannedEntryPrice || 0);
            const segPrice = Number(calc.entryPriceAvg || 0);
            const priceDiff = candPrice > 0 && segPrice > 0 ? Math.abs(candPrice - segPrice) : null;
            const confidenceScore = timeDiffSec <= 120 ? 0.92 : timeDiffSec <= 600 ? 0.78 : 0.62;

            await tx.mt5BrokerTradeLink.upsert({
              where: {
                connectionId_positionId_tradeId: {
                  connectionId: connection.id,
                  positionId: seg.segmentKey,
                  tradeId: matchingManual.id,
                },
              },
              update: {
                brokerReportedNetCents: seg.brokerNetCents,
                brokerReportedGrossCents: seg.brokerGrossCents,
                brokerReportedCostsCents: totalCostsCents,
                canonicalNetCents,
                pnlDiscrepancyCents,
                reconciliationStatus,
                confidenceScore,
                evidenceJson: JSON.stringify({
                  reason: "Possible match between existing manual AlphaPips trade and MT5 position.",
                  timeDiffSec,
                  priceDiff,
                  manualEntryPrice: matchingManual.entryPriceAvg || matchingManual.plannedEntryPrice,
                  mt5EntryPrice: calc.entryPriceAvg,
                  manualQty: matchingManual.positionSize,
                  mt5Qty: seg.entryQuantity,
                  mt5Symbol: seg.symbol,
                  mt5PositionId: seg.rawPositionId,
                  dealTickets,
                }),
                lastSyncedAt: new Date(),
              },
              create: {
                userId,
                connectionId: connection.id,
                accountId: account.id,
                positionId: seg.segmentKey,
                tradeId: matchingManual.id,
                matchType: "candidate_pending",
                confidenceScore,
                brokerReportedNetCents: seg.brokerNetCents,
                brokerReportedGrossCents: seg.brokerGrossCents,
                brokerReportedCostsCents: totalCostsCents,
                canonicalNetCents,
                pnlDiscrepancyCents,
                reconciliationStatus,
                evidenceJson: JSON.stringify({
                  reason: "Possible match between existing manual AlphaPips trade and MT5 position.",
                  timeDiffSec,
                  priceDiff,
                  manualEntryPrice: matchingManual.entryPriceAvg || matchingManual.plannedEntryPrice,
                  mt5EntryPrice: calc.entryPriceAvg,
                  manualQty: matchingManual.positionSize,
                  mt5Qty: seg.entryQuantity,
                  mt5Symbol: seg.symbol,
                  mt5PositionId: seg.rawPositionId,
                  dealTickets,
                }),
              },
            });

            // Mark deals pending review & skip auto-duplication until user decides Link vs Keep Separate
            await tx.mt5ExecutionDeal.updateMany({
              where: { id: { in: seg.legs.map((l) => l.sourceDealId) } },
              data: { ingestionStatus: "pending_review" },
            });
            candidateDuplicates++;
            continue;
          }
        }
      }

      if (!targetTrade && !policy.autoCreateTrades) {
        await tx.mt5ExecutionDeal.updateMany({
          where: { id: { in: seg.legs.map((l) => l.sourceDealId) } },
          data: { ingestionStatus: "persisted" },
        });
        continue;
      }

      const derivedSession = classifyTradingSession(seg.firstEntryTime, {
        market: resolved.def.market,
      }).session;

      let savedTrade: any;
      if (targetTrade) {
        // Update ONLY MT5-owned execution/price/qty/cost/PnL fields; keep Notes, Strategy, Tags, Psych, Media intact!
        await tx.tradeExecution.deleteMany({
          where: { tradeId: targetTrade.id },
        });
        await tx.tradeExecution.createMany({
          data: seg.legs.map((l, idx) => ({
            tradeId: targetTrade.id,
            kind: l.kind,
            seq: idx,
            price: l.price,
            quantity: l.quantity,
            timestamp: l.executionTimeUtc,
            notes: `MT5 Deal #${l.dealTicket}`,
            externalTicket: l.externalTicket,
            externalOrderTicket: l.orderTicket,
            commissionCents: l.commissionCents,
            swapCents: l.swapCents,
            feeCents: l.feeCents,
            profitCents: l.profitCents,
          })),
        });

        savedTrade = await tx.trade.update({
          where: { id: targetTrade.id },
          data: {
            sourceType: targetTrade.sourceType === "manual" ? "mt5" : targetTrade.sourceType,
            externalConnectionId: connection.id,
            externalPositionId: seg.segmentKey,
            instrumentId: resolved.instrumentId ?? targetTrade.instrumentId,
            instrumentSymbol: canonicalSym,
            market: resolved.def.market,
            direction: seg.direction,
            status: effectiveStatus,
            session: targetTrade.session ?? derivedSession,
            entryPriceAvg: calc.entryPriceAvg,
            exitPriceAvg: calc.exitPriceAvg,
            positionSize: seg.entryQuantity,
            feesCents: feeCostCents,
            commissionCents: commissionCostCents,
            swapCents: swapCostCents,
            grossPnlCents: finalGrossCents,
            netPnlCents: finalNetCents,
            actualR: finalActualR,
            entryTime: seg.firstEntryTime,
            exitTime: seg.finalExitTime,
            ...(candidateInitialStopAt && !targetTrade.stopPlacedAt ? { stopPlacedAt: candidateInitialStopAt } : {}),
            setupJson: JSON.stringify(nextSetupObj),
          },
        });
        tradesUpdated++;
      } else {
        savedTrade = await tx.trade.create({
          data: {
            userId,
            accountId: account.id,
            instrumentId: resolved.instrumentId,
            instrumentSymbol: canonicalSym,
            market: resolved.def.market,
            direction: seg.direction,
            status: effectiveStatus,
            session: derivedSession,
            tradingTimezone: policy.appTimezone || "UTC",
            strategyId: policy.defaultStrategyId || null,
            sourceType: "mt5",
            externalConnectionId: connection.id,
            externalPositionId: seg.segmentKey,
            entryPriceAvg: calc.entryPriceAvg,
            exitPriceAvg: calc.exitPriceAvg,
            positionSize: seg.entryQuantity,
            feesCents: feeCostCents,
            commissionCents: commissionCostCents,
            swapCents: swapCostCents,
            slippageCents: 0,
            grossPnlCents: finalGrossCents,
            netPnlCents: finalNetCents,
            actualR: finalActualR,
            entryTime: seg.firstEntryTime,
            exitTime: seg.finalExitTime,
            stopPlacedAt: candidateInitialStopAt,
            setupJson: JSON.stringify(nextSetupObj),
            executions: {
              create: seg.legs.map((l, idx) => ({
                kind: l.kind,
                seq: idx,
                price: l.price,
                quantity: l.quantity,
                timestamp: l.executionTimeUtc,
                notes: `MT5 Deal #${l.dealTicket}`,
                externalTicket: l.externalTicket,
                externalOrderTicket: l.orderTicket,
                commissionCents: l.commissionCents,
                swapCents: l.swapCents,
                feeCents: l.feeCents,
                profitCents: l.profitCents,
              })),
            },
          },
        });
        tradesCreated++;
      }

      touchedTradeIds.push(savedTrade.id);

      await tx.mt5BrokerTradeLink.upsert({
        where: {
          connectionId_positionId_tradeId: {
            connectionId: connection.id,
            positionId: seg.segmentKey,
            tradeId: savedTrade.id,
          },
        },
        update: {
          accountId: account.id,
          brokerReportedNetCents: seg.brokerNetCents,
          brokerReportedGrossCents: seg.brokerGrossCents,
          brokerReportedCostsCents: totalCostsCents,
          canonicalNetCents,
          pnlDiscrepancyCents,
          reconciliationStatus,
          lastSyncedAt: new Date(),
        },
        create: {
          userId,
          connectionId: connection.id,
          accountId: account.id,
          positionId: seg.segmentKey,
          tradeId: savedTrade.id,
          matchType: targetTrade ? "user_linked" : "auto_created",
          confidenceScore: 1,
          brokerReportedNetCents: seg.brokerNetCents,
          brokerReportedGrossCents: seg.brokerGrossCents,
          brokerReportedCostsCents: totalCostsCents,
          canonicalNetCents,
          pnlDiscrepancyCents,
          reconciliationStatus,
        },
      });

      await tx.mt5ExecutionDeal.updateMany({
        where: { id: { in: seg.legs.map((l) => l.sourceDealId) } },
        data: { ingestionStatus: "linked", linkedTradeId: savedTrade.id },
      });

      if (orderTickets.length > 0) {
        await tx.mt5OrderRecord.updateMany({
          where: { connectionId: connection.id, orderTicket: { in: orderTickets } },
          data: { linkedTradeId: savedTrade.id },
        });
      }

      if (openPosRow) {
        await tx.mt5OpenPosition.update({
          where: { id: openPosRow.id },
          data: {
            linkedTradeId: savedTrade.id,
            ...(seg.isFlat && openPosRow.isOpen ? { isOpen: false, closedAt: seg.finalExitTime ?? new Date() } : {}),
          },
        });
      }
    }
  }

  return {
    tradesCreated,
    tradesUpdated,
    positionsReconstructed,
    candidateDuplicates,
    touchedTradeIds,
  };
}

function calcDefaultPrice(fills: ExecutionFill[]): string | null {
  return fills[0]?.price ?? null;
}

/**
 * Explicitly links a candidate manual AlphaPips trade to an MT5 position while preserving
 * all manually authored notes, strategy, setup, checklist, tags, emotions, and screenshots.
 */
export async function resolveManualMatchCandidate(params: {
  userId: string;
  linkId: string;
  decision: "link" | "keep_separate";
}): Promise<{ ok: boolean; tradeId?: string }> {
  const link = await db.mt5BrokerTradeLink.findFirst({
    where: { id: params.linkId, userId: params.userId },
    include: { connection: true },
  });
  if (!link) throw new Error("Match candidate not found.");

  if (params.decision === "keep_separate") {
    await db.mt5BrokerTradeLink.update({
      where: { id: link.id },
      data: { matchType: "kept_separate" },
    });
    const rawPosId = link.positionId.split("#rev")[0];
    const userSettings = await db.userSettings.findUnique({
      where: { userId: params.userId },
      select: { timezone: true, displayTimezone: true, tradingTimezone: true },
    });
    await db.$transaction(async (tx) => {
      await reconstructMt5PositionsForConnection({
        tx,
        userId: params.userId,
        connection: link.connection,
        touchedPositionIds: [rawPosId],
        policy: {
          autoCreateTrades: link.connection.autoCreateTrades,
          defaultStrategyId: link.connection.defaultStrategyId,
          appTimezone: userSettings?.tradingTimezone || userSettings?.timezone || "UTC",
          excludedSymbols: [],
          excludedMagicNumbers: [],
          excludedComments: [],
          preserveUserNotes: true,
          preserveUserStrategy: true,
          preserveInitialRiskSnapshot: true,
        },
      });
    });
    return { ok: true };
  }

  // Link manual trade & re-run reconstruction to populate MT5 fills while preserving manual fields
  await db.mt5BrokerTradeLink.update({
    where: { id: link.id },
    data: { matchType: "user_linked" },
  });
  await db.trade.update({
    where: { id: link.tradeId },
    data: {
      externalConnectionId: link.connectionId,
      externalPositionId: link.positionId,
    },
  });

  const rawPosId = link.positionId.split("#rev")[0];
  const userSettings = await db.userSettings.findUnique({
    where: { userId: params.userId },
    select: { timezone: true, displayTimezone: true, tradingTimezone: true },
  });
  await db.$transaction(async (tx) => {
    await reconstructMt5PositionsForConnection({
      tx,
      userId: params.userId,
      connection: link.connection,
      touchedPositionIds: [rawPosId],
      policy: {
        autoCreateTrades: true,
        defaultStrategyId: link.connection.defaultStrategyId,
        appTimezone: userSettings?.tradingTimezone || userSettings?.timezone || "UTC",
        excludedSymbols: [],
        excludedMagicNumbers: [],
        excludedComments: [],
        preserveUserNotes: true,
        preserveUserStrategy: true,
        preserveInitialRiskSnapshot: true,
      },
    });
  });

  return { ok: true, tradeId: link.tradeId };
}
