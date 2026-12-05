import { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth";
import { ok, toApiError } from "@/lib/api";
import { buildDashboardForUser, resolveDashboardRange } from "@/lib/dashboard-service";

export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const url = new URL(req.url);
  const { from, to, preset } = resolveDashboardRange(
    url.searchParams.get("preset"),
    url.searchParams.get("from"),
    url.searchParams.get("to"),
  );
  const accountId = url.searchParams.get("accountId") ?? undefined;

  const payload = await buildDashboardForUser({
    userId: user.id,
    preset,
    from,
    to,
    accountId,
  });

  return ok(payload);
}
