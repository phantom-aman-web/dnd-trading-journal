import { describe, it, expect } from "bun:test";
import { resolveTradesLogTab, TRADES_LOG_TABS } from "./trades-log-tabs";

describe("Trades Log Tab Simplification", () => {
  it("exposes only Executed Trades, Observations, and Favorites (no All Entries / All Trades)", () => {
    expect(TRADES_LOG_TABS.map((t) => t.id)).toEqual(["trades", "observations", "favorites"]);
    expect(TRADES_LOG_TABS.map((t) => t.label)).toEqual([
      "Executed Trades",
      "Observations",
      "Favorites",
    ]);
  });

  it("defaults to Executed Trades (trades) and maps legacy tab=all safely to trades", () => {
    expect(resolveTradesLogTab()).toBe("trades");
    expect(resolveTradesLogTab({})).toBe("trades");
    expect(resolveTradesLogTab({ tab: "all" })).toBe("trades");
    expect(resolveTradesLogTab({ tab: "trades" })).toBe("trades");
    expect(resolveTradesLogTab({ tab: "observations" })).toBe("observations");
    expect(resolveTradesLogTab({ favorites: "1" })).toBe("favorites");
    expect(resolveTradesLogTab({ tab: "favorites" })).toBe("favorites");
  });
});
