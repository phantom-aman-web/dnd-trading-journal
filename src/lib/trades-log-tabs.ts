export type TradesLogTab = "trades" | "observations" | "favorites";

export const TRADES_LOG_TABS: ReadonlyArray<{
  id: TradesLogTab;
  label: string;
}> = [
  { id: "trades", label: "Executed Trades" },
  { id: "observations", label: "Observations" },
  { id: "favorites", label: "Favorites" },
];

/**
 * Resolves initial or navigated tab for Trades Log.
 * Legacy URL parameters (e.g. tab=all) gracefully resolve to "trades" (Executed Trades).
 */
export function resolveTradesLogTab(params?: {
  tab?: string;
  favorites?: string;
}): TradesLogTab {
  if (params?.tab === "observations") return "observations";
  if (params?.tab === "favorites" || params?.favorites === "1") return "favorites";
  return "trades";
}
