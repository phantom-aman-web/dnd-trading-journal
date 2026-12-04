import { describe, expect, it } from "bun:test";
import {
  buildNavUrlSearch,
  buildScrollRouteKey,
  getViewUserScope,
  parseNavUrlSearch,
} from "./view-state";

describe("URL & Session State Persistence Helpers", () => {
  it("encodes and parses view, accountId, and nested route params cleanly without sensitive keys", () => {
    const encoded = buildNavUrlSearch(
      "propChallenges",
      {
        challengeId: "chl_123",
        tab: "rules",
        strategyId: "strat_9",
        mt5Section: "preferences",
        secretToken: "should-not-serialize",
      },
      "acc_777",
    );
    expect(encoded).toContain("v=propChallenges");
    expect(encoded).toContain("acct=acc_777");
    expect(encoded).toContain("challengeId=chl_123");
    expect(encoded).toContain("tab=rules");
    expect(encoded).not.toContain("should-not-serialize");

    const parsed = parseNavUrlSearch(encoded);
    expect(parsed.view).toBe("propChallenges");
    expect(parsed.selectedAccountId).toBe("acc_777");
    expect(parsed.params.challengeId).toBe("chl_123");
    expect(parsed.params.tab).toBe("rules");
    expect(parsed.params.accountId).toBe("acc_777");
  });

  it("ignores invalid views on URL restore cleanly", () => {
    const parsed = parseNavUrlSearch("?v=unknownView&acct=acc_1");
    expect(parsed.view).toBeNull();
    expect(parsed.selectedAccountId).toBe("acc_1");
  });

  it("builds distinct composite scroll keys per view, entity, tab, and account", () => {
    const k1 = buildScrollRouteKey("tradesLog", { tab: "trades" }, "acc_1");
    const k2 = buildScrollRouteKey("tradesLog", { tab: "favorites" }, "acc_1");
    const k3 = buildScrollRouteKey("tradeDetail", { id: "tr_1" }, "acc_1");
    const k4 = buildScrollRouteKey("tradeDetail", { id: "tr_2" }, "acc_1");
    const k5 = buildScrollRouteKey("settings", { tab: "mt5", mt5Section: "devices" }, "");
    expect(new Set([k1, k2, k3, k4, k5]).size).toBe(5);
  });

  it("isolates storage scopes per authenticated user", () => {
    expect(getViewUserScope("user_A")).toBe("u_user_A");
    expect(getViewUserScope("user_B")).toBe("u_user_B");
    expect(getViewUserScope(null)).toBe("anon");
    expect(getViewUserScope("user_A")).not.toBe(getViewUserScope("user_B"));
  });
});
