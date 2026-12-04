import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import { invalidateCache } from "@/lib/server-cache";
import { normalizeSymbol } from "@/lib/instrument-catalog";
import { reconcilePropChallengesForAccount } from "@/lib/prop-reconciliation";
import { confirmMt5AccountMapping, getMt5OverviewForUser } from "@/lib/mt5/service";
import { resolveManualMatchCandidate } from "@/lib/mt5/trade-reconstructor";
import { isMt5SimulationAllowed, runMt5SimulationScenario } from "@/lib/mt5/simulator";

export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  try {
    const overview = await getMt5OverviewForUser(user.id);
    return ok({
      ...overview,
      simulationAllowed: isMt5SimulationAllowed(),
      readOnlyGuarantee: true,
    });
  } catch (e) {
    console.error("[GET /api/mt5/overview] Error:", e);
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

  const body = await parseJson<any>(req);
  if (!body) return bad("Invalid JSON body");

  try {
    if (body.action === "confirm_mapping") {
      if (!body.connectionId || !body.accountId) {
        return bad("connectionId and accountId are required.");
      }
      const updated = await confirmMt5AccountMapping({
        userId: user.id,
        connectionId: String(body.connectionId),
        accountId: String(body.accountId),
        confirmAccountSwitch: Boolean(body.confirmAccountSwitch),
      });
      return ok({ connection: updated });
    }

    if (body.action === "resolve_manual_match") {
      if (!body.linkId || (body.decision !== "link" && body.decision !== "keep_separate")) {
        return bad("linkId and decision ('link' | 'keep_separate') are required.");
      }
      const res = await resolveManualMatchCandidate({
        userId: user.id,
        linkId: String(body.linkId),
        decision: body.decision,
      });
      invalidateCache(`trades:${user.id}`);
      invalidateCache(`accounts:${user.id}`);
      invalidateCache(`dashboard:${user.id}`);
      return ok(res);
    }

    if (body.action === "map_symbol") {
      if (!body.specId || !body.canonicalSymbol) {
        return bad("specId and canonicalSymbol are required.");
      }
      const spec = await db.mt5SymbolSpec.findFirst({
        where: { id: String(body.specId), userId: user.id },
      });
      if (!spec) return bad("Broker symbol spec not found.");

      const targetSym = normalizeSymbol(String(body.canonicalSymbol));
      const userInstr = await db.instrument.findFirst({
        where: { userId: user.id, symbol: targetSym },
      });

      const updated = await db.mt5SymbolSpec.update({
        where: { id: spec.id },
        data: {
          canonicalSymbol: targetSym,
          canonicalInstrumentId: userInstr?.id ?? null,
          mappingConfidence: "user_mapped",
          mappingVerifiedByUser: true,
          lastVerifiedAt: new Date(),
        },
      });
      return ok({ spec: updated });
    }

    if (body.action === "trigger_backfill") {
      if (!body.connectionId) return bad("connectionId is required.");
      const conn = await db.mt5TerminalConnection.findFirst({
        where: { id: String(body.connectionId), userId: user.id },
      });
      if (!conn) return bad("Connection not found.");

      const rangePreset = body.rangePreset || conn.backfillRange || "90d";
      const days =
        rangePreset === "30d"
          ? 30
          : rangePreset === "90d"
            ? 90
            : rangePreset === "180d"
              ? 180
              : rangePreset === "365d"
                ? 365
                : null;
      const fromDateUtc =
        body.fromDateUtc
          ? new Date(body.fromDateUtc)
          : days
            ? new Date(Date.now() - days * 86_400_000)
            : null;
      const toDateUtc = body.toDateUtc ? new Date(body.toDateUtc) : new Date();

      const run = await db.mt5BackfillRun.create({
        data: {
          userId: user.id,
          connectionId: conn.id,
          rangePreset,
          fromDateUtc,
          toDateUtc,
          status: "queued",
        },
      });

      await db.mt5TerminalConnection.update({
        where: { id: conn.id },
        data: { backfillRange: rangePreset },
      });

      return ok({ backfillRun: run }, 201);
    }

    if (body.action === "reconcile_challenges") {
      if (!body.accountId) return bad("accountId is required.");
      const account = await db.tradingAccount.findFirst({
        where: { id: String(body.accountId), userId: user.id },
      });
      if (!account) return bad("Account not found.");
      const res = await reconcilePropChallengesForAccount(user.id, account.id);
      return ok({ reconciledCount: res.length });
    }

    if (body.action === "run_simulation") {
      if (!isMt5SimulationAllowed()) {
        return Response.json(
          { error: "Synthetic MT5 simulator is disabled in live production." },
          { status: 403 },
        );
      }
      const res = await runMt5SimulationScenario({
        userId: user.id,
        action: body.scenario,
        terminalLabel: body.terminalLabel,
        brokerCompany: body.brokerCompany,
        serverName: body.serverName,
        accountLogin: body.accountLogin,
        accountId: body.accountId,
        connectionId: body.connectionId,
        startingBalanceCents: body.startingBalanceCents,
      });
      return ok(res);
    }

    return bad("Unsupported MT5 overview action.");
  } catch (err) {
    return bad(err instanceof Error ? err.message : "MT5 action failed.");
  }
}
