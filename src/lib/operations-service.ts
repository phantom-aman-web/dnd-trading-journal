import { db } from "@/lib/db";
import type { ServerOperationInput } from "@/lib/background-ops-store";

/**
 * Fetches active + recent durable background operations from Postgres so
 * long-running tasks survive navigation and hard refreshes across AlphaPips.
 */
export async function getDurableOperationsForUser(userId: string): Promise<{
  operations: ServerOperationInput[];
  activeCount: number;
}> {
  const recentWindow = new Date(Date.now() - 45 * 60_000); // last 45m for completed/failed

  const [backfills, calendarBatches, brokerImports] = await Promise.all([
    db.mt5BackfillRun.findMany({
      where: {
        userId,
        OR: [
          { status: { in: ["queued", "running"] } },
          { updatedAt: { gte: recentWindow } },
        ],
      },
      orderBy: { startedAt: "desc" },
      take: 8,
      select: {
        id: true,
        rangePreset: true,
        status: true,
        windowsTotal: true,
        windowsCompleted: true,
        recordsDiscovered: true,
        tradesReconstructed: true,
        errorSummary: true,
        startedAt: true,
        updatedAt: true,
        connection: {
          select: {
            brokerCompany: true,
            accountLogin: true,
            accountName: true,
          },
        },
      },
    }),
    db.economicCalendarImportBatch.findMany({
      where: {
        userId,
        OR: [
          { status: { in: ["queued", "validating", "processing"] } },
          { updatedAt: { gte: recentWindow }, status: { in: ["completed", "completed_with_warnings", "failed"] } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: {
        id: true,
        filename: true,
        title: true,
        status: true,
        stage: true,
        progressPct: true,
        processedCount: true,
        totalCount: true,
        importedCount: true,
        resultSummary: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    db.import.findMany({
      where: {
        userId,
        OR: [
          { status: { in: ["uploaded", "mapped", "previewed", "validated"] } },
          { createdAt: { gte: recentWindow } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        filename: true,
        source: true,
        status: true,
        rowCount: true,
        createdAt: true,
      },
    }),
  ]);

  const ops: ServerOperationInput[] = [];

  for (const b of backfills) {
    const connLabel = b.connection?.accountName || (b.connection ? `#${b.connection.accountLogin}` : "MT5");
    const status =
      b.status === "queued"
        ? "queued"
        : b.status === "running"
          ? "running"
          : b.status === "failed" || b.status === "interrupted" || b.status === "cancelled"
            ? "failed"
            : "completed";
    const hasTotal = (b.windowsTotal ?? 0) > 0;
    const pct = hasTotal
      ? Math.min(100, Math.round(((b.windowsCompleted ?? 0) / b.windowsTotal) * 100))
      : status === "completed"
        ? 100
        : null;

    ops.push({
      id: `mt5_backfill:${b.id}`,
      kind: "mt5_backfill",
      label: `MT5 Backfill (${b.rangePreset.toUpperCase()} · ${connLabel})`,
      status,
      detail:
        status === "queued"
          ? "Queued for terminal worker…"
          : status === "running"
            ? hasTotal
              ? `Window ${b.windowsCompleted}/${b.windowsTotal} · ${b.recordsDiscovered} records`
              : `${b.recordsDiscovered} records discovered…`
            : status === "completed"
              ? `${b.tradesReconstructed} trade(s) reconstructed (${b.recordsDiscovered} records)`
              : b.errorSummary || "Backfill interrupted",
      progressPct: pct,
      processedCount: b.windowsCompleted ?? undefined,
      totalCount: hasTotal ? b.windowsTotal : undefined,
      targetView: "settings",
      targetParams: { tab: "mt5", mt5Section: "diagnostics" },
      startedAt: b.startedAt.toISOString(),
      updatedAt: b.updatedAt.toISOString(),
      errorMessage: status === "failed" ? b.errorSummary || "Backfill did not complete." : undefined,
    });
  }

  for (const cal of calendarBatches) {
    const isRunning = cal.status === "validating" || cal.status === "processing";
    const isQueued = cal.status === "queued";
    const isFailed = cal.status === "failed";
    const status = isQueued ? "queued" : isRunning ? "running" : isFailed ? "failed" : "completed";
    const hasTotal = (cal.totalCount ?? 0) > 0;
    ops.push({
      id: `cal_import:${cal.id}`,
      kind: "calendar_import",
      label: `Calendar Import (${cal.filename || cal.title || "JSON"})`,
      status,
      detail:
        isQueued
          ? "Queued…"
          : isRunning
            ? hasTotal
              ? `${cal.processedCount ?? 0}/${cal.totalCount} events (${cal.progressPct ?? 0}%)`
              : `${cal.stage?.replace(/_/g, " ") || "Processing…"}`
            : isFailed
              ? cal.resultSummary || "Import failed"
              : cal.resultSummary || `${cal.importedCount ?? 0} event(s) imported`,
      progressPct: hasTotal ? cal.progressPct ?? null : status === "completed" ? 100 : null,
      processedCount: cal.processedCount ?? undefined,
      totalCount: hasTotal ? cal.totalCount : undefined,
      targetView: "calendar",
      startedAt: cal.createdAt.toISOString(),
      updatedAt: cal.updatedAt.toISOString(),
      errorMessage: isFailed ? cal.resultSummary || "Calendar import failed." : undefined,
    });
  }

  for (const imp of brokerImports) {
    const status =
      imp.status === "failed"
        ? "failed"
        : imp.status === "imported"
          ? "completed"
          : "running";
    ops.push({
      id: `broker_import:${imp.id}`,
      kind: "broker_import",
      label: `Broker Import (${imp.filename})`,
      status,
      detail:
        status === "completed"
          ? `${imp.rowCount} row(s) processed`
          : status === "failed"
            ? "Import validation failed"
            : `Stage: ${imp.status} (${imp.rowCount} rows)`,
      progressPct: status === "completed" ? 100 : null,
      targetView: "backup",
      startedAt: imp.createdAt.toISOString(),
      updatedAt: imp.createdAt.toISOString(),
    });
  }

  ops.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const activeCount = ops.filter((o) => o.status === "queued" || o.status === "running").length;
  return { operations: ops.slice(0, 15), activeCount };
}
