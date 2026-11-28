"use client";

import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  Clock,
  Globe,
  History,
  ImagePlus,
  Loader2,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  ECONOMIC_TIMEZONES,
  SUPPORTED_CURRENCIES,
  filterEconomicEvents,
  formatEventTimeForTimezone,
  getAffectedInstrumentsForCurrency,
  type VerifiedEconomicEvent,
} from "@/lib/economic-calendar";
import { EconomicCalendarImporter } from "./economic-calendar-importer";
import { toast } from "sonner";
import { useNav } from "@/lib/nav-store";

async function fetchConfirmedEvents(params: {
  fromDate?: string;
  toDate?: string;
}) {
  const qs = new URLSearchParams();
  if (params.fromDate) qs.set("fromDate", params.fromDate);
  if (params.toDate) qs.set("toDate", params.toDate);
  const res = await fetch(`/api/economic-calendar/events?${qs.toString()}`, {
    cache: "no-store",
  });
  if (!res.ok) return { events: [] };
  return res.json();
}

async function fetchImportBatches() {
  const res = await fetch("/api/economic-calendar/batches", { cache: "no-store" });
  if (!res.ok) return { batches: [] };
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
  const [selectedTz, setSelectedTz] = useState<string>("Local");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [dateFilter, setDateFilter] = useState<string>("");
  const [importerOpen, setImporterOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const { data: eventsData, isLoading } = useQuery({
    queryKey: ["economic-calendar-events", dateFilter],
    queryFn: () =>
      fetchConfirmedEvents(
        dateFilter ? { fromDate: dateFilter, toDate: dateFilter } : {},
      ),
  });

  const { data: batchesData } = useQuery({
    queryKey: ["economic-calendar-batches"],
    queryFn: fetchImportBatches,
  });

  const { data: alertStatus } = useQuery({
    queryKey: ["telegram-news-alerts-status"],
    queryFn: fetchNewsAlertStatus,
  });

  const allEvents: VerifiedEconomicEvent[] = eventsData?.events || [];

  const filteredEvents = useMemo(() => {
    return filterEconomicEvents(allEvents, {
      currency: currencyFilter,
      impact: impactFilter,
      search: searchQuery,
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
        qc.invalidateQueries({ queryKey: ["economic-calendar-events"] }),
      ]);
      toast.success("Import batch and its screenshots deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed removing batch.");
    }
  }

  return (
    <div className="space-y-4">
      {/* Header & Primary Action Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-primary" />
            Economic Calendar (Verified Imports)
          </h3>
          <p className="text-xs text-muted-foreground">
            Only screenshots you upload, review, and confirm appear here and trigger Daily Major News Telegram alerts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setHistoryOpen((v) => !v)}
            className="h-8 text-xs gap-1.5"
          >
            <History className="h-3.5 w-3.5" />
            Imports ({batchesData?.batches?.length ?? 0})
          </Button>
          <Button
            size="sm"
            onClick={() => setImporterOpen(true)}
            className="h-8 text-xs gap-1.5"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Import Weekly Calendar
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

      {/* Optional Import History Drawer */}
      {historyOpen && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Screenshot Import History
            </h4>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Close
            </button>
          </div>
          {!batchesData?.batches || batchesData.batches.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No screenshot import batches recorded yet.
            </p>
          ) : (
            <div className="space-y-2">
              {batchesData.batches.map((b: any) => (
                <div
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <Badge variant={b.status === "confirmed" ? "default" : "secondary"} className="text-[10px]">
                      {b.status}
                    </Badge>
                    <span className="font-medium">
                      {b.screenshotCount} screenshot(s) · {b._count?.events ?? b.confirmedCount ?? b.extractedCount ?? 0} event(s)
                    </span>
                    <span className="text-muted-foreground font-mono text-[11px]">
                      ({b.sourceTimezone}) · {new Date(b.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs text-muted-foreground hover:text-loss"
                    onClick={() => handleDeleteBatch(b.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete Batch
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={selectedTz} onValueChange={setSelectedTz}>
          <SelectTrigger className="h-8 text-xs font-mono w-44 bg-card">
            <Globe className="h-3.5 w-3.5 mr-1 text-muted-foreground" />
            <SelectValue placeholder="Display Timezone" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="Local">Local Browser Time</SelectItem>
            {ECONOMIC_TIMEZONES.map((tz) => (
              <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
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
              <SelectItem key={c} value={c}>{c}</SelectItem>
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
            AlphaPips never shows fake or hardcoded news events. Upload 1 to 5 Forex Factory screenshots to scan, verify, and populate your weekly macro calendar.
          </p>
          <div>
            <Button size="sm" onClick={() => setImporterOpen(true)} className="gap-1.5">
              <ImagePlus className="h-4 w-4" />
              Import Weekly Calendar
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
              const dt = formatEventTimeForTimezone(ev, selectedTz);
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
                    <th className="py-2.5 px-3">Date &amp; Time</th>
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
                    const dt = formatEventTimeForTimezone(ev, selectedTz);
                    const pairs = getAffectedInstrumentsForCurrency(ev.currency).slice(0, 3);
                    return (
                      <tr key={ev.id} className="hover:bg-muted/30">
                        <td className="py-2.5 px-3 whitespace-nowrap font-mono">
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

      <EconomicCalendarImporter
        open={importerOpen}
        onOpenChange={setImporterOpen}
        onImportConfirmed={() => {
          void qc.invalidateQueries({ queryKey: ["economic-calendar-events"] });
          void qc.invalidateQueries({ queryKey: ["economic-calendar-batches"] });
          void qc.invalidateQueries({ queryKey: ["telegram-news-alerts-status"] });
        }}
      />
    </div>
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
