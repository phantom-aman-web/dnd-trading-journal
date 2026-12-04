"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNav } from "@/lib/nav-store";
import { usePersistedViewState } from "@/lib/view-state";
import { useFavorites } from "@/lib/favorites-store";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  optimisticDelete,
  optimisticInsert,
  reconcileTempId,
  rollbackOptimisticInsert,
  generateTempId,
  isTempId,
  notifyOptimisticFailure,
} from "@/lib/optimistic";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatCents, formatSignedCents, formatR, formatPrice, centsToNumberString } from "@/lib/money";
import { PrivacyMask } from "@/components/common/privacy-mask";
import { dToNumber } from "@/lib/decimal";
import {
  parseChecklistItems,
  parseAnswers,
  parseSnapshotItems,
  extractChecklist,
  evaluateChecklist,
  type ChecklistItem,
  type ChecklistAnswer,
  type ChecklistAnswerValue,
} from "@/lib/checklist-evaluation";
import {
  computePositionExposure,
  getTradeDisplayLifecycleAndOutcome,
  getTradeFinancialDisplay,
} from "@/lib/trade-outcome";
import { isSyntheticSampleTrade } from "@/lib/prop-firm-engine";
import { AddEvidenceModal } from "@/components/trade/add-evidence-modal";
import { useAppTimezone } from "@/lib/use-app-timezone";
import { formatInstantInTimezone, getSessionLabel } from "@/lib/trading-session";
import {
  ArrowLeft,
  Copy,
  Trash2,
  Edit,
  TrendingUp,
  TrendingDown,
  Clock,
  Tag,
  AlertTriangle,
  Image as ImageIcon,
  Check,
  X,
  Sparkles,
  HelpCircle,
  Lock,
  Play,
  Star,
  Archive,
  BookOpen,
  MoreHorizontal,
  Send,
  Layers,
  Columns,
  CheckCircle2,
  SlidersHorizontal,
  ShieldCheck,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useState, useMemo } from "react";
import { ImageViewer } from "@/components/trade/image-viewer";
import { CloseTradeModal } from "@/components/trade/close-trade-modal";
import { ExecuteTradeModal } from "@/components/trade/execute-trade-modal";
import { TradeReplay } from "@/components/trade/trade-replay";
import { HistoricalRiskModal } from "@/components/trade/historical-risk-modal";
import { TradeTelegramComposerDialog } from "@/components/telegram/trade-telegram-composer-dialog";
import { useRouter } from "next/navigation";
import { TIMEFRAME_GROUPS, getTimeframeGroup, getTimeframeLabel } from "@/lib/timeframes";
import { extractCustomFields, extractAllCustomFieldsForDisplay } from "@/lib/strategy-custom-fields";


async function fetchTrade(id: string) {
  const res = await fetch(`/api/trades/${id}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to load trade");
  return res.json();
}

export function TradeDetailView({ tradeId, onBack }: { tradeId?: string; onBack?: () => void } = {}) {
  const { params, navigate } = useNav();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { timezone: appTimezone } = useAppTimezone();
  const id = tradeId || params.id;
  const { isFavorite, toggleFavorite } = useFavorites();
  const isFav = id ? isFavorite(id) : false;
  const { data: trade, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["trade", id],
    queryFn: () => fetchTrade(id),
    enabled: !!id && !isTempId(id),
    retry: 1,
  });
  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [closeTradeOpen, setCloseTradeOpen] = useState(false);
  const [executeTradeOpen, setExecuteTradeOpen] = useState(false);
  const [addEvidenceOpen, setAddEvidenceOpen] = useState(false);
  const [historicalRiskOpen, setHistoricalRiskOpen] = useState(false);
  const [telegramComposerOpen, setTelegramComposerOpen] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [evidenceViewMode, setEvidenceViewMode] = usePersistedViewState<"timeframe" | "stage" | "compare">(
    `tradeDetail:${id || "current"}:evidenceView`,
    "timeframe",
  );
  const [selectedBeforeMediaId, setSelectedBeforeMediaId] = useState<string>("");
  const [selectedAfterMediaId, setSelectedAfterMediaId] = useState<string>("");
  const [editingMedia, setEditingMedia] = useState<{ id: string; stage: string; caption: string } | null>(null);
  const [savingMediaMeta, setSavingMediaMeta] = useState(false);

  const handleDuplicateTrade = async () => {
    if (!trade || !id || duplicating) return;
    setDuplicating(true);
    const tempId = generateTempId("trade");
    const optimisticDraft = {
      ...trade,
      id: tempId,
      status: "draft",
      notes: trade.notes ? `Copy of ${trade.instrumentSymbol} - ${trade.notes}` : `Copy of ${trade.instrumentSymbol}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    qc.setQueriesData({ queryKey: ["trades"] }, (old: any) =>
      optimisticInsert(old, optimisticDraft)
    );
    qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) =>
      optimisticInsert(old, optimisticDraft)
    );
    toast.success("Trade duplicated as draft.");

    try {
      const res = await fetch(`/api/trades/${id}/duplicate`, { method: "POST" });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to duplicate trade.");
      }
      const data = await res.json();
      const realTrade = data?.item || data?.trade || data;
      if (realTrade?.id) {
        qc.setQueriesData({ queryKey: ["trades"] }, (old: any) =>
          reconcileTempId(old, tempId, realTrade.id, realTrade)
        );
        qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) =>
          reconcileTempId(old, tempId, realTrade.id, realTrade)
        );
      }
      qc.invalidateQueries({ queryKey: ["trades"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["strategies"], refetchType: "all" });
    } catch (err: any) {
      rollbackOptimisticInsert(qc, ["trades"], tempId);
      rollbackOptimisticInsert(qc, ["trades-log"], tempId);
      notifyOptimisticFailure(err?.message || "Failed to duplicate trade.");
    } finally {
      setDuplicating(false);
    }
  };

  const handleArchiveTrade = async () => {
    if (!trade || !id || archiving) return;
    setArchiving(true);
    const prevTrades = qc.getQueriesData({ queryKey: ["trades"] });
    const prevTradesLog = qc.getQueriesData({ queryKey: ["trades-log"] });

    qc.setQueriesData({ queryKey: ["trades"] }, (old: any) =>
      optimisticDelete(old, id)
    );
    qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) =>
      optimisticDelete(old, id)
    );

    toast.success("Trade archived safely. You can restore it anytime in Archived Records.");
    navigate("tradesLog");

    try {
      const res = await fetch("/api/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityType: "trade", id, action: "archive" }),
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to archive trade.");
      }
      qc.invalidateQueries({ queryKey: ["trades"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["strategies"], refetchType: "all" });
      qc.invalidateQueries({ queryKey: ["prop-challenges"] });
    } catch (err: any) {
      prevTrades.forEach(([queryKey, data]) => qc.setQueryData(queryKey, data));
      prevTradesLog.forEach(([queryKey, data]) => qc.setQueryData(queryKey, data));
      notifyOptimisticFailure(err?.message || "Failed to archive trade.");
    } finally {
      setArchiving(false);
    }
  };

  const handlePublishTelegram = () => {
    setTelegramComposerOpen(true);
  };

  const handleDeleteMedia = async (mediaId: string) => {
    const ok = await confirm({
      title: "Delete Evidence Screenshot",
      description: "Are you sure you want to delete this screenshot? The trade record, executions, and notes will remain intact.",
      confirmText: "Delete Screenshot",
      variant: "destructive",
    });
    if (!ok) return;

    try {
      const res = await fetch(`/api/media/${mediaId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete screenshot.");
      toast.success("Screenshot removed.");
      qc.invalidateQueries({ queryKey: ["trade", id] });
    } catch (err: any) {
      toast.error(err.message || "Failed to delete screenshot");
    }
  };

  const handleUpdateMediaStageCaption = async (mediaId: string, stage: string, caption: string) => {
    setSavingMediaMeta(true);
    try {
      const res = await fetch(`/api/media/${mediaId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage, caption }),
      });
      if (!res.ok) throw new Error("Failed to update screenshot.");
      toast.success("Screenshot details saved.");
      qc.invalidateQueries({ queryKey: ["trade", id] });
      setEditingMedia(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to update screenshot");
    } finally {
      setSavingMediaMeta(false);
    }
  };

  // Latest checklist evaluation for the trade (Fix 3). The trade-detail GET
  // returns `checklistEvaluations` ordered by `evaluatedAt` desc, so the
  // first entry is the most recent. We parse the version's `itemsJson`
  // (for item labels) and the evaluation's `rawAnswersJson` (for the
  // checked/unchecked state of each item) once here so the Setup tab can
  // render the full evaluation breakdown. Declared before the early-return
  // guards so the hook ordering stays stable across renders.
  const setup = useMemo(() => safeJson(trade?.setupJson, {}), [trade?.setupJson]);

  const checklistEvaluation = useMemo(() => {
    if (!trade) return null;
    const evals = Array.isArray(trade.checklistEvaluations)
      ? trade.checklistEvaluations
      : [];
    if (evals.length === 0) return null;
    const latest = evals[0];

    // Priority 1: Snapshot items embedded in evaluation record at trade time
    const snapshotItems = parseSnapshotItems(latest.rawAnswersJson);

    // Priority 2: ChecklistVersion items if separate checklist entity
    const cvItems = latest.checklistVersion ? parseChecklistItems(latest.checklistVersion.itemsJson) : [];

    // Priority 3: Strategy rules items from setup snapshot, or latest strategy version
    const rulesSource = setup?.strategySnapshot?.rulesJson ?? latest.strategyVersion?.rulesJson ?? trade.strategyVersion?.rulesJson;
    const svItems = rulesSource ? extractChecklist(rulesSource) : [];

    const items: ChecklistItem[] = (snapshotItems && snapshotItems.length > 0)
      ? snapshotItems
      : (cvItems.length > 0 ? cvItems : svItems);

    const answers: ChecklistAnswer = parseAnswers(latest.rawAnswersJson);
    const checklistName = latest.checklistVersion?.checklist?.name ?? trade.strategy?.name ?? "Checklist";
    const versionLabel = latest.checklistVersion?.versionLabel ?? setup?.strategySnapshot?.versionLabel ?? latest.strategyVersion?.versionLabel ?? trade.strategyVersion?.versionLabel ?? "1.0";
    const evalSummary = items.length > 0
      ? evaluateChecklist(items, answers as Record<string, ChecklistAnswerValue>, null)
      : null;

    return {
      checklistName,
      versionLabel,
      weightedScore: latest.weightedScore,
      finalGrade: latest.finalGrade,
      evaluatedAt: latest.evaluatedAt,
      items,
      answers,
      evalSummary,
    };
  }, [trade, setup]);

  const strategyCustomFields = useMemo(() => {
    // Prefer snapshot from setupJson if recorded at execution time so historical trades never drift
    const rulesSource = setup?.strategySnapshot?.rulesJson ?? trade?.strategyVersion?.rulesJson;
    return extractCustomFields(rulesSource);
  }, [setup?.strategySnapshot?.rulesJson, trade?.strategyVersion?.rulesJson]);

  if (isLoading || (id && isTempId(id))) {
    return (
      <div className="p-4 md:p-6 space-y-3">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (!trade && (isError || !isLoading)) {
    return (
      <div
        className="p-4 md:p-6"
        data-trade-id={id ?? "MISSING"}
        data-is-error={String(isError)}
        data-error-msg={error instanceof Error ? error.message : String(error ?? "")}
      >
        <Card className="p-6 max-w-md mx-auto text-center space-y-3">
          <AlertTriangle className="h-8 w-8 text-amber-500 mx-auto" />
          <h2 className="text-base font-semibold">Trade Not Available</h2>
          <p className="text-sm text-muted-foreground">
            We couldn&apos;t load this trade record yet. It may still be syncing or no longer exists.
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <Button variant="outline" size="sm" onClick={() => navigate("tradesLog")}>
              <ArrowLeft className="h-4 w-4 mr-1" /> Back to Trades Log
            </Button>
            <Button size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const displayStatus = getTradeDisplayLifecycleAndOutcome(trade);
  const financialDisplay = getTradeFinancialDisplay(trade);
  const accountCurrency = trade.account?.currency ?? "USD";
  const exposure = computePositionExposure(trade.executions ?? [], trade.positionSize);

  const pnl = formatSignedCents(trade.netPnlCents);
  const thesis = safeJson(trade.thesisJson, {});
  const psychBefore = safeJson(trade.psychBeforeJson, {});
  const psychAfter = safeJson(trade.psychAfterJson, {});
  const behaviorFlags: string[] = safeJson(trade.behaviorFlagsJson, []);
  const tags: string[] = safeJson(trade.tagsJson, []);
  const planAdherence = safeJson(trade.planAdherenceJson, {});

  const media = trade.media ?? [];
  // Evidence timeline renders both images and videos. The ImageViewer modal
  // is image-only by design, but videos get an inline <video controls>
  // player below in the grid (Fix 4 — video playback).
  const images = media.filter((m: any) => m.kind === "image");
  const evidenceMedia = media.filter((m: any) => m.kind === "image" || m.kind === "video");

  // Strategy + version display label (Fix 2). Falls back to just the
  // strategy name if no version is linked, or "-" if neither exists.
  const strategyLabel = trade.strategy?.name
    ? trade.strategyVersion?.versionLabel
      ? `${trade.strategy.name} v${trade.strategyVersion.versionLabel}`
      : trade.strategy.name
    : "-";

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => onBack ? onBack() : navigate("tradesLog")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-semibold tracking-tight">{trade.instrumentSymbol}</h1>
            <button
              type="button"
              onClick={() => id && toggleFavorite(id, trade.instrumentSymbol)}
              className="p-1 rounded-md text-muted-foreground hover:text-amber-400 transition-colors"
              title={isFav ? "Remove from Favorites (F)" : "Add to Favorites (F)"}
            >
              <Star className={cn("h-5 w-5", isFav ? "text-amber-400 fill-amber-400" : "text-muted-foreground/60")} />
            </button>
            <Badge variant="outline" className={cn(trade.direction === "long" ? "text-profit" : "text-loss")}>
              {trade.direction === "long" ? "LONG" : "SHORT"}
            </Badge>
            {trade.setupGrade && (
              <Badge variant="outline" className={cn(gradeClass(trade.setupGrade))}>{trade.setupGrade}</Badge>
            )}
            {trade.strategyVersion?.versionLabel && (
              <Badge variant="outline" className="font-normal">
                v{trade.strategyVersion.versionLabel}
              </Badge>
            )}
            <Badge
              variant="secondary"
              className={cn(
                "capitalize",
                displayStatus.lifecycleKey === "planned" && "bg-primary/10 text-primary",
                displayStatus.lifecycleKey === "open" && "bg-warning/15 text-warning",
                displayStatus.lifecycleKey === "partial" && "bg-amber-500/10 text-amber-600 dark:text-amber-400",
              )}
            >
              {displayStatus.lifecycleLabel}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "capitalize",
                displayStatus.outcomeKey === "win" && "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
                displayStatus.outcomeKey === "loss" && "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30",
                displayStatus.outcomeKey === "breakeven" && "bg-slate-500/15 text-foreground border-slate-500/30",
                displayStatus.outcomeKey === "pending" && "bg-muted text-muted-foreground border-border",
              )}
            >
              {displayStatus.outcomeLabel}
            </Badge>
            {isSyntheticSampleTrade(trade) && (
              <Badge variant="outline" className="bg-amber-500/10 text-amber-500 border-amber-500/30 text-[10px] font-semibold">
                DEMO / SAMPLE RECORD
              </Badge>
            )}
            {(trade.sourceType === "mt5" || trade.sourceType === "mt5_sync") && (
              <Badge
                variant="outline"
                className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-[10px] font-semibold"
                title={trade.externalPositionId ? `MT5 Position #${trade.externalPositionId}` : "Synced from MetaTrader 5"}
              >
                MT5 Synced{trade.externalPositionId ? ` · Pos #${trade.externalPositionId}` : ""}
              </Badge>
            )}
          </div>
          <div className="mt-1 text-sm text-muted-foreground flex items-center gap-2 flex-wrap">
            <span>
              {trade.entryTime
                ? formatInstantInTimezone(trade.entryTime, appTimezone)
                : setup?.plannedTime
                  ? `Planned: ${formatInstantInTimezone(setup.plannedTime, appTimezone)}`
                  : "Planned / Unexecuted"}{" "}
              · {getSessionLabel(trade.session, false)}
            </span>
            {financialDisplay.provenanceLabel && (
              <Badge variant="outline" className="text-[10px] h-5 font-medium">
                {financialDisplay.provenanceLabel}
              </Badge>
            )}
            {trade.newsEvent && trade.newsEvent !== "none" && (
              <Badge variant="outline" className="text-[10px] bg-destructive/10 text-destructive border-destructive/20 h-5">
                {trade.newsEvent.split('_').map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')} News
              </Badge>
            )}
          </div>
        </div>
        <div className="text-right">
          {financialDisplay.pnlAvailable ? (
            <>
              <div className={cn("text-xl font-semibold tnum", pnl.sign > 0 ? "text-profit" : pnl.sign < 0 ? "text-loss" : "")}>
                <PrivacyMask value={pnl.text} />
              </div>
              <div
                className={cn(
                  "text-sm tnum",
                  financialDisplay.actualRAvailable && trade.actualR && dToNumber(trade.actualR) > 0
                    ? "text-profit"
                    : financialDisplay.actualRAvailable && trade.actualR && dToNumber(trade.actualR) < 0
                      ? "text-loss"
                      : "text-muted-foreground",
                )}
                title={
                  financialDisplay.actualRAvailable
                    ? "Actual R (Realized Net P&L ÷ Actual Initial Risk)"
                    : financialDisplay.actualRUnavailableReason ?? "Actual R unavailable"
                }
              >
                {financialDisplay.actualRAvailable ? (
                  <>
                    Actual R: <PrivacyMask value={formatR(trade.actualR)} />
                  </>
                ) : (
                  "R Unavailable"
                )}
              </div>
            </>
          ) : (
            <>
              <div className="text-base font-semibold text-muted-foreground">
                {financialDisplay.isQualitativeOnly ? "P&L Unavailable" : financialDisplay.isUnverified ? "P&L Unverified" : "P&L Pending"}
              </div>
              <div className="text-xs text-muted-foreground">
                {financialDisplay.unavailableReason || "Realized P&L & R not recorded"}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Actions */}
      {/* Mobile Action Bar */}
      <div className="flex sm:hidden items-center justify-between gap-1.5 w-full">
        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            variant={isFav ? "default" : "outline"}
            size="sm"
            onClick={() => id && toggleFavorite(id, trade.instrumentSymbol)}
            className={cn(
              "h-8 px-2.5 text-xs",
              isFav ? "bg-amber-500 hover:bg-amber-600 text-white border-amber-600" : "text-muted-foreground"
            )}
            title="Toggle Favorite"
          >
            <Star className={cn("h-3.5 w-3.5 mr-1", isFav && "fill-current")} />
            <span>{isFav ? "Favorited" : "Favorite"}</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate("tradeNew", { id })}
            className="h-8 px-2.5 text-xs"
          >
            <Edit className="h-3.5 w-3.5 mr-1" />
            <span>Edit</span>
          </Button>
          {trade.status === "planned" && !trade.isDraft && (
            <Button
              variant="default"
              size="sm"
              onClick={() => setExecuteTradeOpen(true)}
              className="h-8 px-2.5 text-xs bg-primary"
            >
              <Play className="h-3.5 w-3.5 mr-1" /> Start
            </Button>
          )}
          {(displayStatus.lifecycleKey === "open" || displayStatus.lifecycleKey === "partial") && !trade.isDraft && (
            <Button
              variant="default"
              size="sm"
              onClick={() => setCloseTradeOpen(true)}
              className="h-8 px-2.5 text-xs bg-primary"
            >
              <Lock className="h-3.5 w-3.5 mr-1" /> {displayStatus.lifecycleKey === "partial" ? "Close Rem." : "Close"}
            </Button>
          )}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="h-8 w-8 p-0 shrink-0">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48 bg-card border-border shadow-lg">
            <DropdownMenuItem
              onClick={handleDuplicateTrade}
              disabled={duplicating}
              className="cursor-pointer text-xs py-2"
            >
              <Copy className="h-3.5 w-3.5 mr-2" />
              <span>{duplicating ? "Duplicating..." : "Duplicate as Draft"}</span>
            </DropdownMenuItem>
            {trade.strategyId && (
              <DropdownMenuItem
                onClick={() => navigate("setups", { id: trade.strategyId })}
                className="cursor-pointer text-xs py-2"
              >
                <BookOpen className="h-3.5 w-3.5 mr-2" />
                <span>Setup Dictionary</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={handleArchiveTrade}
              disabled={archiving}
              className="cursor-pointer text-xs py-2 text-muted-foreground hover:text-amber-500"
            >
              <Archive className="h-3.5 w-3.5 mr-2" />
              <span>{archiving ? "Archiving..." : "Archive Record"}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={handlePublishTelegram}
              className="cursor-pointer text-xs py-2 text-primary hover:text-primary"
            >
              <Send className="h-3.5 w-3.5 mr-2" />
              <span>Publish to Telegram</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={async () => {
                const ok = await confirm({
                  title: "Delete Trade",
                  description: "Delete this trade? This cannot be undone.",
                  confirmText: "Delete Trade",
                  cancelText: "Cancel",
                  variant: "destructive",
                });
                if (!ok) return;

                // Optimistically remove trade from caches
                const prevTrades = qc.getQueriesData({ queryKey: ["trades"] });
                const prevTradesLog = qc.getQueriesData({ queryKey: ["trades-log"] });

                qc.setQueriesData({ queryKey: ["trades"] }, (old: any) =>
                  optimisticDelete(old, id)
                );
                qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) =>
                  optimisticDelete(old, id)
                );

                toast.success("Trade deleted.");
                navigate("tradesLog");

                try {
                  const res = await fetch(`/api/trades/${id}`, { method: "DELETE" });
                  if (!res.ok) throw new Error("Failed to delete trade.");
                  qc.invalidateQueries({ queryKey: ["trades"], refetchType: "all" });
                  qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "all" });
                  qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "all" });
                  qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "all" });
                  qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "all" });
                  qc.invalidateQueries({ queryKey: ["strategies"], refetchType: "all" });
                  qc.invalidateQueries({ queryKey: ["analytics"], refetchType: "all" });
                  qc.invalidateQueries({ queryKey: ["prop-challenges"], refetchType: "all" });
                } catch (err: any) {
                  if (prevTrades) {
                    for (const [k, v] of prevTrades) qc.setQueryData(k, v);
                  }
                  if (prevTradesLog) {
                    for (const [k, v] of prevTradesLog) qc.setQueryData(k, v);
                  }
                  notifyOptimisticFailure(err, "Failed to delete trade.");
                }
              }}
              className="cursor-pointer text-xs py-2 text-loss focus:text-loss"
            >
              <Trash2 className="h-3.5 w-3.5 mr-2" />
              <span>Delete Trade</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Desktop Actions */}
      <div className="hidden sm:flex flex-wrap gap-2">
        <Button
          variant={isFav ? "default" : "outline"}
          size="sm"
          onClick={() => id && toggleFavorite(id, trade.instrumentSymbol)}
          className={cn(
            isFav
              ? "bg-amber-500 hover:bg-amber-600 text-white border-amber-600"
              : "text-muted-foreground hover:text-foreground"
          )}
          title="Toggle Favorite (F)"
        >
          <Star className={cn("h-4 w-4", isFav && "fill-current")} />
          <span>{isFav ? "Favorited" : "Favorite"}</span>
          <kbd className={cn("text-[10px] font-mono px-1 py-0.2 rounded ml-1", isFav ? "bg-white/20 text-white" : "bg-muted text-muted-foreground")}>
            F
          </kbd>
        </Button>
        {trade.status === "planned" && !trade.isDraft && (
          <Button
            variant="default"
            size="sm"
            onClick={() => setExecuteTradeOpen(true)}
            className="bg-primary"
          >
            <Play className="h-4 w-4" /> Start Trade
          </Button>
        )}
        {(displayStatus.lifecycleKey === "open" || displayStatus.lifecycleKey === "partial") && !trade.isDraft && (
          <Button
            variant="default"
            size="sm"
            onClick={() => setCloseTradeOpen(true)}
            className="bg-primary"
          >
            <Lock className="h-4 w-4" /> {displayStatus.lifecycleKey === "partial" ? "Close Remaining" : "Close Trade"}
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={() => navigate("tradeNew", { id })}>
          <Edit className="h-4 w-4" /> Edit
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handlePublishTelegram}
          className="text-primary border-primary/30 hover:bg-primary/10 gap-1.5"
          title="Compose and publish this trade to your Telegram channel"
        >
          <Send className="h-4 w-4" /> Telegram
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={duplicating}
          onClick={handleDuplicateTrade}
        >
          <Copy className="h-4 w-4" /> {duplicating ? "Duplicating..." : "Duplicate"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={archiving}
          className="text-muted-foreground hover:text-amber-500"
          onClick={handleArchiveTrade}
          title="Safely archive this trade (reversible)"
        >
          <Archive className="h-4 w-4" /> {archiving ? "Archiving..." : "Archive"}
        </Button>
        {trade.strategyId && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate("setups", { id: trade.strategyId })}
            className="text-muted-foreground hover:text-foreground"
            title="Inspect setup dictionary and definitions"
          >
            <BookOpen className="h-4 w-4" /> Dictionary
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="text-loss hover:text-loss"
          onClick={async () => {
            const ok = await confirm({
              title: "Delete Trade",
              description: "Delete this trade? This cannot be undone.",
              confirmText: "Delete Trade",
              cancelText: "Cancel",
              variant: "destructive",
            });
            if (!ok) return;

            // Optimistically remove trade from caches
            const prevTrades = qc.getQueriesData({ queryKey: ["trades"] });
            const prevTradesLog = qc.getQueriesData({ queryKey: ["trades-log"] });
            const prevRecent = qc.getQueriesData({ queryKey: ["dashboard-recent-trades"] });

            qc.setQueriesData({ queryKey: ["trades"] }, (old: any) =>
              optimisticDelete(old, id)
            );
            qc.setQueriesData({ queryKey: ["trades-log"] }, (old: any) =>
              optimisticDelete(old, id)
            );
            qc.setQueriesData({ queryKey: ["dashboard-recent-trades"] }, (old: any) =>
              optimisticDelete(old, id)
            );

            toast.success("Trade deleted.");
            navigate("tradesLog");

            try {
              const res = await fetch(`/api/trades/${id}`, { method: "DELETE" });
              if (!res.ok) throw new Error("Failed to delete trade.");
              qc.invalidateQueries({ queryKey: ["trades"], refetchType: "all" });
              qc.invalidateQueries({ queryKey: ["trades-log"], refetchType: "all" });
              qc.invalidateQueries({ queryKey: ["dashboard"], refetchType: "all" });
              qc.invalidateQueries({ queryKey: ["dashboard-recent-trades"], refetchType: "all" });
              qc.invalidateQueries({ queryKey: ["accounts"], refetchType: "all" });
              qc.invalidateQueries({ queryKey: ["strategies"], refetchType: "all" });
              qc.invalidateQueries({ queryKey: ["analytics"], refetchType: "all" });
              qc.invalidateQueries({ queryKey: ["prop-challenges"], refetchType: "all" });
            } catch (err: any) {
              if (prevTrades) {
                for (const [k, v] of prevTrades) qc.setQueryData(k, v);
              }
              if (prevTradesLog) {
                for (const [k, v] of prevTradesLog) qc.setQueryData(k, v);
              }
              if (prevRecent) {
                for (const [k, v] of prevRecent) qc.setQueryData(k, v);
              }
              notifyOptimisticFailure(err, "Failed to delete trade.");
            }
          }}
        >
          <Trash2 className="h-4 w-4" /> Delete
        </Button>
      </div>

      {/* MT5 Journal Context Prompt */}
      {(trade.sourceType === "mt5" || trade.sourceType === "mt5_sync") && (!trade.strategyId || !trade.notes?.trim()) && (
        <div className="p-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="text-foreground space-y-0.5">
            <div className="font-semibold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Factual MT5 execution data synced automatically
            </div>
            <div className="text-muted-foreground">
              Add your qualitative journal context (strategy, setup grade, checklist, tags, screenshots, and notes) without changing broker fill facts.
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigate("tradeNew", { id })}
            className="h-8 text-xs shrink-0"
          >
            <Edit className="h-3.5 w-3.5 mr-1" /> Add Journal Context
          </Button>
        </div>
      )}

      {/* Quick stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <MiniStat
          label={trade.entryPriceAvg ? "Actual Entry" : "Planned Entry"}
          value={
            trade.entryPriceAvg
              ? formatPrice(trade.entryPriceAvg, 5)
              : trade.plannedEntryPrice
                ? formatPrice(trade.plannedEntryPrice, 5)
                : "-"
          }
          hint={
            trade.entryPriceAvg && trade.plannedEntryPrice
              ? `Planned: ${formatPrice(trade.plannedEntryPrice, 5)}`
              : undefined
          }
        />
        <MiniStat
          label={displayStatus.lifecycleKey === "partial" ? "Avg Exit (Partial)" : "Actual Exit"}
          value={trade.exitPriceAvg ? formatPrice(trade.exitPriceAvg, 5) : "—"}
          hint={trade.plannedTargetPrice ? `Planned TP: ${formatPrice(trade.plannedTargetPrice, 5)}` : undefined}
        />
        <MiniStat
          label="Quantity"
          value={
            displayStatus.lifecycleKey === "partial" && parseFloat(exposure.remainingQuantity) > 0
              ? `${exposure.initialQuantity} (Rem ${exposure.remainingQuantity})`
              : (trade.positionSize ?? "-")
          }
          hint={
            parseFloat(exposure.closedQuantity) > 0
              ? `Entered ${exposure.initialQuantity} · Exited ${exposure.closedQuantity}`
              : undefined
          }
        />
        <MiniStat
          label={financialDisplay.isPartialRealized ? "Partial Net P&L" : "Net P&L"}
          value={
            financialDisplay.pnlAvailable
              ? pnl.text
              : financialDisplay.isQualitativeOnly
                ? "Unavailable"
                : financialDisplay.isUnverified
                  ? "Unverified"
                  : "Pending"
          }
          tone={
            financialDisplay.pnlAvailable
              ? (pnl.sign > 0 ? "profit" : pnl.sign < 0 ? "loss" : "neutral")
              : "neutral"
          }
          hint={financialDisplay.unavailableReason ?? financialDisplay.provenanceLabel}
        />
        <MiniStat
          label={financialDisplay.isPartialRealized ? "Partial Gross P&L" : "Gross P&L"}
          value={
            financialDisplay.pnlAvailable
              ? formatSignedCents(trade.grossPnlCents).text
              : financialDisplay.isQualitativeOnly
                ? "Unavailable"
                : financialDisplay.isUnverified
                  ? "Unverified"
                  : "Pending"
          }
          tone={
            financialDisplay.pnlAvailable
              ? (trade.grossPnlCents > 0 ? "profit" : trade.grossPnlCents < 0 ? "loss" : "neutral")
              : "neutral"
          }
        />
        <MiniStat
          label="Planned R:R"
          value={trade.plannedRR ? formatR(trade.plannedRR) : "—"}
          tone="neutral"
          hint="Target distance ÷ stop distance (planned before entry)"
        />
        <MiniStat
          label="Planned Risk"
          value={
            financialDisplay.plannedRiskCents != null
              ? formatCents(financialDisplay.plannedRiskCents, trade.account?.currency ?? "USD")
              : "—"
          }
          isSensitive={financialDisplay.plannedRiskCents != null}
          hint="|Planned Entry − Planned SL| × Planned Qty"
        />
        <MiniStat
          label="Actual Initial Risk"
          value={
            financialDisplay.actualInitialRiskCents != null
              ? formatCents(financialDisplay.actualInitialRiskCents, trade.account?.currency ?? "USD")
              : "Unavailable"
          }
          isSensitive={financialDisplay.actualInitialRiskCents != null}
          tone="neutral"
          hint={
            financialDisplay.initialRiskSnapshot
              ? financialDisplay.isUserEnteredInitialRisk
                ? `User Entered Historical Risk (${formatCents(financialDisplay.initialRiskSnapshot.initialRiskAccountCents, trade.account?.currency ?? "USD")})`
                : financialDisplay.initialRiskSource === "planned_stop_confirmed"
                  ? `Confirmed Initial Stop: Entry ${financialDisplay.initialRiskSnapshot.actualEntryPrice} · Stop ${financialDisplay.initialRiskSnapshot.initialStopPrice} · Qty ${financialDisplay.initialRiskSnapshot.actualQuantity}`
                  : financialDisplay.initialRiskSource === "historical_stop_entry"
                    ? `Recorded Historical Stop: Entry ${financialDisplay.initialRiskSnapshot.actualEntryPrice} · Stop ${financialDisplay.initialRiskSnapshot.initialStopPrice} · Qty ${financialDisplay.initialRiskSnapshot.actualQuantity}`
                    : `Locked at open: Entry ${financialDisplay.initialRiskSnapshot.actualEntryPrice} · Stop ${financialDisplay.initialRiskSnapshot.initialStopPrice} · Qty ${financialDisplay.initialRiskSnapshot.actualQuantity}`
              : "Initial protective stop not recorded at entry (never substituted from Planned Stop)"
          }
        />
        <MiniStat
          label={
            financialDisplay.actualRBasis === "legacy_planned_qualified"
              ? "Est. R (Planned Basis)"
              : financialDisplay.isUserEnteredInitialRisk
                ? "Actual R (User Risk)"
                : "Actual R"
          }
          value={financialDisplay.actualRAvailable ? formatR(trade.actualR) : "R Unavailable"}
          isSensitive={financialDisplay.actualRAvailable}
          tone={
            financialDisplay.actualRAvailable && trade.actualR && dToNumber(trade.actualR) > 0
              ? "profit"
              : financialDisplay.actualRAvailable && trade.actualR && dToNumber(trade.actualR) < 0
                ? "loss"
                : "neutral"
          }
          hint={
            financialDisplay.actualRBasis === "actual_initial_risk"
              ? financialDisplay.isUserEnteredInitialRisk
                ? "Realized Net P&L ÷ User-Entered Historical Initial Risk"
                : "Realized Net P&L ÷ locked Actual Initial Risk"
              : financialDisplay.actualRBasis === "legacy_planned_qualified"
                ? "Qualified historical ratio using legacy Planned Risk (confirm or record Initial Protective Stop to lock Actual Initial Risk)"
                : financialDisplay.actualRUnavailableReason ?? "Actual R unavailable without recorded Actual Initial Risk"
          }
        />
        <MiniStat
          label="Costs"
          value={formatCents(
            (trade.feesCents ?? 0) +
              (trade.commissionCents ?? 0) +
              (trade.swapCents ?? 0) +
              (trade.slippageCents ?? 0),
            trade.account?.currency ?? "USD",
          )}
        />
        <MiniStat label="Strategy" value={strategyLabel} />
      </div>

      {/* Historical Initial Risk Correction Prompt (for closed realized trades missing _initialRiskSnapshot) */}
      {financialDisplay.pnlAvailable && !financialDisplay.initialRiskSnapshot && !financialDisplay.isPartialRealized && (
        <div className="p-3.5 rounded-xl border border-amber-500/35 bg-amber-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <div className="font-semibold text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              {financialDisplay.actualRAvailable
                ? "Historical Initial-Risk Snapshot Missing (Currently Using Legacy Planned Basis)"
                : "Actual Initial Risk Not Recorded — Actual R Currently Unavailable"}
            </div>
            <p className="text-[11px] text-amber-700/90 dark:text-amber-300/90">
              {trade.plannedStopPrice
                ? `Planned Stop (${trade.plannedStopPrice}) exists, but wasn't confirmed as the actual initial protective stop when opened. Confirm it or record your historical initial risk to lock immutable Actual R.`
                : "Record the historical initial protective stop or account-currency initial risk to calculate Actual R without altering execution history or Net P&L."}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setHistoricalRiskOpen(true)}
            className="h-8 text-xs gap-1.5 border-amber-500/40 bg-background hover:bg-amber-500/10 shrink-0 cursor-pointer"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            {trade.plannedStopPrice ? "Confirm / Record Initial Risk" : "Record Historical Initial Risk"}
          </Button>
        </div>
      )}

      {/* Tabs */}
      <Tabs defaultValue="overview" className="w-full">
        <TabsList className="w-full justify-start overflow-x-auto no-scrollbar h-auto py-1 gap-1">
          <TabsTrigger value="overview" className="text-xs sm:text-sm px-2.5 sm:px-3 py-1.5 shrink-0">Overview</TabsTrigger>
          <TabsTrigger value="setup" className="text-xs sm:text-sm px-2.5 sm:px-3 py-1.5 shrink-0">Setup</TabsTrigger>
          <TabsTrigger value="execution" className="text-xs sm:text-sm px-2.5 sm:px-3 py-1.5 shrink-0">Execution</TabsTrigger>
          <TabsTrigger value="replay" className="text-xs sm:text-sm px-2.5 sm:px-3 py-1.5 shrink-0">Replay</TabsTrigger>
          <TabsTrigger value="psychology" className="text-xs sm:text-sm px-2.5 sm:px-3 py-1.5 shrink-0">Psychology</TabsTrigger>
          <TabsTrigger value="evidence" className="text-xs sm:text-sm px-2.5 sm:px-3 py-1.5 shrink-0">Evidence</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4 mt-3">
          <Card className="p-4">
            <h3 className="font-medium mb-2">Trading Thesis</h3>
            {thesis?.why ? (
              <p className="text-sm text-muted-foreground leading-relaxed">{thesis.why}</p>
            ) : (
              <p className="text-sm text-muted-foreground">No thesis recorded.</p>
            )}
            {thesis?.narrative && (
              <div className="mt-3 text-sm">
                <span className="text-muted-foreground">Narrative:</span> {thesis.narrative}
              </div>
            )}
            <div className="mt-3 grid sm:grid-cols-2 gap-2 text-sm">
              {thesis?.liquidityTarget && <div><span className="text-muted-foreground">Liquidity target:</span> {thesis.liquidityTarget}</div>}
              {thesis?.target && <div><span className="text-muted-foreground">Target:</span> {thesis.target}</div>}
              {thesis?.earlyExit && <div><span className="text-muted-foreground">Early exit triggers:</span> {thesis.earlyExit}</div>}
            </div>
            {thesis?.confirms && Array.isArray(thesis.confirms) && thesis.confirms.length > 0 && (
              <div className="mt-3 text-sm">
                <span className="text-muted-foreground">Confirmations:</span>
                <div className="flex flex-wrap gap-1 mt-1">
                  {thesis.confirms.map((c: string) => <Badge key={c} variant="secondary" className="text-xs">{c}</Badge>)}
                </div>
              </div>
            )}
            {thesis?.invalidates && Array.isArray(thesis.invalidates) && thesis.invalidates.length > 0 && (
              <div className="mt-3 text-sm">
                <span className="text-muted-foreground">Invalidations:</span>
                <div className="flex flex-wrap gap-1 mt-1">
                  {thesis.invalidates.map((c: string) => <Badge key={c} variant="outline" className="text-xs text-loss">{c}</Badge>)}
                </div>
              </div>
            )}
          </Card>

          {trade.account?.name && (
            <div className="text-xs text-muted-foreground flex items-center gap-1.5 px-1">
              <span>Account:</span>
              <strong className="text-foreground font-medium">{trade.account.name}</strong>
            </div>
          )}

          {tags.length > 0 && (
            <Card className="p-4">
              <h3 className="font-medium mb-2 flex items-center gap-2"><Tag className="h-4 w-4" /> Tags</h3>
              <div className="flex flex-wrap gap-1">
                {tags.map((t) => <Badge key={t} variant="secondary">{t}</Badge>)}
              </div>
            </Card>
          )}

          {trade.notes && (
            <Card className="p-4">
              <h3 className="font-medium mb-2">Trade Notes</h3>
              <p className="text-sm text-muted-foreground whitespace-pre-wrap leading-relaxed">{trade.notes}</p>
            </Card>
          )}

          {trade.lessons && (
            <Card className="p-4">
              <h3 className="font-medium mb-2">Lessons Learned</h3>
              <p className="text-sm text-muted-foreground whitespace-pre-wrap leading-relaxed">{trade.lessons}</p>
            </Card>
          )}

          {behaviorFlags.length > 0 && (
            <Card className="p-4">
              <h3 className="font-medium mb-3">Behavior &amp; Discipline Flags</h3>
              <div className="flex flex-wrap gap-2">
                {behaviorFlags.map(f => (
                  <Badge key={f} variant="outline" className="bg-destructive/10 text-destructive border-destructive/20 capitalize">
                    {f.replace(/_/g, " ")}
                  </Badge>
                ))}
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="setup" className="space-y-4 mt-3">
          <Card className="p-4">
            <h3 className="font-medium mb-3">
              {trade.strategy?.name ? `${trade.strategy.name} Setup` : "Setup & Trade Context"}
            </h3>
            <div className="grid sm:grid-cols-2 gap-4 text-sm">
              {/* Dynamic & Historical Strategy-Specific Custom Fields */}
              {extractAllCustomFieldsForDisplay(strategyCustomFields, setup?.customFields).map((field) => {
                const displayVal = field.type === "boolean" ? (field.value ? "Yes" : "No") : field.value;
                return (
                  <SetupSection
                    key={field.id}
                    title={field.isHistorical ? `${field.name} (Archived Rule)` : field.name}
                    data={displayVal}
                    isList={Array.isArray(field.value)}
                  />
                );
              })}

              {/* Legacy setup fields if present and not already displayed */}
              {setup?.htfContext && <SetupSection title="Higher Timeframe Context" data={setup.htfContext} />}
              {setup?.liquidity && <SetupSection title="Liquidity" data={setup.liquidity} isList />}
              {setup?.structure && <SetupSection title="Structure" data={setup.structure} isList />}
              {setup?.entryModel && <SetupSection title="Entry Model" data={setup.entryModel} />}
              <SetupSection title="Market" data={trade.market} />
              <SetupSection title="Session" data={setup?.session ?? trade.session} />
              <SetupSection title="Timeframe" data={setup?.timeframe} />
              <SetupSection
                title="Setup Score"
                data={trade.setupScore ? `${(dToNumber(trade.setupScore) * 100).toFixed(0)}%` : null}
                hint="Calculated from the weighted rules defined by your strategy"
              />
            </div>
          </Card>

          {/* Checklist Evaluation (Fix 3). Shows the snapshot of the A+
              checklist answers + the computed score/grade at the time the
              trade was saved. The evaluation row is created server-side on
              POST/PATCH /api/trades/[id] (see checklist-evaluation.ts). */}
          {checklistEvaluation ? (
            <Card className="p-4 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h3 className="font-medium flex items-center gap-2">
                    Checklist Evaluation
                    <Sparkles className="h-4 w-4 text-primary" />
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {checklistEvaluation.checklistName} · v{checklistEvaluation.versionLabel}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge
                    variant="outline"
                    className={cn(gradeClass(checklistEvaluation.finalGrade))}
                  >
                    {checklistEvaluation.finalGrade}
                  </Badge>
                  <span className="text-sm font-semibold tabular-nums">
                    {(dToNumber(checklistEvaluation.weightedScore) * 100).toFixed(1)}%
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Clock className="h-3.5 w-3.5" />
                <span>
                  Evaluated {new Date(checklistEvaluation.evaluatedAt).toLocaleString()}
                </span>
              </div>

              {/* Required Rule Adherence & Additional Confluence summary */}
              {checklistEvaluation.evalSummary ? (
                <div className="grid sm:grid-cols-2 gap-3">
                  <div className="rounded-md border border-border bg-muted/20 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground font-medium">Required Rule Adherence</span>
                      <span className="font-semibold tabular-nums">
                        {checklistEvaluation.evalSummary.requiredAdherencePct != null
                          ? `${checklistEvaluation.evalSummary.requiredAdherencePct}%`
                          : "N/A"}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className={cn(
                          "h-full transition-all duration-300",
                          (checklistEvaluation.evalSummary.requiredAdherencePct ?? 100) >= 100
                            ? "bg-profit"
                            : (checklistEvaluation.evalSummary.requiredAdherencePct ?? 0) >= 60
                              ? "bg-warning"
                              : "bg-destructive",
                        )}
                        style={{
                          width: `${checklistEvaluation.evalSummary.requiredAdherencePct ?? 100}%`,
                        }}
                      />
                    </div>
                    <div className="text-[11px] text-muted-foreground tabular-nums">
                      {checklistEvaluation.evalSummary.requiredCheckedCount}/
                      {checklistEvaluation.evalSummary.requiredTotalCount} Required rules met
                    </div>
                  </div>

                  <div className="rounded-md border border-border bg-muted/20 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground font-medium">Additional Confluence</span>
                      <span className="font-semibold tabular-nums">
                        {checklistEvaluation.evalSummary.confluenceScorePct != null
                          ? `${checklistEvaluation.evalSummary.confluenceScorePct}%`
                          : "N/A"}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className={cn(
                          "h-full transition-all duration-300",
                          checklistEvaluation.evalSummary.confluenceBonusApplied
                            ? "bg-primary"
                            : "bg-muted-foreground/40",
                        )}
                        style={{
                          width: `${checklistEvaluation.evalSummary.confluenceScorePct ?? 0}%`,
                        }}
                      />
                    </div>
                    <div className="text-[11px] text-muted-foreground tabular-nums">
                      {checklistEvaluation.evalSummary.optionalCheckedCount}/
                      {checklistEvaluation.evalSummary.optionalTotalCount} Confluence checked
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className={cn(
                        "h-full transition-all duration-300",
                        checklistEvaluation.finalGrade === "A+" ? "bg-profit" :
                        checklistEvaluation.finalGrade === "A" ? "bg-profit/80" :
                        checklistEvaluation.finalGrade === "B" ? "bg-warning" :
                        checklistEvaluation.finalGrade === "C" ? "bg-muted-foreground" :
                        "bg-destructive",
                      )}
                      style={{
                        width: `${Math.round(dToNumber(checklistEvaluation.weightedScore) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Per-item answers */}
              {checklistEvaluation.items.length > 0 ? (
                <div className="space-y-1.5">
                  {checklistEvaluation.items.map((item) => {
                    const ans = checklistEvaluation.answers[item.id] ?? { checked: false };
                    return (
                      <div
                        key={item.id}
                        className={cn(
                          "flex items-start gap-2 p-2 rounded-md border text-sm",
                          ans.checked
                            ? "bg-profit/5 border-profit/20"
                            : "border-border bg-muted/20",
                        )}
                      >
                        {ans.checked ? (
                          <Check className="h-4 w-4 text-profit shrink-0 mt-0.5" />
                        ) : (
                          <X className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                        )}
                        <span className={cn("flex-1 min-w-0", !ans.checked && "text-muted-foreground line-through")}>
                          {item.text}
                        </span>
                        {item.required ? (
                          <Badge variant="destructive" className="text-[10px] py-0 px-1.5 shrink-0 uppercase">
                            Required
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px] py-0 px-1.5 shrink-0 uppercase">
                            Additional Confluence
                          </Badge>
                        )}
                        <Badge variant="secondary" className="text-[10px] py-0 px-1 shrink-0">
                          ×{item.weight}
                        </Badge>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground text-center py-2">
                  This checklist version has no items defined.
                </p>
              )}

              {checklistEvaluation.items.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Required rules govern core adherence (100% when all required rules pass) and cap the Setup Grade at C if any required rule is missed. Additional Confluence contributes bonus score only after all required rules are satisfied.
                </p>
              )}
            </Card>
          ) : (
            <Card className="p-4">
              <div className="text-center py-3">
                <p className="text-sm text-muted-foreground">
                  No checklist evaluation recorded for this trade.
                </p>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="execution" className="space-y-4 mt-3">
          {((trade.sourceType === "mt5" || trade.sourceType === "mt5_sync") ||
            (Array.isArray(trade.mt5BrokerLinks) && trade.mt5BrokerLinks.length > 0) ||
            setup?._mt5Meta) && (() => {
            const link = Array.isArray(trade.mt5BrokerLinks) ? trade.mt5BrokerLinks[0] : null;
            const mt5Meta = setup?._mt5Meta ?? {};
            const discCents =
              typeof link?.pnlDiscrepancyCents === "number"
                ? link.pnlDiscrepancyCents
                : null;
            const brokerNetText =
              typeof link?.brokerReportedNetCents === "number"
                ? formatSignedCents(link.brokerReportedNetCents, accountCurrency).text
                : "Pending";
            const canonicalNetText = financialDisplay.pnlAvailable
              ? pnl.text
              : "Pending";
            return (
              <Card className="p-4 space-y-3 border-emerald-500/25 bg-emerald-500/5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="font-medium text-foreground flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-500" />
                      MT5 Broker Execution &amp; Reconciliation
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {link?.connection
                        ? `${link.connection.brokerCompany} · ${link.connection.serverName} · #${link.connection.accountLogin}`
                        : "Synced from MetaTrader 5"}
                      {(link?.positionId || trade.externalPositionId) &&
                        ` · Position #${link?.positionId || trade.externalPositionId}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Badge variant="outline" className="text-[10px]">
                      {(link?.reconciliationStatus ?? "reconciled").replace(/_/g, " ")}
                    </Badge>
                    {link?.matchStatus && (
                      <Badge variant="secondary" className="text-[10px]">
                        Match: {link.matchStatus.replace(/_/g, " ")}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-2.5 rounded-lg bg-background/70 border border-border/60">
                    <div className="text-[10px] uppercase text-muted-foreground">Canonical Net P&amp;L</div>
                    <div className="font-semibold tabular-nums mt-0.5">
                      <PrivacyMask value={canonicalNetText} />
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-background/70 border border-border/60">
                    <div className="text-[10px] uppercase text-muted-foreground">Broker Reported Net</div>
                    <div className="font-semibold tabular-nums mt-0.5">
                      <PrivacyMask value={brokerNetText} />
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-background/70 border border-border/60">
                    <div className="text-[10px] uppercase text-muted-foreground">Reconciliation Diff</div>
                    <div
                      className={cn(
                        "font-semibold tabular-nums mt-0.5",
                        discCents != null && Math.abs(discCents) > 2
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-emerald-600 dark:text-emerald-400",
                      )}
                    >
                      {discCents == null
                        ? "—"
                        : Math.abs(discCents) <= 2
                          ? "Exact (0 diff)"
                          : formatSignedCents(discCents, accountCurrency).text}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-background/70 border border-border/60">
                    <div className="text-[10px] uppercase text-muted-foreground">Initial Stop Evidence</div>
                    <div className="font-semibold tabular-nums mt-0.5">
                      {mt5Meta?.initialStopEvidence
                        ? String(mt5Meta.initialStopEvidence).replace(/_/g, " ")
                        : trade.initialStopPrice
                          ? formatPrice(trade.initialStopPrice, 5)
                          : "No initial SL recorded"}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })()}

          <Card className="p-4">
            <h3 className="font-medium mb-3">Execution Ledger</h3>
            <div className="rounded-md border border-border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left">Type</th>
                    <th className="px-3 py-2 text-right">Price</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right hidden sm:table-cell">Ticket / Costs</th>
                    <th className="px-3 py-2 text-right hidden md:table-cell">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {trade.executions?.map((e: any) => {
                    const fillCostCents = (e.commissionCents ?? 0) + (e.swapCents ?? 0) + (e.feeCents ?? 0);
                    return (
                      <tr key={e.id} className="border-t border-border">
                        <td className="px-3 py-2">
                          <Badge variant="outline" className={cn(e.kind === "entry" ? "text-profit" : "text-loss")}>
                            {e.kind}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-right tnum">{formatPrice(e.price, 5)}</td>
                        <td className="px-3 py-2 text-right tnum">{e.quantity}</td>
                        <td className="px-3 py-2 text-right tnum text-xs text-muted-foreground hidden sm:table-cell">
                          {e.externalTicket ? `#${e.externalTicket}` : "Manual"}
                          {fillCostCents !== 0 ? ` · ${formatSignedCents(fillCostCents, accountCurrency).text}` : ""}
                        </td>
                        <td className="px-3 py-2 text-right tnum text-xs text-muted-foreground hidden md:table-cell">
                          {formatInstantInTimezone(e.timestamp, appTimezone)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="p-4">
            <h3 className="font-medium mb-3">Planned Partial Exits</h3>
            {Array.isArray(trade.targets) && trade.targets.length > 0 ? (
              <div className="space-y-2">
                {trade.targets.map((tp: any, idx: number) => (
                  <div key={tp.id ?? idx} className="flex items-center justify-between text-sm py-1.5 border-b border-border/50 last:border-0">
                    <span className="font-medium text-foreground">{tp.label || `TP${idx + 1}`}</span>
                    <span className="font-mono tabular-nums text-muted-foreground">
                      {tp.price ? formatPrice(tp.price, 5) : "-"}
                    </span>
                  </div>
                ))}
                {trade.targets.length > 1 && (() => {
                  // Compute the equal-weighted average of valid prices (same
                  // logic as the trade form's "Weighted Exit Price" preview).
                  const validPrices = trade.targets
                    .map((tp: any) => tp.price)
                    .filter((p: any) => p && dToNumber(String(p)) > 0);
                  if (validPrices.length === 0) return null;
                  const sum = validPrices.reduce(
                    (acc: number, p: any) => acc + dToNumber(String(p)),
                    0,
                  );
                  const avg = sum / validPrices.length;
                  return (
                    <div className="flex items-center justify-between text-xs text-muted-foreground pt-2">
                      <span>Average Exit Price</span>
                      <span className="font-mono tabular-nums">{avg.toFixed(5)}</span>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground italic">No planned partial exits recorded.</p>
            )}
          </Card>

          {/* Planned vs Actual Execution Analysis */}
          <Card className="p-4 space-y-4">
            {(() => {
              const hasPlan = Boolean(
                trade.plannedEntryPrice ||
                trade.plannedStopPrice ||
                trade.plannedTargetPrice ||
                trade.plannedRiskPct ||
                trade.plannedRiskAmountCents
              );

              const plannedEntryNum = trade.plannedEntryPrice ? parseFloat(trade.plannedEntryPrice) : null;
              const actualEntryNum = trade.entryPriceAvg ? parseFloat(trade.entryPriceAvg) : null;
              const plannedStopNum = trade.plannedStopPrice ? parseFloat(trade.plannedStopPrice) : null;
              const plannedTargetNum = trade.plannedTargetPrice ? parseFloat(trade.plannedTargetPrice) : null;
              const isLong = (trade.direction || "").toLowerCase() === "long";

              let slippage: { delta: number; favorable: boolean } | null = null;
              if (plannedEntryNum !== null && actualEntryNum !== null && !isNaN(plannedEntryNum) && !isNaN(actualEntryNum)) {
                const diff = actualEntryNum - plannedEntryNum;
                // For long: entered lower => favorable, higher => adverse
                // For short: entered higher => favorable, lower => adverse
                const favorable = isLong ? diff < 0 : diff > 0;
                slippage = { delta: diff, favorable };
              }

              let plannedStopDist: number | null = null;
              let actualStopDist: number | null = null;
              if (plannedEntryNum !== null && plannedStopNum !== null) {
                plannedStopDist = Math.abs(plannedEntryNum - plannedStopNum);
              }
              if (actualEntryNum !== null && plannedStopNum !== null) {
                actualStopDist = Math.abs(actualEntryNum - plannedStopNum);
              }

              return (
                <>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <h3 className="font-medium text-foreground">Planned vs Actual Execution</h3>
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-xs px-2.5 py-0.5 font-medium",
                        hasPlan
                          ? planAdherence?.followedPlan !== false
                            ? "bg-profit/10 text-profit border-profit/30"
                            : "bg-amber-500/10 text-amber-500 border-amber-500/30"
                          : "bg-muted text-muted-foreground border-border"
                      )}
                    >
                      {hasPlan
                        ? planAdherence?.followedPlan !== false
                          ? "Plan Followed"
                          : "Plan Deviated"
                        : "Direct Execution (No Prior Plan)"}
                    </Badge>
                  </div>

                  {hasPlan ? (
                    <>
                      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
                        {/* Entry & Slippage */}
                        <div className="p-3 rounded-lg border border-border bg-card/50">
                          <div className="text-xs text-muted-foreground">Entry Price</div>
                          <div className="font-medium tnum mt-0.5">
                            {trade.entryPriceAvg ? formatPrice(trade.entryPriceAvg, 5) : "-"}
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-1 flex items-center justify-between">
                            <span>Planned: {trade.plannedEntryPrice ? formatPrice(trade.plannedEntryPrice, 5) : "-"}</span>
                            {slippage && (
                              <span className={cn("font-mono text-[10px]", slippage.favorable ? "text-profit" : "text-loss")}>
                                {slippage.delta >= 0 ? `+${slippage.delta.toFixed(5)}` : slippage.delta.toFixed(5)}
                                {slippage.favorable ? " (Fav)" : " (Slip)"}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Stop Loss & Distance */}
                        <div className="p-3 rounded-lg border border-border bg-card/50">
                          <div className="text-xs text-muted-foreground">Stop Loss &amp; Distance</div>
                          <div className="font-medium tnum mt-0.5">
                            {trade.plannedStopPrice ? formatPrice(trade.plannedStopPrice, 5) : "-"}
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-1">
                            {plannedStopDist !== null
                              ? `Dist: ${plannedStopDist.toFixed(5)} ${actualStopDist !== null && Math.abs(actualStopDist - plannedStopDist) > 0.00001 ? `(Act: ${actualStopDist.toFixed(5)})` : ""}`
                              : "Pre-trade risk boundary"}
                          </div>
                        </div>

                        {/* Target Price */}
                        <div className="p-3 rounded-lg border border-border bg-card/50">
                          <div className="text-xs text-muted-foreground">Target / Exit Price</div>
                          <div className="font-medium tnum mt-0.5">
                            {trade.exitPriceAvg ? formatPrice(trade.exitPriceAvg, 5) : (trade.plannedTargetPrice ? formatPrice(trade.plannedTargetPrice, 5) : "-")}
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-1">
                            Planned TP: {trade.plannedTargetPrice ? formatPrice(trade.plannedTargetPrice, 5) : "-"}
                          </div>
                        </div>

                        {/* Risk & Position Size */}
                        <div className="p-3 rounded-lg border border-border bg-card/50">
                          <div className="text-xs text-muted-foreground">Planned vs Actual Risk</div>
                          <div className="font-medium tnum mt-0.5">
                            {trade.plannedRiskPct
                              ? (() => {
                                  const val = dToNumber(trade.plannedRiskPct);
                                  const pct = val <= 0.20 ? val * 100 : val;
                                  return `${pct.toFixed(2)}%`;
                                })()
                              : "-"}
                            {trade.positionSize ? ` · ${trade.positionSize} lots` : ""}
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-1">
                            Planned R:R: {trade.plannedRR ? formatR(trade.plannedRR) : "—"} · Actual R:{" "}
                            {financialDisplay.actualRAvailable ? formatR(trade.actualR) : "R Unavailable"}
                          </div>
                        </div>
                      </div>

                      {/* Execution Deviation Notes */}
                      {planAdherence && planAdherence.followedPlan === false && (
                        <div className="p-3 rounded-lg border border-amber-500/20 bg-amber-500/5 text-xs text-amber-500 space-y-1">
                          <div className="font-medium flex items-center gap-1.5">
                            <AlertTriangle className="h-3.5 w-3.5" /> Plan Deviation Noted:
                          </div>
                          <p className="text-muted-foreground">
                            {planAdherence.notes || planAdherence.reason || "Execution departed from initial pre-trade plan (entry price, stop placement, or sizing adjusted)."}
                          </p>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                      No pre-execution plan snapshot was recorded for this trade. Trade was entered directly into the journal.
                    </div>
                  )}
                </>
              );
            })()}
          </Card>
        </TabsContent>

        <TabsContent value="replay" className="space-y-4 mt-3">
          <TradeReplay trade={{ ...trade, accountCurrency: trade.account?.currency ?? null }} />
        </TabsContent>

        <TabsContent value="psychology" className="space-y-4 mt-3">
          <div className="grid md:grid-cols-2 gap-4">
            <Card className="p-4 space-y-3">
              <h3 className="font-medium">Before Execution</h3>
              {psychBefore?.moodTags && psychBefore.moodTags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {psychBefore.moodTags.map((t: string) => <Badge key={t} variant="secondary">{t}</Badge>)}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><span className="text-muted-foreground">Confidence:</span> {psychBefore?.confidence ?? "-"}/5</div>
                <div><span className="text-muted-foreground">Energy:</span> {psychBefore?.energy ?? "-"}/5</div>
              </div>
              {psychBefore?.impact && (
                <div className="text-sm"><span className="text-muted-foreground">Impact:</span> {psychBefore.impact}</div>
              )}
              {psychBefore?.notes && (
                <div className="text-sm bg-muted/40 p-2.5 rounded-md border border-border">
                  <span className="text-xs text-muted-foreground block mb-1">Pre-trade Mindset:</span>
                  <p className="text-foreground leading-relaxed whitespace-pre-wrap">{psychBefore.notes}</p>
                </div>
              )}
            </Card>

            <Card className="p-4 space-y-3">
              <h3 className="font-medium">After Execution</h3>
              {psychAfter?.moodTags && psychAfter.moodTags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {psychAfter.moodTags.map((t: string) => <Badge key={t} variant="secondary">{t}</Badge>)}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><span className="text-muted-foreground">Confidence:</span> {psychAfter?.confidence ?? "-"}/5</div>
                <div><span className="text-muted-foreground">Energy:</span> {psychAfter?.energy ?? "-"}/5</div>
              </div>
              {psychAfter?.notes && (
                <div className="text-sm bg-muted/40 p-2.5 rounded-md border border-border">
                  <span className="text-xs text-muted-foreground block mb-1">Post-trade Debrief:</span>
                  <p className="text-foreground leading-relaxed whitespace-pre-wrap">{psychAfter.notes}</p>
                </div>
              )}
            </Card>
          </div>

          {behaviorFlags.length > 0 && (
            <Card className="p-4">
              <h3 className="font-medium mb-3">Behavior &amp; Discipline Flags</h3>
              <div className="flex flex-wrap gap-2">
                {behaviorFlags.map((f) => (
                  <Badge key={f} variant="outline" className="bg-destructive/10 text-destructive border-destructive/20 capitalize">
                    {f.replace(/_/g, " ")}
                  </Badge>
                ))}
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="evidence" className="space-y-4 mt-3">
          <Card className="p-4 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3 pb-3 border-b border-border">
              <h3 className="font-medium text-foreground">Trade Evidence &amp; Annotations</h3>
              <div className="flex items-center gap-2 flex-wrap">
                {/* View Mode Toggle */}
                <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40 text-xs">
                  <button
                    type="button"
                    onClick={() => setEvidenceViewMode("timeframe")}
                    className={cn(
                      "px-2.5 py-1 rounded-md font-medium transition-colors",
                      evidenceViewMode === "timeframe"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Timeframe
                  </button>
                  <button
                    type="button"
                    onClick={() => setEvidenceViewMode("stage")}
                    className={cn(
                      "px-2.5 py-1 rounded-md font-medium transition-colors flex items-center gap-1",
                      evidenceViewMode === "stage"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Layers className="h-3 w-3" />
                    By Stage
                  </button>
                  <button
                    type="button"
                    onClick={() => setEvidenceViewMode("compare")}
                    className={cn(
                      "px-2.5 py-1 rounded-md font-medium transition-colors flex items-center gap-1",
                      evidenceViewMode === "compare"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Columns className="h-3 w-3" />
                    Before vs After
                  </button>
                </div>

                <Button size="sm" variant="outline" onClick={() => setAddEvidenceOpen(true)} className="gap-1.5">
                  <ImageIcon className="h-4 w-4" /> Add Evidence
                </Button>
              </div>
            </div>

            {evidenceMedia.length === 0 ? (
              <div className="rounded-md border border-dashed border-border p-8 text-center text-sm text-muted-foreground space-y-3">
                <div>No evidence uploaded yet.</div>
                <Button size="sm" variant="outline" onClick={() => setAddEvidenceOpen(true)} className="gap-1.5">
                  <ImageIcon className="h-4 w-4" /> Add Evidence
                </Button>
              </div>
            ) : evidenceViewMode === "compare" ? (
              /* Before vs After Side-by-Side Comparison Mode */
              (() => {
                const beforeCandidates = images.filter((m: any) =>
                  !m.stage || m.stage === "before_entry" || m.stage === "setup"
                );
                const afterCandidates = images.filter((m: any) =>
                  m.stage === "exit" || m.stage === "review" || m.stage === "during_trade"
                );

                const activeBefore = images.find((m: any) => m.id === selectedBeforeMediaId) ||
                  beforeCandidates[0] ||
                  images[0];
                const activeAfter = images.find((m: any) => m.id === selectedAfterMediaId) ||
                  afterCandidates[0] ||
                  (images.length > 1 ? images[images.length - 1] : images[0]);

                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Left: Before Execution */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-sky-500" />
                            Before Entry (Setup &amp; Context)
                          </span>
                          {images.length > 1 && (
                            <Select
                              value={activeBefore?.id}
                              onValueChange={(val) => setSelectedBeforeMediaId(val)}
                            >
                              <SelectTrigger className="h-7 text-xs w-[180px]">
                                <SelectValue placeholder="Select screenshot" />
                              </SelectTrigger>
                              <SelectContent>
                                {images.map((im: any, idx: number) => (
                                  <SelectItem key={im.id} value={im.id} className="text-xs">
                                    {im.caption || `Screenshot ${idx + 1}`} ({im.stage || "unspecified"})
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        </div>
                        <div className="rounded-xl border border-border overflow-hidden bg-muted aspect-video relative group">
                          {activeBefore ? (
                            <>
                              <img
                                src={activeBefore.url || `/api/media/file?token=placeholder`}
                                alt={activeBefore.caption || "Before Entry"}
                                className="w-full h-full object-cover"
                              />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  className="h-8 text-xs gap-1"
                                  onClick={() => {
                                    const imgIdx = images.findIndex((im: any) => im.id === activeBefore.id);
                                    if (imgIdx >= 0) {
                                      setViewerIndex(imgIdx);
                                      setViewerOpen(true);
                                    }
                                  }}
                                >
                                  <Edit className="h-3.5 w-3.5" /> Annotate / Markup
                                </Button>
                              </div>
                            </>
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-muted-foreground">
                              No before-entry screenshot selected.
                            </div>
                          )}
                        </div>
                        {activeBefore?.caption && (
                          <p className="text-xs text-muted-foreground italic px-1">{activeBefore.caption}</p>
                        )}
                      </div>

                      {/* Right: After Execution */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            After Execution (Exit &amp; Outcome)
                          </span>
                          {images.length > 1 && (
                            <Select
                              value={activeAfter?.id}
                              onValueChange={(val) => setSelectedAfterMediaId(val)}
                            >
                              <SelectTrigger className="h-7 text-xs w-[180px]">
                                <SelectValue placeholder="Select screenshot" />
                              </SelectTrigger>
                              <SelectContent>
                                {images.map((im: any, idx: number) => (
                                  <SelectItem key={im.id} value={im.id} className="text-xs">
                                    {im.caption || `Screenshot ${idx + 1}`} ({im.stage || "unspecified"})
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        </div>
                        <div className="rounded-xl border border-border overflow-hidden bg-muted aspect-video relative group">
                          {activeAfter ? (
                            <>
                              <img
                                src={activeAfter.url || `/api/media/file?token=placeholder`}
                                alt={activeAfter.caption || "After Execution"}
                                className="w-full h-full object-cover"
                              />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  className="h-8 text-xs gap-1"
                                  onClick={() => {
                                    const imgIdx = images.findIndex((im: any) => im.id === activeAfter.id);
                                    if (imgIdx >= 0) {
                                      setViewerIndex(imgIdx);
                                      setViewerOpen(true);
                                    }
                                  }}
                                >
                                  <Edit className="h-3.5 w-3.5" /> Annotate / Markup
                                </Button>
                              </div>
                            </>
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-muted-foreground">
                              No after-execution screenshot selected.
                            </div>
                          )}
                        </div>
                        {activeAfter?.caption && (
                          <p className="text-xs text-muted-foreground italic px-1">{activeAfter.caption}</p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()
            ) : evidenceViewMode === "stage" ? (
              /* Group by Trade Lifecycle Stage */
              (() => {
                const STAGES = [
                  { id: "before_entry", title: "1. Before Entry / HTF Context" },
                  { id: "setup", title: "2. Setup & Liquidity" },
                  { id: "entry", title: "3. Execution / Trigger" },
                  { id: "during_trade", title: "4. Trade Management" },
                  { id: "exit", title: "5. Exit / Target Hit" },
                  { id: "review", title: "6. Post-Trade Review" },
                ];

                return (
                  <div className="space-y-6">
                    {STAGES.map((st) => {
                      const stageMedia = evidenceMedia.filter((m: any) => m.stage === st.id);
                      if (stageMedia.length === 0) return null;

                      return (
                        <div key={st.id} className="space-y-2">
                          <div className="flex items-center justify-between border-b border-border/60 pb-1">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-foreground">{st.title}</h4>
                            <Badge variant="outline" className="text-[10px]">{stageMedia.length}</Badge>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 pt-1">
                            {stageMedia.map((m: any) => {
                              const isVideo = m.kind === "video";
                              return (
                                <div key={m.id} className="group relative rounded-lg border border-border overflow-hidden bg-card">
                                  <button
                                    onClick={() => {
                                      if (isVideo) return;
                                      const imgIdx = images.findIndex((im: any) => im.id === m.id);
                                      if (imgIdx >= 0) {
                                        setViewerIndex(imgIdx);
                                        setViewerOpen(true);
                                      }
                                    }}
                                    className="aspect-video w-full overflow-hidden bg-muted text-left block relative"
                                  >
                                    {m.timeframe && (
                                      <Badge variant="secondary" className="absolute top-1 right-1 z-10 text-[9px] py-0 px-1 opacity-90 backdrop-blur-sm">
                                        {getTimeframeLabel(m.timeframe)}
                                      </Badge>
                                    )}
                                    {isVideo && m.url ? (
                                      <video src={m.url} className="w-full h-full object-cover" preload="metadata" controls />
                                    ) : (
                                      <img src={m.url || `/api/media/file?token=placeholder`} alt={m.caption || "Evidence"} className="w-full h-full object-cover" />
                                    )}
                                  </button>
                                  <div className="p-2 space-y-1">
                                    <div className="flex items-center justify-between gap-1">
                                      <p className="text-xs font-medium truncate flex-1">{m.caption || "No caption"}</p>
                                      <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                          <button className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground">
                                            <MoreHorizontal className="h-3 w-3" />
                                          </button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="text-xs">
                                          <DropdownMenuItem
                                            onClick={() => setEditingMedia({ id: m.id, stage: m.stage || "setup", caption: m.caption || "" })}
                                          >
                                            <Edit className="h-3.5 w-3.5 mr-1.5" /> Edit Stage &amp; Caption
                                          </DropdownMenuItem>
                                          <DropdownMenuSeparator />
                                          <DropdownMenuItem
                                            onClick={() => handleDeleteMedia(m.id)}
                                            className="text-destructive focus:text-destructive"
                                          >
                                            <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete Screenshot
                                          </DropdownMenuItem>
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                    {/* Unclassified stage media */}
                    {(() => {
                      const unclassified = evidenceMedia.filter((m: any) => !m.stage || !STAGES.some((s) => s.id === m.stage));
                      if (unclassified.length === 0) return null;
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between border-b border-border/60 pb-1">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">General / Unclassified</h4>
                            <Badge variant="outline" className="text-[10px]">{unclassified.length}</Badge>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 pt-1">
                            {unclassified.map((m: any) => {
                              const isVideo = m.kind === "video";
                              return (
                                <div key={m.id} className="group relative rounded-lg border border-border overflow-hidden bg-card">
                                  <button
                                    onClick={() => {
                                      if (isVideo) return;
                                      const imgIdx = images.findIndex((im: any) => im.id === m.id);
                                      if (imgIdx >= 0) {
                                        setViewerIndex(imgIdx);
                                        setViewerOpen(true);
                                      }
                                    }}
                                    className="aspect-video w-full overflow-hidden bg-muted text-left block relative"
                                  >
                                    {m.timeframe && (
                                      <Badge variant="secondary" className="absolute top-1 right-1 z-10 text-[9px] py-0 px-1 opacity-90 backdrop-blur-sm">
                                        {getTimeframeLabel(m.timeframe)}
                                      </Badge>
                                    )}
                                    {isVideo && m.url ? (
                                      <video src={m.url} className="w-full h-full object-cover" preload="metadata" controls />
                                    ) : (
                                      <img src={m.url || `/api/media/file?token=placeholder`} alt={m.caption || "Evidence"} className="w-full h-full object-cover" />
                                    )}
                                  </button>
                                  <div className="p-2 space-y-1">
                                    <div className="flex items-center justify-between gap-1">
                                      <p className="text-xs font-medium truncate flex-1">{m.caption || "No caption"}</p>
                                      <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                          <button className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground">
                                            <MoreHorizontal className="h-3 w-3" />
                                          </button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="text-xs">
                                          <DropdownMenuItem
                                            onClick={() => setEditingMedia({ id: m.id, stage: m.stage || "setup", caption: m.caption || "" })}
                                          >
                                            <Edit className="h-3.5 w-3.5 mr-1.5" /> Edit Stage &amp; Caption
                                          </DropdownMenuItem>
                                          <DropdownMenuSeparator />
                                          <DropdownMenuItem
                                            onClick={() => handleDeleteMedia(m.id)}
                                            className="text-destructive focus:text-destructive"
                                          >
                                            <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete Screenshot
                                          </DropdownMenuItem>
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                );
              })()
            ) : (
              /* Timeframe Grouping (Original Timeline) */
              <div className="space-y-6">
                {TIMEFRAME_GROUPS.map((group) => {
                  const groupMedia = evidenceMedia.filter((m: any) => getTimeframeGroup(m.timeframe) === group);
                  if (groupMedia.length === 0) return null;
                  return (
                    <div key={group} className="space-y-3">
                      <h4 className="text-sm font-medium text-muted-foreground">{group}</h4>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {groupMedia.map((m: any) => {
                          const isVideo = m.kind === "video";
                          return (
                            <div key={m.id} className="group relative rounded-lg border border-border overflow-hidden bg-card">
                              <button
                                onClick={() => {
                                  if (isVideo) return;
                                  const imgIdx = images.findIndex((im: any) => im.id === m.id);
                                  if (imgIdx >= 0) {
                                    setViewerIndex(imgIdx);
                                    setViewerOpen(true);
                                  }
                                }}
                                className="aspect-video rounded-t-lg border-b border-border overflow-hidden bg-muted hover:opacity-80 transition-opacity text-left w-full relative block"
                              >
                                {m.timeframe && (
                                  <Badge variant="secondary" className="absolute top-1 right-1 z-10 text-[10px] py-0 px-1.5 opacity-80 backdrop-blur-sm">
                                    {getTimeframeLabel(m.timeframe)}
                                  </Badge>
                                )}
                                {m.stage && (
                                  <Badge variant="outline" className="absolute bottom-1 left-1 z-10 text-[9px] py-0 px-1 bg-card/80 backdrop-blur-sm uppercase">
                                    {m.stage.replace(/_/g, " ")}
                                  </Badge>
                                )}
                                {isVideo && m.url ? (
                                  <video src={m.url} className="w-full h-full object-cover" preload="metadata" controls />
                                ) : (
                                  <img src={m.url || `/api/media/file?token=placeholder`} alt={m.caption || "Evidence"} className="w-full h-full object-cover" />
                                )}
                              </button>
                              <div className="p-2 flex items-center justify-between gap-1">
                                <p className="text-xs text-muted-foreground truncate flex-1">{m.caption || "No caption"}</p>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground">
                                      <MoreHorizontal className="h-3 w-3" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" className="text-xs">
                                    <DropdownMenuItem
                                      onClick={() => setEditingMedia({ id: m.id, stage: m.stage || "setup", caption: m.caption || "" })}
                                    >
                                      <Edit className="h-3.5 w-3.5 mr-1.5" /> Edit Details
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                      onClick={() => handleDeleteMedia(m.id)}
                                      className="text-destructive focus:text-destructive"
                                    >
                                      <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete Screenshot
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                {/* Media without a timeframe */}
                {(() => {
                  const otherMedia = evidenceMedia.filter((m: any) => !getTimeframeGroup(m.timeframe));
                  if (otherMedia.length === 0) return null;
                  return (
                    <div className="space-y-3">
                      <h4 className="text-sm font-medium text-muted-foreground">Other / Unspecified</h4>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {otherMedia.map((m: any) => {
                          const isVideo = m.kind === "video";
                          return (
                            <div key={m.id} className="group relative rounded-lg border border-border overflow-hidden bg-card">
                              <button
                                onClick={() => {
                                  if (isVideo) return;
                                  const imgIdx = images.findIndex((im: any) => im.id === m.id);
                                  if (imgIdx >= 0) {
                                    setViewerIndex(imgIdx);
                                    setViewerOpen(true);
                                  }
                                }}
                                className="aspect-video rounded-t-lg border-b border-border overflow-hidden bg-muted hover:opacity-80 transition-opacity text-left w-full block"
                              >
                                {isVideo && m.url ? (
                                  <video src={m.url} className="w-full h-full object-cover" preload="metadata" controls />
                                ) : (
                                  <img src={m.url || `/api/media/file?token=placeholder`} alt={m.caption || "Evidence"} className="w-full h-full object-cover" />
                                )}
                              </button>
                              <div className="p-2 flex items-center justify-between gap-1">
                                <p className="text-xs text-muted-foreground truncate flex-1">{m.caption || "No caption"}</p>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground">
                                      <MoreHorizontal className="h-3 w-3" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" className="text-xs">
                                    <DropdownMenuItem
                                      onClick={() => setEditingMedia({ id: m.id, stage: m.stage || "setup", caption: m.caption || "" })}
                                    >
                                      <Edit className="h-3.5 w-3.5 mr-1.5" /> Edit Details
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                      onClick={() => handleDeleteMedia(m.id)}
                                      className="text-destructive focus:text-destructive"
                                    >
                                      <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete Screenshot
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </Card>

          {/* Edit Screenshot Details Dialog */}
          {editingMedia && (
            <Dialog open={true} onOpenChange={(open) => !open && setEditingMedia(null)}>
              <DialogContent className="max-w-md">
                <DialogHeader>
                  <DialogTitle className="text-base">Edit Evidence Metadata</DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-2">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">Trade Lifecycle Stage</label>
                    <Select
                      value={editingMedia.stage}
                      onValueChange={(val) => setEditingMedia((prev) => prev ? { ...prev, stage: val } : null)}
                    >
                      <SelectTrigger className="h-9 text-xs">
                        <SelectValue placeholder="Select stage" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="before_entry" className="text-xs">1. Before Entry / HTF Context</SelectItem>
                        <SelectItem value="setup" className="text-xs">2. Setup &amp; Liquidity Sweeps</SelectItem>
                        <SelectItem value="entry" className="text-xs">3. Execution / Trigger Candle</SelectItem>
                        <SelectItem value="during_trade" className="text-xs">4. Trade Management / Partials</SelectItem>
                        <SelectItem value="exit" className="text-xs">5. Exit / Target Hit / Stop</SelectItem>
                        <SelectItem value="review" className="text-xs">6. Post-Trade Review &amp; Lessons</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">Caption / Description</label>
                    <textarea
                      rows={3}
                      value={editingMedia.caption}
                      onChange={(e) => setEditingMedia((prev) => prev ? { ...prev, caption: e.target.value } : null)}
                      placeholder="e.g. 15m bullish order block tapped with liquidity sweep..."
                      className="w-full text-xs rounded-md border border-border bg-background p-2.5 focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="outline" size="sm" onClick={() => setEditingMedia(null)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={savingMediaMeta}
                    onClick={() => handleUpdateMediaStageCaption(editingMedia.id, editingMedia.stage, editingMedia.caption)}
                  >
                    {savingMediaMeta ? "Saving..." : "Save Details"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          )}
        </TabsContent>
      </Tabs>

      {viewerOpen && images.length > 0 && (
        <ImageViewer
          mediaItems={images}
          initialIndex={viewerIndex}
          onClose={() => setViewerOpen(false)}
        />
      )}

      {/* Close Trade Modal */}
      <CloseTradeModal
        tradeId={closeTradeOpen ? id : null}
        onClose={() => setCloseTradeOpen(false)}
      />

      {/* Execute Trade Modal */}
      <ExecuteTradeModal
        tradeId={executeTradeOpen ? id : null}
        onClose={() => setExecuteTradeOpen(false)}
      />

      {/* Add Evidence Modal (In-Place Upload / Paste) */}
      <AddEvidenceModal
        open={addEvidenceOpen}
        onOpenChange={setAddEvidenceOpen}
        trade={{
          id: trade.id,
          instrumentSymbol: trade.instrumentSymbol,
          direction: trade.direction,
          entryTime: trade.entryTime,
        }}
        onUploaded={(createdMedia) => {
          qc.setQueryData(["trade", id], (old: any) => {
            if (!old) return old;
            const prevMedia = Array.isArray(old.media) ? old.media : [];
            if (prevMedia.some((m: any) => m.id === createdMedia.id)) return old;
            return { ...old, media: [...prevMedia, createdMedia] };
          });
          qc.invalidateQueries({ queryKey: ["trade", id], refetchType: "all" });
        }}
      />

      {/* Historical Initial Risk Correction Modal */}
      <HistoricalRiskModal
        open={historicalRiskOpen}
        onOpenChange={setHistoricalRiskOpen}
        trade={trade}
      />

      {/* Custom Per-Trade Telegram Post Composer */}
      <TradeTelegramComposerDialog
        tradeId={telegramComposerOpen ? id : null}
        onClose={() => setTelegramComposerOpen(false)}
      />
    </div>
  );
}

function MiniStat({
  label,
  value,
  tone,
  hint,
  isSensitive,
}: {
  label: string;
  value: string;
  tone?: "profit" | "loss" | "neutral";
  hint?: string;
  isSensitive?: boolean;
}) {
  const [showHint, setShowHint] = useState(false);
  const sensitive = isSensitive ?? (/p&l|pnl|costs|fee|comm|profit|loss/i.test(label));

  return (
    <Card className="p-3">
      <div className="text-xs text-muted-foreground flex items-center gap-1.5">
        {label}
        {hint && (
          <span
            className="relative inline-flex"
            onMouseEnter={() => setShowHint(true)}
            onMouseLeave={() => setShowHint(false)}
            onClick={(e) => { e.preventDefault(); setShowHint((s) => !s); }}
          >
            <HelpCircle className="h-3 w-3 text-muted-foreground cursor-help" />
            {showHint && (
              <span
                className="absolute left-0 top-4 z-50 w-48 rounded-md border border-border bg-popover p-2 text-xs font-normal text-popover-foreground shadow-md"
                role="tooltip"
              >
                {hint}
              </span>
            )}
          </span>
        )}
      </div>
      <div className={cn("font-medium tnum mt-1", tone === "profit" ? "text-profit" : tone === "loss" ? "text-loss" : "")}>
        {sensitive ? <PrivacyMask value={value} /> : value}
      </div>
    </Card>
  );
}

function SetupSection({ title, data, isList, hint }: { title: string; data: any; isList?: boolean; hint?: string }) {
  const [showHint, setShowHint] = useState(false);
  if (!data) return null;
  return (
    <div>
      <div className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
        {title}
        {hint && (
          <span
            className="relative inline-flex normal-case"
            onMouseEnter={() => setShowHint(true)}
            onMouseLeave={() => setShowHint(false)}
            onClick={(e) => { e.preventDefault(); setShowHint((s) => !s); }}
          >
            <HelpCircle className="h-3 w-3 text-muted-foreground cursor-help" />
            {showHint && (
              <span
                className="absolute left-0 top-4 z-50 w-48 rounded-md border border-border bg-popover p-2 text-xs font-normal normal-case text-popover-foreground shadow-md"
                role="tooltip"
              >
                {hint}
              </span>
            )}
          </span>
        )}
      </div>
      {isList && Array.isArray(data) ? (
        <div className="flex flex-wrap gap-1 mt-1">
          {data.map((d: string, i: number) => <Badge key={i} variant="secondary" className="text-xs">{d}</Badge>)}
        </div>
      ) : typeof data === "object" ? (
        <div className="mt-1 text-sm">
          {Object.entries(data).map(([k, v]) => (
            <div key={k}>
              <span className="text-muted-foreground">{k}:</span> {String(v)}
            </div>
          ))}
        </div>
      ) : (
        <div className="font-medium mt-1">{String(data)}</div>
      )}
    </div>
  );
}

function safeJson(json: string | null | any, fallback: any): any {
  if (!json) return fallback;
  if (typeof json === "object") return json;
  try { return JSON.parse(json); } catch { return fallback; }
}

function gradeClass(g: string): string {
  switch (g) {
    case "A+": return "bg-profit/15 text-profit";
    case "A": return "bg-profit/10 text-profit";
    case "B": return "bg-warning/15 text-warning";
    case "C": return "bg-muted text-muted-foreground";
    case "Invalid": return "bg-loss/15 text-loss";
    default: return "bg-muted text-muted-foreground";
  }
}
