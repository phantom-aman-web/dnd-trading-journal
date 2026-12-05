import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import {
  serializePropLifecycleMetadata,
  generateDefaultPhasesForModel,
  calculatePropAggregates,
  type PropAccountModel,
} from "@/lib/prop-lifecycle-engine";
import {
  computePropChallengeReconciliation,
  reconcilePropChallengeFromHistory,
} from "@/lib/prop-reconciliation";
import {
  createRulebookVersionFromTemplate,
  ensureUserRulebookTemplates,
  evaluateAndSyncChallengeRulebook,
  serializeTemplateRow,
} from "@/lib/prop-rules/service";
import { instantiateRulebookFromTemplate } from "@/lib/prop-rules/templates";
import { isRealizedChallengeTrade } from "@/lib/prop-firm-engine";
import { getZonedDateTimeParts, zonedDateTimeToUtc } from "@/lib/trading-session";

export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const url = new URL(req.url);
  const accountId = url.searchParams.get("accountId");

  const where: any = { userId: user.id };
  if (accountId) {
    where.accountId = accountId;
  }

  try {
    const challenges = await db.propChallenge.findMany({
      where,
      include: {
        account: {
          select: {
            id: true,
            name: true,
            currency: true,
            startingBalanceCents: true,
            currentBalanceCents: true,
            consistencyRate: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    // Batch-load trades ONCE per unique accountId (eliminates N+1 when multiple challenges share an account)
    const uniqueAccountIds = Array.from(new Set(challenges.map((c) => c.accountId).filter(Boolean)));
    const tradesByAccount = new Map<string, any[]>();
    await Promise.all(
      uniqueAccountIds.map(async (accId) => {
        const rows = await db.trade.findMany({
          where: {
            userId: user.id,
            accountId: accId,
            isArchived: false,
          },
          select: {
            id: true,
            instrumentSymbol: true,
            direction: true,
            entryPriceAvg: true,
            grossPnlCents: true,
            netPnlCents: true,
            feesCents: true,
            commissionCents: true,
            entryTime: true,
            exitTime: true,
            createdAt: true,
            status: true,
            isDraft: true,
            positionSize: true,
            plannedRiskAmountCents: true,
            plannedRiskPct: true,
            newsEvent: true,
            tagsJson: true,
            notes: true,
            setupGrade: true,
            setupJson: true,
            executions: {
              select: {
                id: true,
                kind: true,
                price: true,
                quantity: true,
                timestamp: true,
              },
              orderBy: { timestamp: "asc" },
            },
          },
          orderBy: [{ exitTime: "asc" }, { entryTime: "asc" }, { createdAt: "asc" }],
        });
        tradesByAccount.set(accId, rows);
      }),
    );

    // Calculate live metrics & lifecycle intelligence for each challenge using strict configured startDate/endDate
    const items = await Promise.all(
      challenges.map(async (c) => {
        const accountTrades = tradesByAccount.get(c.accountId) ?? [];
        const siblings = challenges
          .filter((other) => other.accountId === c.accountId && other.id !== c.id && other.status !== "expired")
          .map((other) => ({
            id: other.id,
            name: other.name,
            propFirm: other.propFirm,
            status: other.status,
            startDate: other.startDate,
            endDate: other.endDate,
          }));

        const recon = computePropChallengeReconciliation(c as any, accountTrades as any, siblings);

        if (
          recon.nextStatus !== c.status ||
          (recon.highWaterMarkCents && recon.highWaterMarkCents !== c.trailingHighWaterMarkCents)
        ) {
          await db.propChallenge
            .update({
              where: { id: c.id },
              data: {
                status: recon.nextStatus,
                trailingHighWaterMarkCents: recon.highWaterMarkCents,
              },
            })
            .catch(() => null);
        }

        const accountTotalPnlCents = accountTrades
          .filter((t) => isRealizedChallengeTrade(t as any))
          .reduce((sum, t) => sum + (t.netPnlCents || 0), 0);

        const eligibleIdSet = new Set(recon.eligibleTrades.map((e) => e.id));
        const eligibleRawTrades = accountTrades.filter((t) => eligibleIdSet.has(t.id));
        const synced = await evaluateAndSyncChallengeRulebook(
          db,
          user.id,
          c,
          eligibleRawTrades as any,
          accountTrades as any,
          { persistEvents: false, currentPhaseId: recon.meta.currentPhaseId },
        );

        const effectiveStatus = c.activeRulebookVersionId
          ? synced.evaluation.overallStatus === "in_progress"
            ? "active"
            : synced.evaluation.overallStatus === "pending_verification"
              ? c.status
              : synced.evaluation.overallStatus
          : recon.nextStatus;

        return {
          ...c,
          account: c.account
            ? {
                ...c.account,
                currentBalanceCents: (c.account.startingBalanceCents ?? 0) + accountTotalPnlCents,
              }
            : c.account,
          status: effectiveStatus,
          userNotes: recon.meta.userNotes,
          metrics: recon.metrics,
          lifecycle: recon.lifecycle,
          meta: recon.meta,
          activeRulebookVersion: synced.activeVersion,
          rulebookEvaluation: synced.evaluation,
          payoutHistory: synced.payoutHistory,
          ruleEvents: synced.ruleEvents,
          attestations: synced.attestations,
          reconciliation: {
            counts: recon.counts,
            overlappingChallenges: recon.overlappingChallenges,
            windowStart: recon.windowStart,
            windowEnd: recon.windowEnd,
            reconciledAt: recon.reconciledAt,
          },
        };
      }),
    );

    // Compute aggregated statistics across all user challenges
    const aggregates = calculatePropAggregates(
      items.map((item) => ({
        id: item.id,
        propFirm: item.propFirm,
        currency: item.account?.currency || "USD",
        meta: item.meta,
        evalResult: item.lifecycle,
      }))
    );

    return ok({ items, aggregates });
  } catch (e) {
    console.error("[GET /api/prop-challenges] Error:", e);
    return toApiError(e);
  }
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<{
    accountId?: string;
    name?: string;
    propFirm?: string;
    accountModel?: PropAccountModel;
    stage?: string;
    startingBalanceCents?: number;
    profitTargetCents?: number;
    dailyLossLimitCents?: number;
    dailyLossLimitPct?: number;
    maxDrawdownCents?: number;
    maxDrawdownPct?: number;
    drawdownType?: "static" | "trailing";
    drawdownBasis?: "balance" | "equity";
    minTradingDays?: number;
    maxTradingDays?: number;
    resetTimezone?: string;
    resetHour?: number;
    startDate?: string;
    reconcileExistingHistory?: boolean;
    notes?: string;
    accountCostCents?: number;
    consistencyRuleType?: "single_day_max" | "daily_pnl_consistency" | "none";
    consistencyThresholdPct?: number;
    consistencyAction?: "soft_rule" | "hard_breach";
    customPhaseCount?: number;
    templateSlug?: string | null;
    programName?: string | null;
    currency?: string | null;
    selectedAddonKeys?: string[];
    customTierDailyLossPct?: number | null;
    customTierMaxDrawdownPct?: number | null;
    saverReferenceBasis?: any;
    saverRecoveryCondition?: any;
    customPhases?: any[];
    customRules?: any[];
    customPayoutConfig?: any;
    sourceText?: string | null;
    activateRulebook?: boolean;
  }>(req);

  if (!body) return bad("Invalid JSON payload");
  const {
    accountId,
    name,
    propFirm = "Prop Firm",
    accountModel = "two_step",
    stage = "phase1",
    startingBalanceCents,
    profitTargetCents,
    dailyLossLimitCents,
    dailyLossLimitPct,
    maxDrawdownCents,
    maxDrawdownPct,
    drawdownType = "static",
    drawdownBasis = "balance",
    minTradingDays = 4,
    maxTradingDays,
    resetTimezone = "America/New_York",
    resetHour = 17,
    startDate,
    reconcileExistingHistory = false,
    notes,
    accountCostCents = 54000,
    consistencyRuleType,
    consistencyThresholdPct,
    consistencyAction,
    customPhaseCount,
  } = body;

  if (!accountId) return bad("accountId is required");
  if (!name || !name.trim()) return bad("name is required");
  if (!startingBalanceCents || startingBalanceCents <= 0) {
    return bad("startingBalanceCents must be greater than zero");
  }

  // Verify account belongs to user
  const account = await db.tradingAccount.findFirst({
    where: { id: accountId, userId: user.id },
  });
  if (!account) return bad("Trading account not found or access denied");

  // Safeguard: Check if this account is already linked to another active prop challenge
  const existingActive = await db.propChallenge.findFirst({
    where: {
      userId: user.id,
      accountId,
      status: { in: ["in_progress", "active", "funded", "awaiting_activation"] },
    },
    select: { id: true, name: true, propFirm: true },
  });
  if (existingActive) {
    return bad(
      `Trading account "${account.name}" is already linked to active challenge "${existingActive.name}" (${existingActive.propFirm}). Each challenge requires a dedicated trading account to prevent trade and P&L metric collisions.`
    );
  }

  const normalizedRate = account.consistencyRate != null
    ? (account.consistencyRate > 1 ? Math.round(account.consistencyRate) : Math.round(account.consistencyRate * 100))
    : null;

  // Anchor startDate cleanly without dragging back across unrelated earlier months.
  // If YYYY-MM-DD is provided, align to 00:00 in resetTimezone so all trades on that calendar date count.
  let effectiveStartDate: Date;
  if (startDate) {
    const trimmedStart = String(startDate).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedStart)) {
      const conv = zonedDateTimeToUtc(trimmedStart, "00:00", resetTimezone);
      effectiveStartDate = conv.instant ?? new Date(`${trimmedStart}T00:00:00.000Z`);
    } else {
      const parsed = new Date(trimmedStart);
      if (Number.isNaN(parsed.getTime())) {
        return bad("Invalid startDate format");
      }
      effectiveStartDate = parsed;
    }
  } else if (reconcileExistingHistory) {
    const accountTrades = await db.trade.findMany({
      where: { userId: user.id, accountId, isArchived: false },
      select: {
        id: true,
        status: true,
        isDraft: true,
        tagsJson: true,
        notes: true,
        setupJson: true,
        entryTime: true,
        exitTime: true,
      },
      orderBy: [{ exitTime: "asc" }, { entryTime: "asc" }],
    });
    const firstRealized = accountTrades.find((t) => isRealizedChallengeTrade(t as any));
    const anchor = firstRealized?.exitTime || firstRealized?.entryTime;
    const anchorParts = anchor ? getZonedDateTimeParts(anchor, resetTimezone) : null;
    if (anchorParts) {
      effectiveStartDate = zonedDateTimeToUtc(anchorParts.dateStr, "00:00", resetTimezone).instant ?? new Date(anchor!);
    } else {
      const todayParts = getZonedDateTimeParts(new Date(), resetTimezone);
      effectiveStartDate = todayParts
        ? (zonedDateTimeToUtc(todayParts.dateStr, "00:00", resetTimezone).instant ?? new Date())
        : new Date();
    }
  } else {
    const todayParts = getZonedDateTimeParts(new Date(), resetTimezone);
    if (todayParts) {
      const conv = zonedDateTimeToUtc(todayParts.dateStr, "00:00", resetTimezone);
      effectiveStartDate = conv.instant ?? new Date();
    } else {
      effectiveStartDate = new Date();
    }
  }

  // Generate full lifecycle metadata
  const phases = generateDefaultPhasesForModel(accountModel, {
    startingBalanceCents,
    profitTargetCents,
    dailyLossLimitCents,
    dailyLossLimitPct,
    maxDrawdownCents,
    maxDrawdownPct,
    drawdownType,
    drawdownBasis,
    minTradingDays,
    maxTradingDays,
    consistencyThresholdPct: consistencyThresholdPct ?? normalizedRate,
    consistencyAction,
    startDate: effectiveStartDate.toISOString(),
    customPhaseCount,
  });

  const activePhase = phases[0];

  const serializedNotes = serializePropLifecycleMetadata({
    __format: "alphapips_prop_lifecycle_v2",
    userNotes: notes?.trim() || "",
    accountModel,
    customPhaseCount,
    accountCostCents,
    currentPhaseId: activePhase.id,
    phases,
    violations: [],
    payoutConfig: body.customPayoutConfig
      ? {
          profitSplitPct: body.customPayoutConfig.standardSplitPct ?? 80,
          minPayoutCents: body.customPayoutConfig.minWithdrawalCents ?? 2000,
          waitingPeriodDays: body.customPayoutConfig.payoutCycleLength ?? 10,
          minProfitableDays: body.customPayoutConfig.minQualifyingDays ?? 4,
          withdrawalLimitCents: body.customPayoutConfig.rolling30DayCapCents ?? null,
        }
      : {
          profitSplitPct: 80,
          minPayoutCents: 10000,
          waitingPeriodDays: 14,
          minProfitableDays: 5,
        },
    payouts: [],
    events: [
      {
        id: `event_create_${Date.now()}`,
        timestamp: effectiveStartDate.toISOString(),
        type: "created",
        title: "Challenge Created",
        description: `Purchased and configured as ${accountModel.replace("_", " ")} challenge with ${propFirm.trim()}.`,
      },
    ],
    isFirmDispute: false,
  });

  // Pre-validate template tier/unresolved items if a template is selected with strict activation requested
  if (body.templateSlug && body.activateRulebook === true) {
    await ensureUserRulebookTemplates(user.id);
    const tplRow = await db.propRulebookTemplate.findFirst({
      where: {
        userId: user.id,
        OR: [{ slug: body.templateSlug }, { id: body.templateSlug }],
      },
    });
    if (tplRow) {
      const tpl = serializeTemplateRow(tplRow);
      const previewInst = instantiateRulebookFromTemplate(tpl, {
        accountSizeCents: startingBalanceCents,
        selectedAddonKeys: body.selectedAddonKeys || [],
        customTierDailyLossPct: body.customTierDailyLossPct ?? null,
        customTierMaxDrawdownPct: body.customTierMaxDrawdownPct ?? null,
        saverReferenceBasis: body.saverReferenceBasis,
        saverRecoveryCondition: body.saverRecoveryCondition,
      });
      const unresolvedMaterial = previewInst.unresolvedItems.filter(
        (u) => u.severity === "material" && !u.resolved,
      );
      if (unresolvedMaterial.length > 0 && !body.customRules) {
        return bad(
          `Rulebook cannot silently activate with unresolved material configuration: ${unresolvedMaterial.map((u) => u.title).join("; ")}`,
          { unresolvedItems: unresolvedMaterial },
        );
      }
    }
  }

  const created = await db.$transaction(async (tx) => {
    const ch = await tx.propChallenge.create({
      data: {
        userId: user.id,
        accountId,
        name: name.trim(),
        propFirm: propFirm.trim(),
        programName: body.programName?.trim() || name.trim(),
        accountModel,
        currency: body.currency || account.currency || "USD",
        stage: activePhase.phaseType === "funded" ? "funded" : stage,
        status: activePhase.phaseType === "funded" ? "funded" : "active",
        startingBalanceCents,
        profitTargetCents: activePhase.profitTargetCents,
        dailyLossLimitCents: activePhase.dailyLossLimitCents,
        dailyLossLimitPct: activePhase.dailyLossLimitPct,
        maxDrawdownCents: activePhase.maxDrawdownCents,
        maxDrawdownPct: activePhase.maxDrawdownPct,
        drawdownType: activePhase.drawdownType,
        minTradingDays: activePhase.minTradingDays,
        maxTradingDays: activePhase.maxTradingDays,
        resetTimezone,
        resetHour,
        startDate: effectiveStartDate,
        notes: serializedNotes,
      },
      include: {
        account: {
          select: {
            id: true,
            name: true,
            currency: true,
            startingBalanceCents: true,
            currentBalanceCents: true,
            consistencyRate: true,
          },
        },
      },
    });

    if (body.templateSlug || body.customPhases || body.customRules) {
      const rb = await createRulebookVersionFromTemplate(tx, {
        userId: user.id,
        challengeId: ch.id,
        templateSlug: body.templateSlug ?? null,
        accountSizeCents: startingBalanceCents,
        currency: body.currency || account.currency || "USD",
        selectedAddonKeys: body.selectedAddonKeys || [],
        customTierDailyLossPct: body.customTierDailyLossPct ?? null,
        customTierMaxDrawdownPct: body.customTierMaxDrawdownPct ?? null,
        saverReferenceBasis: body.saverReferenceBasis,
        saverRecoveryCondition: body.saverRecoveryCondition,
        customPhases: body.customPhases,
        customRules: body.customRules,
        customPayoutConfig: body.customPayoutConfig,
        sourceText: body.sourceText ?? null,
      });

      const firstPhase = rb.phases[0];
      if (firstPhase) {
        await tx.propChallenge.update({
          where: { id: ch.id },
          data: {
            profitTargetCents: firstPhase.profitTargetCents,
            dailyLossLimitCents: firstPhase.dailyLossLimitCents,
            dailyLossLimitPct: firstPhase.dailyLossLimitPct,
            maxDrawdownCents: firstPhase.maxDrawdownCents,
            maxDrawdownPct: firstPhase.maxDrawdownPct,
            drawdownType: firstPhase.drawdownType,
            minTradingDays: firstPhase.minProfitableDays,
            maxTradingDays: firstPhase.timeLimitDays,
          },
        });
      }
    }

    return ch;
  });

  // Immediately reconcile pre-existing eligible trades in the challenge window
  const recon = await reconcilePropChallengeFromHistory(user.id, created.id);

  return ok(
    recon
      ? {
          ...created,
          status: recon.nextStatus,
          trailingHighWaterMarkCents: recon.highWaterMarkCents,
          userNotes: recon.meta.userNotes,
          metrics: recon.metrics,
          lifecycle: recon.lifecycle,
          meta: recon.meta,
          rulebookEvaluation: recon.rulebookEvaluation,
          payoutHistory: recon.payoutHistory,
          ruleEvents: recon.ruleEvents,
          attestations: recon.attestations,
          reconciliation: {
            counts: recon.counts,
            eligibleTrades: recon.eligibleTrades,
            excludedTrades: recon.excludedTrades,
            overlappingChallenges: recon.overlappingChallenges,
            windowStart: recon.windowStart,
            windowEnd: recon.windowEnd,
            reconciledAt: recon.reconciledAt,
          },
        }
      : created,
    201,
  );
}
