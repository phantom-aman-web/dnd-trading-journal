"use client";

/**
 * DnD — Calendar view (rebuild)
 *
 * Reference design: ae-tradingjournal.vercel.app's "Trading Calendar" page.
 * Layout (top → bottom):
 *   1. Month header — large title "September 2026" + month/year dropdowns
 *   2. Navigation — ← Prev | Today | Next →
 *   3. Summary stats — TRADING DAYS · MONTHLY NET P&L · MONTHLY NET R
 *   4. Calendar grid — 7 columns (Sun–Sat), each cell shows the day number,
 *      the day's net P&L (green/red) when trades exist, or a subtle
 *      "+ Log Day" link on empty days. The current day is highlighted with
 *      a `bg-blue-50` tint.
 *
 * Clicking a day with trades navigates to the tradesLog filtered by that
 * date (using nav-store params). Clicking an empty day opens the trade
 * form prefilled with that date.
 */

import { useQuery } from "@tanstack/react-query";
import { useState, useMemo, useEffect } from "react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useNav } from "@/lib/nav-store";
import { usePersistedViewState } from "@/lib/view-state";
import { formatSignedCents, formatR } from "@/lib/money";
import { PrivacyMask } from "@/components/common/privacy-mask";
import { cn } from "@/lib/utils";
import { WatchlistOutcomesTab } from "@/components/calendar/watchlist-outcomes-tab";
import { EconomicCalendarTab } from "@/components/calendar/economic-calendar-tab";
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  CalendarDays,
  TrendingUp,
  Loader2,
  ArrowUpRight,
  EyeOff,
  List as ListIcon,
  Grid3X3,
  Calendar as CalendarIcon,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

// Year dropdown range: 5 years back, 1 year forward (rolling, based on today).
function yearOptions(now: Date): number[] {
  const arr: number[] = [];
  const thisYear = now.getFullYear();
  for (let y = thisYear - 5; y <= thisYear + 1; y++) arr.push(y);
  return arr;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

interface CalendarDay {
  date: string; // YYYY-MM-DD
  pnlCents: number;
  r: number | null;
  trades: number;
  observations?: number;
  wins: number;
  losses: number;
  aplusCount: number;
  winRate: number | null;
  bestTradeCents: number | null;
  bestTradeR: number | null;
  worstTradeCents: number | null;
  ruleViolations: number;
  primarySession: string | null;
}

interface CalendarResponse {
  year: number;
  month: number;
  timezone: string;
  days: CalendarDay[];
}

async function fetchCalendar(year: number, month: number, accountId?: string): Promise<CalendarResponse> {
  const qs = new URLSearchParams({ year: String(year), month: String(month) });
  if (accountId) qs.set("accountId", accountId);
  const res = await fetch(`/api/calendar?${qs.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to load calendar");
  return res.json();
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function CalendarView() {
  const now = useMemo(() => new Date(), []);
  const { navigate, params, selectedAccountId, setParams } = useNav();
  const calOverride = useMemo(
    () =>
      params.tab === "watchlist" || params.tab === "economic"
        ? {
            year: now.getFullYear(),
            month: now.getMonth() + 1,
            viewMode: (typeof window !== "undefined" && window.innerWidth < 768 ? "list" : "month") as
              | "month"
              | "week"
              | "list",
            calendarTab: params.tab as "watchlist" | "economic",
          }
        : undefined,
    [now, params.tab],
  );
  const [calPersist, setCalPersist] = usePersistedViewState<{
    year: number;
    month: number;
    viewMode: "month" | "week" | "list";
    calendarTab: "calendar" | "watchlist" | "economic";
  }>("calendar:state", () => ({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    viewMode: typeof window !== "undefined" && window.innerWidth < 768 ? "list" : "month",
    calendarTab: "calendar",
  }), {
    overrideValue: calOverride,
  });
  const year = calPersist.year;
  const month = calPersist.month;
  const viewMode = calPersist.viewMode;
  const calendarTab = calPersist.calendarTab;
  const setYear = (y: number) => setCalPersist((p) => ({ ...p, year: y }));
  const setMonth = (m: number) => setCalPersist((p) => ({ ...p, month: m }));
  const setViewMode = (v: "month" | "week" | "list") => setCalPersist((p) => ({ ...p, viewMode: v }));
  const setCalendarTab = (t: "calendar" | "watchlist" | "economic") => {
    setCalPersist((p) => ({ ...p, calendarTab: t }));
    setParams({ tab: t });
  };
  const [selectedDay, setSelectedDay] = useState<CalendarDay | null>(null);
  const accountId = selectedAccountId || params.accountId || undefined;

  const { data, isLoading } = useQuery({
    queryKey: ["calendar", year, month, accountId],
    queryFn: () => fetchCalendar(year, month, accountId),
  });

  const days: CalendarDay[] = data?.days ?? [];
  const dayMap = useMemo(() => new Map(days.map((d) => [d.date, d])), [days]);

  // Calendar grid (Sun-first). Builds leading blanks for the first weekday
  // of the month, then the days 1..N, then trailing blanks to fill the
  // final week.
  const cells = useMemo(() => {
    const firstDay = new Date(Date.UTC(year, month - 1, 1));
    const startDayOfWeek = firstDay.getUTCDay();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const out: (CalendarDay | null)[] = [];
    for (let i = 0; i < startDayOfWeek; i++) out.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      out.push(dayMap.get(dateStr) ?? emptyDay(dateStr));
    }
    while (out.length % 7 !== 0) out.push(null);
    return out;
  }, [year, month, dayMap]);

  // Today's date string for highlight (in the user's local timezone).
  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, []);

  // Monthly summary metrics derived from the calendar days.
  const summary = useMemo(() => {
    const tradingDays = days.filter((d) => d.trades > 0).length;
    const observationDays = days.filter((d) => (d.observations ?? 0) > 0 && d.trades === 0).length;
    const totalPnlCents = days.reduce((s, d) => s + d.pnlCents, 0);
    const totalR = days.reduce((s, d) => s + (d.r ?? 0), 0);
    const totalTrades = days.reduce((s, d) => s + d.trades, 0);
    const totalObservations = days.reduce((s, d) => s + (d.observations ?? 0), 0);
    return { tradingDays, observationDays, totalPnlCents, totalR, totalTrades, totalObservations };
  }, [days]);

  // Filtered days for list view (days with trades or observations)
  const activeDaysList = useMemo(() => {
    return days.filter((d) => d.trades > 0 || (d.observations ?? 0) > 0);
  }, [days]);

  // Current week slice for week view
  const currentWeekDays = useMemo(() => {
    // Find week that contains today or first trading day
    const targetDate = todayStr.startsWith(`${year}-${String(month).padStart(2, "0")}`) ? todayStr : `${year}-${String(month).padStart(2, "0")}-01`;
    const targetIdx = cells.findIndex((c) => c && c.date === targetDate);
    const weekStartIdx = targetIdx >= 0 ? Math.floor(targetIdx / 7) * 7 : 0;
    return cells.slice(weekStartIdx, weekStartIdx + 7);
  }, [cells, todayStr, year, month]);

  function prevMonth() {
    if (month === 1) { setMonth(12); setYear(year - 1); }
    else setMonth(month - 1);
  }
  function nextMonth() {
    if (month === 12) { setMonth(1); setYear(year + 1); }
    else setMonth(month + 1);
  }
  function goToday() {
    setYear(now.getFullYear());
    setMonth(now.getMonth() + 1);
  }

  function onDayClick(cell: CalendarDay) {
    if (cell.trades > 0) {
      // Day has trades — open the detail modal showing that day's trades.
      setSelectedDay(cell);
    } else {
      // Empty day — open the trade form prefilled with this date.
      navigate("tradeNew", { date: cell.date });
    }
  }

  return (
    <div className="p-4 md:p-6 space-y-5">
      {/* Header: title + sub-navigation mode switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          Trading Calendar
        </h1>

        {/* View mode switcher */}
        <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-lg border border-border/50 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setCalendarTab("calendar")}
            className={cn(
              "px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer",
              calendarTab === "calendar"
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            P&amp;L Calendar
          </button>
          <button
            type="button"
            onClick={() => setCalendarTab("watchlist")}
            className={cn(
              "px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer",
              calendarTab === "watchlist"
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Watchlist Outcomes
          </button>
          <button
            type="button"
            onClick={() => setCalendarTab("economic")}
            className={cn(
              "px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer",
              calendarTab === "economic"
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Economic Calendar
          </button>
        </div>
      </div>

      {calendarTab === "watchlist" ? (
        <WatchlistOutcomesTab />
      ) : calendarTab === "economic" ? (
        <EconomicCalendarTab />
      ) : (
        <>
          {/* Header: title + month/year dropdowns */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
                  <SelectTrigger
                    size="sm"
                    className="bg-card border-border text-foreground h-8 w-[140px] rounded-md text-sm font-medium"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MONTHS.map((m, idx) => (
                      <SelectItem key={m} value={String(idx + 1)}>{m}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
                  <SelectTrigger
                    size="sm"
                    className="bg-card border-border text-foreground h-8 w-[100px] rounded-md text-sm font-medium"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {yearOptions(now).map((y) => (
                      <SelectItem key={y} value={String(y)}>{y}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

          {/* View mode switcher: Month, Week, List */}
          <div className="flex items-center rounded-lg border border-border p-0.5 bg-muted/40">
            <button
              type="button"
              onClick={() => setViewMode("month")}
              className={cn(
                "px-2.5 py-1 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors",
                viewMode === "month"
                  ? "bg-card text-foreground shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <CalendarIcon className="h-3.5 w-3.5" />
              <span>Month</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("week")}
              className={cn(
                "px-2.5 py-1 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors",
                viewMode === "week"
                  ? "bg-card text-foreground shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Grid3X3 className="h-3.5 w-3.5" />
              <span>Week</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={cn(
                "px-2.5 py-1 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors",
                viewMode === "list"
                  ? "bg-card text-foreground shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ListIcon className="h-3.5 w-3.5" />
              <span>List</span>
            </button>
          </div>

          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={prevMonth}
              className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors"
              aria-label="Previous month"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={goToday}
              className="h-8 px-3 inline-flex items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors text-xs font-medium"
            >
              Today
            </button>
            <button
              type="button"
              onClick={nextMonth}
              className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors"
              aria-label="Next month"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Summary stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <SummaryTile
          label="Trading Days"
          value={String(summary.tradingDays)}
          sub={`${summary.totalTrades} trade${summary.totalTrades === 1 ? "" : "s"}`}
          icon={CalendarDays}
        />
        <SummaryTile
          label="Monthly Net P&L"
          value={formatSignedCents(summary.totalPnlCents).text}
          tone={
            summary.totalPnlCents > 0
              ? "profit"
              : summary.totalPnlCents < 0
                ? "loss"
                : "neutral"
          }
          icon={TrendingUp}
        />
        <SummaryTile
          label="Monthly Net R"
          value={formatR(String(summary.totalR))}
          tone={
            summary.totalR > 0
              ? "profit"
              : summary.totalR < 0
                ? "loss"
                : "neutral"
          }
        />
        <SummaryTile
          label="Observations"
          value={String(summary.totalObservations)}
          sub="Market restraint days"
          icon={EyeOff}
        />
      </div>

      {/* Calendar content based on view mode */}
      {isLoading ? (
        <Skeleton className="h-[480px] bg-border rounded-xl" />
      ) : viewMode === "month" ? (
        <Card className="bg-card border border-border rounded-xl shadow-sm overflow-hidden p-0">
          {/* Weekday header */}
          <div className="grid grid-cols-7 border-b border-border bg-muted/50">
            {WEEKDAYS.map((d) => (
              <div
                key={d}
                className="px-2 py-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground text-center border-r border-border last:border-r-0"
              >
                {d}
              </div>
            ))}
          </div>

          {/* Day cells */}
          <div className="grid grid-cols-7">
            {cells.map((cell, i) => {
              if (!cell) {
                return (
                  <div
                    key={i}
                    className="min-h-[80px] md:min-h-[110px] border-r border-b border-border bg-muted/50/40 last-of-type:border-r-0"
                  />
                );
              }
              const dayNum = new Date(cell.date).getUTCDate();
              const hasTrades = cell.trades > 0;
              const pnl = formatSignedCents(cell.pnlCents);
              const isToday = cell.date === todayStr;

              return (
                <button
                  key={cell.date}
                  type="button"
                  onClick={() => onDayClick(cell)}
                  className={cn(
                    "group relative min-h-[80px] md:min-h-[110px] p-2 text-left border-r border-b border-border last-of-type:border-r-0 transition-colors flex flex-col",
                    isToday
                      ? "bg-primary/10 ring-1 ring-inset ring-primary/40 shadow-xs"
                      : "bg-card hover:bg-muted/50",
                  )}
                >
                  <div className="flex items-start justify-between">
                    <span
                      className={cn(
                        "text-xs font-semibold tnum",
                        isToday ? "text-primary font-bold" : "text-foreground",
                      )}
                    >
                      {dayNum}
                    </span>
                    <div className="flex items-center gap-1">
                      {cell.observations && cell.observations > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-[9px] px-1 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 font-medium border border-amber-500/20">
                          <EyeOff className="h-2.5 w-2.5" />
                          {cell.observations}
                        </span>
                      ) : null}
                      {isToday && (
                        <span className="text-[9px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-primary/20 text-primary border border-primary/30">
                          Today
                        </span>
                      )}
                    </div>
                  </div>

                  {hasTrades ? (
                    <div className="mt-auto space-y-0.5">
                      <div
                        className={cn(
                          "text-xs font-semibold tnum",
                          pnl.sign > 0 ? "text-profit" : pnl.sign < 0 ? "text-loss" : "text-muted-foreground",
                        )}
                      >
                        <PrivacyMask value={pnl.text} />
                      </div>
                      <div className="text-[10px] text-muted-foreground tnum">
                        {cell.trades} trade{cell.trades === 1 ? "" : "s"}
                        {cell.r != null && (
                          <span className={cn(
                            "ml-1",
                            cell.r > 0 ? "text-profit" : cell.r < 0 ? "text-loss" : "",
                          )}>
                            · {formatR(String(cell.r))}
                          </span>
                        )}
                      </div>
                      {cell.ruleViolations > 0 && (
                        <div className="text-[10px] text-loss tnum">
                          {cell.ruleViolations} violation{cell.ruleViolations === 1 ? "" : "s"}
                        </div>
                      )}
                    </div>
                  ) : cell.observations && cell.observations > 0 ? (
                    <div className="mt-auto space-y-0.5">
                      <div className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                        <EyeOff className="h-3 w-3" />
                        {cell.observations} obs
                      </div>
                      <div className="text-[10px] text-muted-foreground">Market restraint</div>
                    </div>
                  ) : (
                    <div className="mt-auto opacity-0 group-hover:opacity-100 transition-opacity">
                      <span className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 transition-colors">
                        <Plus className="h-3 w-3" />
                        Log Day
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </Card>
      ) : viewMode === "week" ? (
        /* Week View */
        <Card className="bg-card border border-border rounded-xl shadow-sm p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <h3 className="text-sm font-semibold text-foreground">Week Overview</h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-7 gap-2">
            {currentWeekDays.map((cell, idx) => {
              if (!cell) {
                return (
                  <div key={idx} className="p-3 rounded-lg border border-dashed border-border/50 text-center text-xs text-muted-foreground/50">
                    {WEEKDAYS[idx]}
                  </div>
                );
              }
              const hasTrades = cell.trades > 0;
              const pnl = formatSignedCents(cell.pnlCents);
              const isToday = cell.date === todayStr;
              return (
                <div
                  key={cell.date}
                  onClick={() => onDayClick(cell)}
                  className={cn(
                    "p-3 rounded-lg border transition-all cursor-pointer flex flex-col justify-between min-h-[104px]",
                    isToday ? "border-primary bg-primary/5 ring-1 ring-primary/20" : "border-border bg-card hover:bg-muted/30",
                  )}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-muted-foreground">{WEEKDAYS[new Date(cell.date).getUTCDay()]}</span>
                    <span className="font-mono font-bold text-foreground">{cell.date.slice(8, 10)}</span>
                  </div>
                  {hasTrades ? (
                    <div className="space-y-1 my-2">
                      <div className={cn("text-sm font-bold font-mono", pnl.sign > 0 ? "text-profit" : pnl.sign < 0 ? "text-loss" : "text-foreground")}>
                        <PrivacyMask value={pnl.text} />
                      </div>
                      <div className="text-[11px] text-muted-foreground font-mono">
                        {cell.trades} trade{cell.trades === 1 ? "" : "s"} · {cell.r ? formatR(String(cell.r)) : "—"}
                      </div>
                    </div>
                  ) : cell.observations && cell.observations > 0 ? (
                    <div className="my-2 space-y-0.5">
                      <div className="text-xs font-semibold text-amber-600 flex items-center gap-1">
                        <EyeOff className="h-3.5 w-3.5" /> {cell.observations} obs
                      </div>
                      <span className="text-[10px] text-muted-foreground">No trades executed</span>
                    </div>
                  ) : (
                    <div className="my-2 text-[11px] text-muted-foreground/50">No trades</div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      ) : (
        /* List View */
        <Card className="bg-card border border-border rounded-xl shadow-sm p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <h3 className="text-sm font-semibold text-foreground">Active Days Log ({activeDaysList.length})</h3>
          </div>
          {activeDaysList.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No trades or observations recorded for this month.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th className="py-2 px-2.5 font-medium">Date</th>
                    <th className="py-2 px-2.5 font-medium">Executed Trades</th>
                    <th className="py-2 px-2.5 font-medium">Net P&amp;L</th>
                    <th className="py-2 px-2.5 font-medium">Return (R)</th>
                    <th className="py-2 px-2.5 font-medium">Win Rate</th>
                    <th className="py-2 px-2.5 font-medium">Observations</th>
                    <th className="py-2 px-2.5 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {activeDaysList.map((day) => {
                    const pnl = formatSignedCents(day.pnlCents);
                    const isToday = day.date === todayStr;
                    return (
                      <tr key={day.date} className={cn("hover:bg-muted/30 transition-colors", isToday && "bg-blue-50/20")}>
                        <td className="py-2 px-2.5 font-mono font-medium text-foreground flex items-center gap-1.5">
                          {day.date}
                          {isToday && <span className="text-[10px] text-blue-600 font-semibold px-1 rounded bg-blue-50">Today</span>}
                        </td>
                        <td className="py-2 px-2.5 font-mono">
                          {day.trades > 0 ? `${day.trades} (${day.wins}W / ${day.losses}L)` : "0"}
                        </td>
                        <td className="py-2 px-2.5 font-mono font-bold">
                          {day.trades > 0 ? (
                            <span className={pnl.sign > 0 ? "text-profit" : pnl.sign < 0 ? "text-loss" : "text-foreground"}>
                              <PrivacyMask value={pnl.text} />
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="py-2 px-2.5 font-mono">
                          {day.r !== null ? (
                            <span className={day.r > 0 ? "text-profit" : day.r < 0 ? "text-loss" : "text-foreground"}>
                              {formatR(String(day.r))}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="py-2 px-2.5 font-mono">
                          {day.winRate !== null ? `${Math.round(day.winRate * 100)}%` : "—"}
                        </td>
                        <td className="py-2 px-2.5">
                          {day.observations && day.observations > 0 ? (
                            <span className="inline-flex items-center gap-1 text-amber-600 font-medium px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">
                              <EyeOff className="h-3 w-3" /> {day.observations} obs
                            </span>
                          ) : (
                            <span className="text-muted-foreground/60">—</span>
                          )}
                        </td>
                        <td className="py-2 px-2.5 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs gap-1"
                            onClick={() => onDayClick(day)}
                          >
                            <span>Inspect</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-blue-50 border border-blue-200" />
          Today
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-profit/15" />
          Profit day
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-loss/15" />
          Loss day
        </span>
      </div>
      </>
      )}

      {/* Day detail modal */}
      <DayDetailModal
        day={selectedDay}
        onClose={() => setSelectedDay(null)}
        onAddTrade={(date) => {
          setSelectedDay(null);
          navigate("tradeNew", { date });
        }}
        onOpenTrade={(id) => {
          setSelectedDay(null);
          navigate("tradeDetail", { id });
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Day detail modal — shows a day's stats + its trades list, with quick links
// to add a trade or open a trade's detail page.
// ---------------------------------------------------------------------------

interface DayTradeRow {
  id: string;
  instrumentSymbol: string;
  direction: "long" | "short";
  status: string;
  setupGrade: string | null;
  netPnlCents: number;
  actualR: string | null;
  entryTime: string | null;
  strategy?: { id: string; name: string } | null;
}

function DayDetailModal({
  day,
  onClose,
  onAddTrade,
  onOpenTrade,
}: {
  day: CalendarDay | null;
  onClose: () => void;
  onAddTrade: (date: string) => void;
  onOpenTrade: (id: string) => void;
}) {
  const open = !!day;
  // Fetch this day's trades from /api/trades with fromDate/toDate params
  // (covering the whole day in UTC). The calendar's day cells are keyed by
  // YYYY-MM-DD strings, so we construct a [start, end] window.
  const { params: navParams, selectedAccountId } = useNav();
  const effectiveAccountId = selectedAccountId || navParams.accountId;
  const { data: tradesData, isLoading } = useQuery({
    queryKey: ["day-detail-trades", day?.date, effectiveAccountId],
    queryFn: async () => {
      if (!day) return { items: [] as DayTradeRow[] };
      // The day's window: from YYYY-MM-DDT00:00:00.000Z to YYYY-MM-DDT23:59:59.999Z
      const from = `${day.date}T00:00:00.000Z`;
      const to = `${day.date}T23:59:59.999Z`;
      const params = new URLSearchParams({
        fromDate: from,
        toDate: to,
        limit: "100",
        sortBy: "entryTime",
        sortDir: "asc",
      });
      if (effectiveAccountId) params.set("accountId", effectiveAccountId);
      const res = await fetch(`/api/trades?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return { items: [] as DayTradeRow[] };
      const data = await res.json();
      const arr = data?.items ?? data?.trades ?? (Array.isArray(data) ? data : []);
      return { items: Array.isArray(arr) ? arr : [] };
    },
    enabled: open,
  });

  const trades: DayTradeRow[] = tradesData?.items ?? [];
  const pnl = day ? formatSignedCents(day.pnlCents) : null;
  const winRate = day?.winRate != null ? Math.round(day.winRate * 100) : null;
  const dayLabel = day
    ? new Date(day.date + "T00:00:00Z").toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : "";

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-muted-foreground/70" />
            {dayLabel}
          </DialogTitle>
        </DialogHeader>

        {day && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-2">
            <DayStat label="Net P&L" value={pnl?.text ?? "—"} tone={pnl && pnl.sign > 0 ? "profit" : pnl && pnl.sign < 0 ? "loss" : "neutral"} />
            <DayStat label="Trades" value={String(day.trades)} tone="neutral" />
            <DayStat label="Net R" value={day.r != null ? formatR(String(day.r)) : "—"} tone={day.r != null && day.r > 0 ? "profit" : day.r != null && day.r < 0 ? "loss" : "neutral"} />
            <DayStat label="Win Rate" value={winRate != null ? `${winRate}%` : "—"} tone="neutral" />
          </div>
        )}

        <div className="mt-3 max-h-80 overflow-y-auto scroll-thin -mx-2">
          {isLoading ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading trades…
            </div>
          ) : trades.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              No trades found for this day.
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {trades.map((t) => {
                const tPnl = formatSignedCents(t.netPnlCents);
                const isLong = t.direction === "long";
                return (
                  <li
                    key={t.id}
                    onClick={() => onOpenTrade(t.id)}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-muted/50 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={cn(
                          "inline-flex items-center px-1.5 py-0 rounded text-[10px] font-semibold uppercase tracking-wide shrink-0",
                          isLong
                            ? "bg-emerald-50 text-profit border border-emerald-200"
                            : "bg-red-50 text-loss border border-red-200",
                        )}
                      >
                        {isLong ? "Long" : "Short"}
                      </span>
                      <div className="min-w-0">
                        <div className="font-medium text-foreground truncate">
                          {t.instrumentSymbol}
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {t.entryTime
                            ? new Date(t.entryTime).toLocaleTimeString("en-US", {
                                hour: "numeric",
                                minute: "2-digit",
                                timeZone: "UTC",
                              })
                            : "—"}
                          {t.strategy?.name ? ` · ${t.strategy.name}` : ""}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/70" />
                      <span
                        className={cn(
                          "text-sm font-semibold tabular-nums",
                          tPnl.sign > 0 ? "text-profit" : tPnl.sign < 0 ? "text-loss" : "text-muted-foreground",
                        )}
                      >
                        <PrivacyMask value={tPnl.text} />
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex justify-between gap-2 mt-4">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {day && (
            <Button onClick={() => onAddTrade(day.date)}>
              <Plus className="h-4 w-4" /> Add Trade
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DayStat({
  label,
  value,
  tone = "neutral",
  isSensitive,
}: {
  label: string;
  value: string;
  tone?: "profit" | "loss" | "neutral";
  isSensitive?: boolean;
}) {
  const sensitive = isSensitive ?? (/p&l|pnl|profit|loss|balance/i.test(label));

  return (
    <div className="rounded-lg border border-border bg-muted/50/50 p-3">
      <div className="text-[10px] text-muted-foreground uppercase tracking-wide font-semibold">
        {label}
      </div>
      <div
        className={cn(
          "text-lg font-semibold tabular-nums mt-1",
          tone === "profit"
            ? "text-profit"
            : tone === "loss"
              ? "text-loss"
              : "text-foreground",
        )}
      >
        {sensitive ? <PrivacyMask value={value} /> : value}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function SummaryTile({
  label,
  value,
  sub,
  icon: Icon,
  tone = "neutral",
}: {
  label: string;
  value: string;
  sub?: string;
  icon?: React.ComponentType<{ className?: string }>;
  tone?: "profit" | "loss" | "neutral";
}) {
  return (
    <Card className="bg-card border border-border rounded-xl shadow-sm p-3 md:p-4">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-medium">
          {label}
        </span>
        {Icon && (
          <Icon
            className={cn(
              "h-3.5 w-3.5",
              tone === "profit" ? "text-profit" : tone === "loss" ? "text-loss" : "text-muted-foreground/70",
            )}
          />
        )}
      </div>
      <div
        className={cn(
          "mt-1 text-lg md:text-xl font-semibold tnum",
          tone === "profit" ? "text-profit" : tone === "loss" ? "text-loss" : "text-foreground",
        )}
      >
        {value}
      </div>
      {sub && <div className="text-[11px] text-muted-foreground tnum mt-0.5">{sub}</div>}
    </Card>
  );
}

function emptyDay(date: string): CalendarDay {
  return {
    date,
    pnlCents: 0,
    r: null,
    trades: 0,
    observations: 0,
    wins: 0,
    losses: 0,
    aplusCount: 0,
    winRate: null,
    bestTradeCents: null,
    bestTradeR: null,
    worstTradeCents: null,
    ruleViolations: 0,
    primarySession: null,
  };
}
