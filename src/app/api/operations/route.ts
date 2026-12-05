import { requireUser } from "@/lib/auth";
import { ok, toApiError } from "@/lib/api";
import { getDurableOperationsForUser } from "@/lib/operations-service";

export const dynamic = "force-dynamic";

export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const result = await getDurableOperationsForUser(user.id);
  return ok(result);
}
