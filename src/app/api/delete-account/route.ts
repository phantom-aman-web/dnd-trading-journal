import { NextRequest } from "next/server";
import { requireUser, clearSessionCookie } from "@/lib/auth";
import { ok, toApiError } from "@/lib/api";
import { deleteUserAccountData } from "@/lib/user-data-deletion";

/**
 * DELETE /api/delete-account
 *
 * Permanently deletes the user's entire account — the User record, all
 * trades, strategies, accounts, media, stored files, Telegram credentials,
 * Economic Calendar imports, settings, and legal consent records.
 */
export async function DELETE(_req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const result = await deleteUserAccountData(user.id);
  await clearSessionCookie();

  return ok(result);
}
