# AlphaPips — Financial Algorithms & Business Logic Master Reference

All monetary values are stored in integer minor units (**cents**). Price, lot size, and ratio calculations use `decimal.js` (`src/lib/decimal.ts`) or `BigInt` scaled banker's rounding (`src/lib/financial-engine.ts`) — never IEEE-754 floating-point currency math.

---

## 1. Core Financial Engine (`src/lib/financial-engine.ts`)

### 1.1 Trade Metrics (`calculateTradeMetrics`)
- **VWAP Entry / Exit**:
  - $\text{entryPriceAvg} = \frac{\sum (\text{price}_i \times \text{qty}_i)}{\sum \text{qty}_i}$ across entry fills (`kind === "entry"`).
  - $\text{exitPriceAvg} = \frac{\sum (\text{price}_j \times \text{qty}_j)}{\sum \text{qty}_j}$ across exit fills (`kind === "exit"`).
- **Matched Quantity & Status**:
  - `matchedQuantity = min(entryQuantity, exitQuantity)`
  - `remainingQuantity = entryQuantity - exitQuantity`
  - `status`: `"planned"` (0 entry fills), `"open"` (0 exit fills), `"partial"` (`remainingQuantity > 0`), or `"closed"` (`remainingQuantity <= 0`).
- **Gross & Net P&L**:
  - Direction sign: `+1` for `long`, `-1` for `short`.
  - $\text{grossPnlNativeCents} = \text{round}(\text{sign} \times (\text{exitAvg} - \text{entryAvg}) \times \text{matchedQty} \times \text{pointValueCents})$
  - Note: `pointValueCents` is already the per-lot/per-unit full economic multiplier (e.g., XAUUSD = `10000` cents = `$100`/lot per `$1.00` move). Never multiply by `contractSize` again.
  - $\text{netPnlNativeCents} = \text{grossPnlNativeCents} - (\text{feesCents} + \text{commissionCents} + \text{swapCents} + \text{slippageCents})$.
- **Multi-Currency Conversion**:
  - If `instrument.quoteCurrency === accountCurrency`, identity conversion (`pnlAvailability = "AVAILABLE"`).
  - If cross-currency and `conversionRate` + `conversionDirection` are provided, converts `grossPnl`, `netPnl`, and `riskAmount` into account currency; otherwise marks `pnlAvailability = "UNAVAILABLE"` (`convertedNetPnlCents = null`) rather than mixing currencies silently.
- **Planned Risk, R:R & Actual R**:
  - $\text{stopDistance} = |\text{entry} - \text{stop}|$, $\text{targetDistance} = |\text{target} - \text{entry}|$
  - $\text{plannedRR} = \frac{\text{targetDistance}}{\text{stopDistance}}$
  - $\text{actualR} = \frac{\text{convertedNetPnlCents}}{\text{convertedRiskAmountCents}}$ (when `plannedRisk > 0` and trade has realized exit).
- **Outcome Classification**:
  - `"win"` if `netPnl > 0`, `"loss"` if `netPnl < 0`, `"breakeven"` if realized `netPnl === 0`, `"open"` if no realized exits.

### 1.2 Position Sizing (`calculatePositionSize`)
- $\text{riskBudgetCents} = \text{round}(\text{accountBalanceCents} \times \frac{\text{riskPct}}{100})$ (validates `0 <= riskPct <= 100`).
- $\text{riskPerUnitCents} = \text{stopDistance} \times \text{pointValueCents}$ (converted to account currency if needed).
- Raw quantity floored (never rounded up!) to `quantityStep`:
  - $\text{quantity} = \lfloor \frac{\text{riskBudget}}{\text{riskPerUnit} \times \text{quantityStep}} \rfloor \times \text{quantityStep}$.
  - If `< quantityMin` (e.g., whole-contract futures where raw < 1), returns `0` (insufficient budget).

### 1.3 Portfolio Aggregations
- **Win Rate**: $\frac{\text{wins}}{\text{wins} + \text{losses}}$ (breakeven trades excluded from denominator; formatted defensively by `formatWinRate` in `src/lib/money.ts`).
- **Profit Factor**: $\frac{\sum \text{winning netPnlCents}}{|\sum \text{losing netPnlCents}|}$. Returns `"Infinity"` when wins > 0 and losses = 0; `null` when both are 0.
- **Expectancy**: $\frac{\sum \text{closed netPnlCents}}{\text{closedCount}}$ (null when no closed trades).
- **Edit Immutability**: Editing non-execution fields (notes, tags, lessons) preserves historical `executions`, `netPnlCents`, `actualR`, and `instrumentSnapshot`.

---

## 2. Drawdown & Equity Analytics (`src/lib/drawdown-analytics-engine.ts`)

- **`computeDrawdownAnalytics(trades, startingBalanceCents)`**:
  - Orders closed trades chronologically by `exitTime`.
  - Tracks running `cumulativeBalanceCents` and `peakBalanceCents`.
  - $\text{drawdownCents} = \max(0, \text{peak} - \text{current})$; $\text{drawdownPct} = \frac{\text{drawdownCents}}{\text{peak}} \times 100$.
  - Computes `maxDrawdownDurationTrades`, `longestUnderwaterDays`, `averageDrawdownRecoveryTrades`, `losingStreaks`, and loss brackets.

---

## 3. Prop Firm & Challenge Engines
- **`src/lib/prop-firm-engine.ts`**: Trading cycle keys (`getTradingCycleKey` in firm timezone), daily loss limits, max drawdown (static vs trailing), consistency rules (`ConsistencyAction`).
- **`src/lib/prop-lifecycle-engine.ts`**: Multi-model lifecycle (`one_step`, `two_step`, `multi_step`, `instant_funded`, `direct_funded`, `custom`), rule statuses (`passed`, `violated`, `at_risk`, `unknown`, `unverified`, `not_applicable`), failure diagnosis (exact threshold vs actual value & contributing trades), and payout eligibility/net retention.
- **`src/lib/prop-simulator-engine.ts`**: Evaluates account compliance & triggers real-time prop challenge rule alerts after trades.

---

## 4. Behavioral, Adherence & Data Quality Engines
- **Checklist Adherence (`src/lib/checklist-adherence.ts`)**:
  - $\text{Adherence \%} = \frac{\text{Completed applicable required checklist items}}{\text{Total applicable required checklist items}} \times 100$.
  - Strictly decoupled from Win Rate; trades without checklist responses are flagged as missing data (`null` adherence when 0 evaluated trades, never counted as 0% or 100%).
  - Respects historical `StrategyVersion` rules snapshot (`TradeChecklistEvaluation`).
- **Behavioral Matrix (`src/lib/behavioral-engine.ts`)**:
  - Classifies evaluated trades into the 2×2 **Process vs Outcome Matrix**: `process_followed_win` (Disciplined Win), `process_followed_loss` (Good Loss), `process_deviation_win` (Lucky Win), `process_deviation_loss` (Undisciplined Loss), plus `breakeven` and `insufficient_process_data`.
- **Data Quality (`src/lib/data-quality-engine.ts`)**:
  - `evaluateDataQuality` scans trades for `missing_risk`, `missing_timestamp`, `missing_strategy`, `missing_checklist`, `potential_duplicate` (same symbol & direction within 60s), and `missing_notes`.
- **No-Trade Observations (`NoTradeEntry`)**: Completely isolated from `Trade` tables and excluded from all P&L, win rate, drawdown, and prop compliance calculations.
