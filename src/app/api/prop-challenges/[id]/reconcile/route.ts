import { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth";
import { ok, notFound, toApiError } from "@/lib/api";
import {
  previewPropChallengeReconciliation,
  reconcilePropChallengeFromHistory,
} from "@/lib/prop-reconciliation";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await params;
  const preview = await previewPropChallengeReconciliation(user.id, id);
  if (!preview) {
    return notFound("Prop challenge not found");
  }

  return ok(preview);
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const { id } = await params;
  const result = await reconcilePropChallengeFromHistory(user.id, id);
  if (!result) {
    return notFound("Prop challenge not found");
  }

  return ok(result);
}
