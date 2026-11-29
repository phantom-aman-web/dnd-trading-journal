"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, ArrowRight, Check, X } from "lucide-react";
import { useNav, type ViewKey } from "@/lib/nav-store";
import { useOnboarding, TOTAL_TOUR_STEPS } from "@/lib/onboarding-store";
import { APP_NAV_GROUPS } from "@/lib/navigation-config";

export interface TourStepDef {
  id: string;
  title: string;
  description: string;
  selector?: string;
  view?: ViewKey;
}

function findNavSummary(view: ViewKey, fallback: string): string {
  for (const g of APP_NAV_GROUPS) {
    const found = g.items.find((i) => i.view === view);
    if (found) return found.tourSummary;
  }
  return fallback;
}

/**
 * Product Walkthrough steps derived dynamically from APP_NAV_GROUPS + key workspace entry points.
 * Matches current sidebar, Trades Log tabs (Executed Trades / Observations / Favorites),
 * Forex Factory JSON Economic Calendar importer, Custom Telegram Composer, and Floating Mini Widgets.
 */
export const TOUR_STEPS: TourStepDef[] = [
  {
    id: "dashboard",
    title: "Performance Dashboard",
    description: findNavSummary(
      "dashboard",
      "Your performance command center: net equity curve, customizable widgets, prop risk status, and recent executions.",
    ),
    selector: '[data-tour="dashboard"]',
    view: "dashboard",
  },
  {
    id: "add-trade",
    title: "Log Executed Trade or Observation",
    description:
      "Use New Entry to record an Executed Trade or a disciplined No-Trade Observation when staying flat.",
    selector: '[data-tour="add-trade"]',
    view: "dashboard",
  },
  {
    id: "trades-log",
    title: "Trades Log (Executed, Observations, Favorites)",
    description:
      "Switch cleanly between Executed Trades (default), Observations, and Favorites. Edit setups, review chart evidence, or publish custom posts directly to Telegram.",
    selector: '[data-tour="trades-log"]',
    view: "tradesLog",
  },
  {
    id: "calendar",
    title: "Trading & Economic Calendar",
    description:
      "Inspect your daily P&L heatmap calendar, import weekly Forex Factory JSON schedules asynchronously with timezone conversion, and log Watchlist Outcomes.",
    selector: '[data-tour="calendar"]',
    view: "calendar",
  },
  {
    id: "analytics",
    title: "Analytics Engine",
    description: findNavSummary(
      "analytics",
      "Deep breakdowns across overview, sessions, instruments, setups, psychology, risk, and time.",
    ),
    selector: '[data-tour="analytics"]',
    view: "analytics",
  },
  {
    id: "setups",
    title: "Setups, Playbooks & Checklists",
    description: findNavSummary(
      "setups",
      "Build versioned strategies, pre-trade checklists, and compare performance across playbook revisions.",
    ),
    selector: '[data-tour="setups"]',
    view: "setups",
  },
  {
    id: "accounts",
    title: "Trading Accounts",
    description: findNavSummary(
      "accounts",
      "Manage live, demo, evaluation, and funded accounts, commissions, and broker sync.",
    ),
    selector: '[data-tour="accounts"]',
    view: "accounts",
  },
  {
    id: "prop-challenges",
    title: "Prop Challenge Guardian",
    description: findNavSummary(
      "propChallenges",
      "Track prop firm phases, daily loss limits, max drawdown buffers, and rule compliance in real time.",
    ),
    selector: '[data-tour="prop-challenges"]',
    view: "propChallenges",
  },
  {
    id: "risk-calculator",
    title: "Risk & Position Size Calculator",
    description: findNavSummary(
      "riskCalculator",
      "Size positions accurately by account equity %, stop distance, and instrument tick specifications.",
    ),
    selector: '[data-tour="risk-calculator"]',
    view: "riskCalculator",
  },
  {
    id: "trading-todo",
    title: "Trading To-Do & Reminders",
    description: findNavSummary(
      "tradingTodo",
      "Keep daily prep, post-session reviews, and Telegram-synced task reminders on track.",
    ),
    selector: '[data-tour="trading-todo"]',
    view: "tradingTodo",
  },
  {
    id: "floating-widgets",
    title: "Floating Mini Widgets",
    description:
      "Pin compact live timers, checklists, or calculators over any view using the Floating Widgets toggle.",
    selector: '[data-tour="floating-widgets"]',
    view: "dashboard",
  },
  {
    id: "settings",
    title: "Preferences, Themes & Telegram",
    description:
      "Customize Nordic, Sleek Terminal, or Slate Contrast themes, connect your Telegram bot & Daily News Alerts, back up records, or manage workspace data.",
    selector: '[data-tour="settings"]',
    view: "settings",
  },
];

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function Tour() {
  const { state, tourStep, setTourStep, nextTourStep, prevTourStep, skipTour, finishTour } =
    useOnboarding();
  const { navigate, sidebarCollapsed } = useNav();
  const visible = state === "tour";
  const stepCount = TOUR_STEPS.length;
  const safeIndex = Math.max(0, Math.min(stepCount - 1, tourStep));
  const stepDef = TOUR_STEPS[safeIndex];
  const [rect, setRect] = useState<Rect | null>(null);
  const [panelPos, setPanelPos] = useState<{
    top: number;
    left: number;
    placement: "top" | "bottom" | "left" | "right" | "center";
  }>({ top: 0, left: 0, placement: "center" });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (visible && (tourStep >= stepCount || tourStep >= TOTAL_TOUR_STEPS)) {
      setTourStep(0);
    }
  }, [visible, tourStep, stepCount, setTourStep]);

  useEffect(() => {
    if (!visible || !stepDef?.view) return;
    navigate(stepDef.view);
  }, [visible, stepDef, navigate]);

  const measure = useCallback(() => {
    if (!visible || !stepDef) return;
    const margin = 12;
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const panelW = Math.min(360, viewportW - margin * 2);
    const panelH = Math.min(260, viewportH - margin * 2);

    const centered = () => ({
      top: Math.max(margin, Math.min(viewportH - panelH - margin, (viewportH - panelH) / 2)),
      left: Math.max(margin, (viewportW - panelW) / 2),
      placement: "center" as const,
    });

    if (!stepDef.selector) {
      setRect(null);
      setPanelPos(centered());
      return;
    }
    const el = document.querySelector(stepDef.selector) as HTMLElement | null;
    if (!el) {
      setRect(null);
      setPanelPos(centered());
      return;
    }
    const pre = el.getBoundingClientRect();
    const visibleEl = pre.width > 1 && pre.height > 1 && viewportW >= 640;
    if (!visibleEl) {
      setRect(null);
      setPanelPos(centered());
      return;
    }

    el.scrollIntoView({ behavior: "auto", block: "center", inline: "center" });
    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) {
        setRect(null);
        setPanelPos(centered());
        return;
      }
      const pad = 6;
      const newRect = {
        top: Math.max(margin / 2, r.top - pad),
        left: Math.max(margin / 2, r.left - pad),
        width: r.width + pad * 2,
        height: r.height + pad * 2,
      };
      setRect(newRect);

      const spaceBelow = viewportH - (r.bottom + pad);
      const spaceAbove = r.top - pad;
      const spaceRight = viewportW - (r.right + pad);
      const spaceLeft = r.left - pad;
      const isSidebarTarget = r.right < 320 && spaceRight >= panelW + margin;

      let placement: "top" | "bottom" | "left" | "right" | "center";
      let top = 0;
      let left = 0;

      if (isSidebarTarget) {
        placement = "right";
        left = r.right + pad + margin;
        top = Math.max(margin, Math.min(viewportH - panelH - margin, r.top + r.height / 2 - panelH / 2));
      } else if (spaceBelow >= panelH + margin) {
        placement = "bottom";
        top = r.bottom + pad + margin;
      } else if (spaceAbove >= panelH + margin) {
        placement = "top";
        top = r.top - pad - panelH - margin;
      } else if (spaceRight >= panelW + margin) {
        placement = "right";
        left = r.right + pad + margin;
        top = Math.max(margin, Math.min(viewportH - panelH - margin, r.top + r.height / 2 - panelH / 2));
      } else if (spaceLeft >= panelW + margin) {
        placement = "left";
        left = r.left - pad - panelW - margin;
        top = Math.max(margin, Math.min(viewportH - panelH - margin, r.top + r.height / 2 - panelH / 2));
      } else {
        setPanelPos(centered());
        return;
      }

      if (placement === "bottom" || placement === "top") {
        const centerX = r.left + r.width / 2;
        left = Math.max(margin, Math.min(viewportW - panelW - margin, centerX - panelW / 2));
      }

      top = Math.max(margin, Math.min(viewportH - panelH - margin, top));
      left = Math.max(margin, Math.min(viewportW - panelW - margin, left));

      setPanelPos({ top, left, placement });
    });
  }, [visible, stepDef]);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(measure, 40);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    const onResizeOrScroll = () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", onResizeOrScroll, true);
    window.addEventListener("resize", onResizeOrScroll);
    return () => {
      clearTimeout(t);
      window.removeEventListener("scroll", onResizeOrScroll, true);
      window.removeEventListener("resize", onResizeOrScroll);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [visible, measure, sidebarCollapsed]);

  useEffect(() => {
    if (!visible) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        skipTour();
      } else if (e.key === "ArrowRight" || e.key === "Enter") {
        e.preventDefault();
        if (safeIndex === stepCount - 1) finishTour();
        else nextTourStep();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        prevTourStep();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [visible, safeIndex, stepCount, nextTourStep, prevTourStep, skipTour, finishTour]);

  if (!visible || !stepDef) return null;

  const isLast = safeIndex === stepCount - 1;

  const overlayStyle: React.CSSProperties = rect
    ? {
        clipPath: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${rect.left}px 0, ${rect.left}px ${rect.top + rect.height}px, ${rect.left + rect.width}px ${rect.top + rect.height}px, ${rect.left + rect.width}px ${rect.top}px, ${rect.left}px ${rect.top}px)`,
      }
    : {};

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tour-title"
      className="fixed inset-0 z-[100] pointer-events-none"
    >
      <div
        className="absolute inset-0 bg-black/55 transition-[clip-path] duration-200"
        style={overlayStyle}
        aria-hidden="true"
      />

      {rect && (
        <div
          className="absolute rounded-md ring-2 ring-primary ring-offset-2 ring-offset-background pointer-events-none transition-all duration-200"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
          aria-hidden="true"
        />
      )}

      <div
        className="absolute pointer-events-auto w-[min(360px,calc(100vw-24px))] rounded-xl border border-border bg-card text-card-foreground shadow-xl animate-in fade-in zoom-in-95 duration-200 overflow-hidden"
        style={{
          top: panelPos.top,
          left: panelPos.left,
        }}
      >
        <div className="flex items-start justify-between gap-2 border-b border-border p-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
                {safeIndex + 1} of {stepCount}
              </Badge>
              <Badge variant="secondary" className="text-[10px] uppercase tracking-wider">
                {stepDef.view ?? "info"}
              </Badge>
            </div>
            <h3 id="tour-title" className="mt-1.5 text-base font-semibold tracking-tight">
              {stepDef.title}
            </h3>
          </div>
          <button
            aria-label="Skip tour"
            onClick={skipTour}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4">
          <p className="text-sm text-muted-foreground leading-relaxed">
            {stepDef.description}
          </p>
        </div>

        <div className="flex items-center gap-2 border-t border-border p-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={prevTourStep}
            disabled={safeIndex === 0}
            className="text-muted-foreground shrink-0 px-2.5"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </Button>
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <div className="flex-1 h-1.5 rounded-full bg-border overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{
                  width: `${((safeIndex + 1) / stepCount) * 100}%`,
                }}
              />
            </div>
            <span className="text-[10px] font-mono text-muted-foreground tabular-nums shrink-0">
              {safeIndex + 1}/{stepCount}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button variant="ghost" size="sm" onClick={skipTour} className="text-muted-foreground px-2">
              Skip
            </Button>
            {isLast ? (
              <Button size="sm" onClick={finishTour}>
                <Check className="h-4 w-4" /> Finish
              </Button>
            ) : (
              <Button size="sm" onClick={nextTourStep}>
                Next <ArrowRight className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function TourCompletion() {
  const { tourJustFinished, dismissCompletion } = useOnboarding();
  const { navigate } = useNav();
  const visible = tourJustFinished;

  useEffect(() => {
    if (!visible) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        dismissCompletion();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [visible, dismissCompletion]);

  if (!visible) return null;

  const WORKFLOW = ["PLAN", "EXECUTE", "JOURNAL", "PUBLISH", "ANALYZE", "REFINE"];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tour-done-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200"
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-card text-card-foreground shadow-xl animate-in zoom-in-95 duration-200">
        <div className="p-6 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-profit/10 text-profit">
            <Check className="h-6 w-6" />
          </div>
          <h3 id="tour-done-title" className="text-xl font-semibold tracking-tight">
            You&apos;re ready to trade with AlphaPips
          </h3>
          <p className="mt-2 text-sm text-muted-foreground">
            Your workspace is configured for structured journaling, calendar awareness, and precision risk review:
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
            {WORKFLOW.map((w, i) => (
              <span key={w} className="inline-flex items-center gap-1.5">
                <span className="rounded-md border border-border bg-background px-2 py-0.5 text-[10px] font-mono">
                  {w}
                </span>
                {i < WORKFLOW.length - 1 && (
                  <ArrowRight className="h-3 w-3 text-muted-foreground" />
                )}
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 border-t border-border p-4">
          <Button
            className="flex-1"
            onClick={() => {
              dismissCompletion();
              navigate("tradeNew");
            }}
          >
            Log Your First Trade
          </Button>
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => {
              dismissCompletion();
              navigate("dashboard");
            }}
          >
            Go to Dashboard
          </Button>
        </div>
      </div>
    </div>
  );
}
