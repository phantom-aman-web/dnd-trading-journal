"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  Bell,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileJson,
  Globe,
  History,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  ECONOMIC_TIMEZONES,
  SUPPORTED_CURRENCIES,
  formatEventTimeForTimezone,
  getAffectedInstrumentsForCurrency,
  type VerifiedEconomicEvent,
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

async function fetchConfirmedEvents(params: {
  fromDate?: string;
  toDate?: string;
  timezone?: string;
}) {
  const qs = new URLSearchParams();
  if (params.fromDate) qs.set("fromDate", params.fromDate);
  if (params.toDate) qs.set("toDate", params.toDate);
  if (params.timezone) qs.set("timezone", params.timezone);
  const res = await fetch(`/api/economic-calendar/events?${qs.toString()}`, {
    cache: "no-store",
  });
  if (!res.ok) return { events: [], websiteTimezone: "UTC", effectiveTimezone: "UTC" };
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

  const [currencyFilter, setCurrencyFilter] = useState<string>("all");
  const [impactFilter, setImpactFilter] = useState<string>("all");
  const [selectedTz, setSelectedTz] = useState<string>("WebsiteDefault");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [dateFilter, setDateFilter] = useState<string>("");
  const [importerOpen, setImporterOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);

  const prevActiveJobStatusRef = useRef<Record<string, string>>({});

  const { data: eventsData, isLoading } = useQuery({
    queryKey: ["economic-calendar-events", dateFilter, selectedTz],
    queryFn: () =>
      fetchConfirmedEvents({
        ...(dateFilter ? { fromDate: dateFilter, toDate: dateFilter } : {}),
        timezone: selectedTz,
      }),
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

  const highImpactCount = allEvents.filter((e) => e.impact === "high").length;

  async function handleDeleteEvent(id: string) {
    try {
      const res = await fetch(`/api/economic-calendar/events/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to remove event.");
      await qc.invalidateQueries({ queryKey: ["economic-calendar-events"] });
      toast.success("Economic event removed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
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
            Import official Forex Factory JSON schedules asynchronously. All times display in <span className="font-mono font-medium text-foreground">{effectiveTimezone}</span>.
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
          <SelectTrigger className="h-8 text-xs font-mono w-32 bg-card">
            <SelectValue placeholder="Impact" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Impacts</SelectItem>
            <SelectItem value="high">High 🔴</SelectItem>
            <SelectItem value="medium">Medium 🟠</SelectItem>
            <SelectItem value="low">Low 🟡</SelectItem>
            <SelectItem value="holiday">Holiday ⚪</SelectItem>
          </SelectContent>
        </Select>

        <div className="flex items-center gap-1">
          <Input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="h-8 text-xs font-mono w-36 bg-card"
            aria-label="Filter by date"
          />
          {dateFilter && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              onClick={() => setDateFilter("")}
              title="Clear date filter"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>

        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search event title or currency..."
            className="h-8 pl-8 text-xs bg-card"
          />
        </div>
      </div>

      {/* Confirmed Calendar Content */}
      {isLoading ? (
        <div className="py-12 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading verified economic calendar...
        </div>
      ) : allEvents.length === 0 ? (
        <Card className="p-10 text-center space-y-3">
          <div className="h-12 w-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <CalendarDays className="h-6 w-6" />
          </div>
          <h4 className="text-sm font-semibold text-foreground">
            No economic calendar data imported for this period.
          </h4>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Upload a weekly Forex Factory <span className="font-mono">.json</span> file to import validated macroeconomic events asynchronously into your configured timezone (<span className="font-mono font-medium text-foreground">{effectiveTimezone}</span>).
          </p>
          <div>
            <Button size="sm" onClick={() => setImporterOpen(true)} className="gap-1.5">
              <FileJson className="h-4 w-4" />
              Import Forex Factory JSON
            </Button>
          </div>
        </Card>
      ) : filteredEvents.length === 0 ? (
        <Card className="p-8 text-center text-xs text-muted-foreground">
          No imported economic events match your active filters ({allEvents.length} total confirmed events stored).
        </Card>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Showing <span className="font-semibold text-foreground">{filteredEvents.length}</span> confirmed event(s) ·{" "}
              <span className="text-loss font-medium">{highImpactCount} High Impact</span>
            </span>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-2">
            {filteredEvents.map((ev) => {
              const dt =
                ev.displayDate && ev.displayTime
                  ? { dateStr: ev.displayDate, timeStr: ev.displayTime }
                  : formatEventTimeForTimezone(ev, effectiveTimezone);
              return (
                <Card key={ev.id} className="p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <ImpactPill impact={ev.impact} />
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {ev.currency}
                      </Badge>
                      <span className="font-mono text-muted-foreground">
                        {dt.dateStr} · {dt.timeStr}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteEvent(ev.id)}
                      className="text-muted-foreground hover:text-loss p-1"
                      aria-label={`Delete ${ev.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="font-semibold text-foreground text-sm">{ev.title}</div>
                  {ev.sourceTimestamp && (
                    <div className="text-[10px] font-mono text-muted-foreground">
                      Source: {ev.sourceTimestamp}
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-2 pt-1 border-t border-border text-[11px] font-mono">
                    <div>
                      <span className="text-muted-foreground block text-[10px]">Actual</span>
                      <span>{ev.actual ?? "—"}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[10px]">Forecast</span>
                      <span>{ev.forecast ?? "—"}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[10px]">Previous</span>
                      <span>{ev.previous ?? "—"}</span>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Desktop Table */}
          <Card className="hidden md:block overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                    <th className="py-2.5 px-3">Date &amp; Time ({effectiveTimezone})</th>
                    <th className="py-2.5 px-3">Currency</th>
                    <th className="py-2.5 px-3">Impact</th>
                    <th className="py-2.5 px-3">Event</th>
                    <th className="py-2.5 px-3 text-right">Actual</th>
                    <th className="py-2.5 px-3 text-right">Forecast</th>
                    <th className="py-2.5 px-3 text-right">Previous</th>
                    <th className="py-2.5 px-3">Pairs</th>
                    <th className="py-2.5 px-3 text-right"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredEvents.map((ev) => {
                    const dt =
                      ev.displayDate && ev.displayTime
                        ? { dateStr: ev.displayDate, timeStr: ev.displayTime }
                        : formatEventTimeForTimezone(ev, effectiveTimezone);
                    const pairs = getAffectedInstrumentsForCurrency(ev.currency).slice(0, 3);
                    return (
                      <tr key={ev.id} className="hover:bg-muted/30">
                        <td
                          className="py-2.5 px-3 whitespace-nowrap font-mono"
                          title={ev.sourceTimestamp ? `Original source timestamp: ${ev.sourceTimestamp}` : undefined}
                        >
                          <span className="text-foreground font-medium">{dt.dateStr}</span>{" "}
                          <span className="text-muted-foreground inline-flex items-center gap-1 ml-1">
                            <Clock className="h-3 w-3" />
                            {dt.timeStr}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono font-semibold">{ev.currency}</td>
                        <td className="py-2.5 px-3">
                          <ImpactPill impact={ev.impact} />
                        </td>
                        <td className="py-2.5 px-3 font-medium text-foreground">
                          <div className="flex items-center gap-1.5">
                            <span>{ev.title}</span>
                            {ev.isManuallyEdited && (
                              <Badge variant="outline" className="text-[9px] px-1 py-0">
                                edited
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold">
                          {ev.actual ?? "—"}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-muted-foreground">
                          {ev.forecast ?? "—"}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-muted-foreground">
                          {ev.previous ?? "—"}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex flex-wrap gap-1">
                            {pairs.map((p) => (
                              <span
                                key={p}
                                className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-mono text-muted-foreground"
                              >
                                {p}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteEvent(ev.id)}
                            className="p-1 text-muted-foreground hover:text-loss rounded"
                            title="Delete event"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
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

function ImpactPill({ impact }: { impact: string }) {
  const styles =
    impact === "high"
      ? "bg-loss/15 text-loss border-loss/30"
      : impact === "medium"
        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
        : impact === "low"
          ? "bg-yellow-500/15 text-yellow-700 dark:text-yellow-400 border-yellow-500/30"
          : "bg-muted text-muted-foreground border-border";

  return (
    <span
      className={cn(
        "inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wider",
        styles,
      )}
    >
      {impact}
    </span>
  );
}
