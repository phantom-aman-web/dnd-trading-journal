import { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth";
import { ok, toApiError } from "@/lib/api";
import {
  clearUserWorkspaceData,
  retryPendingStorageCleanup,
  verifyUserWorkspaceCleared,
} from "@/lib/user-data-deletion";

/**
 * GET /api/clear-data
 * Returns current workspace clearance verification status and any pending file cleanups.
 */
export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const verification = await verifyUserWorkspaceCleared(user.id);
  return ok(verification);
}

/**
 * DELETE /api/clear-data
 *
 * Permanently deletes ALL user-owned workspace application data and stored files
 * while preserving the User authentication identity and LegalAcceptance records.
 * Verifies zero remaining workspace records and tracks any failed storage cleanup.
 */
export async function DELETE(_req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const result = await clearUserWorkspaceData(user.id);
  return ok({
    cleared: result.verified,
    partial: !result.verified,
    ...result,
  });
}

/**
 * POST /api/clear-data
 * Retries any previously failed storage cleanup objects for the authenticated user.
 */
export async function POST() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const retryResult = await retryPendingStorageCleanup(user.id);
  return ok({
    cleared: retryResult.verified,
    ...retryResult,
  });
}
