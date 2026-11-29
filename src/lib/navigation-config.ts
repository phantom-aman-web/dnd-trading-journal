import type { ComponentType } from "react";
import type { ViewKey } from "@/lib/nav-store";
import {
  LayoutDashboard,
  CalendarDays,
  Wallet,
  ListChecks,
  BookOpen,
  BarChart3,
  Settings as SettingsIcon,
  DatabaseBackup,
  Trophy,
  Calculator,
  CheckSquare,
  Archive,
} from "lucide-react";

export interface AppNavItem {
  view: ViewKey;
  label: string;
  mobileLabel?: string;
  icon: ComponentType<{ className?: string }>;
  dataTour?: string;
  isFavorites?: boolean;
  shortcut?: string;
  params?: Record<string, string>;
  tourSummary: string;
}

export interface AppNavGroup {
  id: string;
  label: string;
  mobileLabel: string;
  items: AppNavItem[];
}

/**
 * Authoritative navigation structure shared by Desktop Sidebar,
 * Mobile Drawer, and the Guided Product Walkthrough.
 */
export const APP_NAV_GROUPS: AppNavGroup[] = [
  {
    id: "overview",
    label: "OVERVIEW",
    mobileLabel: "Overview",
    items: [
      {
        view: "dashboard",
        label: "Dashboard",
        icon: LayoutDashboard,
        dataTour: "dashboard",
        shortcut: "G D",
        tourSummary:
          "Your performance command center: net equity curve, customizable widgets, prop risk status, and recent executions.",
      },
    ],
  },
  {
    id: "journal",
    label: "JOURNAL",
    mobileLabel: "Journal",
    items: [
      {
        view: "tradesLog",
        label: "Trades Log",
        icon: BookOpen,
        dataTour: "trades-log",
        shortcut: "G T",
        tourSummary:
          "Browse Executed Trades (default), No-Trade Observations, and Favorites. Edit details, attach screenshots, or publish custom posts to Telegram.",
      },
      {
        view: "calendar",
        label: "Trading Calendar",
        icon: CalendarDays,
        dataTour: "calendar",
        shortcut: "G C",
        tourSummary:
          "Daily P&L heatmap calendar, asynchronous Forex Factory JSON Economic Calendar importer with daily Telegram alerts, and Watchlist Outcomes.",
      },
    ],
  },
  {
    id: "analyze",
    label: "ANALYZE",
    mobileLabel: "Analyze",
    items: [
      {
        view: "analytics",
        label: "Analytics Engine",
        icon: BarChart3,
        dataTour: "analytics",
        shortcut: "G A",
        tourSummary:
          "Explore equity curves, expectancy, profit factor, session heatmaps, setup attribution, and behavioral edge analytics.",
      },
      {
        view: "setups",
        label: "Setups & Checklists",
        icon: ListChecks,
        dataTour: "setups",
        shortcut: "G S",
        tourSummary:
          "Create versioned strategies, pre-trade checklists, rulebooks, and playbook comparisons.",
      },
    ],
  },
  {
    id: "risk",
    label: "RISK & ACCOUNTS",
    mobileLabel: "Risk & Accounts",
    items: [
      {
        view: "accounts",
        label: "Accounts",
        icon: Wallet,
        dataTour: "accounts",
        tourSummary:
          "Manage funded, evaluation, live, or demo trading accounts, balances, commissions, and broker sync.",
      },
      {
        view: "propChallenges",
        label: "Prop Challenges",
        icon: Trophy,
        dataTour: "prop-challenges",
        shortcut: "G P",
        tourSummary:
          "Monitor evaluation phases, daily & max drawdown limits, compliance checks, and profit targets.",
      },
      {
        view: "riskCalculator",
        label: "Risk Calculator",
        icon: Calculator,
        dataTour: "risk-calculator",
        shortcut: "G R",
        tourSummary:
          "Calculate exact lot sizes, stop distance, R-multiples, and account risk exposure before placing a trade.",
      },
    ],
  },
  {
    id: "tasks",
    label: "TASKS",
    mobileLabel: "Tasks",
    items: [
      {
        view: "tradingTodo",
        label: "Trading To-Do",
        icon: CheckSquare,
        dataTour: "trading-todo",
        shortcut: "G W",
        tourSummary:
          "Organize daily prep, session checklists, post-session reviews, and optional Telegram task reminders.",
      },
    ],
  },
  {
    id: "manage",
    label: "MANAGE",
    mobileLabel: "Manage",
    items: [
      {
        view: "settings",
        label: "Preferences",
        icon: SettingsIcon,
        dataTour: "settings",
        shortcut: "G ,",
        tourSummary:
          "Configure your theme (Nordic, Terminal, Slate Contrast), trading rules, Telegram bot & daily news alerts, or clear workspace data.",
      },
      {
        view: "archived",
        label: "Archived Records",
        icon: Archive,
        dataTour: "archived",
        tourSummary:
          "Review archived trades and records safely excluded from active analytics.",
      },
      {
        view: "backup",
        label: "Backup / Restore",
        icon: DatabaseBackup,
        dataTour: "backup",
        tourSummary:
          "Download encrypted or JSON snapshots of your trading workspace and restore safely when needed.",
      },
    ],
  },
];
