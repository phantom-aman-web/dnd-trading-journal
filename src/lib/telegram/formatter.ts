/**
 * AlphaPips — Telegram Message Formatter & Template Engine
 * Generates structured, deterministic HTML messages for Telegram Bot API.
 * Escapes user inputs to prevent HTML injection and produces valid Telegram entities.
 */

export interface FormatterTradeInput {
  instrumentSymbol: string;
  direction: string; // long | short
  status: string; // open | win | loss | breakeven | cancelled | partial_win | partial_loss
  market?: string | null;
  session?: string | null;
  timeframe?: string | null;
  entryPriceAvg?: string | number | null;
  exitPriceAvg?: string | number | null;
  plannedEntryPrice?: string | number | null;
  plannedStopPrice?: string | number | null;
  plannedTargetPrice?: string | number | null;
  plannedRiskPct?: string | number | null;
  plannedRiskAmountCents?: number | null;
  plannedRR?: string | number | null;
  actualR?: string | number | null;
  netPnlCents?: number | null;
  grossPnlCents?: number | null;
  feesCents?: number | null;
  positionSize?: string | number | null;
  pnlPercent?: string | number | null;
  accountName?: string | null;
  accountCurrency?: string | null;
  strategyName?: string | null;
  setupGrade?: string | null;
  setupScore?: string | number | null;
  entryTime?: string | null;
  exitTime?: string | null;
  duration?: string | null;
  notes?: string | null;
  lessons?: string | null;
  description?: string | null;
  tags?: string[] | null;
  setupJson?: string | null;
  thesisJson?: string | null;
}

export interface FormatterTaskInput {
  id: string;
  title: string;
  description?: string | null;
  notes?: string | null;
  priority: string; // low | medium | high | urgent
  status: string; // pending | in_progress | completed
  dueDate?: string | null;
  dueTime?: string | null;
  listName?: string;
  subtasks?: Array<{ id: string; title: string; completed: boolean }> | null;
  reminderMinutesBefore?: number;
}

export interface TemplateConfigOptions {
  includeScreenshots?: boolean;
  includeTags?: boolean;
  includeDescription?: boolean;
  includeRisk?: boolean;
  includePerformance?: boolean;
  includeAccountName?: boolean;
  templateType?: "standard" | "ict2022" | "custom";
  customTemplateJson?: string | null;
}

/**
 * Escapes characters that have special meaning in Telegram HTML parse mode.
 */
export function escapeHtml(text: string | null | undefined): string {
  if (!text) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Normalizes an array of tag strings into valid Telegram hashtags.
 * e.g., "Liquidity Sweep" -> "#LiquiditySweep", "EUR/USD" -> "#EURUSD"
 */
export function formatHashtags(tags: string[] | null | undefined): string {
  if (!tags || !Array.isArray(tags) || tags.length === 0) return "";
  const set = new Set<string>();

  for (const tag of tags) {
    if (!tag) continue;
    // Strip non-alphanumeric except underscores, capitalize words
    const clean = tag
      .trim()
      .split(/[\s_\-/]+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("")
      .replace(/[^A-Za-z0-9_]/g, "");

    if (clean.length > 0) {
      set.add(`#${clean}`);
    }
  }

  return Array.from(set).join(" ");
}

/**
 * Formats monetary amounts from cents with appropriate currency symbols and signs.
 */
export function formatCurrencyCents(
  cents: number | null | undefined,
  currency = "USD"
): string {
  if (cents === null || cents === undefined) return "N/A";
  const val = cents / 100;
  const sym = currency === "GBP" ? "£" : currency === "EUR" ? "€" : "$";
  const sign = val > 0 ? "+" : val < 0 ? "-" : "";
  const abs = Math.abs(val).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${sym}${abs}`;
}

/**
 * Formats human-readable trade status label.
 */
export function formatTradeOutcome(status: string): string {
  const s = status.toLowerCase();
  if (s === "open") return "Ongoing ⏳";
  if (s === "win" || s === "partial_win") return "Win 🎯";
  if (s === "loss" || s === "partial_loss") return "Loss ❌";
  if (s === "breakeven") return "Breakeven ⚖️";
  if (s === "cancelled") return "Cancelled 🚫";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Standard Trading Template
 */
export function renderStandardTemplate(
  trade: FormatterTradeInput,
  options: TemplateConfigOptions = {}
): string {
  const symbol = escapeHtml(trade.instrumentSymbol.toUpperCase());
  const direction = trade.direction.toLowerCase() === "long" ? "Long 🟢" : "Short 🔴";
  const session = trade.session ? escapeHtml(trade.session.toUpperCase()) : "N/A";

  const lines: string[] = [];
  lines.push(`📊 <b>ASSET: ${symbol}</b>`);
  lines.push(`📈 <b>DIRECTION: ${direction}</b>`);
  if (trade.session) {
    lines.push(`⏰ <b>SESSION: ${session}</b>`);
  }
  lines.push("");

  // Section 1: Trade Information
  lines.push("<b>1. TRADE INFORMATION</b>");
  if (trade.strategyName) {
    lines.push(`• Strategy: ${escapeHtml(trade.strategyName)}`);
  }
  if (trade.timeframe) {
    lines.push(`• Timeframe: ${escapeHtml(trade.timeframe)}`);
  }
  const entry = trade.entryPriceAvg ?? trade.plannedEntryPrice;
  if (entry) {
    lines.push(`• Entry: ${escapeHtml(String(entry))}`);
  }
  if (trade.plannedStopPrice) {
    lines.push(`• Stop Loss: ${escapeHtml(String(trade.plannedStopPrice))}`);
  }
  if (trade.plannedTargetPrice) {
    lines.push(`• Take Profit: ${escapeHtml(String(trade.plannedTargetPrice))}`);
  }
  if (options.includeAccountName && trade.accountName) {
    lines.push(`• Account: ${escapeHtml(trade.accountName)}`);
  }
  lines.push("");

  // Section 2: Risk & Management
  if (options.includeRisk !== false || options.includePerformance !== false) {
    lines.push("<b>2. RISK &amp; MANAGEMENT</b>");
    if (options.includeRisk !== false) {
      if (trade.plannedRiskPct) {
        lines.push(`• Risk: ${escapeHtml(String(trade.plannedRiskPct))}%`);
      }
      if (trade.plannedRR) {
        lines.push(`• Planned R:R: 1:${escapeHtml(String(trade.plannedRR))}`);
      }
    }
    if (options.includePerformance !== false) {
      lines.push(`• Outcome: ${formatTradeOutcome(trade.status)}`);
      if (trade.actualR !== null && trade.actualR !== undefined) {
        lines.push(`• Actual R: ${escapeHtml(String(trade.actualR))}R`);
      }
      if (trade.netPnlCents !== null && trade.netPnlCents !== undefined && trade.status !== "open") {
        lines.push(
          `• Net P&amp;L: ${formatCurrencyCents(trade.netPnlCents, trade.accountCurrency || "USD")}`
        );
      }
    }
    lines.push("");
  }

  // Section 3: Notes & Description
  const hasDesc = options.includeDescription !== false && (trade.description || trade.notes);
  if (hasDesc) {
    lines.push("<b>3. NOTES</b>");
    const noteText = trade.description || trade.notes;
    lines.push(escapeHtml(noteText));
    lines.push("");
  }

  // Hashtags
  if (options.includeTags !== false) {
    const defaultTags = [trade.instrumentSymbol, trade.direction];
    if (trade.session) defaultTags.push(trade.session);
    if (trade.status && trade.status !== "open") defaultTags.push(trade.status);
    const userTags = trade.tags || [];
    const allTags = Array.from(new Set([...defaultTags, ...userTags]));
    const tagsFormatted = formatHashtags(allTags);
    if (tagsFormatted) {
      lines.push(tagsFormatted);
    }
  }

  return lines.join("\n").trim();
}

/**
 * ICT 2022 Template
 */
export function renderIctTemplate(
  trade: FormatterTradeInput,
  options: TemplateConfigOptions = {}
): string {
  const symbol = escapeHtml(trade.instrumentSymbol.toUpperCase());
  const direction = trade.direction.toLowerCase() === "long" ? "Long 🟢" : "Short 🔴";
  const session = trade.session ? escapeHtml(trade.session.toUpperCase()) : "N/A";

  const lines: string[] = [];
  lines.push(`📊 <b>ASSET: ${symbol}</b>`);
  lines.push(`📈 <b>DIRECTION: ${direction}</b>`);
  if (trade.session) {
    lines.push(`⏰ <b>SESSION: ${session}</b>`);
  }
  lines.push("");

  // Parse structured setup/thesis JSON if available
  let setup: any = {};
  let thesis: any = {};
  try {
    if (trade.setupJson) setup = JSON.parse(trade.setupJson);
  } catch {}
  try {
    if (trade.thesisJson) thesis = JSON.parse(trade.thesisJson);
  } catch {}

  // 1. HTF Context
  const dol = setup.htfContext?.dol || thesis.liquidityTarget || setup.dol;
  const pdArray = setup.htfContext?.pdArray || setup.pdArray;
  const htfBias = setup.htfContext?.bias || setup.bias;
  const confluence = setup.htfContext?.confluence || thesis.confirms;

  if (dol || pdArray || htfBias || confluence) {
    lines.push("<b>1️⃣ HIGH-TIME-FRAME (HTF) CONTEXT</b>");
    if (dol) lines.push(`• Draw on Liquidity (DOL): ${escapeHtml(dol)}`);
    if (pdArray) lines.push(`• HTF PD Array: ${escapeHtml(pdArray)}`);
    if (htfBias) lines.push(`• Market Bias: ${escapeHtml(htfBias)}`);
    if (confluence) lines.push(`• Confluence: ${escapeHtml(confluence)}`);
    lines.push("");
  }

  // 2. ICT 2022 Entry Execution
  const sweep = setup.liquidity?.sweep || setup.liquiditySweep || setup.sweep;
  const mss = setup.structure?.mss || setup.mss || setup.marketStructureShift;
  const fvg = setup.entryModel?.fvg || setup.fvg || setup.entryFvg;
  const entryModel = setup.entryModel?.model || setup.model;

  if (sweep || mss || fvg || entryModel) {
    lines.push("<b>2️⃣ ICT 2022 ENTRY EXECUTION</b>");
    if (sweep) lines.push(`• Liquidity Sweep: ${escapeHtml(sweep)}`);
    if (mss) lines.push(`• Market Structure Shift (MSS): ${escapeHtml(mss)}`);
    if (fvg) lines.push(`• Entry FVG / IFVG: ${escapeHtml(fvg)}`);
    if (entryModel) lines.push(`• Model: ${escapeHtml(entryModel)}`);
    lines.push("");
  }

  // 3. Management & Metrics
  lines.push("<b>3️⃣ MANAGEMENT &amp; METRICS</b>");
  if (trade.plannedRR) {
    lines.push(`• Risk / Reward (RR): 1:${escapeHtml(String(trade.plannedRR))}`);
  }
  if (trade.plannedRiskPct) {
    lines.push(`• Risk %: ${escapeHtml(String(trade.plannedRiskPct))}%`);
  }
  lines.push(`• Outcome: ${formatTradeOutcome(trade.status)}`);
  if (trade.actualR !== null && trade.actualR !== undefined) {
    lines.push(`• Final R: ${escapeHtml(String(trade.actualR))}R`);
  }
  if (trade.netPnlCents !== null && trade.netPnlCents !== undefined && trade.status !== "open") {
    lines.push(
      `• Net P&amp;L: ${formatCurrencyCents(trade.netPnlCents, trade.accountCurrency || "USD")}`
    );
  }
  lines.push("");

  // 4. Lesson / Emotional Note
  const lesson = trade.lessons || trade.notes || trade.description;
  if (lesson && options.includeDescription !== false) {
    lines.push("<b>4️⃣ LESSON / EMOTIONAL NOTE</b>");
    lines.push(escapeHtml(lesson));
    lines.push("");
  }

  // Hashtags
  if (options.includeTags !== false) {
    const ictTags = ["ICT2022", trade.instrumentSymbol, trade.direction];
    if (trade.session) ictTags.push(trade.session);
    if (trade.status && trade.status !== "open") ictTags.push(trade.status);
    const userTags = trade.tags || [];
    const allTags = Array.from(new Set([...ictTags, ...userTags]));
    const tagsFormatted = formatHashtags(allTags);
    if (tagsFormatted) {
      lines.push(tagsFormatted);
    }
  }

  return lines.join("\n").trim();
}

export const DEFAULT_NEW_TRADE_TEMPLATE = `📊 <b>TRADE ENTRY: {{asset}} ({{direction}})</b>
⏰ Session: {{session}}
📈 Strategy: {{strategy}}
⏱ Timeframe: {{timeframe}}

<b>Execution & Levels</b>
• Entry: {{entry}}
• Stop Loss: {{stop_loss}}
• Take Profit: {{take_profit}}
• Risk: {{risk_percent}}
• Planned R:R: {{risk_reward}}
• Position Size: {{position_size}}
• Account: {{account}}

<b>Notes & Bias</b>
• Notes: {{notes}}

{{tags}}`;

export const DEFAULT_CLOSURE_TEMPLATE = `🎯 <b>TRADE CLOSED: {{asset}} ({{direction}})</b>

• Outcome: {{outcome}}
• Exit Price: {{exit}}
• Realized R: {{actual_r}}
• Net P&L: {{net_pnl}}
• Duration: {{duration}}

<b>Lessons & Review</b>
• Lessons: {{lessons}}
• Notes: {{notes}}

{{tags}}`;

export const DEFAULT_PARTIAL_EXIT_TEMPLATE = `✂️ <b>PARTIAL EXIT TAKEN: {{asset}} ({{direction}})</b>

• Outcome: {{outcome}}
• Partial Exit Price: {{exit}}
• Secured R: {{actual_r}}
• Partial Net P&L: {{net_pnl}}
• Remaining Position: {{position_size}}

<b>Notes</b>
• Notes: {{notes}}

{{tags}}`;

/**
 * Custom Template Engine
 * Replaces placeholders safely and suppresses unpopulated rows.
 */
export function renderCustomTemplate(
  trade: FormatterTradeInput,
  templatePattern: string,
  options: TemplateConfigOptions = {}
): string {
  if (!templatePattern || typeof templatePattern !== "string") {
    return renderStandardTemplate(trade, options);
  }

  const symbol = escapeHtml(trade.instrumentSymbol.toUpperCase());
  const direction = trade.direction.toLowerCase() === "long" ? "Long 🟢" : "Short 🔴";
  const market = trade.market ? escapeHtml(trade.market) : "N/A";
  const status = escapeHtml(trade.status || "open");
  const outcome = formatTradeOutcome(trade.status);
  const session = trade.session ? escapeHtml(trade.session.toUpperCase()) : "N/A";
  const timeframe = trade.timeframe ? escapeHtml(trade.timeframe) : "N/A";
  const entry = trade.entryPriceAvg ?? trade.plannedEntryPrice ?? "N/A";
  const exit = trade.exitPriceAvg ?? "N/A";
  const stopLoss = trade.plannedStopPrice ?? "N/A";
  const takeProfit = trade.plannedTargetPrice ?? "N/A";
  const riskPct = trade.plannedRiskPct ? `${trade.plannedRiskPct}%` : "N/A";
  const riskReward = trade.plannedRR ? `1:${trade.plannedRR}` : "N/A";
  const actualR = trade.actualR !== null && trade.actualR !== undefined ? `${trade.actualR}R` : "N/A";
  const netPnl =
    trade.netPnlCents !== null && trade.netPnlCents !== undefined
      ? formatCurrencyCents(trade.netPnlCents, trade.accountCurrency || "USD")
      : "N/A";
  const grossPnl =
    trade.grossPnlCents !== null && trade.grossPnlCents !== undefined
      ? formatCurrencyCents(trade.grossPnlCents, trade.accountCurrency || "USD")
      : "N/A";
  const fees =
    trade.feesCents !== null && trade.feesCents !== undefined
      ? formatCurrencyCents(trade.feesCents, trade.accountCurrency || "USD")
      : "N/A";
  const positionSize =
    trade.positionSize !== null && trade.positionSize !== undefined ? String(trade.positionSize) : "N/A";
  const pnlPercent =
    trade.pnlPercent !== null && trade.pnlPercent !== undefined ? `${trade.pnlPercent}%` : "N/A";
  const strategy = trade.strategyName ? escapeHtml(trade.strategyName) : "N/A";
  const account = trade.accountName ? escapeHtml(trade.accountName) : "N/A";
  const grade = trade.setupGrade ? escapeHtml(trade.setupGrade) : "N/A";
  const score = trade.setupScore ? escapeHtml(String(trade.setupScore)) : "N/A";
  const entryTime = trade.entryTime ? escapeHtml(trade.entryTime) : "N/A";
  const exitTime = trade.exitTime ? escapeHtml(trade.exitTime) : "N/A";
  const duration = trade.duration ? escapeHtml(trade.duration) : "N/A";
  const notes = escapeHtml(trade.notes || "");
  const lessons = escapeHtml(trade.lessons || "");
  const description = escapeHtml(trade.description || trade.notes || "");

  const allTags = [trade.instrumentSymbol, trade.direction, ...(trade.tags || [])];
  const tags = formatHashtags(allTags);

  const replacements: Record<string, string> = {
    "{{asset}}": symbol,
    "{{direction}}": direction,
    "{{market}}": market,
    "{{status}}": status,
    "{{outcome}}": outcome,
    "{{session}}": session,
    "{{timeframe}}": timeframe,
    "{{strategy}}": strategy,
    "{{entry}}": escapeHtml(String(entry)),
    "{{exit}}": escapeHtml(String(exit)),
    "{{stop_loss}}": escapeHtml(String(stopLoss)),
    "{{take_profit}}": escapeHtml(String(takeProfit)),
    "{{risk_percent}}": escapeHtml(String(riskPct)),
    "{{risk_reward}}": escapeHtml(String(riskReward)),
    "{{actual_r}}": escapeHtml(String(actualR)),
    "{{position_size}}": escapeHtml(positionSize),
    "{{net_pnl}}": netPnl,
    "{{gross_pnl}}": grossPnl,
    "{{fees}}": fees,
    "{{pnl_percent}}": escapeHtml(pnlPercent),
    "{{description}}": description,
    "{{notes}}": notes,
    "{{lessons}}": lessons,
    "{{tags}}": tags,
    "{{account}}": account,
    "{{grade}}": grade,
    "{{score}}": score,
    "{{entry_time}}": entryTime,
    "{{exit_time}}": exitTime,
    "{{duration}}": duration,
  };

  let result = templatePattern;
  for (const [placeholder, val] of Object.entries(replacements)) {
    result = result.replaceAll(placeholder, val);
  }

  // Remove lines that ended up as "Key: N/A", empty bullet points, or unpopulated labels
  return result
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true; // keep empty blank line dividers
      if (trimmed === "•" || trimmed === "-" || trimmed === "*") return false;
      if (
        trimmed.endsWith(": N/A") ||
        trimmed.endsWith(": <i>N/A</i>") ||
        trimmed.endsWith(": &lt;N/A&gt;") ||
        trimmed.endsWith(": &lt;None&gt;")
      ) {
        return false;
      }
      if (trimmed.endsWith(": ") || trimmed.endsWith(":")) return false;
      return true;
    })
    .join("\n")
    .trim();
}

/**
 * Universal Formatter Dispatcher
 */
export function formatTradePublicationMessage(
  trade: FormatterTradeInput,
  options: TemplateConfigOptions = {}
): string {
  const t = options.templateType || "standard";
  if (t === "ict2022") {
    return renderIctTemplate(trade, options);
  }
  if (t === "custom" && options.customTemplateJson) {
    try {
      const parsed = JSON.parse(options.customTemplateJson);
      const customPattern = parsed.events?.newTrade || parsed.templateText;
      if (customPattern) {
        return renderCustomTemplate(trade, customPattern, options);
      }
    } catch {}
  }
  return renderStandardTemplate(trade, options);
}

/**
 * Trade Closure Update Message
 * Sent as a reply to the original Telegram publication when an open trade is closed.
 */
export function formatTradeClosureUpdateMessage(
  trade: FormatterTradeInput,
  options: TemplateConfigOptions = {}
): string {
  if (options.templateType === "custom" && options.customTemplateJson) {
    try {
      const parsed = JSON.parse(options.customTemplateJson);
      if (parsed.events?.tradeClosure) {
        return renderCustomTemplate(trade, parsed.events.tradeClosure, options);
      }
    } catch {}
  }

  const symbol = escapeHtml(trade.instrumentSymbol.toUpperCase());
  const direction = trade.direction.toLowerCase() === "long" ? "Long 🟢" : "Short 🔴";
  const outcome = formatTradeOutcome(trade.status);

  const lines: string[] = [];
  lines.push(`🎯 <b>TRADE CLOSED UPDATE: ${symbol} (${direction})</b>`);
  lines.push("");
  lines.push(`• <b>Final Outcome:</b> ${outcome}`);
  if (trade.exitPriceAvg) {
    lines.push(`• <b>Exit Price:</b> ${escapeHtml(String(trade.exitPriceAvg))}`);
  }
  if (trade.actualR !== null && trade.actualR !== undefined) {
    lines.push(`• <b>Final R:</b> ${escapeHtml(String(trade.actualR))}R`);
  }
  if (trade.netPnlCents !== null && trade.netPnlCents !== undefined) {
    lines.push(
      `• <b>Realized Net P&amp;L:</b> ${formatCurrencyCents(
        trade.netPnlCents,
        trade.accountCurrency || "USD"
      )}`
    );
  }
  if (trade.lessons || trade.notes) {
    lines.push("");
    lines.push("<b>Lessons / Execution Notes:</b>");
    lines.push(escapeHtml(trade.lessons || trade.notes));
  }

  return lines.join("\n").trim();
}

/**
 * Trade Partial Exit Update Message
 * Sent as a reply to the original Telegram publication when partial profits are taken.
 */
export function formatTradePartialExitMessage(
  trade: FormatterTradeInput,
  options: TemplateConfigOptions = {}
): string {
  if (options.templateType === "custom" && options.customTemplateJson) {
    try {
      const parsed = JSON.parse(options.customTemplateJson);
      if (parsed.events?.partialExit) {
        return renderCustomTemplate(trade, parsed.events.partialExit, options);
      }
    } catch {}
  }

  const symbol = escapeHtml(trade.instrumentSymbol.toUpperCase());
  const direction = trade.direction.toLowerCase() === "long" ? "Long 🟢" : "Short 🔴";
  const outcome = formatTradeOutcome(trade.status);

  const lines: string[] = [];
  lines.push(`✂️ <b>PARTIAL EXIT UPDATE: ${symbol} (${direction})</b>`);
  lines.push("");
  lines.push(`• <b>Status:</b> ${outcome}`);
  if (trade.exitPriceAvg) {
    lines.push(`• <b>Partial Exit Price:</b> ${escapeHtml(String(trade.exitPriceAvg))}`);
  }
  if (trade.actualR !== null && trade.actualR !== undefined) {
    lines.push(`• <b>Secured R:</b> ${escapeHtml(String(trade.actualR))}R`);
  }
  if (trade.netPnlCents !== null && trade.netPnlCents !== undefined) {
    lines.push(
      `• <b>Secured Net P&amp;L:</b> ${formatCurrencyCents(
        trade.netPnlCents,
        trade.accountCurrency || "USD"
      )}`
    );
  }
  if (trade.positionSize) {
    lines.push(`• <b>Remaining Size:</b> ${escapeHtml(String(trade.positionSize))}`);
  }
  if (trade.lessons || trade.notes) {
    lines.push("");
    lines.push("<b>Notes:</b>");
    lines.push(escapeHtml(trade.lessons || trade.notes));
  }

  return lines.join("\n").trim();
}

/**
 * Trading To-Do Private Reminder Message Formatter
 */
export function formatTradingTodoReminderMessage(
  task: FormatterTaskInput,
  options: { baseUrl?: string; isOverdue?: boolean } = {}
): { text: string; replyMarkup: any } {
  const priorityEmoji =
    task.priority === "urgent"
      ? "🚨 URGENT"
      : task.priority === "high"
      ? "🔥 HIGH"
      : task.priority === "low"
      ? "🟢 LOW"
      : "⚡ MEDIUM";

  const lines: string[] = [];
  if (options.isOverdue) {
    lines.push("⚠️ <b>ALPHAPIPS — OVERDUE TRADING TASK</b>");
    lines.push("");
    lines.push(`📌 <b>${escapeHtml(task.title)}</b>`);
    lines.push("🚨 <i>This task is currently past due!</i>");
  } else {
    lines.push("🔔 <b>ALPHAPIPS — TRADING REMINDER</b>");
    lines.push("");
    lines.push(`📌 <b>${escapeHtml(task.title)}</b>`);

    if (task.reminderMinutesBefore && task.reminderMinutesBefore > 0) {
      lines.push(`<i>Due in ${task.reminderMinutesBefore} minutes</i>`);
    } else if (task.dueTime) {
      lines.push(`<i>Scheduled for ${escapeHtml(task.dueTime)}</i>`);
    }
  }
  lines.push("");

  lines.push("<b>Task Details</b>");
  lines.push(`• Priority: ${priorityEmoji}`);
  if (task.listName) {
    lines.push(`• List: ${escapeHtml(task.listName)}`);
  }
  if (task.dueDate) {
    lines.push(`• Due Date: ${escapeHtml(task.dueDate)}`);
  }
  if (task.dueTime) {
    lines.push(`• Due Time: ${escapeHtml(task.dueTime)}`);
  }

  if (task.description) {
    lines.push("");
    lines.push("<b>Description:</b>");
    lines.push(escapeHtml(task.description));
  }

  if (task.subtasks && task.subtasks.length > 0) {
    lines.push("");
    lines.push("<b>Checklist:</b>");
    for (const sub of task.subtasks.slice(0, 5)) {
      const mark = sub.completed ? "☑️" : "⬜";
      lines.push(`${mark} ${escapeHtml(sub.title)}`);
    }
    if (task.subtasks.length > 5) {
      lines.push(`<i>...and ${task.subtasks.length - 5} more item(s)</i>`);
    }
  }

  // Interactive inline keyboard
  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: "✅ Mark Complete",
          callback_data: `task_done:${task.id}`,
        },
      ],
      [
        {
          text: "⏰ Snooze 15m",
          callback_data: `task_snooze:${task.id}:15`,
        },
        {
          text: "⏰ Snooze 1h",
          callback_data: `task_snooze:${task.id}:60`,
        },
      ],
    ],
  };

  return {
    text: lines.join("\n").trim(),
    replyMarkup,
  };
}

// ---------------------------------------------------------------------------
// Custom Per-Trade Composer Placeholder Engine & Optional Starter Templates
// ---------------------------------------------------------------------------

export interface ComposerPlaceholderDefinition {
  key: string;
  token: string;
  label: string;
}

export const TRADE_PLACEHOLDERS: ComposerPlaceholderDefinition[] = [
  { key: "symbol", token: "{{symbol}}", label: "Symbol" },
  { key: "asset", token: "{{asset}}", label: "Asset / Market" },
  { key: "direction", token: "{{direction}}", label: "Direction" },
  { key: "account", token: "{{account}}", label: "Account" },
  { key: "entry", token: "{{entry}}", label: "Entry Price" },
  { key: "stop_loss", token: "{{stop_loss}}", label: "Stop Loss" },
  { key: "take_profit", token: "{{take_profit}}", label: "Take Profit" },
  { key: "position_size", token: "{{position_size}}", label: "Position Size" },
  { key: "risk_percent", token: "{{risk_percent}}", label: "Risk %" },
  { key: "risk_reward", token: "{{risk_reward}}", label: "R:R" },
  { key: "session", token: "{{session}}", label: "Session" },
  { key: "strategy", token: "{{strategy}}", label: "Strategy" },
  { key: "opened_at", token: "{{opened_at}}", label: "Opened Time" },
  { key: "closed_at", token: "{{closed_at}}", label: "Closed Time" },
  { key: "result", token: "{{result}}", label: "Outcome" },
  { key: "net_pnl", token: "{{net_pnl}}", label: "Net P&L" },
  { key: "r_multiple", token: "{{r_multiple}}", label: "R Multiple" },
  { key: "notes", token: "{{notes}}", label: "Trade Notes" },
];

export const BUILT_IN_COMPOSER_TEMPLATES: Array<{
  id: string;
  name: string;
  description: string;
  parseMode: "plain" | "HTML";
  content: string;
}> = [
  {
    id: "builtin_new_trade",
    name: "New Trade Setup",
    description: "Clean entry, SL/TP & risk summary",
    parseMode: "HTML",
    content: [
      "📊 <b>{{symbol}}</b> ({{direction}})",
      "• Strategy: {{strategy}}",
      "• Session: {{session}}",
      "• Entry: {{entry}} | SL: {{stop_loss}} | TP: {{take_profit}}",
      "• Risk: {{risk_percent}} | R:R {{risk_reward}}",
      "",
      "📝 {{notes}}",
    ].join("\n"),
  },
  {
    id: "builtin_closure",
    name: "Trade Closure Recap",
    description: "Result, Net P&L, R-multiple & takeaway",
    parseMode: "HTML",
    content: [
      "🏁 <b>{{symbol}}</b> — {{result}}",
      "• Direction: {{direction}} | Account: {{account}}",
      "• Entry: {{entry}} → Exit / TP: {{take_profit}}",
      "• Result: {{net_pnl}} ({{r_multiple}})",
      "",
      "📝 {{notes}}",
    ].join("\n"),
  },
  {
    id: "builtin_partial_exit",
    name: "Partial Exit / Management",
    description: "Concise update for active position scale-outs",
    parseMode: "HTML",
    content: [
      "✂️ <b>{{symbol}}</b> ({{direction}}) Update",
      "• Entry: {{entry}} | SL: {{stop_loss}} | TP: {{take_profit}}",
      "• Realized / Current: {{net_pnl}} ({{r_multiple}})",
      "",
      "📝 {{notes}}",
    ].join("\n"),
  },
];

function formatMoneyValue(cents: number | null | undefined, currency?: string | null): string {
  if (cents == null || !Number.isFinite(cents)) return "";
  const sym = currency === "EUR" ? "€" : currency === "GBP" ? "£" : "$";
  const sign = cents > 0 ? "+" : cents < 0 ? "-" : "";
  const abs = (Math.abs(cents) / 100).toFixed(2);
  return `${sign}${sym}${abs}`;
}

function formatDateValue(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function buildTradePlaceholderValues(trade: FormatterTradeInput): Record<string, string> {
  const entry = trade.entryPriceAvg ?? trade.plannedEntryPrice;
  const sl = trade.plannedStopPrice;
  const tp = trade.exitPriceAvg ?? trade.plannedTargetPrice;
  const isClosed =
    trade.status !== "open" &&
    trade.status !== "planned" &&
    trade.status !== "cancelled";
  const riskPct =
    trade.plannedRiskPct != null && String(trade.plannedRiskPct).trim() !== ""
      ? `${trade.plannedRiskPct}%`
      : "";
  const rMult =
    isClosed && trade.actualR != null && String(trade.actualR).trim() !== ""
      ? `${Number(trade.actualR) > 0 ? "+" : ""}${trade.actualR}R`
      : "";
  const rr =
    trade.plannedRR != null && String(trade.plannedRR).trim() !== ""
      ? `${trade.plannedRR}R`
      : "";

  return {
    symbol: String(trade.instrumentSymbol || "").toUpperCase(),
    asset: String(trade.market || "").toUpperCase(),
    direction: trade.direction ? trade.direction.toUpperCase() : "",
    account: trade.accountName ? String(trade.accountName) : "",
    entry: entry != null ? String(entry) : "",
    stop_loss: sl != null ? String(sl) : "",
    take_profit: tp != null ? String(tp) : "",
    position_size: trade.positionSize != null ? String(trade.positionSize) : "",
    risk_percent: riskPct,
    risk_reward: rr,
    session: trade.session ? String(trade.session).replace(/_/g, " ").toUpperCase() : "",
    strategy: trade.strategyName ? String(trade.strategyName) : "",
    opened_at: formatDateValue(trade.entryTime),
    closed_at: isClosed ? formatDateValue(trade.exitTime) : "",
    result: trade.status ? String(trade.status).replace(/_/g, " ").toUpperCase() : "",
    net_pnl: isClosed ? formatMoneyValue(trade.netPnlCents, trade.accountCurrency) : "",
    r_multiple: rMult,
    timeframe: trade.timeframe ? String(trade.timeframe) : "",
    grade: trade.setupGrade ? String(trade.setupGrade) : "",
    notes: trade.notes ? String(trade.notes).trim() : "",
  };
}

/**
 * Renders a user-composed or template-inserted Telegram post containing `{{placeholder}}` tokens.
 * When `parseMode === "HTML"`, substituted trade field values are HTML-escaped safely.
 * Missing fields resolve cleanly to an empty string or fallback without crashing or leaking `undefined`.
 */
export function renderMessagePlaceholders(
  templateText: string,
  trade: FormatterTradeInput,
  options: { parseMode?: "plain" | "HTML"; missingFallback?: string } = {}
): string {
  const values = buildTradePlaceholderValues(trade);
  const parseMode = options.parseMode ?? "plain";
  const fallback = options.missingFallback ?? "";

  return String(templateText || "").replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, rawKey) => {
    const key = String(rawKey).toLowerCase();
    const rawVal = values[key] ?? "";
    const resolved = rawVal !== "" ? rawVal : fallback;
    return parseMode === "HTML" ? escapeHtml(resolved) : resolved;
  });
}

/**
 * Sanitizes / normalizes user text for the selected Telegram parseMode.
 */
export function prepareOutgoingTelegramText(
  messageText: string,
  parseMode: "plain" | "HTML"
): string {
  const trimmed = String(messageText || "").trim();
  if (!trimmed) return "";
  if (parseMode === "plain") {
    return trimmed;
  }
  return trimmed;
}

