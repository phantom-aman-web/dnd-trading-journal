"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertTriangle,
  Loader2,
  Save,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  renderMessagePlaceholders,
  type FormatterTradeInput,
} from "@/lib/telegram/formatter";
import {
  TelegramPostComposer,
  type ComposerMediaItem,
  type ComposerTemplateItem,
  type TelegramPostDraftValue,
} from "./telegram-post-composer";
import { useQueryClient } from "@tanstack/react-query";

interface TradeTelegramComposerDialogProps {
  tradeId: string | null;
  onClose: () => void;
}

interface ComposerBootstrapResponse {
  trade: {
    id: string;
    isDraft: boolean;
    instrumentSymbol: string;
    direction: string;
    status: string;
    accountName: string | null;
  };
  formatterInput: FormatterTradeInput;
  savedTemplates: ComposerTemplateItem[];
  media: ComposerMediaItem[];
  post: {
    id: string;
    messageText: string;
    parseMode: "plain" | "HTML";
    selectedMediaIds: string[];
    templateId: string | null;
    status: string;
    lastError: string | null;
    publishedAt: string | null;
  } | null;
  integration: {
    connected: boolean;
    channelConfigured: boolean;
    channelVerified: boolean;
    channelTitle: string | null;
    botUsername: string | null;
  };
}

export function TradeTelegramComposerDialog({
  tradeId,
  onClose,
}: TradeTelegramComposerDialogProps) {
  const qc = useQueryClient();

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ComposerBootstrapResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState<TelegramPostDraftValue>({
    messageText: "",
    parseMode: "plain",
    selectedMediaIds: [],
    templateId: null,
  });
  const [savingDraft, setSavingDraft] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [postStatus, setPostStatus] = useState<{
    status: string;
    lastError: string | null;
    publishedAt: string | null;
  } | null>(null);

  useEffect(() => {
    if (!tradeId) {
      setData(null);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    (async () => {
      try {
        const res = await fetch(
          `/api/telegram/trade-post?tradeId=${encodeURIComponent(tradeId)}`,
          { cache: "no-store" },
        );
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.error || "Failed to load trade composer.");
        }
        if (cancelled) return;
        setData(json);

        if (json.post) {
          setDraftValue({
            messageText: json.post.messageText || "",
            parseMode: json.post.parseMode === "HTML" ? "HTML" : "plain",
            selectedMediaIds: Array.isArray(json.post.selectedMediaIds)
              ? json.post.selectedMediaIds
              : [],
            templateId: json.post.templateId || null,
          });
          setPostStatus({
            status: json.post.status,
            lastError: json.post.lastError,
            publishedAt: json.post.publishedAt,
          });
        } else {
          setDraftValue({
            messageText: "",
            parseMode: "plain",
            selectedMediaIds: [],
            templateId: null,
          });
          setPostStatus(null);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Failed to load composer.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [tradeId]);

  async function handleSaveDraft() {
    if (!tradeId) return;
    setSavingDraft(true);
    try {
      const res = await fetch("/api/telegram/trade-post", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tradeId,
          messageText: draftValue.messageText,
          parseMode: draftValue.parseMode,
          selectedMediaIds: draftValue.selectedMediaIds,
          templateId: draftValue.templateId,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to save draft.");
      setPostStatus({
        status: json.post?.status ?? "draft",
        lastError: null,
        publishedAt: postStatus?.publishedAt ?? null,
      });
      toast.success("Telegram post draft saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save draft.");
    } finally {
      setSavingDraft(false);
    }
  }

  async function handlePublish() {
    if (!tradeId || !data) return;
    const resolved = renderMessagePlaceholders(
      draftValue.messageText,
      data.formatterInput,
      { parseMode: draftValue.parseMode },
    );
    if (!resolved.trim() && draftValue.selectedMediaIds.length === 0) {
      toast.error("Write a message or select at least one screenshot to publish.");
      return;
    }

    setPublishing(true);
    const requestId =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `pub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    try {
      const res = await fetch("/api/telegram/publish", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-request-id": requestId,
        },
        body: JSON.stringify({
          tradeId,
          requestId,
          messageText: draftValue.messageText,
          parseMode: draftValue.parseMode,
          selectedMediaIds: draftValue.selectedMediaIds,
          templateId: draftValue.templateId,
          sendNow: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to publish post.");

      setPostStatus({
        status: json.postStatus || json.deliveryStatus || "queued",
        lastError: json.lastError || null,
        publishedAt: json.postStatus === "published" ? new Date().toISOString() : null,
      });

      await qc.invalidateQueries({ queryKey: ["telegram-deliveries"] });

      if (json.deliveryStatus === "failed") {
        toast.error(json.lastError || "Telegram delivery failed.");
      } else if (json.postStatus === "partial_failed") {
        toast.warning(json.lastError || "Delivered with attachment warning.");
      } else {
        toast.success(json.message || "Published to Telegram channel!");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to publish to Telegram.");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <Dialog
      open={Boolean(tradeId)}
      onOpenChange={(open) => {
        if (!open && !publishing) onClose();
      }}
    >
      <DialogContent className="max-w-4xl max-h-[92vh] overflow-hidden flex flex-col p-0">
        <DialogHeader className="px-5 py-4 border-b border-border bg-secondary/30">
          <div className="flex items-center justify-between gap-2 pr-6">
            <div>
              <DialogTitle className="flex items-center gap-2 text-base">
                <Send className="h-4 w-4 text-primary" />
                Compose Telegram Trade Post
                {data?.trade && (
                  <Badge variant="outline" className="font-mono text-xs">
                    {data.trade.instrumentSymbol} · {data.trade.direction.toUpperCase()}
                  </Badge>
                )}
              </DialogTitle>
              <DialogDescription className="text-xs mt-0.5">
                Compose a blank message or insert an optional template, select screenshots, and preview before publishing.
              </DialogDescription>
            </div>
            {data?.integration && (
              <Badge
                variant={data.integration.connected ? "default" : "destructive"}
                className="text-[10px] shrink-0"
              >
                {data.integration.connected
                  ? `Channel: ${data.integration.channelTitle || "Verified"}`
                  : "Channel Not Connected"}
              </Badge>
            )}
          </div>
        </DialogHeader>

        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading trade composer...
          </div>
        ) : loadError ? (
          <div className="p-6 text-xs text-loss flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        ) : data ? (
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
            {data.trade.isDraft && (
              <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-foreground flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
                This trade is still a draft. Finalize it before publishing to your Telegram channel (you can still save a draft post).
              </div>
            )}

            {postStatus && (
              <div
                className={cn(
                  "rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2",
                  postStatus.status === "published"
                    ? "border-profit/30 bg-profit/10 text-foreground"
                    : postStatus.status === "failed" || postStatus.status === "partial_failed"
                      ? "border-loss/30 bg-loss/10 text-foreground"
                      : "border-border bg-muted/30 text-muted-foreground",
                )}
              >
                <div className="flex items-center gap-2">
                  <span className="font-semibold capitalize">
                    Status: {postStatus.status.replace("_", " ")}
                  </span>
                  {postStatus.lastError && (
                    <span className="text-loss">— {postStatus.lastError}</span>
                  )}
                </div>
                {postStatus.publishedAt && (
                  <span className="text-[11px] font-mono text-muted-foreground">
                    {new Date(postStatus.publishedAt).toLocaleString()}
                  </span>
                )}
              </div>
            )}

            <TelegramPostComposer
              value={draftValue}
              onChange={setDraftValue}
              formatterInput={data.formatterInput}
              availableMedia={data.media}
              integrationConnected={data.integration.connected}
              channelTitle={data.integration.channelTitle}
            />
          </div>
        ) : null}

        <div className="border-t border-border px-5 py-3 flex flex-wrap items-center justify-between gap-2 bg-secondary/25">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={publishing}
            onClick={onClose}
          >
            Close
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!data || savingDraft || publishing}
              onClick={handleSaveDraft}
            >
              {savingDraft ? (
                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5 mr-1" />
              )}
              Save Draft
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                !data ||
                data.trade.isDraft ||
                !data.integration.connected ||
                publishing
              }
              onClick={handlePublish}
            >
              {publishing ? (
                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5 mr-1" />
              )}
              {postStatus?.status === "published" ? "Publish Again" : "Publish to Telegram"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
