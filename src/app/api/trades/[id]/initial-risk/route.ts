import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import {
  applyHistoricalInitialRiskCorrection,
  assessTradeHistoricalRisk,
  previewHistoricalStopRisk,
  type HistoricalStopPreview,
} from "@/lib/initial-risk-repair";
import { parseTradeProvenance } from "@/lib/instrument-bridge";

const CorrectionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("confirm_planned_stop"),
  }),
  z.object({
    mode: z.literal("actual_stop_price"),
    initialStopPrice: z.string().min(1),
  }),
  z.object({
    mode: z.literal("manual_initial_risk"),
    manualInitialRiskCents: z.number().int().positive(),
  }),
]);

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await params;
  const trade = await db.trade.findFirst({
    where: { id, userId: user.id },
    include: {
      executions: { orderBy: { seq: "asc" } },
      account: { select: { id: true, currency: true } },
    },
  });
  if (!trade) return notFound("Trade not found");

  const assessment = await assessTradeHistoricalRisk(user.id, trade as any);

  const url = new URL(req.url);
  const stopParam = url.searchParams.get("stopPrice");
  let stopPreview: HistoricalStopPreview | null = null;
  let stopPreviewError: string | null = null;
  if (stopParam && stopParam.trim() !== "") {
    const prov = parseTradeProvenance(trade as any);
    const res = await previewHistoricalStopRisk({
      userId: user.id,
      direction: trade.direction,
      instrumentSymbol: trade.instrumentSymbol,
      accountCurrency: trade.account?.currency || "USD",
      actualEntryPrice: assessment.actualEntryPrice,
      actualQuantity: assessment.actualQuantity,
      initialStopPrice: stopParam.trim(),
      netPnlCents: trade.netPnlCents,
      plannedEntryPrice: trade.plannedEntryPrice ?? null,
      plannedStopPrice: trade.plannedStopPrice ?? null,
      plannedQuantity: assessment.plannedQuantity,
      storedFxRate: prov.economics?.fxRateUsed ?? null,
    });
    if (res.ok) stopPreview = res.preview;
    else stopPreviewError = res.error;
  }

  return ok({
    assessment,
    stopPreview,
    stopPreviewError,
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await params;
  const raw = await parseJson<unknown>(req);
  const parsed = CorrectionSchema.safeParse(raw);
  if (!parsed.success) {
    return bad("Invalid historical risk correction payload", parsed.error.flatten());
  }

  const result = await applyHistoricalInitialRiskCorrection(user.id, id, parsed.data);
  if (!result.ok) {
    if (result.status === 404) return notFound(result.error);
    return bad(result.error);
  }

  const updatedTrade = await db.trade.findFirst({
    where: { id, userId: user.id },
    include: {
      executions: { orderBy: { seq: "asc" } },
      targets: { orderBy: { createdAt: "asc" } },
      account: true,
      instrument: true,
      strategy: { include: { versions: { orderBy: { effectiveDate: "desc" } } } },
      strategyVersion: true,
      checklistVersion: { include: { checklist: true } },
      checklistEvaluations: {
        include: {
          checklistVersion: { include: { checklist: true } },
          strategyVersion: true,
        },
        orderBy: { evaluatedAt: "desc" },
      },
      media: { include: { annotations: true }, orderBy: { createdAt: "asc" } },
    },
  });

  return ok({
    ok: true,
    snapshot: result.snapshot,
    actualR: result.actualR,
    trade: updatedTrade,
  });
}
