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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  ECONOMIC_TIMEZONES,
  SUPPORTED_CURRENCIES,
  type EconomicImpact,
} from "@/lib/economic-calendar";

interface EconomicCalendarImporterProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialBatchId?: string | null;
  onImportConfirmed: () => void;
}

interface BatchScreenshotItem {
  id: string;
  filename: string;
  detectedDate: string | null;
  detectedTimezone: string | null;
  ocrStatus: string;
  ocrConfidence: number | null;
  warnings: string[];
  errorMessage: string | null;
  previewUrl: string;
}

interface DraftEventRow {
  id?: string;
  screenshotId?: string | null;
  eventDate: string;
  eventTime: string;
  sourceTimezone: string;
  currency: string;
  impact: EconomicImpact;
  title: string;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  confidence?: number | null;
  warningsJson?: string;
  dedupKey?: string;
}

export function EconomicCalendarImporter({
  open,
  onOpenChange,
  initialBatchId,
  onImportConfirmed,
}: EconomicCalendarImporterProps) {
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [defaultDate, setDefaultDate] = useState<string>("");
  const [sourceTimezone, setSourceTimezone] = useState<string>("America/New_York");
  const [uploading, setUploading] = useState(false);

  const [batchId, setBatchId] = useState<string | null>(initialBatchId ?? null);
  const [screenshots, setScreenshots] = useState<BatchScreenshotItem[]>([]);
  const [activeScreenshotIdx, setActiveScreenshotIdx] = useState<number>(0);
  const [events, setEvents] = useState<DraftEventRow[]>([]);
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const [duplicateConflicts, setDuplicateConflicts] = useState<Array<{ id: string; dedupKey: string; title: string; eventDate: string }>>([]);
  const [duplicateStrategy, setDuplicateStrategy] = useState<"skip" | "replace" | "keep_both">("skip");
  const [savingEdits, setSavingEdits] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [rescanningId, setRescanningId] = useState<string | null>(null);

  async function loadBatchDetails(id: string) {
    const res = await fetch(`/api/economic-calendar/batches/${id}`, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || "Failed to load batch.");
    setBatchId(data.batch.id);
    setSourceTimezone(data.batch.sourceTimezone || "America/New_York");
    setScreenshots(data.screenshots || []);
    setEvents(data.events || []);
    setDuplicateConflicts(data.duplicateConflicts || []);
    setDeletedIds([]);
    setActiveScreenshotIdx(0);
  }

  function addImageFiles(incoming: File[]) {
    const valid = incoming.filter(
      (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(f.name),
    );
    if (valid.length === 0) {
      toast.error("Please select or paste PNG, JPG, or WEBP screenshot images.");
      return;
    }
    setSelectedFiles((prev) => {
      if (prev.length + valid.length > 5) {
        toast.warning("Maximum 5 screenshots per weekly import batch — kept first 5.");
      }
      return [...prev, ...valid].slice(0, 5);
    });
  }

  function handleFilePick(fileList: FileList | null) {
    if (!fileList) return;
    addImageFiles(Array.from(fileList));
  }

  // Support pasting screenshots directly from clipboard (Ctrl+V / Cmd+V) when upload view is open
  useEffect(() => {
    if (!open || batchId) return;
    function handlePaste(e: ClipboardEvent) {
      const clipboard = e.clipboardData;
      if (!clipboard) return;
      const pastedImages: File[] = [];
      const items = clipboard.items;
      if (items && items.length > 0) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.kind === "file" && item.type.startsWith("image/")) {
            const raw = item.getAsFile();
            if (raw) {
              const ext = raw.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
              const name =
                raw.name && raw.name !== "image.png"
                  ? raw.name
                  : `pasted-calendar-${Date.now()}-${i + 1}.${ext}`;
              pastedImages.push(new File([raw], name, { type: raw.type || "image/png" }));
            }
          }
        }
      } else if (clipboard.files && clipboard.files.length > 0) {
        for (const f of Array.from(clipboard.files)) {
          if (f.type.startsWith("image/")) pastedImages.push(f);
        }
      }

      if (pastedImages.length > 0) {
        e.preventDefault();
        addImageFiles(pastedImages);
        toast.success(`Pasted ${pastedImages.length} screenshot(s) from clipboard.`);
      }
    }
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [open, batchId]);

  async function handleRunOcrUpload() {
    if (selectedFiles.length === 0) {
      toast.error("Add 1 to 5 Forex Factory screenshots first.");
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      for (const file of selectedFiles) {
        fd.append("files", file);
      }
      if (defaultDate) fd.append("defaultDate", defaultDate);
      if (sourceTimezone) fd.append("sourceTimezone", sourceTimezone);

      const res = await fetch("/api/economic-calendar/batches", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "OCR extraction failed.");

      await loadBatchDetails(json.batch.id);
      toast.success(`Scanned ${json.screenshots?.length ?? 0} screenshot(s), extracted ${json.totalEventsExtracted ?? 0} candidate event(s).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "OCR import failed.");
    } finally {
      setUploading(false);
    }
  }

  async function handleRescanScreenshot(screenshotId: string) {
    if (!batchId) return;
    setRescanningId(screenshotId);
    try {
      const res = await fetch(`/api/economic-calendar/screenshots/${screenshotId}`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Rescan failed.");
      await loadBatchDetails(batchId);
      toast.success(`Rescanned screenshot (${json.extractedCount ?? 0} events detected).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to rescan.");
    } finally {
      setRescanningId(null);
    }
  }

  function updateRow(idx: number, patch: Partial<DraftEventRow>) {
    setEvents((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  function removeRow(idx: number) {
    const target = events[idx];
    if (target?.id) {
      setDeletedIds((prev) => [...prev, target.id!]);
    }
    setEvents((prev) => prev.filter((_, i) => i !== idx));
  }

  function addManualRow() {
    const fallbackDate =
      defaultDate ||
      screenshots[activeScreenshotIdx]?.detectedDate ||
      new Date().toISOString().slice(0, 10);

    setEvents((prev) => [
      ...prev,
      {
        eventDate: fallbackDate,
        eventTime: "08:30",
        sourceTimezone,
        currency: "USD",
        impact: "high",
        title: "",
        actual: null,
        forecast: null,
        previous: null,
        confidence: 1,
        warningsJson: "[]",
      },
    ]);
  }

  async function persistEdits() {
    if (!batchId) return;
    setSavingEdits(true);
    try {
      const res = await fetch(`/api/economic-calendar/batches/${batchId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceTimezone,
          deleteEventIds: deletedIds,
          events,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Could not save edits.");
      setEvents(json.events || []);
      setDeletedIds([]);
      toast.success("Reviewed changes saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save edits.");
    } finally {
      setSavingEdits(false);
    }
  }

  async function handleConfirmImport() {
    if (!batchId) return;
    const emptyTitle = events.find((e) => !e.title.trim());
    if (emptyTitle) {
      toast.error("Please fill in or remove any blank event title row before confirming.");
      return;
    }
    setConfirming(true);
    try {
      // Save any pending row corrections first
      const patchRes = await fetch(`/api/economic-calendar/batches/${batchId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceTimezone,
          deleteEventIds: deletedIds,
          events,
        }),
      });
      if (!patchRes.ok) {
        const pj = await patchRes.json().catch(() => ({}));
        throw new Error(pj?.error || "Failed saving staged edits.");
      }

      const res = await fetch(`/api/economic-calendar/batches/${batchId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duplicateStrategy }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to confirm import.");

      toast.success(
        `Confirmed ${json.confirmedCount} event(s)${json.skippedDuplicates ? ` (${json.skippedDuplicates} duplicates skipped)` : ""}.`,
      );
      onImportConfirmed();
      resetAndClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed confirming import.");
    } finally {
      setConfirming(false);
    }
  }

  function resetAndClose() {
    setBatchId(null);
    setSelectedFiles([]);
    setScreenshots([]);
    setEvents([]);
    setDeletedIds([]);
    setDuplicateConflicts([]);
    onOpenChange(false);
  }

  const activeShot = screenshots[activeScreenshotIdx];

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !uploading && !confirming) {
          resetAndClose();
        }
      }}
    >
      <DialogContent className="max-w-5xl max-h-[92vh] overflow-hidden flex flex-col p-0">
        <DialogHeader className="px-5 py-4 border-b border-border bg-muted/20">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ImagePlus className="h-4 w-4 text-primary" />
            Import Forex Factory Calendar via OCR
          </DialogTitle>
          <DialogDescription className="text-xs">
            Upload 1 to 5 daily or weekly screenshots. AlphaPips scans text &amp; impact colors locally, then lets you verify and edit every event before saving.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {!batchId ? (
            <div className="space-y-4">
              <label
                onDragOver={(e) => {
                  e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer?.files?.length) {
                    handleFilePick(e.dataTransfer.files);
                  }
                }}
                className={cn(
                  "flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-border bg-muted/20 hover:bg-muted/40 transition-colors p-8 text-center cursor-pointer",
                )}
              >
                <Upload className="h-8 w-8 text-primary mb-2" />
                <span className="text-sm font-semibold text-foreground">
                  Paste (Ctrl+V), Drop, or Select 1–5 Calendar Screenshots
                </span>
                <span className="text-xs text-muted-foreground mt-1">
                  Supports PNG, JPG, WEBP up to 20 MB each (e.g. Monday through Friday Forex Factory views)
                </span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    handleFilePick(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground">
                    Source Screenshot Timezone
                  </label>
                  <Select value={sourceTimezone} onValueChange={setSourceTimezone}>
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ECONOMIC_TIMEZONES.map((tz) => (
                        <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground">
                    Fallback Date (Optional if screenshot hides header)
                  </label>
                  <Input
                    type="date"
                    value={defaultDate}
                    onChange={(e) => setDefaultDate(e.target.value)}
                    className="h-9 text-xs font-mono"
                  />
                </div>
              </div>

              {selectedFiles.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-foreground">
                    Queued Screenshots ({selectedFiles.length}/5)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selectedFiles.map((file, idx) => (
                      <div
                        key={`${file.name}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
                      >
                        <div className="truncate font-mono">{file.name}</div>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6 text-muted-foreground hover:text-loss shrink-0"
                          onClick={() =>
                            setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Batch Controls & Timezone */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold">Batch Timezone:</span>
                  <Select value={sourceTimezone} onValueChange={setSourceTimezone}>
                    <SelectTrigger className="h-8 w-52 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ECONOMIC_TIMEZONES.map((tz) => (
                        <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {duplicateConflicts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant="outline" className="border-warning/40 text-warning">
                      {duplicateConflicts.length} Duplicate Conflict(s)
                    </Badge>
                    <Select
                      value={duplicateStrategy}
                      onValueChange={(v) => setDuplicateStrategy(v as typeof duplicateStrategy)}
                    >
                      <SelectTrigger className="h-8 w-44 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="skip">Skip Duplicates</SelectItem>
                        <SelectItem value="replace">Replace Existing</SelectItem>
                        <SelectItem value="keep_both">Keep Both</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              {/* Screenshot Tabs + Side-by-Side Image Preview */}
              {screenshots.length > 0 && (
                <div className="rounded-xl border border-border bg-card p-3 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {screenshots.map((ss, idx) => (
                        <button
                          key={ss.id}
                          type="button"
                          onClick={() => setActiveScreenshotIdx(idx)}
                          className={cn(
                            "px-2.5 py-1 rounded-md text-xs font-mono border transition-colors",
                            idx === activeScreenshotIdx
                              ? "border-primary bg-primary text-primary-foreground font-semibold"
                              : "border-border bg-background text-muted-foreground hover:text-foreground",
                          )}
                        >
                          #{idx + 1} {ss.filename.slice(0, 18)}
                        </button>
                      ))}
                    </div>
                    {activeShot && (
                      <div className="flex items-center gap-2">
                        {activeShot.ocrConfidence != null && (
                          <Badge variant="outline" className="text-[10px] font-mono">
                            OCR Conf: {Math.round(activeShot.ocrConfidence * 100)}%
                          </Badge>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={rescanningId === activeShot.id}
                          onClick={() => handleRescanScreenshot(activeShot.id)}
                          className="h-7 text-xs"
                        >
                          {rescanningId === activeShot.id ? (
                            <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3 mr-1" />
                          )}
                          Rescan OCR
                        </Button>
                      </div>
                    )}
                  </div>

                  {activeShot?.warnings?.length > 0 && (
                    <div className="rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-[11px] space-y-0.5">
                      {activeShot.warnings.map((w, i) => (
                        <div key={i} className="flex items-center gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeShot?.previewUrl && (
                    <div className="rounded-lg border border-border overflow-hidden bg-black/20 max-h-56 flex items-center justify-center">
                      <img
                        src={activeShot.previewUrl}
                        alt={activeShot.filename}
                        className="max-h-56 w-auto object-contain"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Review & Edit Extracted Rows Table */}
              <div className="rounded-xl border border-border overflow-hidden">
                <div className="flex items-center justify-between px-3 py-2.5 border-b border-border bg-muted/30">
                  <span className="text-xs font-semibold">
                    Extracted Events Review ({events.length}) — Edit any cell before confirming
                  </span>
                  <Button type="button" size="sm" variant="outline" onClick={addManualRow} className="h-7 text-xs">
                    <Plus className="h-3.5 w-3.5 mr-1" /> Add Row
                  </Button>
                </div>

                {events.length === 0 ? (
                  <div className="p-6 text-center text-xs text-muted-foreground">
                    No events staged yet. Click &quot;Add Row&quot; above to enter an event manually or rescan a clearer screenshot.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border bg-muted/20 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                          <th className="p-2">Date</th>
                          <th className="p-2">Time</th>
                          <th className="p-2">Curr</th>
                          <th className="p-2">Impact</th>
                          <th className="p-2 min-w-[200px]">Event Title</th>
                          <th className="p-2 w-20">Actual</th>
                          <th className="p-2 w-20">Forecast</th>
                          <th className="p-2 w-20">Prev</th>
                          <th className="p-2 w-10"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {events.map((ev, idx) => {
                          const rowWarnings: string[] = (() => {
                            try {
                              return ev.warningsJson ? JSON.parse(ev.warningsJson) : [];
                            } catch {
                              return [];
                            }
                          })();
                          return (
                            <tr key={ev.id || `new-${idx}`} className="align-top hover:bg-muted/20">
                              <td className="p-1.5">
                                <Input
                                  type="date"
                                  value={ev.eventDate}
                                  onChange={(e) => updateRow(idx, { eventDate: e.target.value })}
                                  className="h-8 text-xs font-mono w-32"
                                />
                              </td>
                              <td className="p-1.5">
                                <Input
                                  value={ev.eventTime}
                                  onChange={(e) => updateRow(idx, { eventTime: e.target.value })}
                                  placeholder="08:30"
                                  className="h-8 text-xs font-mono w-20"
                                />
                              </td>
                              <td className="p-1.5">
                                <Select
                                  value={ev.currency}
                                  onValueChange={(v) => updateRow(idx, { currency: v })}
                                >
                                  <SelectTrigger className="h-8 text-xs font-mono w-20">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {SUPPORTED_CURRENCIES.map((c) => (
                                      <SelectItem key={c} value={c}>{c}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </td>
                              <td className="p-1.5">
                                <Select
                                  value={ev.impact}
                                  onValueChange={(v) => updateRow(idx, { impact: v as EconomicImpact })}
                                >
                                  <SelectTrigger className="h-8 text-xs w-28">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="high">High 🔴</SelectItem>
                                    <SelectItem value="medium">Medium 🟠</SelectItem>
                                    <SelectItem value="low">Low 🟡</SelectItem>
                                    <SelectItem value="holiday">Holiday ⚪</SelectItem>
                                    <SelectItem value="unknown">Unknown</SelectItem>
                                  </SelectContent>
                                </Select>
                              </td>
                              <td className="p-1.5 space-y-1">
                                <Input
                                  value={ev.title}
                                  onChange={(e) => updateRow(idx, { title: e.target.value })}
                                  placeholder="Event name..."
                                  className="h-8 text-xs"
                                />
                                {rowWarnings.length > 0 && (
                                  <div className="text-[10px] text-warning flex items-center gap-1">
                                    <AlertTriangle className="h-3 w-3 shrink-0" />
                                    <span>{rowWarnings[0]}</span>
                                  </div>
                                )}
                              </td>
                              <td className="p-1.5">
                                <Input
                                  value={ev.actual ?? ""}
                                  onChange={(e) => updateRow(idx, { actual: e.target.value || null })}
                                  placeholder="—"
                                  className="h-8 text-xs font-mono"
                                />
                              </td>
                              <td className="p-1.5">
                                <Input
                                  value={ev.forecast ?? ""}
                                  onChange={(e) => updateRow(idx, { forecast: e.target.value || null })}
                                  placeholder="—"
                                  className="h-8 text-xs font-mono"
                                />
                              </td>
                              <td className="p-1.5">
                                <Input
                                  value={ev.previous ?? ""}
                                  onChange={(e) => updateRow(idx, { previous: e.target.value || null })}
                                  placeholder="—"
                                  className="h-8 text-xs font-mono"
                                />
                              </td>
                              <td className="p-1.5 text-center">
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-8 w-8 text-muted-foreground hover:text-loss"
                                  onClick={() => removeRow(idx)}
                                  title="Remove event row"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-border px-5 py-3 flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={uploading || confirming}
            onClick={resetAndClose}
          >
            Cancel
          </Button>
          <div className="flex items-center gap-2">
            {!batchId ? (
              <Button
                type="button"
                size="sm"
                disabled={selectedFiles.length === 0 || uploading}
                onClick={handleRunOcrUpload}
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4 mr-1.5" />
                )}
                {uploading ? "Scanning Screenshots..." : "Scan & Extract Events"}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={savingEdits || confirming}
                  onClick={persistEdits}
                >
                  {savingEdits ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Check className="h-3.5 w-3.5 mr-1" />}
                  Save Draft Edits
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={events.length === 0 || confirming}
                  onClick={handleConfirmImport}
                >
                  {confirming ? (
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 mr-1.5" />
                  )}
                  Confirm Import ({events.length})
                </Button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
