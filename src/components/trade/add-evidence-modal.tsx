"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Image as ImageIcon,
  Loader2,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { TIMEFRAMES as MEDIA_TIMEFRAMES, TIMEFRAME_GROUPS } from "@/lib/timeframes";
import { useAppTimezone } from "@/lib/use-app-timezone";
import { formatInstantInTimezone } from "@/lib/trading-session";

export const EVIDENCE_ALLOWED_IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export const EVIDENCE_MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB

const EVIDENCE_STAGES = [
  { value: "__none", label: "General / Unclassified" },
  { value: "before_entry", label: "Before Entry / HTF Context" },
  { value: "setup", label: "Setup & Liquidity" },
  { value: "entry", label: "Execution / Trigger" },
  { value: "during_trade", label: "Trade Management" },
  { value: "exit", label: "Exit / Target Hit" },
  { value: "review", label: "Post-Trade Review" },
] as const;

export function validateEvidenceImageFile(file: File | null | undefined): string | null {
  if (!file) return "Please select or paste an image file.";
  if (file.size <= 0) return "Selected image file is empty.";
  if (!EVIDENCE_ALLOWED_IMAGE_MIMES.includes(file.type.toLowerCase() as any)) {
    return "Unsupported image format. Allowed: PNG, JPEG, WebP, or GIF.";
  }
  if (file.size > EVIDENCE_MAX_IMAGE_BYTES) {
    return "Image file is too large (max 20 MB).";
  }
  return null;
}

export function extractImageFromClipboardData(clipboardData: DataTransfer | null | undefined): {
  file: File | null;
  error: string | null;
} {
  if (!clipboardData) {
    return { file: null, error: "Clipboard data is unavailable." };
  }

  const items = Array.from(clipboardData.items ?? []);
  for (const item of items) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const blob = item.getAsFile();
      if (blob) {
        const mime = (blob.type || item.type || "image/png").toLowerCase();
        const ext =
          mime === "image/jpeg"
            ? "jpg"
            : mime === "image/webp"
              ? "webp"
              : mime === "image/gif"
                ? "gif"
                : "png";
        const namedFile =
          blob.name && blob.name.trim() && blob.name !== "image.png"
            ? blob
            : new File([blob], `pasted-evidence-${Date.now()}.${ext}`, { type: mime });
        const err = validateEvidenceImageFile(namedFile);
        if (err) return { file: null, error: err };
        return { file: namedFile, error: null };
      }
    }
  }

  const files = Array.from(clipboardData.files ?? []);
  for (const f of files) {
    if (f.type.startsWith("image/")) {
      const err = validateEvidenceImageFile(f);
      if (err) return { file: null, error: err };
      return { file: f, error: null };
    }
  }

  return {
    file: null,
    error: "Clipboard does not contain a supported image (PNG, JPEG, WebP, or GIF).",
  };
}

interface AddEvidenceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trade: {
    id: string;
    instrumentSymbol: string;
    direction: string;
    entryTime?: string | null;
  };
  onUploaded?: (media: any) => void;
}

export function AddEvidenceModal({
  open,
  onOpenChange,
  trade,
  onUploaded,
}: AddEvidenceModalProps) {
  const { timezone } = useAppTimezone();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [stage, setStage] = useState<string>("__none");
  const [timeframe, setTimeframe] = useState<string>("__none");
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [uploadSucceeded, setUploadSucceeded] = useState(false);

  const clearSelectedFile = useCallback(() => {
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setSelectedFile(null);
    setUploadProgress(0);
    setUploadSucceeded(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, []);

  const resetModalState = useCallback(() => {
    clearSelectedFile();
    setCaption("");
    setStage("__none");
    setTimeframe("__none");
    setErrorMsg(null);
    setUploading(false);
    setUploadProgress(0);
    setUploadSucceeded(false);
  }, [clearSelectedFile]);

  // Reset state whenever modal opens/closes
  useEffect(() => {
    if (!open) {
      if (xhrRef.current) {
        xhrRef.current.abort();
        xhrRef.current = null;
      }
      resetModalState();
    }
  }, [open, resetModalState]);

  // Clean up object URL on unmount
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const applySelectedFile = useCallback((file: File | null | undefined) => {
    const err = validateEvidenceImageFile(file);
    if (err || !file) {
      setErrorMsg(err ?? "Invalid image file.");
      return;
    }
    setErrorMsg(null);
    setUploadSucceeded(false);
    setUploadProgress(0);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    setSelectedFile(file);
  }, []);

  const handleClipboardPaste = useCallback(
    (clipboardData: DataTransfer | null | undefined) => {
      if (uploading) return;
      const { file, error } = extractImageFromClipboardData(clipboardData);
      if (error || !file) {
        setErrorMsg(error ?? "No supported image found in clipboard.");
        return;
      }
      applySelectedFile(file);
      toast.success("Image pasted from clipboard.");
    },
    [applySelectedFile, uploading],
  );

  // Global paste handler while modal is open so Ctrl+V / Cmd+V works anywhere inside modal
  useEffect(() => {
    if (!open) return;
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextField =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
        (target as HTMLInputElement).type !== "file";
      // If user is typing text in the caption field and clipboard has text (no image), let normal text paste work
      const hasImageItem = Array.from(e.clipboardData?.items ?? []).some(
        (it) => it.kind === "file" && it.type.startsWith("image/"),
      );
      if (isTextField && !hasImageItem) return;
      e.preventDefault();
      handleClipboardPaste(e.clipboardData);
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [open, handleClipboardPaste]);

  const handleUpload = () => {
    if (!selectedFile || uploading) return;
    const validationErr = validateEvidenceImageFile(selectedFile);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }

    setUploading(true);
    setErrorMsg(null);
    setUploadProgress(5);
    setUploadSucceeded(false);

    const fd = new FormData();
    fd.append("file", selectedFile);
    fd.append("tradeId", trade.id);
    if (caption.trim()) fd.append("caption", caption.trim());
    if (stage && stage !== "__none") fd.append("stage", stage);
    if (timeframe && timeframe !== "__none") fd.append("timeframe", timeframe);

    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(98, Math.max(5, Math.round((ev.loaded / ev.total) * 100)));
        setUploadProgress(pct);
      }
    };

    xhr.onload = () => {
      xhrRef.current = null;
      setUploading(false);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const created = JSON.parse(xhr.responseText);
          setUploadProgress(100);
          setUploadSucceeded(true);
          toast.success("Evidence uploaded and attached to trade.");
          onUploaded?.(created);
          onOpenChange(false);
        } catch {
          setErrorMsg("Upload succeeded but server returned an unexpected response.");
        }
      } else {
        let serverError = `Upload failed (HTTP ${xhr.status}).`;
        try {
          const errJson = JSON.parse(xhr.responseText);
          if (errJson?.error) serverError = errJson.error;
        } catch {}
        setUploadProgress(0);
        setErrorMsg(serverError);
      }
    };

    xhr.onerror = () => {
      xhrRef.current = null;
      setUploading(false);
      setUploadProgress(0);
      setErrorMsg("Network error while uploading evidence. Please try again.");
    };

    xhr.onabort = () => {
      xhrRef.current = null;
      setUploading(false);
      setUploadProgress(0);
    };

    xhr.open("POST", "/api/media");
    xhr.send(fd);
  };

  const tradeDateLabel = trade.entryTime
    ? formatInstantInTimezone(trade.entryTime, timezone)
    : "Planned / Unexecuted";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && uploading) {
          xhrRef.current?.abort();
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] flex flex-col p-0 overflow-hidden">
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-border">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ImageIcon className="h-4 w-4 text-primary shrink-0" />
            <span>Add Evidence</span>
            <Badge variant="outline" className="font-mono text-[11px] uppercase">
              {trade.instrumentSymbol}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "text-[10px] uppercase",
                trade.direction === "long" ? "text-profit" : "text-loss",
              )}
            >
              {trade.direction}
            </Badge>
          </DialogTitle>
          <DialogDescription className="text-xs">
            Attaching to <span className="font-medium text-foreground">{trade.instrumentSymbol}</span>{" "}
            ({tradeDateLabel}) · Existing evidence is preserved.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept={EVIDENCE_ALLOWED_IMAGE_MIMES.join(",")}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) applySelectedFile(f);
            }}
          />

          {/* Preview or Upload + Paste Zone */}
          {selectedFile && previewUrl ? (
            <div className="rounded-xl border border-border overflow-hidden bg-muted/20">
              <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/40">
                <div className="min-w-0">
                  <div className="text-xs font-medium truncate text-foreground">
                    {selectedFile.name}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    {selectedFile.type} · {(selectedFile.size / 1024).toFixed(1)} KB
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={uploading}
                  onClick={clearSelectedFile}
                  className="h-7 px-2 text-xs text-muted-foreground hover:text-loss gap-1"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </Button>
              </div>
              <div className="bg-black/5 dark:bg-black/30 flex items-center justify-center max-h-64 overflow-hidden">
                <img
                  src={previewUrl}
                  alt="Evidence preview"
                  className="max-h-64 w-auto max-w-full object-contain"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Drag & Drop / File Picker Area */}
              <div
                role="button"
                tabIndex={0}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const f = e.dataTransfer?.files?.[0];
                  if (f) applySelectedFile(f);
                }}
                className={cn(
                  "rounded-xl border-2 border-dashed p-5 text-center cursor-pointer transition-colors space-y-2 focus:outline-none focus:ring-2 focus:ring-primary/50",
                  isDragging
                    ? "border-primary bg-primary/10"
                    : "border-border hover:border-primary/50 hover:bg-muted/30",
                )}
              >
                <div className="mx-auto h-9 w-9 rounded-full bg-primary/10 text-primary flex items-center justify-center">
                  <Upload className="h-4 w-4" />
                </div>
                <div className="text-xs font-medium text-foreground">
                  Click to choose an image or drag and drop
                </div>
                <div className="text-[11px] text-muted-foreground">
                  PNG, JPEG, WebP, or GIF · Max 20 MB
                </div>
              </div>

              {/* Dedicated Clipboard Paste Zone */}
              <div
                tabIndex={0}
                role="region"
                aria-label="Paste copied screenshot"
                onPaste={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleClipboardPaste(e.clipboardData);
                }}
                className="rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 flex items-center gap-3 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary cursor-text"
              >
                <ClipboardPaste className="h-4 w-4 text-primary shrink-0" />
                <div className="text-[11px] text-muted-foreground leading-snug">
                  <span className="font-medium text-foreground">Paste screenshot:</span> Click here
                  or anywhere in this modal and press{" "}
                  <kbd className="px-1.5 py-0.5 rounded bg-background border border-border font-mono text-[10px]">
                    Ctrl+V
                  </kbd>{" "}
                  /{" "}
                  <kbd className="px-1.5 py-0.5 rounded bg-background border border-border font-mono text-[10px]">
                    Cmd+V
                  </kbd>
                  .
                </div>
              </div>
            </div>
          )}

          {/* Metadata: Caption, Stage, Timeframe */}
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="evidence-caption" className="text-xs font-medium">
                Caption (optional)
              </Label>
              <Input
                id="evidence-caption"
                value={caption}
                disabled={uploading}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="What does this screenshot show? (e.g. 5m entry trigger)"
                className="h-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs font-medium">Stage (optional)</Label>
                <Select value={stage} onValueChange={setStage} disabled={uploading}>
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EVIDENCE_STAGES.map((st) => (
                      <SelectItem key={st.value} value={st.value} className="text-xs">
                        {st.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs font-medium">Chart Timeframe (optional)</Label>
                <Select value={timeframe} onValueChange={setTimeframe} disabled={uploading}>
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="None" />
                  </SelectTrigger>
                  <SelectContent className="max-h-64">
                    <SelectItem value="__none" className="text-xs">
                      — None —
                    </SelectItem>
                    {TIMEFRAME_GROUPS.map((g) => {
                      const opts = MEDIA_TIMEFRAMES.filter((t) => t.group === g);
                      if (opts.length === 0) return null;
                      return (
                        <SelectGroup key={g}>
                          <SelectLabel className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            {g}
                          </SelectLabel>
                          {opts.map((t) => (
                            <SelectItem key={t.value} value={t.value} className="text-xs">
                              {t.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          {/* Upload Progress */}
          {uploading && (
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground flex items-center gap-1.5">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  Uploading evidence…
                </span>
                <span className="font-mono tabular-nums text-muted-foreground">
                  {uploadProgress}%
                </span>
              </div>
              <Progress value={uploadProgress} className="h-2" />
            </div>
          )}

          {uploadSucceeded && (
            <div className="flex items-center gap-2 rounded-lg border border-profit/40 bg-profit/10 px-3 py-2 text-xs text-profit">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Evidence uploaded and attached.</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-loss/40 bg-loss/10 px-3 py-2 text-xs text-loss"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <DialogFooter className="px-5 py-3 border-t border-border bg-muted/20 flex-row justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!selectedFile || uploading}
            onClick={handleUpload}
            className="gap-1.5"
          >
            {uploading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Uploading…
              </>
            ) : (
              <>
                <Upload className="h-3.5 w-3.5" />
                Upload Evidence
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
