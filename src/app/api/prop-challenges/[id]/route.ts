import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import { evaluateRuleAlerts, persistRuleAlerts } from "@/lib/prop-simulator-engine";
import {
  parsePropLifecycleMetadata,
  serializePropLifecycleMetadata,
  evaluatePropLifecycle,
  transitionToNextPhase,
  recordManualFirmRejection,
  requestPayout,
  type TradeForLifecycle,
  type PropRuleDefinition,
  type PropPhaseSnapshot,
} from "@/lib/prop-lifecycle-engine";
import {
  previewPropChallengeReconciliation,
  reconcilePropChallengeFromHistory,
} from "@/lib/prop-reconciliation";
import { isRealizedChallengeTrade } from "@/lib/prop-firm-engine";
import { zonedDateTimeToUtc } from "@/lib/trading-session";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  try {
    const { id } = await params;
    const recon = await previewPropChallengeReconciliation(user.id, id);
    if (!recon) {
      return notFound("Prop challenge not found");
    }

    const challenge = await db.propChallenge.findUnique({
      where: { id },
      include: { account: true },
    });
    if (!challenge || challenge.userId !== user.id) {
      return notFound("Prop challenge not found");
    }

    const baseTradeSelect = {
      id: true,
      instrumentSymbol: true,
      market: true,
      direction: true,
      entryPriceAvg: true,
      exitPriceAvg: true,
      netPnlCents: true,
      grossPnlCents: true,
      feesCents: true,
      commissionCents: true,
      swapCents: true,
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
        orderBy: { timestamp: "asc" as const },
      },
    };

    const anyDb = db as unknown as Record<string, any>;
    const [trades, rulebookVersions, equitySnapshots] = await Promise.all([
      db.trade
        .findMany({
          where: {
            userId: user.id,
            accountId: challenge.accountId,
            isArchived: false,
          },
          select: {
            ...baseTradeSelect,
            stopPlacedAt: true,
            tradeIdeaId: true,
          },
          orderBy: [{ exitTime: "desc" }, { entryTime: "desc" }],
        })
        .catch(() =>
          db.trade.findMany({
            where: {
              userId: user.id,
              accountId: challenge.accountId,
              isArchived: false,
            },
            select: baseTradeSelect,
            orderBy: [{ exitTime: "desc" }, { entryTime: "desc" }],
          }),
        ),
      typeof anyDb.propChallengeRulebookVersion?.findMany === "function"
        ? anyDb.propChallengeRulebookVersion
            .findMany({
              where: { challengeId: challenge.id, userId: user.id },
              orderBy: { versionNumber: "desc" },
            })
            .catch(() => [])
        : Promise.resolve([]),
      typeof anyDb.accountEquitySnapshot?.findMany === "function"
        ? anyDb.accountEquitySnapshot
            .findMany({
              where: { accountId: challenge.accountId, userId: user.id },
              orderBy: { recordedAt: "desc" },
              take: 50,
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    if (
      recon.nextStatus !== challenge.status ||
      (recon.highWaterMarkCents && recon.highWaterMarkCents !== challenge.trailingHighWaterMarkCents)
    ) {
      await db.propChallenge
        .update({
          where: { id: challenge.id },
          data: {
            status: recon.nextStatus,
            trailingHighWaterMarkCents: recon.highWaterMarkCents,
          },
        })
        .catch(() => null);
    }

    // Automatic Rule Alert Evaluation & Notification Persistence (Feature 73)
    const alerts = evaluateRuleAlerts(challenge.id, recon.metrics);
    if (alerts.length > 0) {
      persistRuleAlerts(user.id, challenge.id, alerts).catch(() => {});
    }

    const accountTotalPnlCents = trades
      .filter((t) => isRealizedChallengeTrade(t as any))
      .reduce((sum, t) => sum + (t.netPnlCents || 0), 0);

    return ok({
      ...challenge,
      account: challenge.account
        ? {
            ...challenge.account,
            currentBalanceCents: (challenge.account.startingBalanceCents ?? 0) + accountTotalPnlCents,
          }
        : challenge.account,
      status: recon.nextStatus,
      userNotes: recon.meta.userNotes,
      metrics: recon.metrics,
      lifecycle: recon.lifecycle,
      meta: recon.meta,
      rules: recon.lifecycle.rules,
      violations: recon.lifecycle.violations,
      warnings: recon.lifecycle.warnings,
      isFirmDispute: recon.lifecycle.isFirmDispute,
      payoutEligibility: recon.lifecycle.payoutEligibility,
      activePhase: recon.lifecycle.activePhase,
      activeRulebookVersion:
        rulebookVersions.find((v: any) => v.isActive) ?? rulebookVersions[0] ?? null,
      rulebookVersions,
      rulebookEvaluation: recon.rulebookEvaluation,
      payoutHistory: recon.payoutHistory ?? [],
      ruleEvents: recon.ruleEvents ?? [],
      attestations: recon.attestations ?? [],
      equitySnapshots,
      trades,
      reconciliation: {
        counts: recon.counts,
        eligibleTrades: recon.eligibleTrades,
        excludedTrades: recon.excludedTrades,
        overlappingChallenges: recon.overlappingChallenges,
        windowStart: recon.windowStart,
        windowEnd: recon.windowEnd,
        reconciledAt: recon.reconciledAt,
        startingBalanceCents: recon.startingBalanceCents,
        reconciledBalanceCents: recon.reconciledBalanceCents,
        netPnlCents: recon.netPnlCents,
        highWaterMarkCents: recon.highWaterMarkCents,
        tradingDaysCount: recon.tradingDaysCount,
      },
    });
  } catch (e) {
    console.error("[GET /api/prop-challenges/[id]] Error:", e);
    return toApiError(e);
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await params;
  const existing = await db.propChallenge.findUnique({
    where: { id },
    include: { account: { include: { trades: true } } },
  });

  if (!existing || existing.userId !== user.id) {
    return notFound("Prop challenge not found");
  }

  const body = await parseJson<any>(req);
  if (!body) return bad("Invalid JSON payload");

  // 0. Action: Explicit Historical Trade Reconciliation
  if (body.action === "reconcile") {
    const recon = await reconcilePropChallengeFromHistory(user.id, id);
    if (!recon) return notFound("Prop challenge not found");
    return ok(recon);
  }

  let lifecycleMeta = parsePropLifecycleMetadata(existing.notes, existing.account?.consistencyRate, {
    startingBalanceCents: existing.startingBalanceCents,
    propFirm: existing.propFirm,
    stage: existing.stage,
    status: existing.status,
    profitTargetCents: existing.profitTargetCents,
    dailyLossLimitCents: existing.dailyLossLimitCents,
    dailyLossLimitPct: existing.dailyLossLimitPct,
    maxDrawdownCents: existing.maxDrawdownCents,
    maxDrawdownPct: existing.maxDrawdownPct,
    drawdownType: existing.drawdownType,
    minTradingDays: existing.minTradingDays,
    maxTradingDays: existing.maxTradingDays,
    startDate: existing.startDate,
  });

  const dbUpdates: any = {};

  // 1. Action: Phase Transition (e.g. from Phase 1 -> Phase 2 -> Funded)
  if (body.action === "transition_phase") {
    const currentPhase = lifecycleMeta.phases.find((p) => p.id === lifecycleMeta.currentPhaseId);
    const trades = (existing.account?.trades || []) as unknown as TradeForLifecycle[];
    const lifecycleEval = evaluatePropLifecycle(
      {
        id: existing.id,
        propFirm: existing.propFirm,
        resetTimezone: existing.resetTimezone,
        resetHour: existing.resetHour,
        startDate: existing.startDate,
        endDate: existing.endDate,
      },
      lifecycleMeta,
      trades
    );

    const passedRulesCount = lifecycleEval.rules.filter((r) => r.status === "passed").length;
    const totalRulesCount = lifecycleEval.rules.length;
    const nowIso = new Date().toISOString();

    const currentSnapshot: PropPhaseSnapshot = {
      phaseId: currentPhase?.id || "phase_1",
      phaseName: currentPhase?.name || "Evaluation Phase",
      sequence: currentPhase?.sequence || 1,
      completedAt: nowIso,
      startingBalanceCents: currentPhase?.startingBalanceCents || existing.startingBalanceCents,
      finalBalanceCents: lifecycleEval.currentBalanceCents,
      finalEquityCents: lifecycleEval.currentEquityCents,
      netProfitCents: lifecycleEval.netProfitCents,
      tradeCount: lifecycleEval.tradeCount,
      winRate: lifecycleEval.winRate,
      profitFactor: lifecycleEval.profitFactor,
      tradingDaysCount: lifecycleEval.tradingDaysCount,
      status: "passed",
      rulesPassedCount: passedRulesCount,
      rulesTotalCount: totalRulesCount,
      rules: currentPhase?.rules ? JSON.parse(JSON.stringify(currentPhase.rules)) : [],
      calculationMethods: {
        drawdownType: (currentPhase?.drawdownType || existing.drawdownType || "trailing") as "static" | "trailing",
        drawdownBasis: (currentPhase?.drawdownBasis || "balance") as "balance" | "equity",
      },
      resetConfig: {
        timezone: existing.resetTimezone || "America/Chicago",
        resetHour: existing.resetHour ?? 17,
      },
      ruleSourceVersion: "alphapips_challenge_meta_v1",
    };

    const { updatedMeta, newPhase, message } = transitionToNextPhase(
      lifecycleMeta,
      body.confirmed !== false,
      {
        policy: body.policy || "carry_forward",
        targetPhaseId: body.targetPhaseId,
        currentSnapshot,
        fundedAccountId: body.fundedAccountId || body.newAccountId,
        fundedAccountName: body.fundedAccountName,
        activationDate: body.activationDate,
      }
    );
    if (!newPhase) {
      return bad(message);
    }
    lifecycleMeta = updatedMeta;

    if (body.fundedAccountId || body.newAccountId) {
      dbUpdates.accountId = body.fundedAccountId || body.newAccountId;
    }

    dbUpdates.name = `${existing.propFirm} ${newPhase.name}`;
    dbUpdates.stage = newPhase.phaseType === "funded" ? "funded" : newPhase.id;
    dbUpdates.status = newPhase.status === "funded" ? "funded" : "active";
    dbUpdates.startingBalanceCents = newPhase.startingBalanceCents;
    dbUpdates.profitTargetCents = newPhase.profitTargetCents;
    dbUpdates.dailyLossLimitCents = newPhase.dailyLossLimitCents;
    dbUpdates.dailyLossLimitPct = newPhase.dailyLossLimitPct;
    dbUpdates.maxDrawdownCents = newPhase.maxDrawdownCents;
    dbUpdates.maxDrawdownPct = newPhase.maxDrawdownPct;
    dbUpdates.drawdownType = newPhase.drawdownType;
    dbUpdates.minTradingDays = newPhase.minTradingDays;
    dbUpdates.maxTradingDays = newPhase.maxTradingDays;
    dbUpdates.startDate = new Date(newPhase.startDate);
  }
  // 2. Action: Record Firm Rejection / Dispute (Hidden rule investigation workflow)
  else if (body.action === "record_firm_rejection") {
    if (!body.firmCommunication || !body.firmCommunication.trim()) {
      return bad("firmCommunication explanation is required");
    }
    lifecycleMeta = recordManualFirmRejection(lifecycleMeta, {
      firmCommunication: body.firmCommunication.trim(),
      undisclosedRuleName: body.undisclosedRuleName?.trim(),
      userVerified: Boolean(body.userVerified),
      date: body.date,
      documents: body.documents,
    });
    dbUpdates.status = "failed";
  }
  // 3. Action: Request Payout (uses Rulebook Payout Engine & Caps + Rolling 30-day Tracking)
  else if (body.action === "request_payout") {
    const requestedGrossCents = Number(body.amountCents);
    if (!requestedGrossCents || requestedGrossCents <= 0) {
      return bad("amountCents must be greater than zero");
    }
    const preview = await previewPropChallengeReconciliation(user.id, existing.id);
    const pd = preview?.rulebookEvaluation?.payoutDashboard;

    if (pd) {
      if (!pd.isFunded) return bad("Only funded challenges can request payouts.");
      if (requestedGrossCents < pd.minWithdrawalCents) {
        return bad(`Requested amount ($${(requestedGrossCents / 100).toFixed(2)}) is below minimum withdrawal ($${(pd.minWithdrawalCents / 100).toFixed(2)}).`);
      }
      if (!pd.qualifyingDaysMet) {
        return bad(`Qualifying profitable days requirement incomplete (${pd.qualifyingDaysCompleted}/${pd.qualifyingDaysRequired}).`);
      }
      if (pd.cappedMaxGrossRequestCents > 0 && requestedGrossCents > pd.cappedMaxGrossRequestCents) {
        return bad(
          `Requested gross ($${(requestedGrossCents / 100).toFixed(2)}) exceeds maximum allowable capped payout ($${(pd.cappedMaxGrossRequestCents / 100).toFixed(2)}) under payout #${pd.payoutNumber} / rolling 30-day caps.`,
        );
      }
    }

    const appliedSplitPct = pd?.effectiveSplitPct ?? lifecycleMeta.payoutConfig.profitSplitPct ?? 80;
    const traderShareCents = Math.round(requestedGrossCents * (appliedSplitPct / 100));
    const firmShareCents = Math.max(0, requestedGrossCents - traderShareCents);

    await db.propChallengePayout.create({
      data: {
        userId: user.id,
        challengeId: existing.id,
        cycleNumber: pd?.cycleNumber ?? 1,
        payoutNumber: pd?.payoutNumber ?? 1,
        status: "requested",
        grossEligibleProfitCents: pd?.grossEligibleProfitCents ?? requestedGrossCents,
        requestedGrossCents,
        appliedSplitPct,
        firmShareCents,
        traderShareCents,
        payoutCapCents: pd?.applicablePayoutCapCents ?? null,
        rollingCapAppliedCents: pd?.rolling30DayCapCents ?? null,
        penaltySplitActive: pd?.penaltySplitActive ?? false,
        qualifyingDaysCount: pd?.qualifyingDaysCompleted ?? 0,
        notes: body.notes || null,
      },
    });

    await db.propRuleEvent.upsert({
      where: {
        challengeId_dedupKey: {
          challengeId: existing.id,
          dedupKey: `payout_request_${pd?.payoutNumber ?? Date.now()}`,
        },
      },
      update: {},
      create: {
        userId: user.id,
        challengeId: existing.id,
        ruleId: "payout_rules",
        ruleKey: "payout_rules",
        ruleName: "Payout Requested",
        phaseId: "funded",
        eventType: "payout_eligible",
        severity: "info",
        dedupKey: `payout_request_${pd?.payoutNumber ?? Date.now()}`,
        recordedValue: `$${(requestedGrossCents / 100).toFixed(2)} (${appliedSplitPct}% split)`,
        thresholdValue: pd?.applicablePayoutCapCents ? `Cap $${(pd.applicablePayoutCapCents / 100).toFixed(2)}` : "Uncapped",
        consequence: `Est. trader payout $${(traderShareCents / 100).toFixed(2)}`,
        isPermanent: false,
        isReversible: true,
        isAutoDetected: false,
        occurredAt: new Date(),
      },
    });

    const { updatedMeta } = requestPayout(lifecycleMeta, requestedGrossCents, body.notes);
    lifecycleMeta = updatedMeta;
  }
  // 4. Action: Update Payout Status (approved, rejected, paid)
  else if (body.action === "update_payout_status") {
    const { payoutId, status, processedAt, notes, transactionRef, rejectionReason } = body;
    if (!payoutId || !status) return bad("payoutId and status are required");

    const dbPayout = await db.propChallengePayout.findFirst({
      where: { id: payoutId, challengeId: existing.id, userId: user.id },
    });
    if (dbPayout) {
      await db.propChallengePayout.update({
        where: { id: dbPayout.id },
        data: {
          status,
          processedAt: processedAt ? new Date(processedAt) : new Date(),
          transactionRef: transactionRef ?? dbPayout.transactionRef,
          notes: notes ?? dbPayout.notes,
          rejectionReason: rejectionReason ?? dbPayout.rejectionReason,
          netPaidCents: status === "paid" ? dbPayout.traderShareCents : dbPayout.netPaidCents,
        },
      });
    }

    lifecycleMeta = {
      ...lifecycleMeta,
      payouts: lifecycleMeta.payouts.map((p) => {
        if (p.id === payoutId) {
          return {
            ...p,
            status,
            processedAt: processedAt || new Date().toISOString(),
            notes: notes ?? p.notes,
            transactionRef: transactionRef ?? p.transactionRef,
          };
        }
        return p;
      }),
    };
  }
  // 4b. Action: Create New Versioned Rulebook Snapshot
  else if (body.action === "update_rulebook") {
    const latest = await db.propChallengeRulebookVersion.findFirst({
      where: { challengeId: existing.id, userId: user.id },
      orderBy: { versionNumber: "desc" },
    });
    const nextVersionNumber = (latest?.versionNumber ?? 0) + 1;
    await db.propChallengeRulebookVersion.updateMany({
      where: { challengeId: existing.id, isActive: true },
      data: { isActive: false },
    });

    const nextPhases = Array.isArray(body.phases)
      ? body.phases
      : latest
        ? JSON.parse(latest.phaseConfigsJson || "[]")
        : [];
    const nextRules = Array.isArray(body.rules)
      ? body.rules
      : latest
        ? JSON.parse(latest.rulesJson || "[]")
        : [];
    const nextPayout = body.payoutConfig && typeof body.payoutConfig === "object"
      ? body.payoutConfig
      : latest
        ? JSON.parse(latest.payoutConfigJson || "{}")
        : {};
    const nextUnresolved = Array.isArray(body.unresolvedItems)
      ? body.unresolvedItems
      : [];

    const hasMaterialUnresolved = nextUnresolved.some((u: any) => u.severity === "material" && !u.resolved);
    const createdVersion = await db.propChallengeRulebookVersion.create({
      data: {
        userId: user.id,
        challengeId: existing.id,
        versionNumber: nextVersionNumber,
        templateId: latest?.templateId ?? null,
        templateSlug: latest?.templateSlug ?? null,
        propFirm: typeof body.propFirm === "string" ? body.propFirm : (latest?.propFirm || existing.propFirm),
        programName: typeof body.programName === "string" ? body.programName : (latest?.programName || existing.name),
        accountSizeCents: existing.startingBalanceCents,
        currency: existing.currency || "USD",
        accountModel: existing.accountModel || "two_step",
        selectedAddonsJson: JSON.stringify(Array.isArray(body.selectedAddonKeys) ? body.selectedAddonKeys : []),
        phaseConfigsJson: JSON.stringify(nextPhases),
        rulesJson: JSON.stringify(nextRules),
        payoutConfigJson: JSON.stringify(nextPayout),
        unresolvedItemsJson: JSON.stringify(nextUnresolved),
        sourceLabel: body.sourceLabel || latest?.sourceLabel || "Edited Challenge Rulebook",
        sourceText: typeof body.sourceText === "string" ? body.sourceText : latest?.sourceText ?? null,
        lastReviewedAt: new Date(),
        isActive: true,
        changeReason: body.changeReason || `Edited rulebook rules -> Version v${nextVersionNumber}`,
      },
    });
    dbUpdates.activeRulebookVersionId = createdVersion.id;
    dbUpdates.rulebookStatus = hasMaterialUnresolved ? "needs_confirmation" : "active";

    if (nextPhases[0]) {
      const p0 = nextPhases[0];
      if (p0.profitTargetCents !== undefined) dbUpdates.profitTargetCents = p0.profitTargetCents;
      if (p0.dailyLossLimitCents !== undefined) dbUpdates.dailyLossLimitCents = p0.dailyLossLimitCents;
      if (p0.maxDrawdownCents !== undefined) dbUpdates.maxDrawdownCents = p0.maxDrawdownCents;
      if (p0.drawdownType) dbUpdates.drawdownType = p0.drawdownType;
    }
  }
  // 4c. Action: Manual Compliance Attestation
  else if (body.action === "attest_compliance") {
    const { ruleId, ruleKey, status, notes, evidenceUrl, evidenceNote } = body;
    if (!ruleId || !ruleKey || !status) {
      return bad("ruleId, ruleKey, and status are required");
    }
    await db.propComplianceAttestation.upsert({
      where: { challengeId_ruleId: { challengeId: existing.id, ruleId: String(ruleId) } },
      update: {
        status: String(status),
        notes: notes ?? null,
        evidenceUrl: evidenceUrl ?? null,
        evidenceNote: evidenceNote ?? null,
        attestedAt: new Date(),
      },
      create: {
        userId: user.id,
        challengeId: existing.id,
        ruleId: String(ruleId),
        ruleKey: String(ruleKey),
        status: String(status),
        notes: notes ?? null,
        evidenceUrl: evidenceUrl ?? null,
        evidenceNote: evidenceNote ?? null,
      },
    });
    await db.propRuleEvent.upsert({
      where: {
        challengeId_dedupKey: {
          challengeId: existing.id,
          dedupKey: `attestation_${ruleId}`,
        },
      },
      update: {
        recordedValue: String(status),
        consequence: notes || "Manual compliance updated",
        occurredAt: new Date(),
      },
      create: {
        userId: user.id,
        challengeId: existing.id,
        ruleId: String(ruleId),
        ruleKey: String(ruleKey),
        ruleName: body.ruleName || String(ruleKey),
        eventType: "informational",
        severity: status === "violation_confirmed" ? "hard_breach" : "info",
        dedupKey: `attestation_${ruleId}`,
        recordedValue: String(status),
        thresholdValue: "Manual Compliance Log",
        consequence: notes || "User attested compliance status",
        isPermanent: false,
        isReversible: true,
        isAutoDetected: false,
        occurredAt: new Date(),
      },
    });
  }
  // 4d. Action: Record Verified Equity & Open Volume Telemetry Snapshot
  else if (body.action === "record_equity_snapshot") {
    const balanceCents = Number(body.balanceCents);
    const equityCents = Number(body.equityCents);
    if (!Number.isFinite(balanceCents) || !Number.isFinite(equityCents)) {
      return bad("balanceCents and equityCents are required");
    }
    await db.accountEquitySnapshot.create({
      data: {
        userId: user.id,
        accountId: existing.accountId,
        recordedAt: body.recordedAt ? new Date(body.recordedAt) : new Date(),
        balanceCents: Math.round(balanceCents),
        equityCents: Math.round(equityCents),
        floatingPnlCents: Math.round(equityCents - balanceCents),
        openVolumeLots: body.openVolumeLots != null ? Number(body.openVolumeLots) : null,
        openPositionsCount: body.openPositionsCount != null ? Number(body.openPositionsCount) : null,
        source: body.source || "manual",
        isVerified: true,
        notes: body.notes ?? null,
      },
    });
  }
  // 5. Action: Update Specific Rule in Active Phase
  else if (body.action === "update_rule") {
    const { ruleId, ruleUpdate } = body;
    if (!ruleId || !ruleUpdate) return bad("ruleId and ruleUpdate are required");
    lifecycleMeta = {
      ...lifecycleMeta,
      phases: lifecycleMeta.phases.map((ph) => {
        if (ph.id === lifecycleMeta.currentPhaseId) {
          return {
            ...ph,
            rules: ph.rules.map((r) => (r.id === ruleId ? { ...r, ...ruleUpdate, lastEvaluatedAt: new Date().toISOString() } : r)),
          };
        }
        return ph;
      }),
    };
  }
  // 6. Action: Add Custom Rule to Active Phase
  else if (body.action === "add_rule") {
    const newRule: PropRuleDefinition = {
      id: `rule_custom_${Date.now()}`,
      ruleKey: body.ruleKey || `custom_${Date.now()}`,
      category: body.category || "custom",
      name: body.name || "Custom Firm Rule",
      description: body.description || "",
      ruleSource: "manual_custom",
      config: body.config || {},
      calculationMethod: body.calculationMethod || "Manual firm compliance verification",
      status: body.status || "unverified",
      lastEvaluatedAt: new Date().toISOString(),
    };
    lifecycleMeta = {
      ...lifecycleMeta,
      phases: lifecycleMeta.phases.map((ph) => {
        if (ph.id === lifecycleMeta.currentPhaseId) {
          return { ...ph, rules: [...ph.rules, newRule] };
        }
        return ph;
      }),
    };
  }
  // 7. Direct Property Updates
  else {
    const standardFields = [
      "name",
      "propFirm",
      "stage",
      "status",
      "startingBalanceCents",
      "profitTargetCents",
      "dailyLossLimitCents",
      "dailyLossLimitPct",
      "maxDrawdownCents",
      "maxDrawdownPct",
      "drawdownType",
      "minTradingDays",
      "maxTradingDays",
      "resetTimezone",
      "resetHour",
      "startDate",
      "endDate",
    ];

    const targetTimezone = String(body.resetTimezone ?? existing.resetTimezone ?? "America/New_York");
    for (const field of standardFields) {
      if (body[field] !== undefined) {
        if (field === "startDate" || field === "endDate") {
          const rawVal = body[field];
          if (!rawVal) {
            dbUpdates[field] = null;
          } else {
            const strVal = String(rawVal).trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(strVal)) {
              const conv = zonedDateTimeToUtc(
                strVal,
                field === "endDate" ? "23:59" : "00:00",
                targetTimezone,
              );
              dbUpdates[field] = conv.instant ?? new Date(strVal);
            } else {
              dbUpdates[field] = new Date(strVal);
            }
          }
        } else {
          dbUpdates[field] = body[field];
        }
      }
    }

    if (body.accountId && body.accountId !== existing.accountId) {
      const targetAccount = await db.tradingAccount.findFirst({
        where: { id: body.accountId, userId: user.id },
      });
      if (!targetAccount) {
        return bad("Target trading account not found or access denied");
      }
      const conflicting = await db.propChallenge.findFirst({
        where: {
          userId: user.id,
          accountId: body.accountId,
          id: { not: existing.id },
          status: { in: ["in_progress", "active", "funded", "awaiting_activation"] },
        },
      });
      if (conflicting) {
        return bad(`Account "${targetAccount.name}" is already linked to active challenge "${conflicting.name}".`);
      }
      dbUpdates.accountId = body.accountId;
    }

    if (body.accountModel) {
      lifecycleMeta.accountModel = body.accountModel;
    }
    if (body.userNotes !== undefined) {
      lifecycleMeta.userNotes = String(body.userNotes);
    }
    if (body.accountCostCents !== undefined) {
      lifecycleMeta.accountCostCents = Number(body.accountCostCents);
    }
    if (body.payoutConfig) {
      lifecycleMeta.payoutConfig = { ...lifecycleMeta.payoutConfig, ...body.payoutConfig };
    }
    if (body.phases && Array.isArray(body.phases)) {
      lifecycleMeta.phases = body.phases;
    }
  }

  // Persist updated serialized metadata to notes
  dbUpdates.notes = serializePropLifecycleMetadata(lifecycleMeta);

  const updated = await db.propChallenge.update({
    where: { id },
    data: dbUpdates,
    include: { account: true },
  });

  // Immediately re-reconcile from trade history whenever challenge config/window changes
  const recon = await reconcilePropChallengeFromHistory(user.id, updated.id);
  return ok(
    recon
      ? {
          ...updated,
          status: recon.nextStatus,
          trailingHighWaterMarkCents: recon.highWaterMarkCents,
          metrics: recon.metrics,
          lifecycle: recon.lifecycle,
          meta: recon.meta,
          rulebookEvaluation: recon.rulebookEvaluation,
          payoutHistory: recon.payoutHistory ?? [],
          ruleEvents: recon.ruleEvents ?? [],
          attestations: recon.attestations ?? [],
          reconciliation: {
            counts: recon.counts,
            overlappingChallenges: recon.overlappingChallenges,
            windowStart: recon.windowStart,
            windowEnd: recon.windowEnd,
            reconciledAt: recon.reconciledAt,
          },
        }
      : updated,
  );
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await params;
  const existing = await db.propChallenge.findUnique({
    where: { id },
  });

  if (!existing || existing.userId !== user.id) {
    return notFound("Prop challenge not found");
  }

  await db.propChallenge.delete({
    where: { id },
  });

  return ok({ success: true });
}
