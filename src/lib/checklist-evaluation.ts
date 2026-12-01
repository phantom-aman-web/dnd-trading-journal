/**
 * DnD — Checklist evaluation domain module.
 *
 * Replaces the hardcoded A+/A/B/C grade→score mapping in the trade form
 * (which was: A+→0.92, A→0.80, B→0.62, C→0.45) with real weighted
 * checklist evaluation.
 *
 * Pipeline:
 *   1. User checks off checklist items (each item has a `weight`).
 *   2. `calculateChecklistScore` computes the weighted ratio (0..1).
 *   3. `deriveGrade` maps the score to a grade using configurable thresholds
 *      (the `gradingThresholdsJson` stored on `ChecklistVersion`).
 *   4. `evaluateChecklist` combines the above and applies a "required item"
 *      cap: if any item with `required: true` is unchecked, the grade is
 *      capped at "C" (or "Invalid" if the score is below the C threshold).
 *
 * Storage mapping (on `TradeChecklistEvaluation`):
 *   - rawAnswersJson   = JSON.stringify(answers)
 *   - weightedScore    = score.toString()  (decimal string 0..1)
 *   - finalGrade       = grade
 *
 * Pure functions. No I/O. Safe for both server and client use. Mirrors the
 * strict-Typescript / never-NaN conventions of `src/lib/decimal.ts` and
 * `src/lib/calculations.ts`.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Grade bands used across the app (matches `Trade.setupGrade` comment). */
export type Grade = "A+" | "A" | "B" | "C" | "Invalid";

/**
 * A single checklist item definition.
 *
 * Mirrors the per-item shape stored in `ChecklistVersion.itemsJson`:
 *   [{ id, text, required, weight, evidenceRequired }]
 */
export interface ChecklistItem {
  /** Stable id (used as the key in `ChecklistAnswer`). */
  id: string;
  /** Human-readable prompt shown to the user. */
  text: string;
  /** If true, an unchecked copy caps the resulting grade at "C" or lower. */
  required: boolean;
  /** Relative importance. Must be a finite, non-negative number. */
  weight: number;
  /** If true, the user is expected to attach evidence (screenshot, etc.). */
  evidenceRequired: boolean;
}

/** One item's answer from the user. */
export interface ChecklistAnswerValue {
  /** Whether the user checked the box. */
  checked: boolean;
  /** Optional free-text note for context/evidence. */
  note?: string;
}

/**
 * Answers map keyed by `ChecklistItem.id`. Stored as
 * `TradeChecklistEvaluation.rawAnswersJson`.
 *
 * Shape: `{ [itemId]: { checked: boolean; note?: string } }`.
 */
export type ChecklistAnswer = Record<string, ChecklistAnswerValue>;

/**
 * Score→grade thresholds. Each value is the minimum score required for that
 * grade. Stored as `ChecklistVersion.gradingThresholdsJson`.
 *
 * Example: { "A+": 0.9, "A": 0.75, "B": 0.6, "C": 0.4, "confluenceBonusWeight": 0.22 }
 */
export type GradingThresholds = Partial<Record<Exclude<Grade, "Invalid">, number>> & {
  /** Secondary weight (0..0.25) awarded for Additional Confluence ONLY once all required rules are met. */
  confluenceBonusWeight?: number;
};

/** Result of a full checklist evaluation. */
export interface ChecklistEvaluation {
  /** Composite setup quality score in [0, 1] prioritizing Required rules cleanly over Additional Confluence. */
  score: number;
  /** Grade after applying mandatory-rule gating and confluence bonus distinction. */
  grade: Grade;
  /** Uncapped grade derived purely from execution score before mandatory-rule capping. */
  rawGrade: Grade;
  /** True if any required item is unchecked. */
  requiredItemsMissing: boolean;
  /** Number of required items currently checked. */
  requiredCheckedCount: number;
  /** Total number of required items. */
  requiredTotalCount: number;
  /** Weighted completion ratio (0..1) of Required rules, or null when no required rules exist. */
  requiredScore: number | null;
  /** Required Rule Adherence percentage (0..100), or null when no required rules exist. */
  requiredAdherencePct: number | null;
  /** Number of Additional Confluence (optional) items currently checked. */
  optionalCheckedCount: number;
  /** Total number of Additional Confluence (optional) items. */
  optionalTotalCount: number;
  /** Weighted completion ratio (0..1) of Additional Confluence rules, or null when none exist. */
  confluenceScore: number | null;
  /** Additional Confluence percentage (0..100), or null when no additional confluence rules exist. */
  confluenceScorePct: number | null;
  /** Bonus weight [0..1] contributed by Additional Confluence to `score`. */
  confluenceBonusApplied: number;
  /** IDs of items that are checked + `evidenceRequired` but have no note. */
  evidenceMissing: string[];
}

// ---------------------------------------------------------------------------
// Defaults & constants
// ---------------------------------------------------------------------------

/**
 * Default grading thresholds. Used when a `ChecklistVersion` does not specify
 * its own `gradingThresholdsJson`. Matches the seed ("A+ Setup" v1.0).
 */
export const DEFAULT_GRADING_THRESHOLDS: GradingThresholds = {
  "A+": 0.9,
  A: 0.75,
  B: 0.6,
  C: 0.4,
};

/**
 * Default share (22%) of the composite setup score reserved as a positive
 * supporting bonus for Additional Confluence once 100% of Required rules are
 * satisfied. Required rules hold the remaining 78% baseline (above the "A"
 * threshold of 0.75), ensuring:
 *   - 4/4 Req + 0/2 Conf -> 100% Required Adherence, 0.78 score -> Grade "A"
 *   - 4/4 Req + 1/2 Conf -> 100% Required Adherence, 0.89 score -> Grade "A"
 *   - 4/4 Req + 2/2 Conf -> 100% Required Adherence, 1.00 score -> Grade "A+"
 * Missing any required rule strips the confluence bonus and caps grade <= "C".
 */
export const DEFAULT_CONFLUENCE_WEIGHT = 0.22;

/**
 * Ordered list of grade bands, from highest to lowest. Used to find the
 * highest threshold that the score meets.
 */
const GRADE_ORDER: ReadonlyArray<Exclude<Grade, "Invalid">> = ["A+", "A", "B", "C"];

// ---------------------------------------------------------------------------
// Core scoring
// ---------------------------------------------------------------------------

function resolveConfluenceWeight(thresholds?: GradingThresholds | null): number {
  const raw = thresholds && typeof thresholds === "object" ? thresholds.confluenceBonusWeight : undefined;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.min(0.25, raw));
  }
  return DEFAULT_CONFLUENCE_WEIGHT;
}

function computeBucketMetrics(
  bucketItems: ChecklistItem[],
  answers: ChecklistAnswer,
): {
  checkedCount: number;
  totalCount: number;
  weightedRatio: number | null;
  pct: number | null;
} {
  const totalCount = bucketItems.length;
  if (totalCount === 0) {
    return { checkedCount: 0, totalCount: 0, weightedRatio: null, pct: null };
  }

  let checkedCount = 0;
  let totalWeight = 0;
  let checkedWeight = 0;

  for (const item of bucketItems) {
    const w = toFiniteNonNegative(item.weight);
    totalWeight += w;
    if (answers?.[item.id]?.checked === true) {
      checkedCount++;
      checkedWeight += w;
    }
  }

  const ratioRaw = totalWeight > 0 ? checkedWeight / totalWeight : checkedCount / totalCount;
  const clamped = Math.max(0, Math.min(1, ratioRaw));
  const weightedRatio = Math.round(clamped * 1e4) / 1e4;
  const pct = Math.round((checkedCount / totalCount) * 1000) / 10;

  return { checkedCount, totalCount, weightedRatio, pct };
}

/**
 * Compute the canonical composite checklist score in [0, 1].
 *
 * Uses Required rules as the mandatory primary determinant and Additional
 * Confluence (`required: false`) as a secondary positive factor unlocked only
 * when all Required rules are satisfied.
 */
export function calculateChecklistScore(
  items: ChecklistItem[],
  answers: ChecklistAnswer,
  thresholds?: GradingThresholds | null,
): number {
  if (!Array.isArray(items) || items.length === 0) return 0;

  const valid = items.filter((it) => it && typeof it.id === "string");
  if (valid.length === 0) return 0;

  const reqItems = valid.filter((it) => it.required === true);
  const optItems = valid.filter((it) => it.required !== true);

  const req = computeBucketMetrics(reqItems, answers);
  const opt = computeBucketMetrics(optItems, answers);
  const wc = resolveConfluenceWeight(thresholds);

  if (req.totalCount > 0 && opt.totalCount > 0) {
    if (req.checkedCount === req.totalCount) {
      const score = (1 - wc) + wc * (opt.weightedRatio ?? 0);
      return Math.round(Math.max(0, Math.min(1, score)) * 1e4) / 1e4;
    }
    const penalized = (1 - wc) * (req.weightedRatio ?? 0);
    return Math.round(Math.max(0, Math.min(1, penalized)) * 1e4) / 1e4;
  }

  if (req.totalCount > 0) {
    return req.weightedRatio ?? 0;
  }

  return opt.weightedRatio ?? 0;
}

// ---------------------------------------------------------------------------
// Grade derivation
// ---------------------------------------------------------------------------

/**
 * Normalize a thresholds object into a guaranteed-complete, ordered list of
 * [grade, threshold] pairs. Falls back to DEFAULT_GRADING_THRESHOLDS for
 * missing or null thresholds so passing `null` never degrades bands to 0.
 */
function resolveThresholds(
  thresholds?: GradingThresholds | null,
): Array<[Exclude<Grade, "Invalid">, number]> {
  const src =
    thresholds && typeof thresholds === "object" && !Array.isArray(thresholds)
      ? thresholds
      : DEFAULT_GRADING_THRESHOLDS;
  return GRADE_ORDER.map((g) => {
    const raw = src[g];
    const v =
      typeof raw === "number" && Number.isFinite(raw)
        ? toFiniteNonNegative(raw)
        : (DEFAULT_GRADING_THRESHOLDS[g] ?? 0);
    return [g, v] as [Exclude<Grade, "Invalid">, number];
  });
}

/**
 * Derive a grade from a score using configurable thresholds.
 *
 * Returns the highest grade whose threshold the score meets or exceeds.
 * If the score is below the lowest threshold (typically "C"), returns
 * "Invalid".
 *
 * Note: this function does NOT apply the required-item cap. Use
 * `evaluateChecklist` (or `applyRequiredItemCap`) for that.
 *
 * Example with `{ "A+": 0.9, "A": 0.75, "B": 0.6, "C": 0.4 }`:
 *   0.95 → "A+"
 *   0.80 → "A"
 *   0.65 → "B"
 *   0.45 → "C"
 *   0.30 → "Invalid"
 */
export function deriveGrade(
  score: number,
  thresholds?: GradingThresholds | null,
): Grade {
  const s = toFiniteNonNegative(score);
  const resolved = resolveThresholds(thresholds);

  for (const [grade, threshold] of resolved) {
    if (s >= threshold) return grade;
  }
  return "Invalid";
}

/**
 * Cap a grade based on whether all required items were checked.
 *
 * If any required item is unchecked, the grade is capped at "C" — required
 * items are considered non-negotiable for A+/A (and even B) quality setups.
 *
 * - If `grade` is already "C" or "Invalid", it is returned unchanged.
 * - If `grade` is "A+", "A", or "B" AND a required item is unchecked → "C".
 * - Otherwise `grade` is returned unchanged.
 */
export function applyRequiredItemCap(
  grade: Grade,
  items: ChecklistItem[],
  answers: ChecklistAnswer,
): Grade {
  if (grade === "A+" || grade === "A" || grade === "B") {
    if (!hasAllRequiredItemsChecked(items, answers)) return "C";
  }
  return grade;
}

/**
 * True iff every item with `required: true` has a checked answer.
 * Defensive: returns `true` for an empty/invalid items array (no required
 * items to violate).
 */
export function hasAllRequiredItemsChecked(
  items: ChecklistItem[],
  answers: ChecklistAnswer,
): boolean {
  if (!Array.isArray(items)) return true;
  for (const item of items) {
    if (!item || item.required !== true) continue;
    const ans = answers?.[item.id];
    if (!ans || ans.checked !== true) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Full evaluation
// ---------------------------------------------------------------------------

/**
 * Run the full evaluation pipeline:
 *   score    = calculateChecklistScore(items, answers)
 *   rawGrade = deriveGrade(score, thresholds)
 *   grade    = applyRequiredItemCap(rawGrade, items, answers)
 *
 * Also surfaces diagnostic info (missing required items, missing evidence)
 * that the trade form can use to warn the user before they save.
 */
export function evaluateChecklist(
  items: ChecklistItem[],
  answers: ChecklistAnswer,
  thresholds?: GradingThresholds | null,
): ChecklistEvaluation {
  const valid = Array.isArray(items)
    ? items.filter((it) => it && typeof it.id === "string")
    : [];
  const reqItems = valid.filter((it) => it.required === true);
  const optItems = valid.filter((it) => it.required !== true);

  const req = computeBucketMetrics(reqItems, answers);
  const opt = computeBucketMetrics(optItems, answers);
  const wc = resolveConfluenceWeight(thresholds);

  const score = calculateChecklistScore(valid, answers, thresholds);
  const requiredItemsMissing = req.checkedCount < req.totalCount;

  // Baseline grade evaluation:
  // - If all Required rules are met (or no Required rules exist), grade derives from `score`.
  // - If any Required rule is missing, derive execution band from Required score only (so
  //   optional confluences cannot lift a non-compliant trade) and cap strictly at <= "C".
  const baselineForGrade =
    requiredItemsMissing && req.weightedRatio != null ? req.weightedRatio : score;
  const rawGrade = valid.length === 0 ? "Invalid" : deriveGrade(baselineForGrade, thresholds);
  const grade =
    valid.length === 0
      ? "Invalid"
      : applyRequiredItemCap(rawGrade, valid, answers);

  const confluenceBonusApplied =
    req.totalCount > 0 && opt.totalCount > 0 && !requiredItemsMissing
      ? Math.round(wc * (opt.weightedRatio ?? 0) * 1e4) / 1e4
      : req.totalCount === 0 && opt.totalCount > 0
        ? score
        : 0;

  const evidenceMissing: string[] = [];
  for (const item of valid) {
    const ans = answers?.[item.id];
    const checked = !!ans && ans.checked === true;
    // Evidence is only "missing" when the item is checked (so the user is
    // claiming it was met) but `evidenceRequired` is true and no note was
    // provided.
    if (checked && item.evidenceRequired === true) {
      const note = typeof ans?.note === "string" ? ans.note.trim() : "";
      if (note === "") {
        evidenceMissing.push(item.id);
      }
    }
  }

  return {
    score,
    grade,
    rawGrade,
    requiredItemsMissing,
    requiredCheckedCount: req.checkedCount,
    requiredTotalCount: req.totalCount,
    requiredScore: req.weightedRatio,
    requiredAdherencePct: req.pct,
    optionalCheckedCount: opt.checkedCount,
    optionalTotalCount: opt.totalCount,
    confluenceScore: opt.weightedRatio,
    confluenceScorePct: opt.pct,
    confluenceBonusApplied,
    evidenceMissing,
  };
}

// ---------------------------------------------------------------------------
// Serialization helpers
// ---------------------------------------------------------------------------

/**
 * Parse a `ChecklistVersion.itemsJson` string into typed items.
 * Never throws — malformed entries are filtered out so the UI can degrade
 * gracefully instead of crashing.
 */
export function parseChecklistItems(
  itemsJson: string | null | undefined,
): ChecklistItem[] {
  if (!itemsJson) return [];
  try {
    const parsed = JSON.parse(itemsJson);
    if (!Array.isArray(parsed)) return [];
    const out: ChecklistItem[] = [];
    for (const x of parsed) {
      if (!x || typeof x !== "object") continue;
      const item = x as Record<string, unknown>;
      if (typeof item.id !== "string" || typeof item.text !== "string") continue;
      out.push({
        id: item.id,
        text: item.text,
        required: item.required === true,
        weight:
          typeof item.weight === "number" && Number.isFinite(item.weight)
            ? item.weight
            : 0,
        evidenceRequired: item.evidenceRequired === true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Parse a `ChecklistVersion.gradingThresholdsJson` string.
 * Falls back to DEFAULT_GRADING_THRESHOLDS for missing entries or entirely
 * invalid JSON. Returned thresholds are clamped to [0, 1].
 */
export function parseGradingThresholds(
  thresholdsJson: string | null | undefined,
): GradingThresholds {
  if (!thresholdsJson) return { ...DEFAULT_GRADING_THRESHOLDS };
  try {
    const parsed = JSON.parse(thresholdsJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...DEFAULT_GRADING_THRESHOLDS };
    }
    const out: GradingThresholds = {};
    for (const g of GRADE_ORDER) {
      const v = (parsed as Record<string, unknown>)[g];
      if (typeof v === "number" && Number.isFinite(v)) {
        out[g] = Math.max(0, Math.min(1, v));
      }
    }
    // Merge with defaults so missing entries still have a threshold.
    return { ...DEFAULT_GRADING_THRESHOLDS, ...out };
  } catch {
    return { ...DEFAULT_GRADING_THRESHOLDS };
  }
}

/**
 * Serialize an answers map for `TradeChecklistEvaluation.rawAnswersJson`.
 * Returns a stable JSON string (keys sorted) for reproducible storage.
 * Optionally snapshots the ChecklistItem rules active at evaluation time
 * to guarantee 100% immutable historical integrity even when strategy rules
 * are later edited in place.
 */
export function serializeAnswers(
  answers: ChecklistAnswer,
  itemsSnapshot?: ChecklistItem[],
): string {
  const safe = answers && typeof answers === "object" ? answers : {};
  const sorted: ChecklistAnswer = {};
  for (const key of Object.keys(safe).sort()) {
    const v = safe[key];
    if (v && typeof v === "object") {
      const note =
        typeof v.note === "string" && v.note !== "" ? String(v.note) : undefined;
      sorted[key] = {
        checked: v.checked === true,
        ...(note !== undefined ? { note } : {}),
      };
    }
  }
  if (itemsSnapshot && Array.isArray(itemsSnapshot) && itemsSnapshot.length > 0) {
    return JSON.stringify({
      answers: sorted,
      items: itemsSnapshot,
    });
  }
  return JSON.stringify(sorted);
}

/**
 * Parse a `TradeChecklistEvaluation.rawAnswersJson` back into a typed map.
 * Never throws — invalid JSON returns `{}`.
 * Transparently supports both legacy flat `{ [id]: ... }` and snapshotted `{ answers: { ... }, items: [ ... ] }`.
 */
export function parseAnswers(
  rawAnswersJson: string | null | undefined,
): ChecklistAnswer {
  if (!rawAnswersJson) return {};
  try {
    const parsed = JSON.parse(rawAnswersJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const target =
      parsed.answers && typeof parsed.answers === "object" && !Array.isArray(parsed.answers)
        ? parsed.answers
        : parsed;
    const out: ChecklistAnswer = {};
    for (const [k, v] of Object.entries(target as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const a = v as { checked?: unknown; note?: unknown };
      const note =
        typeof a.note === "string" && a.note !== "" ? a.note : undefined;
      out[k] = {
        checked: a.checked === true,
        ...(note !== undefined ? { note } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Extract snapshot checklist items from `TradeChecklistEvaluation.rawAnswersJson` if present.
 */
export function parseSnapshotItems(
  rawAnswersJson: string | null | undefined,
): ChecklistItem[] | null {
  if (!rawAnswersJson) return null;
  try {
    const parsed = JSON.parse(rawAnswersJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (Array.isArray(parsed.items) && parsed.items.length > 0) {
      return parseChecklistItems(JSON.stringify(parsed.items));
    }
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Coerce any value to a finite, non-negative number (0 on failure). */
function toFiniteNonNegative(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n;
}

// ---------------------------------------------------------------------------
// Strategy-version rule extraction (shared server + client)
// ---------------------------------------------------------------------------

/**
 * Extract a flat `ChecklistItem[]` from a `StrategyVersion.rulesJson` string.
 *
 * Supports four storage shapes (the trade form has evolved across redesigns):
 *   1. Plain JSON array of strings:           ["rule 1", "rule 2"]
 *   2. Flat JSON array of rule objects:       [{ text, required, weight, evidenceRequired }]
 *   3. Object with an `items` array (current playbooks-view format):
 *        { items: [{ title, required, description }] }
 *   4. Legacy category object:
 *        { entry: [...], stop: [...], target: [...], management: [...], invalidation: [...] }
 *
 * Each rule is normalized to the full `ChecklistItem` shape with stable
 * `id: "rule_<index>"` keys so answers can be keyed consistently. Never
 * throws — malformed JSON returns `[]`.
 *
 * This function is the single source of truth for rule extraction and is
 * used by BOTH the trade-form-view (client preview) and the trade API
 * routes (server-authoritative evaluation). This guarantees the server
 * evaluates against exactly the same items the user saw.
 */
export function extractChecklist(rulesJson: string | null | undefined): ChecklistItem[] {
  if (!rulesJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rulesJson);
  } catch {
    return [];
  }
  const items: ChecklistItem[] = [];
  let idx = 0;

  const pushRule = (rule: unknown) => {
    if (typeof rule === "string") {
      const text = rule.trim();
      if (!text) return;
      items.push({
        id: `rule_${idx}`,
        text,
        required: true,
        weight: 1,
        evidenceRequired: false,
      });
      idx++;
      return;
    }
    if (rule && typeof rule === "object") {
      const r = rule as Record<string, unknown>;
      const text = String(r.text ?? r.title ?? "").trim();
      if (!text) return;
      const weightNum = typeof r.weight === "number" && Number.isFinite(r.weight) ? r.weight : 1;
      items.push({
        id: `rule_${idx}`,
        text,
        required: r.required !== false,
        weight: Math.max(0, weightNum),
        evidenceRequired: r.evidenceRequired === true,
      });
      idx++;
    }
  };

  if (Array.isArray(parsed)) {
    parsed.forEach(pushRule);
    return items;
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    // New playbooks-view format: { items: [...] } or { rules: [...] }
    if (Array.isArray(obj.items)) {
      obj.items.forEach(pushRule);
      return items;
    }
    if (Array.isArray(obj.rules)) {
      obj.rules.forEach(pushRule);
      return items;
    }
    // Legacy category object: { entry, stop, target, management, invalidation }
    for (const section of ["entry", "stop", "target", "management", "invalidation"]) {
      const arr = obj[section];
      if (Array.isArray(arr)) arr.forEach(pushRule);
    }
    return items;
  }
  return [];
}
