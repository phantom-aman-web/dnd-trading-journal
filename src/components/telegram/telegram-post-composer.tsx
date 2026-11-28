"use client";

import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bold,
  Check,
  Code,
  Copy,
  CornerDownLeft,
  Edit3,
  Eye,
  FolderCog,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  Loader2,
  Plus,
  Send,
  Sparkles,
  Strikethrough,
  Trash2,
  Underline,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  BUILT_IN_COMPOSER_TEMPLATES,
  TRADE_PLACEHOLDERS,
  renderMessagePlaceholders,
  type FormatterTradeInput,
} from "@/lib/telegram/formatter";

export interface TelegramPostDraftValue {
  messageText: string;
  parseMode: "plain" | "HTML";
  selectedMediaIds: string[];
  templateId: string | null;
}

export interface ComposerMediaItem {
  id: string;
  filename: string;
  category?: string | null;
  timeframe?: string | null;
  caption?: string | null;
  previewUrl?: string;
  uploading?: boolean;
}

export interface ComposerTemplateItem {
  id: string;
  name: string;
  category?: string | null;
  parseMode: "plain" | "HTML";
  content: string;
}

interface TelegramPostComposerProps {
  value: TelegramPostDraftValue;
  onChange: (next: TelegramPostDraftValue) => void;
  formatterInput: FormatterTradeInput;
  availableMedia: ComposerMediaItem[];
  savedTemplatesOverride?: ComposerTemplateItem[];
  integrationConnected?: boolean;
  channelTitle?: string | null;
  onOpenTelegramSettings?: () => void;
  compactMobileTabs?: boolean;
}

export function renderSafeTelegramHtmlPreview(htmlText: string): string {
  const escaped = String(htmlText || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  return escaped
    .replace(/&lt;(b|strong|i|em|u|s|del|strike|code|pre)&gt;/gi, "<$1>")
    .replace(/&lt;\/(b|strong|i|em|u|s|del|strike|code|pre)&gt;/gi, "</$1>")
    .replace(
      /&lt;a\s+href=&quot;(https?:\/\/[^&]+)&quot;&gt;/gi,
      '<a href="$1" target="_blank" rel="noreferrer" class="underline text-primary">',
    )
    .replace(
      /&lt;a\s+href="(https?:\/\/[^"]+)"&gt;/gi,
      '<a href="$1" target="_blank" rel="noreferrer" class="underline text-primary">',
    )
    .replace(/&lt;\/a&gt;/gi, "</a>")
    .replace(/\n/g, "<br/>");
}

export function TelegramPostComposer({
  value,
  onChange,
  formatterInput,
  availableMedia,
  savedTemplatesOverride,
  integrationConnected,
  channelTitle,
  onOpenTelegramSettings,
}: TelegramPostComposerProps) {
  const qc = useQueryClient();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [mobilePane, setMobilePane] = useState<"compose" | "preview">("compose");
  const [manageTemplatesOpen, setManageTemplatesOpen] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyTemplateId, setBusyTemplateId] = useState<string | null>(null);

  // Load saved templates when not explicitly passed by parent dialog
  const { data: fetchedTemplates } = useQuery({
    queryKey: ["telegram-custom-templates"],
    queryFn: async () => {
      const res = await fetch("/api/telegram/templates", { cache: "no-store" });
      if (!res.ok) return { items: [] };
      return res.json();
    },
    enabled: savedTemplatesOverride === undefined,
  });

  // Load connection status when not passed explicitly
  const { data: fetchedConnection } = useQuery({
    queryKey: ["telegram-connection"],
    queryFn: async () => {
      const res = await fetch("/api/telegram/connection", { cache: "no-store" });
      if (!res.ok) return null;
      return res.json();
    },
    enabled: integrationConnected === undefined,
  });

  const savedTemplates: ComposerTemplateItem[] = useMemo(() => {
    if (savedTemplatesOverride) return savedTemplatesOverride;
    const raw: any[] = fetchedTemplates?.items || [];
    return raw.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      content: t.content,
      parseMode: /<\/?(b|i|u|s|code|a)[\s>]/i.test(t.content || "") ? "HTML" : "plain",
    }));
  }, [savedTemplatesOverride, fetchedTemplates]);

  const isConnected =
    integrationConnected !== undefined
      ? integrationConnected
      : Boolean(fetchedConnection?.canPublishTrades);
  const resolvedChannelTitle =
    channelTitle !== undefined ? channelTitle : fetchedConnection?.channelTitle || null;

  const readyMedia = availableMedia.filter((m) => Boolean(m.id) && !m.uploading);

  const orderedSelectedMedia = useMemo(
    () =>
      value.selectedMediaIds
        .map((id) => readyMedia.find((m) => m.id === id))
        .filter((m): m is ComposerMediaItem => Boolean(m)),
    [value.selectedMediaIds, readyMedia],
  );

  const previewText = useMemo(
    () =>
      renderMessagePlaceholders(value.messageText, formatterInput, {
        parseMode: value.parseMode,
      }),
    [value.messageText, formatterInput, value.parseMode],
  );

  function insertTextAtCursor(
    insertion: string,
    wrapTag?: "b" | "i" | "u" | "s" | "code" | "a",
  ) {
    // Switching to HTML automatically when applying rich tags ensures Telegram renders them properly
    const nextParseMode = wrapTag && value.parseMode === "plain" ? "HTML" : value.parseMode;
    const el = textareaRef.current;
    const cur = value.messageText;

    if (!el) {
      let fallbackAppend = insertion;
      if (wrapTag) {
        fallbackAppend =
          wrapTag === "a"
            ? `<a href="https://">Chart Link</a>`
            : `<${wrapTag}>text</${wrapTag}>`;
      }
      onChange({
        ...value,
        parseMode: nextParseMode,
        messageText: `${cur}${fallbackAppend}`,
      });
      return;
    }

    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    const selected = cur.slice(start, end);

    let replacement = insertion;
    if (wrapTag) {
      if (wrapTag === "a") {
        replacement = `<a href="https://">${selected || "Chart Link"}</a>`;
      } else {
        replacement = `<${wrapTag}>${selected || "text"}</${wrapTag}>`;
      }
    }

    const updated = cur.slice(0, start) + replacement + cur.slice(end);
    onChange({
      ...value,
      parseMode: nextParseMode,
      messageText: updated,
    });

    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + replacement.length;
      el.setSelectionRange(cursor, cursor);
    });
  }

  function handleSelectTemplate(templateKey: string) {
    if (templateKey === "blank") {
      onChange({
        ...value,
        templateId: null,
        messageText: "",
      });
      return;
    }

    const picked = [...BUILT_IN_COMPOSER_TEMPLATES, ...savedTemplates].find(
      (t) => t.id === templateKey,
    );
    if (!picked) return;

    // Insert the raw/editable template content cleanly so user retains full control
    // (placeholders can be kept, edited, or deleted and resolve live in Preview & on Save).
    onChange({
      ...value,
      templateId: picked.id,
      parseMode: picked.parseMode,
      messageText: picked.content,
    });
  }

  function toggleMedia(id: string) {
    const exists = value.selectedMediaIds.includes(id);
    onChange({
      ...value,
      selectedMediaIds: exists
        ? value.selectedMediaIds.filter((x) => x !== id)
        : [...value.selectedMediaIds, id],
    });
  }

  function moveMedia(id: string, dir: -1 | 1) {
    const idx = value.selectedMediaIds.indexOf(id);
    if (idx === -1) return;
    const target = idx + dir;
    if (target < 0 || target >= value.selectedMediaIds.length) return;
    const copy = [...value.selectedMediaIds];
    const [moved] = copy.splice(idx, 1);
    copy.splice(target, 0, moved);
    onChange({ ...value, selectedMediaIds: copy });
  }

  async function handleSaveNewTemplate() {
    if (!newTemplateName.trim() || !value.messageText.trim()) {
      toast.error("Enter a template name and non-empty message first.");
      return;
    }
    setSavingTemplate(true);
    try {
      const res = await fetch("/api/telegram/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newTemplateName.trim(),
          category: "custom",
          content: value.messageText,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Could not save template.");
      setNewTemplateName("");
      await qc.invalidateQueries({ queryKey: ["telegram-custom-templates"] });
      toast.success(`Saved template "${json.item?.name}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed saving template.");
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleRenameTemplate(id: string) {
    if (!renameText.trim()) return;
    setBusyTemplateId(id);
    try {
      const res = await fetch("/api/telegram/templates", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, name: renameText.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Could not rename template.");
      setRenamingId(null);
      setRenameText("");
      await qc.invalidateQueries({ queryKey: ["telegram-custom-templates"] });
      toast.success("Template renamed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed renaming template.");
    } finally {
      setBusyTemplateId(null);
    }
  }

  async function handleDuplicateTemplate(tpl: ComposerTemplateItem) {
    setBusyTemplateId(tpl.id);
    try {
      const res = await fetch("/api/telegram/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `${tpl.name} (Copy)`,
          category: tpl.category || "custom",
          content: tpl.content,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Could not duplicate template.");
      await qc.invalidateQueries({ queryKey: ["telegram-custom-templates"] });
      toast.success("Template duplicated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed duplicating template.");
    } finally {
      setBusyTemplateId(null);
    }
  }

  async function handleDeleteTemplate(id: string) {
    setBusyTemplateId(id);
    try {
      const res = await fetch(`/api/telegram/templates?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Could not delete template.");
      setConfirmDeleteId(null);
      if (value.templateId === id) {
        onChange({ ...value, templateId: null });
      }
      await qc.invalidateQueries({ queryKey: ["telegram-custom-templates"] });
      toast.success("Template deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed deleting template.");
    } finally {
      setBusyTemplateId(null);
    }
  }

  const albumCount = Math.ceil(orderedSelectedMedia.length / 10);
  const longCaptionSplit =
    orderedSelectedMedia.length > 0 && previewText.trim().length > 1024;

  return (
    <div className="space-y-4">
      {!isConnected && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-foreground">
            <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
            <span>
              Telegram bot/channel is not connected yet. Your trade and composed message will still be saved safely.
            </span>
          </div>
          {onOpenTelegramSettings && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onOpenTelegramSettings}
              className="h-7 text-xs"
            >
              Connect Telegram
            </Button>
          )}
        </div>
      )}

      {/* Template Selector + Manage Templates + Format Mode Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 flex-wrap">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">Template:</span>
          <Select
            value={value.templateId || "blank"}
            onValueChange={handleSelectTemplate}
          >
            <SelectTrigger className="h-8 w-52 text-xs bg-background">
              <SelectValue placeholder="Start Blank" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="blank">Start Blank (Empty)</SelectItem>
              {BUILT_IN_COMPOSER_TEMPLATES.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name} (Starter)
                </SelectItem>
              ))}
              {savedTemplates.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name} (Saved)
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setManageTemplatesOpen((v) => !v)}
            className="h-8 text-xs gap-1"
          >
            <FolderCog className="h-3.5 w-3.5" />
            Templates
          </Button>

          {value.messageText.trim().length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() =>
                onChange({ ...value, messageText: "", templateId: null })
              }
              className="h-8 text-xs text-muted-foreground"
            >
              Clear
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Format:</span>
          <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
            {(["plain", "HTML"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChange({ ...value, parseMode: mode })}
                className={cn(
                  "px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors",
                  value.parseMode === mode
                    ? "bg-primary text-primary-foreground font-semibold"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode === "plain" ? "Plain Text" : "HTML"}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Inline Template Management Drawer */}
      {manageTemplatesOpen && (
        <div className="rounded-xl border border-border bg-muted/25 p-3.5 space-y-3 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <Input
              value={newTemplateName}
              onChange={(e) => setNewTemplateName(e.target.value)}
              placeholder="New template name (saves current composer text)..."
              className="h-8 text-xs flex-1 bg-background"
            />
            <Button
              type="button"
              size="sm"
              disabled={savingTemplate || !value.messageText.trim()}
              onClick={handleSaveNewTemplate}
              className="h-8 text-xs gap-1 shrink-0"
            >
              {savingTemplate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Save as Template
            </Button>
          </div>

          {savedTemplates.length > 0 ? (
            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
              {savedTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 py-2"
                >
                  {renamingId === tpl.id ? (
                    <div className="flex items-center gap-1.5 flex-1">
                      <Input
                        value={renameText}
                        onChange={(e) => setRenameText(e.target.value)}
                        className="h-7 text-xs flex-1"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={busyTemplateId === tpl.id}
                        onClick={() => handleRenameTemplate(tpl.id)}
                        className="h-7 text-xs px-2"
                      >
                        <Check className="h-3 w-3" />
                      </Button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleSelectTemplate(tpl.id)}
                      className="text-left font-medium text-foreground hover:text-primary truncate flex-1"
                      title="Click to insert into composer"
                    >
                      {tpl.name}
                    </button>
                  )}

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      title="Rename template"
                      onClick={() => {
                        setRenamingId(tpl.id);
                        setRenameText(tpl.name);
                      }}
                    >
                      <Edit3 className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      disabled={busyTemplateId === tpl.id}
                      title="Duplicate template"
                      onClick={() => handleDuplicateTemplate(tpl)}
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
                    {confirmDeleteId === tpl.id ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        className="h-7 px-2 text-[10px]"
                        disabled={busyTemplateId === tpl.id}
                        onClick={() => handleDeleteTemplate(tpl.id)}
                      >
                        Confirm
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-loss"
                        title="Delete template"
                        onClick={() => setConfirmDeleteId(tpl.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              No saved personal templates yet. Compose a message below and save it here for reuse.
            </p>
          )}
        </div>
      )}

      {/* Mobile View Switcher (keeps keyboard + editor unobstructed on phones) */}
      <div className="grid grid-cols-2 gap-1 rounded-lg border border-border p-1 bg-muted/30 lg:hidden">
        <button
          type="button"
          onClick={() => setMobilePane("compose")}
          className={cn(
            "py-1.5 rounded-md text-xs font-medium transition-colors",
            mobilePane === "compose"
              ? "bg-primary text-primary-foreground font-semibold"
              : "text-muted-foreground",
          )}
        >
          Compose &amp; Images ({orderedSelectedMedia.length})
        </button>
        <button
          type="button"
          onClick={() => setMobilePane("preview")}
          className={cn(
            "py-1.5 rounded-md text-xs font-medium transition-colors",
            mobilePane === "preview"
              ? "bg-primary text-primary-foreground font-semibold"
              : "text-muted-foreground",
          )}
        >
          Live Preview
        </button>
      </div>

      {/* Main Composer Grid: Editor + Media on Left, Live Preview on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Editor Column */}
        <div
          className={cn(
            "space-y-3",
            mobilePane !== "compose" && "hidden lg:block",
          )}
        >
          {/* Formatting Toolbar + Placeholder Menu */}
          <div className="space-y-0">
            <div className="flex flex-wrap items-center justify-between gap-1 rounded-t-lg border border-border bg-muted/35 px-2 py-1.5">
              <div className="flex items-center gap-0.5 flex-wrap">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => insertTextAtCursor("", "b")}
                  title="Bold"
                  className="h-7 w-7 p-0"
                >
                  <Bold className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => insertTextAtCursor("", "i")}
                  title="Italic"
                  className="h-7 w-7 p-0"
                >
                  <Italic className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => insertTextAtCursor("", "u")}
                  title="Underline"
                  className="h-7 w-7 p-0"
                >
                  <Underline className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => insertTextAtCursor("", "s")}
                  title="Strikethrough"
                  className="h-7 w-7 p-0"
                >
                  <Strikethrough className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => insertTextAtCursor("", "code")}
                  title="Inline Code"
                  className="h-7 w-7 p-0"
                >
                  <Code className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => insertTextAtCursor("", "a")}
                  title="Link"
                  className="h-7 w-7 p-0"
                >
                  <LinkIcon className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => insertTextAtCursor("\n")}
                  title="Line Break"
                  className="h-7 w-7 p-0"
                >
                  <CornerDownLeft className="h-3.5 w-3.5" />
                </Button>
              </div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm" className="h-7 text-[11px] gap-1">
                    <Sparkles className="h-3 w-3 text-primary" />
                    Insert Field
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-64 overflow-y-auto w-56">
                  {TRADE_PLACEHOLDERS.map((ph) => (
                    <DropdownMenuItem
                      key={ph.key}
                      onClick={() => insertTextAtCursor(ph.token)}
                      className="flex items-center justify-between text-xs cursor-pointer"
                    >
                      <span>{ph.label}</span>
                      <code className="text-[10px] font-mono text-muted-foreground">{ph.token}</code>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <textarea
              ref={textareaRef}
              rows={8}
              value={value.messageText}
              onChange={(e) =>
                onChange({ ...value, messageText: e.target.value })
              }
              placeholder="Write any custom Telegram post — trade rationale, entry notes, levels, risk, or insert a template/placeholder..."
              className="w-full rounded-b-lg border border-t-0 border-border bg-background p-3 text-xs font-mono leading-relaxed text-foreground focus:outline-none focus:ring-1 focus:ring-ring resize-y"
            />
          </div>

          {/* Quick Placeholder Chips */}
          <div className="flex flex-wrap gap-1">
            {TRADE_PLACEHOLDERS.slice(0, 10).map((ph) => (
              <button
                key={ph.key}
                type="button"
                onClick={() => insertTextAtCursor(ph.token)}
                className="px-1.5 py-0.5 rounded border border-border bg-muted/40 hover:bg-accent text-[10px] font-mono text-foreground transition-colors"
              >
                {ph.token}
              </button>
            ))}
          </div>

          {/* Attached Images Picker & Ordering */}
          <div className="rounded-xl border border-border bg-background p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <ImageIcon className="h-3.5 w-3.5 text-primary" />
                Screenshots to Publish ({orderedSelectedMedia.length}/{readyMedia.length})
              </span>
              {readyMedia.length > 0 && (
                <div className="flex items-center gap-2.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...value,
                        selectedMediaIds: readyMedia.map((m) => m.id),
                      })
                    }
                    className="text-primary hover:underline font-medium"
                  >
                    Include All
                  </button>
                  <button
                    type="button"
                    onClick={() => onChange({ ...value, selectedMediaIds: [] })}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    None (Text Only)
                  </button>
                </div>
              )}
            </div>

            {readyMedia.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">
                No trade images attached yet. Upload screenshots in the Trade Info / Evidence step to include single photos or multi-image albums.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                {readyMedia.map((m) => {
                  const orderIdx = value.selectedMediaIds.indexOf(m.id);
                  const checked = orderIdx !== -1;
                  return (
                    <div
                      key={m.id}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-lg border p-2 text-xs",
                        checked
                          ? "border-primary/40 bg-secondary/60"
                          : "border-border bg-background",
                      )}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => toggleMedia(m.id)}
                          aria-label={`Include ${m.filename} in Telegram post`}
                        />
                        {m.previewUrl && (
                          <img
                            src={m.previewUrl}
                            alt={m.filename}
                            className="h-8 w-11 rounded object-cover border border-border shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="truncate font-medium">{m.filename}</div>
                          <div className="text-[10px] text-muted-foreground">
                            {[m.category, m.timeframe].filter(Boolean).join(" · ") || "Screenshot"}
                            {checked ? ` · Album #${orderIdx + 1}` : " · Excluded from post"}
                          </div>
                        </div>
                      </div>

                      {checked && (
                        <div className="flex items-center gap-0.5 shrink-0">
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6"
                            disabled={orderIdx === 0}
                            onClick={() => moveMedia(m.id, -1)}
                            title="Move earlier"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </Button>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6"
                            disabled={orderIdx === value.selectedMediaIds.length - 1}
                            onClick={() => moveMedia(m.id, 1)}
                            title="Move later"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Live Telegram Preview Column */}
        <div
          className={cn(
            "space-y-2.5",
            mobilePane !== "preview" && "hidden lg:block",
          )}
        >
          <div className="rounded-xl border border-border bg-secondary/40 p-3.5 space-y-2.5 h-full flex flex-col">
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
              <span className="flex items-center gap-1.5 text-foreground">
                <Eye className="h-3.5 w-3.5 text-primary" />
                Live Telegram Preview
              </span>
              <Badge variant="outline" className="font-mono text-[10px] normal-case">
                {resolvedChannelTitle || "Channel Preview"} · {value.parseMode}
              </Badge>
            </div>

            {orderedSelectedMedia.length > 0 && (
              <div className="space-y-1.5">
                <div
                  className={cn(
                    "grid gap-1.5",
                    orderedSelectedMedia.length === 1 ? "grid-cols-1" : "grid-cols-2",
                  )}
                >
                  {orderedSelectedMedia.slice(0, 4).map((m, idx) => (
                    <div
                      key={m.id}
                      className={cn(
                        "relative rounded-lg border border-border overflow-hidden bg-background",
                        orderedSelectedMedia.length === 1 ? "h-36" : "h-24",
                      )}
                    >
                      {m.previewUrl ? (
                        <img
                          src={m.previewUrl}
                          alt={m.filename}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="h-full w-full flex items-center justify-center text-muted-foreground">
                          <ImageIcon className="h-5 w-5" />
                        </div>
                      )}
                      <span className="absolute top-1.5 left-1.5 rounded bg-black/70 text-white text-[9px] px-1.5 py-0.5 font-mono">
                        #{idx + 1}
                      </span>
                      {idx === 3 && orderedSelectedMedia.length > 4 && (
                        <div className="absolute inset-0 bg-black/55 flex items-center justify-center text-white font-semibold text-xs">
                          +{orderedSelectedMedia.length - 4} more
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="text-[10px] text-muted-foreground font-mono">
                  {orderedSelectedMedia.length === 1
                    ? "Sent as 1 photo"
                    : orderedSelectedMedia.length <= 10
                      ? `Sent as 1 Telegram album (${orderedSelectedMedia.length} photos)`
                      : `Sent across ${albumCount} Telegram albums (${orderedSelectedMedia.length} photos, 10 max/album)`}
                  {longCaptionSplit
                    ? " · Text > 1024 chars sent as linked companion reply"
                    : previewText.trim().length > 0
                      ? " · Message attached as caption"
                      : ""}
                </div>
              </div>
            )}

            <div className="flex-1 rounded-lg border border-border bg-card p-3.5 min-h-[160px] max-h-[320px] overflow-y-auto text-xs leading-relaxed text-card-foreground whitespace-pre-wrap break-words">
              {previewText.trim() ? (
                value.parseMode === "HTML" ? (
                  <div
                    dangerouslySetInnerHTML={{
                      __html: renderSafeTelegramHtmlPreview(previewText),
                    }}
                  />
                ) : (
                  previewText
                )
              ) : (
                <span className="text-muted-foreground italic">
                  Blank message — type custom commentary above, insert placeholders, or pick an optional template.
                </span>
              )}
            </div>

            <div className="flex items-center justify-between text-[10px] font-mono text-muted-foreground">
              <span className="flex items-center gap-1">
                <Send className="h-3 w-3 text-primary" />
                {previewText.length} characters
              </span>
              <span>
                Queued only after trade &amp; media save succeed
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
