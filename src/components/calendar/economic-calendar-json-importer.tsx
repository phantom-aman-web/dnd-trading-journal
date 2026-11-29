"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  AlertCircle,
  FileJson,
  Loader2,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { MAX_FF_JSON_BYTES } from "@/lib/economic-calendar-json";

interface EconomicCalendarJsonImporterProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  websiteTimezone?: string;
  onJobAccepted: (batchId: string) => void;
}

export function EconomicCalendarJsonImporter({
  open,
  onOpenChange,
  websiteTimezone = "UTC",
  onJobAccepted,
}: EconomicCalendarJsonImporterProps) {
  const qc = useQueryClient();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgressPct, setUploadProgressPct] = useState<number>(0);
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  function handleSelectFile(file: File | null) {
    setErrorMessage(null);
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".json") && file.type !== "application/json") {
      setErrorMessage("Please select a valid Forex Factory .json export file.");
      return;
    }

    if (file.size > MAX_FF_JSON_BYTES) {
      setErrorMessage(
        `File exceeds ${Math.round(MAX_FF_JSON_BYTES / (1024 * 1024))} MB maximum upload limit.`,
      );
      return;
    }

    setSelectedFile(file);
  }

  function handleStartUpload() {
    if (!selectedFile || uploading) return;
    setUploading(true);
    setUploadProgressPct(0);
    setErrorMessage(null);

    const fd = new FormData();
    fd.append("file", selectedFile);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/economic-calendar/batches");

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
        setUploadProgressPct(pct);
      }
    };

    xhr.onload = () => {
      setUploading(false);
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }

      if (xhr.status >= 200 && xhr.status < 300 && data?.batch?.id) {
        setUploadProgressPct(100);
        const filename = selectedFile.name;
        setSelectedFile(null);
        void qc.invalidateQueries({ queryKey: ["economic-calendar-batches"] });
        void qc.invalidateQueries({ queryKey: ["economic-calendar-active-jobs"] });
        onJobAccepted(data.batch.id);
        onOpenChange(false);
        toast.success(
          `Uploaded "${filename}" (${data.batch.totalCount} events). Importing in the background — you can continue using AlphaPips.`,
        );
      } else {
        setErrorMessage(data?.error || `Upload failed (HTTP ${xhr.status}).`);
      }
    };

    xhr.onerror = () => {
      setUploading(false);
      setErrorMessage("Network error while uploading JSON file. Please retry.");
    };

    xhr.send(fd);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!uploading) {
          setErrorMessage(null);
          onOpenChange(next);
        }
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <FileJson className="h-4 w-4 text-primary" />
            Import Forex Factory JSON
          </DialogTitle>
          <DialogDescription className="text-xs">
            Upload a Forex Factory <code className="font-mono">.json</code> export. Events process asynchronously in the background and convert automatically to your configured website timezone (<span className="font-mono font-semibold text-foreground">{websiteTimezone}</span>).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer?.files?.[0] ?? null;
              handleSelectFile(file);
            }}
            className={cn(
              "flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-border bg-muted/20 hover:bg-muted/40 transition-colors p-7 text-center cursor-pointer",
              uploading && "pointer-events-none opacity-60",
            )}
          >
            <Upload className="h-7 w-7 text-primary mb-2" />
            <span className="text-sm font-semibold text-foreground">
              Drop or Select Forex Factory <span className="font-mono">.json</span> File
            </span>
            <span className="text-xs text-muted-foreground mt-1">
              Supports JSON arrays of weekly/custom events with explicit ISO-8601 offsets (up to 5 MB)
            </span>
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                handleSelectFile(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
          </label>

          {selectedFile && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <FileJson className="h-4 w-4 text-primary shrink-0" />
                <div className="min-w-0">
                  <div className="font-mono font-medium truncate text-foreground">
                    {selectedFile.name}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {(selectedFile.size / 1024).toFixed(1)} KB
                  </div>
                </div>
              </div>
              {!uploading && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-muted-foreground hover:text-loss shrink-0"
                  onClick={() => setSelectedFile(null)}
                  aria-label="Remove selected JSON file"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          )}

          {uploading && (
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">Uploading file to server...</span>
                <span className="font-mono text-muted-foreground">{uploadProgressPct}%</span>
              </div>
              <Progress value={uploadProgressPct} className="h-2" />
            </div>
          )}

          {errorMessage && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 flex items-start gap-2 text-xs text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="rounded-lg border border-border bg-muted/20 p-3 text-[11px] text-muted-foreground space-y-1">
            <div className="font-semibold text-foreground">Expected JSON Event Fields:</div>
            <div className="font-mono">
              title · country (USD, EUR, All…) · date (ISO 8601 + offset) · impact (Low/Medium/High) · optional forecast, previous, actual
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!selectedFile || uploading}
              onClick={handleStartUpload}
              className="gap-1.5"
            >
              {uploading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Uploading ({uploadProgressPct}%)
                </>
              ) : (
                <>
                  <Upload className="h-3.5 w-3.5" />
                  Start Background Import
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
