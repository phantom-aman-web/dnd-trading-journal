import { describe, expect, it } from "bun:test";
import {
  EVIDENCE_MAX_IMAGE_BYTES,
  extractImageFromClipboardData,
  validateEvidenceImageFile,
} from "@/components/trade/add-evidence-modal";

describe("Evidence Modal File & Clipboard Validation", () => {
  it("accepts supported PNG/JPEG/WebP/GIF images under 20MB", () => {
    const png = new File([new Uint8Array([137, 80, 78, 71])], "chart.png", { type: "image/png" });
    const jpg = new File([new Uint8Array([255, 216, 255])], "entry.jpg", { type: "image/jpeg" });
    const webp = new File([new Uint8Array([82, 73, 70, 70])], "setup.webp", { type: "image/webp" });
    const gif = new File([new Uint8Array([71, 73, 70, 56])], "replay.gif", { type: "image/gif" });

    expect(validateEvidenceImageFile(png)).toBeNull();
    expect(validateEvidenceImageFile(jpg)).toBeNull();
    expect(validateEvidenceImageFile(webp)).toBeNull();
    expect(validateEvidenceImageFile(gif)).toBeNull();
  });

  it("rejects empty files, unsupported types, and oversized files", () => {
    expect(validateEvidenceImageFile(null)).toContain("select or paste");

    const empty = new File([], "empty.png", { type: "image/png" });
    expect(validateEvidenceImageFile(empty)).toContain("empty");

    const pdf = new File([new Uint8Array([1, 2, 3])], "statement.pdf", { type: "application/pdf" });
    expect(validateEvidenceImageFile(pdf)).toContain("Unsupported");

    const oversized = {
      name: "huge.png",
      size: EVIDENCE_MAX_IMAGE_BYTES + 1,
      type: "image/png",
    } as File;
    expect(validateEvidenceImageFile(oversized)).toContain("too large");
  });

  it("extracts image blobs from clipboard items cleanly and rejects non-image clipboard data", () => {
    const pastedBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" });
    const mockClipboardWithImage = {
      items: [
        {
          kind: "string",
          type: "text/plain",
          getAsFile: () => null,
        },
        {
          kind: "file",
          type: "image/png",
          getAsFile: () => pastedBlob as unknown as File,
        },
      ],
    } as unknown as DataTransfer;

    const okRes = extractImageFromClipboardData(mockClipboardWithImage);
    expect(okRes.error).toBeNull();
    expect(okRes.file).not.toBeNull();
    expect(okRes.file?.type).toBe("image/png");
    expect(okRes.file?.size).toBe(4);
    expect(okRes.file?.name).toContain("pasted-evidence-");

    const mockTextOnlyClipboard = {
      items: [
        {
          kind: "string",
          type: "text/plain",
          getAsFile: () => null,
        },
      ],
    } as unknown as DataTransfer;

    const errRes = extractImageFromClipboardData(mockTextOnlyClipboard);
    expect(errRes.file).toBeNull();
    expect(errRes.error).toContain("supported image");

    const unavailableRes = extractImageFromClipboardData(null);
    expect(unavailableRes.file).toBeNull();
    expect(unavailableRes.error).toContain("unavailable");
  });
});
