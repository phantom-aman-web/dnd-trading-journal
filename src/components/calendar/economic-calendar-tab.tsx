"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  Bell,
  CalendarDays,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  FileJson,
  Globe,
  History,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  ECONOMIC_TIMEZONES,
  SUPPORTED_CURRENCIES,
  addCalendarDays,
  computeDefaultExpandedDays,
  formatWeekRangeLabel,
  getCurrentWeekContext,
  getWeekStartMonday,
  groupEventsIntoWeekAgenda,
  type VerifiedEconomicEvent,
  type WeekDayGroup,
} from "@/lib/economic-calendar";
import { EconomicCalendarJsonImporter } from "./economic-calendar-json-importer";
import { toast } from "sonner";
import { useNav } from "@/lib/nav-store";

interface EnrichedEconomicEvent extends VerifiedEconomicEvent {
  displayDate?: string;
  displayTime?: string;
  sourceTimestamp?: string | null;
  sourceOffset?: string | null;
}

const VIEW_STATE_STORAGE_KEY = "alphapips-ecocal-view-state";

const STAGE_LABELS: Record<string, string> = {
  queued: "Queued for processing",
  file_received: "File received",
  validating_json: "Validating JSON structure",
  validating_events: "Validating economic event records",
  normalizing_timezones: "Normalizing timestamps & timezones",
  checking_duplicates: "Checking for duplicate events",
  importing_events: "Importing valid events",
  finalizing: "Finalizing calendar import",
  completed: "Completed",
  completed_with_warnings: "Completed with warnings",
  failed: "Failed",
};

function formatStageLabel(batch: any): string {
  if (batch.stage === "importing_events" && batch.totalCount > 0) {
    return `Importing ${batch.processedCount ?? 0} of ${batch.totalCount} events`;
  }
  return STAGE_LABELS[batch.stage] || batch.stage || batch.status;
}

async function fetchConfirmedEvents(params: { timezone?: string }) {
  const qs = new URLSearchParams();
  if (params.timezone) qs.set("timezone", params.timezone);
  const res = await fetch(`/api/economic-calendar/events?${qs.toString()}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    return {
      events: [],
      totalStoredCount: 0,
      websiteTimezone: "UTC",
      effectiveTimezone: "UTC",
    };
  }
  return res.json();
}

async function fetchImportBatches() {
  const res = await fetch("/api/economic-calendar/batches", { cache: "no-store" });
  if (!res.ok) return { batches: [], activeCount: 0, websiteTimezone: "UTC" };
  return res.json();
}

async function fetchNewsAlertStatus() {
  const res = await fetch("/api/telegram/news-alerts", { cache: "no-store" });
  if (!res.ok) return null;
  return res.json();
}

export function EconomicCalendarTab() {
  const qc = useQueryClient();
  const { navigate } = useNav();
  const confirm = useConfirm();

  const [currencyFilter, setCurrencyFilter] = useState<string>("all");
  const [impactFilter, setImpactFilter] = useState<string>("all");
  const [selectedTz, setSelectedTz] = useState<string>("WebsiteDefault");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [jumpDate, setJumpDate] = useState<string>("");

  const [isAutoCurrentWeek, setIsAutoCurrentWeek] = useState<boolean>(true);
  const [manualWeekStart, setManualWeekStart] = useState<string | null>(null);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const [viewStateHydrated, setViewStateHydrated] = useState<boolean>(false);

  const [importerOpen, setImporterOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  const prevActiveJobStatusRef = useRef<Record<string, string>>({});
  const lastDefaultExpandKeyRef = useRef<string>("");

  // Hydrate persisted navigation/expand state across in-session navigation
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(VIEW_STATE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          selectedTz?: string;
          isAutoCurrentWeek?: boolean;
          manualWeekStart?: string | null;
          expandedDays?: Record<string, boolean>;
        };
        if (typeof parsed.selectedTz === "string" && parsed.selectedTz) {
          setSelectedTz(parsed.selectedTz);
        }
        if (typeof parsed.isAutoCurrentWeek === "boolean") {
          setIsAutoCurrentWeek(parsed.isAutoCurrentWeek);
        }
        if (typeof parsed.manualWeekStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.manualWeekStart)) {
          setManualWeekStart(parsed.manualWeekStart);
        }
        if (parsed.expandedDays && typeof parsed.expandedDays === "object") {
          setExpandedDays(parsed.expandedDays);
        }
      }
    } catch {
      // ignore corrupted sessionStorage
    } finally {
      setViewStateHydrated(true);
    }
  }, []);

  // Keep current week accurate if midnight passes in the effective calendar timezone
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowTickMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const { data: eventsData, isLoading } = useQuery({
    queryKey: ["economic-calendar-events", selectedTz],
    queryFn: () => fetchConfirmedEvents({ timezone: selectedTz }),
  });

  const { data: batchesData } = useQuery({
    queryKey: ["economic-calendar-batches"],
    queryFn: fetchImportBatches,
    refetchInterval: (query: any) => {
      const activeCount = query.state.data?.activeCount ?? 0;
      return activeCount > 0 ? 1500 : false;
    },
  });

  const { data: alertStatus } = useQuery({
    queryKey: ["telegram-news-alerts-status"],
    queryFn: fetchNewsAlertStatus,
  });

  const batches: any[] = batchesData?.batches || [];
  const activeCount: number = batchesData?.activeCount ?? 0;
  const websiteTimezone: string =
    eventsData?.websiteTimezone || batchesData?.websiteTimezone || "UTC";
  const effectiveTimezone: string = eventsData?.effectiveTimezone || websiteTimezone;

  const currentWeekContext = useMemo(
    () => getCurrentWeekContext(effectiveTimezone, new Date(nowTickMs)),
    [effectiveTimezone, nowTickMs],
  );

  const selectedWeekStart = useMemo(() => {
    if (isAutoCurrentWeek || !manualWeekStart) {
      return currentWeekContext.weekStart;
    }
    return manualWeekStart;
  }, [isAutoCurrentWeek, manualWeekStart, currentWeekContext.weekStart]);

  const weekRangeLabel = useMemo(
    () => formatWeekRangeLabel(selectedWeekStart),
    [selectedWeekStart],
  );

  const isViewingCurrentWeek = selectedWeekStart === currentWeekContext.weekStart;

  // Persist navigation/expand state in sessionStorage
  useEffect(() => {
    if (!viewStateHydrated) return;
    try {
      window.sessionStorage.setItem(
        VIEW_STATE_STORAGE_KEY,
        JSON.stringify({
          selectedTz,
          isAutoCurrentWeek,
          manualWeekStart,
          expandedDays,
        }),
      );
    } catch {
      // ignore storage quota failures
    }
  }, [viewStateHydrated, selectedTz, isAutoCurrentWeek, manualWeekStart, expandedDays]);

  // Auto-open activity panel when background jobs are actively running and refresh events on completion
  useEffect(() => {
    if (activeCount > 0) {
      setActivityOpen(true);
    }
    const prev = prevActiveJobStatusRef.current;
    let shouldRefreshEvents = false;

    for (const b of batches) {
      const prevStatus = prev[b.id];
      if (
        prevStatus &&
        ["queued", "validating", "processing"].includes(prevStatus) &&
        ["completed", "completed_with_warnings", "failed"].includes(b.status)
      ) {
        shouldRefreshEvents = true;
        if (b.status === "completed") {
          toast.success(b.resultSummary || `Imported events from ${b.filename || "JSON"}.`);
        } else if (b.status === "completed_with_warnings") {
          toast.warning(b.resultSummary || `Import completed with warnings for ${b.filename || "JSON"}.`);
        } else {
          toast.error(b.resultSummary || `Import failed for ${b.filename || "JSON"}.`);
        }
      }
      prev[b.id] = b.status;
    }

    if (shouldRefreshEvents) {
      void qc.invalidateQueries({ queryKey: ["economic-calendar-events"] });
      void qc.invalidateQueries({ queryKey: ["telegram-news-alerts-status"] });
      void qc.invalidateQueries({ queryKey: ["economic-calendar-active-jobs"] });
    }
  }, [batches, activeCount, qc]);

  const allEvents: EnrichedEconomicEvent[] = eventsData?.events || [];
  const totalStoredCount: number =
    typeof eventsData?.totalStoredCount === "number" ? eventsData.totalStoredCount : allEvents.length;

  const hasActiveFilters =
    currencyFilter !== "all" || impactFilter !== "all" || searchQuery.trim().length > 0;

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allEvents.filter((ev) => {
      if (currencyFilter !== "all" && ev.currency.toUpperCase() !== currencyFilter.toUpperCase()) {
        return false;
      }
      if (impactFilter !== "all" && ev.impact !== impactFilter) {
        return false;
      }
      if (q) {
        const hay = `${ev.currency} ${ev.title} ${ev.impact}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allEvents, currencyFilter, impactFilter, searchQuery]);

  // Group both unfiltered and filtered events for the selected week (Monday -> Sunday)
  const unfilteredWeekGroups = useMemo(
    () =>
      groupEventsIntoWeekAgenda(
        allEvents,
        selectedWeekStart,
        effectiveTimezone,
        currentWeekContext.todayLocal,
      ),
    [allEvents, selectedWeekStart, effectiveTimezone, currentWeekContext.todayLocal],
  );

  const filteredWeekGroups = useMemo(
    () =>
      groupEventsIntoWeekAgenda(
        filteredEvents,
        selectedWeekStart,
        effectiveTimezone,
        currentWeekContext.todayLocal,
      ),
    [filteredEvents, selectedWeekStart, effectiveTimezone, currentWeekContext.todayLocal],
  );

  const unfilteredByDate = useMemo(() => {
    const map = new Map<string, WeekDayGroup<EnrichedEconomicEvent>>();
    for (const g of unfilteredWeekGroups) map.set(g.date, g);
    return map;
  }, [unfilteredWeekGroups]);

  const unfilteredWeekCount = useMemo(
    () => unfilteredWeekGroups.reduce((sum, g) => sum + g.totalCount, 0),
    [unfilteredWeekGroups],
  );

  const filteredWeekEventIds = useMemo(
    () => filteredWeekGroups.flatMap((g) => g.events.map((e) => e.id)),
    [filteredWeekGroups],
  );

  const filteredWeekHighImpactCount = useMemo(
    () => filteredWeekGroups.reduce((sum, g) => sum + g.highImpactCount, 0),
    [filteredWeekGroups],
  );

  // Initialize smart default expanded days when entering a week or after events load
  useEffect(() => {
    if (!viewStateHydrated || isLoading) return;
    const expandKey = `${selectedWeekStart}|${effectiveTimezone}|${filteredWeekEventIds.length > 0 ? "1" : "0"}`;
    if (lastDefaultExpandKeyRef.current === expandKey) return;

    const defaults = computeDefaultExpandedDays(filteredWeekGroups);
    setExpandedDays((prev) => {
      // Preserve explicit user toggles for days already tracked in this week if any exist
      const hasAnyWeekKey = filteredWeekGroups.some((g) => g.date in prev);
      if (hasAnyWeekKey) {
        const anyOpenWithEvents = filteredWeekGroups.some((g) => prev[g.date] && g.events.length > 0);
        if (anyOpenWithEvents || filteredWeekEventIds.length === 0) {
          return prev;
        }
      }
      return { ...prev, ...defaults };
    });
    lastDefaultExpandKeyRef.current = expandKey;
  }, [
    viewStateHydrated,
    isLoading,
    selectedWeekStart,
    effectiveTimezone,
    filteredWeekGroups,
    filteredWeekEventIds.length,
  ]);

  // Keep selection strictly scoped to currently visible events in the active week
  useEffect(() => {
    const visibleSet = new Set(filteredWeekEventIds);
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [filteredWeekEventIds]);

  function goToPreviousWeek() {
    setIsAutoCurrentWeek(false);
    setManualWeekStart(addCalendarDays(selectedWeekStart, -7));
    setJumpDate("");
  }

  function goToNextWeek() {
    setIsAutoCurrentWeek(false);
    setManualWeekStart(addCalendarDays(selectedWeekStart, 7));
    setJumpDate("");
  }

  function goToThisWeek() {
    setIsAutoCurrentWeek(true);
    setManualWeekStart(null);
    setJumpDate("");
    const defaults = computeDefaultExpandedDays(
      groupEventsIntoWeekAgenda(
        filteredEvents,
        currentWeekContext.weekStart,
        effectiveTimezone,
        currentWeekContext.todayLocal,
      ),
    );
    setExpandedDays((prev) => ({ ...prev, ...defaults }));
  }

  function handleJumpToDate(dateStr: string) {
    setJumpDate(dateStr);
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    const targetWeek = getWeekStartMonday(dateStr);
    if (targetWeek === currentWeekContext.weekStart) {
      setIsAutoCurrentWeek(true);
      setManualWeekStart(null);
    } else {
      setIsAutoCurrentWeek(false);
      setManualWeekStart(targetWeek);
    }
    setExpandedDays((prev) => ({ ...prev, [dateStr]: true }));
  }

  function toggleDayExpanded(dateStr: string) {
    setExpandedDays((prev) => ({ ...prev, [dateStr]: !prev[dateStr] }));
  }

  function expandAllDays() {
    setExpandedDays((prev) => {
      const next = { ...prev };
      for (const g of filteredWeekGroups) {
        if (g.events.length > 0) next[g.date] = true;
      }
      return next;
    });
  }

  function collapseAllDays() {
    setExpandedDays((prev) => {
      const next = { ...prev };
      for (const g of filteredWeekGroups) {
        next[g.date] = false;
      }
      return next;
    });
  }

  function toggleEventSelection(eventId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(eventId)) {
        next.delete(eventId);
      } else {
        next.add(eventId);
      }
      return next;
    });
  }

  function toggleDaySelection(day: WeekDayGroup<EnrichedEconomicEvent>) {
    const dayIds = day.events.map((e) => e.id);
    if (dayIds.length === 0) return;
    setSelectedIds((prev) => {
      const allSelected = dayIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allSelected) {
        for (const id of dayIds) next.delete(id);
      } else {
        for (const id of dayIds) next.add(id);
      }
      return next;
    });
  }

  function selectAllInWeek() {
    if (filteredWeekEventIds.length === 0) return;
    setSelectedIds(new Set(filteredWeekEventIds));
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  function clearAllFilters() {
    setCurrencyFilter("all");
    setImpactFilter("all");
    setSearchQuery("");
  }

  async function handleDeleteSingleEvent(ev: EnrichedEconomicEvent) {
    try {
      const res = await fetch(`/api/economic-calendar/events/${ev.id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to remove event.");
      setSelectedIds((prev) => {
        if (!prev.has(ev.id)) return prev;
        const next = new Set(prev);
        next.delete(ev.id);
        return next;
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["economic-calendar-events"] }),
        qc.invalidateQueries({ queryKey: ["telegram-news-alerts-status"] }),
      ]);
      toast.success("Economic event removed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  async function handleDeleteSelectedEvents() {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || bulkDeleting) return;

    const confirmed = await confirm({
      title: `Delete ${ids.length} Selected Event${ids.length === 1 ? "" : "s"}?`,
      description: `This will permanently delete the ${ids.length} selected economic calendar event${ids.length === 1 ? "" : "s"}. Import job history, trades, and Telegram delivery logs will remain intact.`,
      confirmText: `Delete ${ids.length} Event${ids.length === 1 ? "" : "s"}`,
      cancelText: "Cancel",
      variant: "destructive",
    });

    if (!confirmed) return;

    setBulkDeleting(true);
    try {
      const res = await fetch("/api/economic-calendar/events", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "selected",
          ids,
          confirm: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || "Failed to delete selected events.");
      }

      setSelectedIds(new Set());
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["economic-calendar-events"] }),
        qc.invalidateQueries({ queryKey: ["telegram-news-alerts-status"] }),
      ]);
      toast.success(
        `Deleted ${data.deletedCount ?? ids.length} economic calendar event${(data.deletedCount ?? ids.length) === 1 ? "" : "s"}.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk deletion failed.");
    } finally {
      setBulkDeleting(false);
    }
  }

  async function handleDeleteAllEvents() {
    if (totalStoredCount === 0 || bulkDeleting) return;

    const confirmed = await confirm({
      title: "Delete All Economic Calendar Events?",
      description: `This will permanently delete all ${totalStoredCount} stored economic calendar event${totalStoredCount === 1 ? "" : "s"} across all weeks. Import job history, stored JSON files, trades, Prop Challenges, and Telegram delivery records will NOT be affected. This action cannot be undone.`,
      confirmText: `Delete All (${totalStoredCount})`,
      cancelText: "Cancel",
      variant: "destructive",
    });

    if (!confirmed) return;

    setBulkDeleting(true);
    try {
      const res = await fetch("/api/economic-calendar/events", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "all",
          confirm: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || "Failed to delete all events.");
      }

      setSelectedIds(new Set());
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["economic-calendar-events"] }),
        qc.invalidateQueries({ queryKey: ["telegram-news-alerts-status"] }),
      ]);
      toast.success(
        `Cleared ${data.deletedCount ?? totalStoredCount} economic calendar event${(data.deletedCount ?? totalStoredCount) === 1 ? "" : "s"}.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to clear all events.");
    } finally {
      setBulkDeleting(false);
    }
  }

  async function handleDeleteBatch(batchId: string) {
    try {
      const res = await fetch(`/api/economic-calendar/batches/${batchId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to remove import batch.");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["economic-calendar-batches"] }),
        qc.invalidateQueries({ queryKey: ["economic-calendar-active-jobs"] }),
        qc.invalidateQueries({ queryKey: ["economic-calendar-events"] }),
      ]);
      toast.success("Import record and its events deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed removing import record.");
    }
  }

  async function handleRetryBatch(batchId: string) {
    setRetryingJobId(batchId);
    try {
      const res = await fetch(`/api/economic-calendar/batches/${batchId}`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Retry failed.");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["economic-calendar-batches"] }),
        qc.invalidateQueries({ queryKey: ["economic-calendar-active-jobs"] }),
      ]);
      toast.success("Import job queued for retry.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to retry import job.");
    } finally {
      setRetryingJobId(null);
    }
  }

  const allWeekSelected =
    filteredWeekEventIds.length > 0 && filteredWeekEventIds.every((id) => selectedIds.has(id));

  return (
    <div className="space-y-4">
      {/* Header & Primary Action Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-primary" />
            Economic Calendar
          </h3>
          <p className="text-xs text-muted-foreground">
            Weekly macroeconomic agenda in{" "}
            <span className="font-mono font-medium text-foreground">{effectiveTimezone}</span>.
            {totalStoredCount > 0 && (
              <>
                {" "}
                <span className="font-mono">{totalStoredCount}</span> total stored.
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={activeCount > 0 ? "secondary" : "outline"}
            onClick={() => setActivityOpen((v) => !v)}
            className="h-8 text-xs gap-1.5"
          >
            {activeCount > 0 ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            ) : (
              <History className="h-3.5 w-3.5" />
            )}
            Import Activity ({batches.length})
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs gap-1.5"
                data-testid="manage-events-trigger"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
                Manage Events
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem
                disabled={filteredWeekEventIds.length === 0}
                onSelect={selectAllInWeek}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                Select All in This Week ({filteredWeekEventIds.length})
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={filteredWeekEventIds.length === 0}
                onSelect={expandAllDays}
              >
                <ChevronsUpDown className="h-3.5 w-3.5" />
                Expand All Days
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={filteredWeekEventIds.length === 0}
                onSelect={collapseAllDays}
              >
                <ChevronsDownUp className="h-3.5 w-3.5" />
                Collapse All Days
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={totalStoredCount === 0 || bulkDeleting}
                onSelect={handleDeleteAllEvents}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete All Events ({totalStoredCount})
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            size="sm"
            onClick={() => setImporterOpen(true)}
            className="h-8 text-xs gap-1.5"
          >
            <FileJson className="h-3.5 w-3.5" />
            Import Forex Factory JSON
          </Button>
        </div>
      </div>

      {/* Daily Major News Alert Status Banner */}
      <div className="rounded-xl border border-border bg-muted/20 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <Bell className="h-3.5 w-3.5 text-primary shrink-0" />
          {alertStatus?.settings?.enabled ? (
            <span>
              <span className="font-semibold text-foreground">Daily News Alerts Active:</span>{" "}
              {alertStatus.settings.alertTime} ({alertStatus.settings.timezone}) ·{" "}
              {alertStatus.channelConnected
                ? `Channel ${alertStatus.channelTitle || "verified"}`
                : "Verify Telegram channel in Settings"}
            </span>
          ) : (
            <span className="text-muted-foreground">
              Daily Telegram News Briefings are disabled. Enable them in Preferences → Telegram.
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => navigate("settings", { tab: "telegram" })}
          className="text-primary hover:underline font-medium text-xs"
        >
          Configure Telegram Alerts →
        </button>
      </div>

      {/* Persistent Background Import Activity Panel */}
      {(activityOpen || activeCount > 0) && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Import Activity &amp; Job History
              </h4>
              {activeCount > 0 && (
                <Badge variant="default" className="text-[10px]">
                  {activeCount} running
                </Badge>
              )}
            </div>
            <button
              type="button"
              onClick={() => setActivityOpen(false)}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Collapse
            </button>
          </div>

          {batches.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No calendar import jobs recorded yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {batches.map((b: any) => {
                const isRunning = ["queued", "validating", "processing"].includes(b.status);
                const isExpanded = expandedJobId === b.id;
                const errors: Array<{ index: number; title?: string; reason: string }> =
                  Array.isArray(b.errors) ? b.errors : [];

                return (
                  <div
                    key={b.id}
                    className="rounded-lg border border-border bg-background p-3 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <JobStatusBadge status={b.status} />
                        <span className="font-mono font-semibold text-foreground truncate max-w-[240px]">
                          {b.filename || b.title || "Calendar Import"}
                        </span>
                        <span className="text-muted-foreground text-[11px]">
                          {formatStageLabel(b)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {b.jobType === "json" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs px-2"
                            onClick={() => setExpandedJobId(isExpanded ? null : b.id)}
                          >
                            {isExpanded ? (
                              <>
                                Hide Details <ChevronUp className="h-3.5 w-3.5 ml-1" />
                              </>
                            ) : (
                              <>
                                Inspect <ChevronDown className="h-3.5 w-3.5 ml-1" />
                              </>
                            )}
                          </Button>
                        )}
                        {b.status === "failed" && b.jobType === "json" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs px-2"
                            disabled={retryingJobId === b.id}
                            onClick={() => handleRetryBatch(b.id)}
                          >
                            <RefreshCw className={cn("h-3 w-3 mr-1", retryingJobId === b.id && "animate-spin")} />
                            Retry
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs text-muted-foreground hover:text-loss px-2"
                          onClick={() => handleDeleteBatch(b.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete
                        </Button>
                      </div>
                    </div>

                    {isRunning && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono">
                          <span>{formatStageLabel(b)}</span>
                          <span>{b.progressPct ?? 0}%</span>
                        </div>
                        <Progress value={b.progressPct ?? 0} className="h-1.5" />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground font-mono">
                      <span>Uploaded: {new Date(b.createdAt).toLocaleString()}</span>
                      {b.finishedAt && (
                        <span>Finished: {new Date(b.finishedAt).toLocaleString()}</span>
                      )}
                      {b.jobType === "json" ? (
                        <span>
                          Total: {b.totalCount ?? 0} · Imported: {b.importedCount ?? 0} · Updated: {b.updatedCount ?? 0} · Dupes: {b.duplicateCount ?? 0} · Invalid: {b.invalidCount ?? 0}
                        </span>
                      ) : (
                        <span>Legacy batch · {b._count?.events ?? b.confirmedCount ?? 0} event(s)</span>
                      )}
                    </div>

                    {b.resultSummary && (
                      <div className="text-[11px] text-foreground">{b.resultSummary}</div>
                    )}

                    {isExpanded && (
                      <div className="pt-2 border-t border-border space-y-2 text-[11px]">
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono">
                          <div className="rounded bg-muted/30 p-2">
                            <span className="text-muted-foreground block">Received</span>
                            <span className="font-semibold text-foreground">{b.totalCount ?? 0}</span>
                          </div>
                          <div className="rounded bg-muted/30 p-2">
                            <span className="text-muted-foreground block">Imported</span>
                            <span className="font-semibold text-profit">{b.importedCount ?? 0}</span>
                          </div>
                          <div className="rounded bg-muted/30 p-2">
                            <span className="text-muted-foreground block">Updated</span>
                            <span className="font-semibold text-foreground">{b.updatedCount ?? 0}</span>
                          </div>
                          <div className="rounded bg-muted/30 p-2">
                            <span className="text-muted-foreground block">Duplicates</span>
                            <span className="font-semibold text-foreground">{b.duplicateCount ?? 0}</span>
                          </div>
                          <div className="rounded bg-muted/30 p-2">
                            <span className="text-muted-foreground block">Invalid</span>
                            <span className={cn("font-semibold", (b.invalidCount ?? 0) > 0 ? "text-loss" : "text-foreground")}>
                              {b.invalidCount ?? 0}
                            </span>
                          </div>
                        </div>

                        {errors.length > 0 && (
                          <div className="space-y-1">
                            <div className="font-semibold text-loss">
                              Validation Issues ({errors.length}):
                            </div>
                            <div className="max-h-40 overflow-y-auto space-y-1 rounded border border-border bg-muted/20 p-2 font-mono">
                              {errors.map((err, i) => (
                                <div key={i} className="text-[11px]">
                                  <span className="text-loss font-semibold">
                                    {err.index >= 0 ? `Record #${err.index + 1}` : "File"}
                                    {err.title ? ` (${err.title})` : ""}:
                                  </span>{" "}
                                  <span className="text-muted-foreground">{err.reason}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Week Navigation Header */}
      <Card className="p-3 sm:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs gap-1"
              onClick={goToPreviousWeek}
              aria-label="Previous week"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </Button>
            <Button
              type="button"
              size="sm"
              variant={isViewingCurrentWeek ? "secondary" : "ghost"}
              className="h-7 px-2.5 text-xs font-medium"
              onClick={goToThisWeek}
            >
              This Week
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs gap-1"
              onClick={goToNextWeek}
              aria-label="Next week"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="flex items-center gap-2 px-1">
            <span className="text-sm font-semibold text-foreground">
              {weekRangeLabel}
            </span>
            {isViewingCurrentWeek && (
              <Badge variant="outline" className="text-[10px] border-primary/40 text-primary">
                Current Week
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 text-xs">
          <span className="text-muted-foreground font-mono">
            {hasActiveFilters
              ? `${filteredWeekEventIds.length} matching of ${unfilteredWeekCount}`
              : `${unfilteredWeekCount} event${unfilteredWeekCount === 1 ? "" : "s"}`}
            {filteredWeekHighImpactCount > 0 && (
              <>
                {" · "}
                <span className="text-loss font-medium">
                  {filteredWeekHighImpactCount} High Impact
                </span>
              </>
            )}
          </span>

          <div className="flex items-center gap-1">
            <Input
              type="date"
              value={jumpDate}
              onChange={(e) => handleJumpToDate(e.target.value)}
              className="h-8 text-xs font-mono w-36 bg-background"
              aria-label="Jump to week by date"
              title="Jump to week containing selected date"
            />
            {jumpDate && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                onClick={() => setJumpDate("")}
                title="Clear date input"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>
      </Card>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={selectedTz} onValueChange={setSelectedTz}>
          <SelectTrigger className="h-8 text-xs font-mono w-56 bg-card">
            <Globe className="h-3.5 w-3.5 mr-1 text-muted-foreground shrink-0" />
            <SelectValue placeholder="Display Timezone" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="WebsiteDefault">
              Website Setting ({websiteTimezone})
            </SelectItem>
            <SelectItem value="Local">Local Browser Time</SelectItem>
            {ECONOMIC_TIMEZONES.map((tz) => (
              <SelectItem key={tz.value} value={tz.value}>
                {tz.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={currencyFilter} onValueChange={setCurrencyFilter}>
          <SelectTrigger className="h-8 text-xs font-mono w-32 bg-card">
            <SelectValue placeholder="Currency" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Currencies</SelectItem>
            {SUPPORTED_CURRENCIES.map((c) => (
              <SelectItem key={c} value={c}>
                {c === "ALL" ? "Global (All)" : c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={impactFilter} onValueChange={setImpactFilter}>
          <SelectTrigger className="h-8 text-xs font-mono w-36 bg-card">
            <SelectValue placeholder="Impact" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Impacts</SelectItem>
            <SelectItem value="high">High Impact</SelectItem>
            <SelectItem value="medium">Medium Impact</SelectItem>
            <SelectItem value="low">Low Impact</SelectItem>
            <SelectItem value="holiday">Holiday</SelectItem>
          </SelectContent>
        </Select>

        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search event title or currency..."
            className="h-8 pl-8 text-xs bg-card"
          />
        </div>

        {hasActiveFilters && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 text-xs gap-1 text-muted-foreground hover:text-foreground"
            onClick={clearAllFilters}
          >
            <X className="h-3.5 w-3.5" />
            Reset filters
          </Button>
        )}
      </div>

      {/* Contextual Bulk Action Bar — only rendered when >= 1 event selected */}
      {selectedIds.size > 0 && (
        <div
          className="rounded-xl border border-primary/40 bg-primary/5 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
          data-testid="bulk-action-bar"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default" className="text-[11px] font-mono">
              {selectedIds.size} selected
            </Badge>
            <span className="text-muted-foreground">
              in {weekRangeLabel}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!allWeekSelected && filteredWeekEventIds.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={selectAllInWeek}
              >
                Select All This Week ({filteredWeekEventIds.length})
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              onClick={clearSelection}
            >
              Clear Selection
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="h-7 text-xs gap-1.5"
              disabled={bulkDeleting}
              onClick={handleDeleteSelectedEvents}
            >
              {bulkDeleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              Delete Selected ({selectedIds.size})
            </Button>
          </div>
        </div>
      )}

      {/* Weekly Agenda Content */}
      {isLoading ? (
        <div className="py-12 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading weekly economic calendar...
        </div>
      ) : totalStoredCount === 0 ? (
        <Card className="p-10 text-center space-y-3">
          <div className="h-12 w-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <CalendarDays className="h-6 w-6" />
          </div>
          <h4 className="text-sm font-semibold text-foreground">
            No economic calendar events imported yet
          </h4>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Upload a weekly Forex Factory <span className="font-mono">.json</span> file to organize high-, medium-, and low-impact events by week and day in{" "}
            <span className="font-mono font-medium text-foreground">{effectiveTimezone}</span>.
          </p>
          <div>
            <Button size="sm" onClick={() => setImporterOpen(true)} className="gap-1.5">
              <FileJson className="h-4 w-4" />
              Import Forex Factory JSON
            </Button>
          </div>
        </Card>
      ) : unfilteredWeekCount === 0 ? (
        <Card className="p-8 text-center space-y-3">
          <h4 className="text-sm font-semibold text-foreground">
            No events scheduled for {weekRangeLabel}
          </h4>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            You have <span className="font-mono font-medium text-foreground">{totalStoredCount}</span> confirmed event{totalStoredCount === 1 ? "" : "s"} in other weeks. Navigate between weeks above or import a JSON schedule for this week.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {!isViewingCurrentWeek && (
              <Button type="button" size="sm" variant="outline" onClick={goToThisWeek}>
                Return to This Week
              </Button>
            )}
            <Button type="button" size="sm" onClick={() => setImporterOpen(true)} className="gap-1.5">
              <FileJson className="h-3.5 w-3.5" />
              Import Forex Factory JSON
            </Button>
          </div>
        </Card>
      ) : filteredWeekEventIds.length === 0 ? (
        <Card className="p-8 text-center space-y-2.5">
          <h4 className="text-sm font-semibold text-foreground">
            {impactFilter === "high" && currencyFilter === "all" && !searchQuery.trim()
              ? `No high-impact events for ${weekRangeLabel}`
              : "No events match your active filters"}
          </h4>
          <p className="text-xs text-muted-foreground">
            There {unfilteredWeekCount === 1 ? "is" : "are"} {unfilteredWeekCount} scheduled event{unfilteredWeekCount === 1 ? "" : "s"} in {weekRangeLabel}.
          </p>
          <div>
            <Button type="button" size="sm" variant="outline" onClick={clearAllFilters}>
              Reset filters
            </Button>
          </div>
        </Card>
      ) : (
        <div className="space-y-2.5" data-testid="weekly-agenda">
          {filteredWeekGroups.map((day) => {
            const unfilteredDay = unfilteredByDate.get(day.date);
            const totalDayCount = unfilteredDay?.totalCount ?? day.totalCount;
            const isExpanded = Boolean(expandedDays[day.date]) && day.events.length > 0;
            const dayIds = day.events.map((e) => e.id);
            const selectedInDayCount = dayIds.filter((id) => selectedIds.has(id)).length;
            const allDaySelected = dayIds.length > 0 && selectedInDayCount === dayIds.length;
            const someDaySelected = selectedInDayCount > 0 && !allDaySelected;

            // Quiet single-line row for inactive days inside the week structure (no empty card bloat)
            if (day.events.length === 0 && totalDayCount === 0) {
              return (
                <div
                  key={day.date}
                  className={cn(
                    "px-4 py-2 rounded-lg border text-xs flex items-center justify-between gap-2",
                    day.isToday
                      ? "border-primary/40 bg-primary/5 text-foreground"
                      : "border-border/60 bg-muted/15 text-muted-foreground",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium">
                      {day.weekday}, {day.fullDate}
                    </span>
                    {day.isToday && (
                      <Badge variant="outline" className="text-[10px] border-primary/50 text-primary">
                        Today
                      </Badge>
                    )}
                  </div>
                  <span className="text-[11px] font-mono">No events</span>
                </div>
              );
            }

            if (day.events.length === 0 && totalDayCount > 0) {
              return (
                <div
                  key={day.date}
                  className={cn(
                    "px-4 py-2 rounded-lg border text-xs flex items-center justify-between gap-2",
                    day.isToday
                      ? "border-primary/40 bg-primary/5"
                      : "border-border/60 bg-muted/15 text-muted-foreground",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium">
                      {day.weekday}, {day.fullDate}
                    </span>
                    {day.isToday && (
                      <Badge variant="outline" className="text-[10px] border-primary/50 text-primary">
                        Today
                      </Badge>
                    )}
                  </div>
                  <span className="text-[11px] font-mono">
                    0 matching of {totalDayCount}
                  </span>
                </div>
              );
            }

            return (
              <Card
                key={day.date}
                className={cn(
                  "overflow-hidden transition-colors",
                  day.isToday && "border-primary/50",
                )}
              >
                {/* Collapsible Day Header */}
                <div
                  className={cn(
                    "px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 select-none",
                    day.isToday ? "bg-primary/5" : "bg-muted/30",
                    isExpanded && "border-b border-border",
                  )}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Checkbox
                      checked={allDaySelected ? true : someDaySelected ? "indeterminate" : false}
                      onCheckedChange={() => toggleDaySelection(day)}
                      aria-label={`Select all events for ${day.weekday}, ${day.fullDate}`}
                    />
                    <button
                      type="button"
                      onClick={() => toggleDayExpanded(day.date)}
                      className="flex items-center gap-2 text-left group min-w-0"
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                      )}
                      <span className="text-xs sm:text-sm font-semibold text-foreground truncate">
                        {day.weekday}, {day.fullDate}
                      </span>
                      {day.isToday && (
                        <Badge variant="default" className="text-[10px] px-1.5 py-0">
                          Today
                        </Badge>
                      )}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleDayExpanded(day.date)}
                    className="flex flex-wrap items-center gap-2 text-[11px]"
                  >
                    <Badge variant="secondary" className="font-mono text-[10px]">
                      {hasActiveFilters && totalDayCount !== day.totalCount
                        ? `${day.totalCount} of ${totalDayCount} events`
                        : `${day.totalCount} event${day.totalCount === 1 ? "" : "s"}`}
                    </Badge>
                    {day.highImpactCount > 0 && (
                      <Badge
                        variant="outline"
                        className="font-mono text-[10px] border-loss/40 text-loss bg-loss/5"
                      >
                        {day.highImpactCount} High Impact
                      </Badge>
                    )}
                  </button>
                </div>

                {/* Day Events List */}
                {isExpanded && (
                  <div className="divide-y divide-border/80">
                    {day.events.map((ev) => {
                      const isSelected = selectedIds.has(ev.id);
                      const timeText = ev.displayTime || ev.eventTime;
                      return (
                        <div
                          key={ev.id}
                          className={cn(
                            "px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs transition-colors hover:bg-muted/25",
                            isSelected && "bg-primary/5",
                          )}
                        >
                          <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
                            <Checkbox
                              checked={isSelected}
                              onCheckedChange={() => toggleEventSelection(ev.id)}
                              aria-label={`Select ${ev.title}`}
                              className="mt-0.5 sm:mt-0"
                            />

                            <span
                              className="inline-flex items-center gap-1 font-mono text-muted-foreground w-[70px] shrink-0"
                              title={
                                ev.sourceTimestamp
                                  ? `Original source: ${ev.sourceTimestamp}`
                                  : undefined
                              }
                            >
                              <Clock className="h-3 w-3 shrink-0" />
                              {timeText}
                            </span>

                            <Badge
                              variant="outline"
                              className="font-mono text-[10px] font-semibold w-11 justify-center shrink-0"
                            >
                              {ev.currency}
                            </Badge>

                            <ImpactIndicator impact={ev.impact} />

                            <div className="min-w-0 flex-1 flex items-center gap-1.5">
                              <span
                                className={cn(
                                  "truncate",
                                  ev.impact === "high"
                                    ? "font-semibold text-foreground"
                                    : "font-medium text-foreground/90",
                                )}
                                title={ev.title}
                              >
                                {ev.title}
                              </span>
                              {ev.isManuallyEdited && (
                                <Badge variant="outline" className="text-[9px] px-1 py-0 shrink-0">
                                  edited
                                </Badge>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-4 pl-7 sm:pl-0 shrink-0">
                            <div className="flex items-center gap-3 font-mono text-[11px]">
                              <span className="text-muted-foreground">
                                F:{" "}
                                <span className="text-foreground">
                                  {ev.forecast ?? "—"}
                                </span>
                              </span>
                              <span className="text-muted-foreground">
                                P:{" "}
                                <span className="text-foreground">
                                  {ev.previous ?? "—"}
                                </span>
                              </span>
                              <span className="text-muted-foreground">
                                A:{" "}
                                <span className="font-semibold text-foreground">
                                  {ev.actual ?? "—"}
                                </span>
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleDeleteSingleEvent(ev)}
                              className="p-1 text-muted-foreground hover:text-loss rounded transition-colors"
                              aria-label={`Delete ${ev.title}`}
                              title="Delete event"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <EconomicCalendarJsonImporter
        open={importerOpen}
        onOpenChange={setImporterOpen}
        websiteTimezone={websiteTimezone}
        onJobAccepted={() => {
          setActivityOpen(true);
        }}
      />
    </div>
  );
}

function JobStatusBadge({ status }: { status: string }) {
  if (status === "completed" || status === "confirmed") {
    return (
      <Badge variant="default" className="text-[10px] gap-1">
        <CheckCircle2 className="h-3 w-3" />
        Completed
      </Badge>
    );
  }
  if (status === "completed_with_warnings") {
    return (
      <Badge variant="secondary" className="text-[10px] gap-1 border-amber-500/40 text-amber-600 dark:text-amber-400">
        <AlertTriangle className="h-3 w-3" />
        Warnings
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge variant="destructive" className="text-[10px] gap-1">
        <XCircle className="h-3 w-3" />
        Failed
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px] gap-1 border-primary/40 text-primary">
      <Loader2 className="h-3 w-3 animate-spin" />
      {status}
    </Badge>
  );
}

function ImpactIndicator({ impact }: { impact: string }) {
  const dotColor =
    impact === "high"
      ? "bg-loss"
      : impact === "medium"
        ? "bg-amber-500"
        : impact === "low"
          ? "bg-yellow-500"
          : "bg-muted-foreground/60";

  const textColor =
    impact === "high"
      ? "text-loss font-semibold"
      : impact === "medium"
        ? "text-amber-600 dark:text-amber-400 font-medium"
        : "text-muted-foreground";

  const label =
    impact === "high"
      ? "High"
      : impact === "medium"
        ? "Med"
        : impact === "low"
          ? "Low"
          : "Hol";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider w-12 shrink-0",
        textColor,
      )}
    >
      <span className={cn("h-2 w-2 rounded-full shrink-0", dotColor)} />
      {label}
    </span>
  );
}
