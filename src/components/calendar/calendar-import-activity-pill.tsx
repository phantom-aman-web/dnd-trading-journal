"use client";

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNav } from "@/lib/nav-store";
import { Loader2, CalendarDays } from "lucide-react";
import { toast } from "sonner";

/**
 * Unobtrusive TopBar indicator showing live progress for active asynchronous Economic Calendar JSON imports
 * while the user navigates freely across Dashboard, Trades Log, Analytics, or any other page.
 */
export function CalendarImportActivityPill() {
  const { navigate } = useNav();
  const qc = useQueryClient();
  const prevActiveIdsRef = useRef<Set<string>>(new Set());

  const { data } = useQuery({
    queryKey: ["economic-calendar-active-jobs"],
    queryFn: async () => {
      const res = await fetch("/api/economic-calendar/batches?activeOnly=1", {
        cache: "no-store",
      });
      if (!res.ok) return { batches: [], activeCount: 0 };
      return res.json();
    },
    refetchInterval: (query: any) => {
      const activeCount = query.state.data?.activeCount ?? 0;
      return activeCount > 0 ? 2000 : false;
    },
  });

  const activeBatches: any[] = data?.batches ?? [];
  const activeIds = new Set(activeBatches.map((b) => String(b.id)));

  useEffect(() => {
    const prevIds = prevActiveIdsRef.current;
    let finishedAny = false;
    for (const oldId of prevIds) {
      if (!activeIds.has(oldId)) {
        finishedAny = true;
      }
    }
    prevActiveIdsRef.current = activeIds;

    if (finishedAny) {
      void qc.invalidateQueries({ queryKey: ["economic-calendar-batches"] });
      void qc.invalidateQueries({ queryKey: ["economic-calendar-events"] });
      void qc.invalidateQueries({ queryKey: ["telegram-news-alerts-status"] });
      toast.success("Economic Calendar JSON import finished.");
    }
  }, [activeBatches.length, qc]); // eslint-disable-line react-hooks/exhaustive-deps

  if (activeBatches.length === 0) return null;

  const primary = activeBatches[0];
  const pct = typeof primary.progressPct === "number" ? primary.progressPct : 0;

  return (
    <button
      type="button"
      onClick={() => navigate("calendar")}
      className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-primary/30 bg-primary/10 text-primary text-xs font-medium hover:bg-primary/15 transition-colors shrink-0"
      title={`Background import: ${primary.filename || "Calendar JSON"} (${pct}%) — Click to view Economic Calendar`}
    >
      <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
      <CalendarDays className="h-3.5 w-3.5 shrink-0 hidden md:block" />
      <span className="font-mono">
        Importing {primary.processedCount ?? 0}/{primary.totalCount ?? 0} ({pct}%)
      </span>
    </button>
  );
}
