import {
  AnyFlipError,
  imageExtension,
  type BookMetadata,
  type ImageExt,
} from "../worker/anyflip";
import { buildPdfBytes, type PageImagePayload, type RasterizeToJpeg } from "./pdf";

export type ProgressStage = "prepare" | "download" | "pdf" | "done";
export type ProgressCallback = (
  stage: ProgressStage,
  completed: number,
  total: number,
  message: string,
) => void;

export interface DownloadOptions {
  threads: number;
  retries: number;
  retryDelaySeconds: number;
}

export interface DownloadResult {
  title: string;
  fileName: string;
  normalizedUrl: string;
  pageCount: number;
  downloadedPages: number;
  pdfBytes: Uint8Array;
  fileSizeBytes: number;
  elapsedSeconds: number;
  statusLog: string[];
}

export function normalizeOptions(options: Partial<DownloadOptions> = {}): DownloadOptions {
  const threads = Math.max(1, Math.min(Math.trunc(options.threads ?? 4), 12));
  const retries = Math.max(0, Math.min(Math.trunc(options.retries ?? 1), 10));
  const retryDelaySeconds = Math.max(0, Number(options.retryDelaySeconds ?? 1));
  return { threads, retries, retryDelaySeconds };
}

export function formatBytes(size: number): string {
  let value = size;
  for (const unit of ["B", "KB", "MB", "GB"] as const) {
    if (value < 1024 || unit === "GB") {
      if (unit === "B") return `${Math.trunc(value).toLocaleString("en-US")} ${unit}`;
      return `${value.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unit}`;
    }
    value /= 1024;
  }
  return `${value.toFixed(1)} GB`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function readApiError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    if (body?.error) return body.error;
  } catch {
    // Non-JSON error body.
  }
  return `HTTP ${response.status}`;
}

export async function fetchBookConfig(
  rawUrl: string,
  titleOverride: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<BookMetadata> {
  const params = new URLSearchParams({ url: rawUrl });
  if (titleOverride.trim()) params.set("title", titleOverride.trim());
  const response = await fetcher(`/api/config?${params.toString()}`, { signal });
  if (!response.ok) {
    throw new AnyFlipError(await readApiError(response), response.status);
  }
  return (await response.json()) as BookMetadata;
}

async function downloadSinglePage(
  pageIndex: number,
  pageUrl: string,
  referer: string,
  options: DownloadOptions,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<PageImagePayload> {
  const params = new URLSearchParams({ url: pageUrl, referer });
  const endpoint = `/api/page?${params.toString()}`;
  let lastError: unknown;

  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    try {
      const response = await fetcher(endpoint, { signal });
      if (!response.ok) {
        throw new AnyFlipError(await readApiError(response), response.status);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const ext: ImageExt | null = imageExtension(bytes);
      if (!ext) {
        throw new AnyFlipError(
          "ไฟล์ที่ได้ไม่ใช่รูปภาพ (AnyFlip อาจส่งหน้าเว็บแจ้งข้อผิดพลาดกลับมา)",
          422,
        );
      }
      return { pageNumber: pageIndex + 1, bytes, ext };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      if (attempt < options.retries && options.retryDelaySeconds > 0) {
        await sleep(options.retryDelaySeconds * 1000, signal);
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  throw new AnyFlipError(`หลังลอง ${options.retries + 1} ครั้ง: ${msg}`, 502);
}

export async function downloadPages(
  metadata: BookMetadata,
  options: DownloadOptions,
  milestone: ProgressCallback,
  tick: ProgressCallback,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<PageImagePayload[]> {
  milestone("download", 0, metadata.pageCount, "กำลังดาวน์โหลดรูปภาพแต่ละหน้า...");
  const records: PageImagePayload[] = [];
  const failed = new Map<number, Error>();

  let nextIndex = 0;
  let completed = 0;
  const step = Math.max(1, Math.floor(metadata.pageCount / 100));

  const worker = async () => {
    for (;;) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      const pageIndex = nextIndex++;
      if (pageIndex >= metadata.pageCount) return;

      try {
        const record = await downloadSinglePage(
          pageIndex,
          metadata.pageUrls[pageIndex],
          metadata.normalizedUrl,
          options,
          fetcher,
          signal,
        );
        records.push(record);
      } catch (err) {
        if (signal?.aborted) throw err;
        failed.set(pageIndex, err instanceof Error ? err : new Error(String(err)));
      }

      completed += 1;
      if (completed % step === 0 || completed === metadata.pageCount) {
        tick(
          "download",
          completed,
          metadata.pageCount,
          `ดาวน์โหลดแล้ว ${completed.toLocaleString("en-US")}/${metadata.pageCount.toLocaleString("en-US")} หน้า`,
        );
      }
    }
  };

  const workerCount = Math.min(options.threads, metadata.pageCount);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // One slower sequential pass over failures: parallel requests are what usually trips a rate limit.
  if (failed.size > 0) {
    const failedIndices = Array.from(failed.keys()).sort((a, b) => a - b);
    const retryTotal = failedIndices.length;
    milestone(
      "download",
      metadata.pageCount - retryTotal,
      metadata.pageCount,
      `ลองดาวน์โหลดซ้ำ ${retryTotal.toLocaleString("en-US")} หน้าที่ไม่สำเร็จ...`,
    );

    for (let idx = 0; idx < failedIndices.length; idx += 1) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      const pageIndex = failedIndices[idx];
      try {
        const record = await downloadSinglePage(
          pageIndex,
          metadata.pageUrls[pageIndex],
          metadata.normalizedUrl,
          options,
          fetcher,
          signal,
        );
        records.push(record);
        failed.delete(pageIndex);
      } catch (err) {
        if (signal?.aborted) throw err;
        failed.set(pageIndex, err instanceof Error ? err : new Error(String(err)));
      }

      tick(
        "download",
        metadata.pageCount - failed.size,
        metadata.pageCount,
        `ลองดาวน์โหลดซ้ำ (${(idx + 1).toLocaleString("en-US")}/${retryTotal.toLocaleString("en-US")}) — สำเร็จรวม ${records.length.toLocaleString("en-US")}/${metadata.pageCount.toLocaleString("en-US")} หน้า`,
      );
    }
  }

  if (failed.size > 0) {
    const sorted = Array.from(failed.keys()).sort((a, b) => a - b);
    const pages = sorted.slice(0, 20).map((i) => String(i + 1)).join(", ");
    const more = sorted.length > 20 ? ` และอีก ${sorted.length - 20} หน้า` : "";
    const firstError = failed.get(sorted[0])?.message ?? "unknown error";
    throw new AnyFlipError(
      `ดาวน์โหลดไม่สำเร็จ ${sorted.length.toLocaleString("en-US")} หน้า: ${pages}${more} (${firstError})`,
      502,
    );
  }

  milestone(
    "download",
    metadata.pageCount,
    metadata.pageCount,
    `ดาวน์โหลดครบทั้ง ${records.length.toLocaleString("en-US")} หน้า`,
  );
  records.sort((a, b) => a.pageNumber - b.pageNumber);
  return records;
}

export async function downloadBook(params: {
  rawUrl: string;
  titleOverride?: string;
  options?: Partial<DownloadOptions>;
  onProgress?: ProgressCallback;
  fetcher?: typeof fetch;
  rasterize?: RasterizeToJpeg;
  signal?: AbortSignal;
}): Promise<DownloadResult> {
  const startTime = performance.now();
  const safeOptions = normalizeOptions(params.options);
  const fetcher = params.fetcher ?? fetch;
  const statusLog: string[] = [];

  const milestone: ProgressCallback = (stage, completed, total, message) => {
    statusLog.push(message);
    params.onProgress?.(stage, completed, total, message);
  };
  const tick: ProgressCallback = (stage, completed, total, message) => {
    params.onProgress?.(stage, completed, total, message);
  };

  milestone("prepare", 0, 1, "กำลังอ่านข้อมูลหนังสือจาก AnyFlip...");
  const metadata = await fetchBookConfig(
    params.rawUrl,
    params.titleOverride ?? "",
    fetcher,
    params.signal,
  );
  milestone(
    "prepare",
    1,
    1,
    `พบหนังสือ "${metadata.title}" จำนวน ${metadata.pageCount.toLocaleString("en-US")} หน้า`,
  );

  const records = await downloadPages(
    metadata,
    safeOptions,
    milestone,
    tick,
    fetcher,
    params.signal,
  );

  milestone(
    "pdf",
    0,
    records.length,
    `กำลังรวมรูปภาพเป็นไฟล์ PDF (${records.length.toLocaleString("en-US")} หน้า)...`,
  );
  const pdfBytes = await buildPdfBytes(records, {
    title: metadata.title,
    rasterize: params.rasterize,
    onProgress: (completed, total, message) => tick("pdf", completed, total, message),
  });
  milestone(
    "pdf",
    records.length,
    records.length,
    `รวมไฟล์ PDF ครบ ${records.length.toLocaleString("en-US")} หน้าแล้ว`,
  );

  const elapsedSeconds = (performance.now() - startTime) / 1000;
  milestone("done", 1, 1, "สร้างไฟล์ PDF เสร็จสมบูรณ์");

  return {
    title: metadata.title,
    fileName: metadata.fileName,
    normalizedUrl: metadata.normalizedUrl,
    pageCount: metadata.pageCount,
    downloadedPages: records.length,
    pdfBytes,
    fileSizeBytes: pdfBytes.byteLength,
    elapsedSeconds,
    statusLog,
  };
}
