export const CONFIG_TIMEOUT_MS = 30_000;
export const PAGE_TIMEOUT_MS = 45_000;
export const MAX_CONFIG_BYTES = 5 * 1024 * 1024;
export const MAX_PAGE_BYTES = 25 * 1024 * 1024;
export const MAX_PAGES = 2000;
export const MAX_REDIRECTS = 5;

export const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]+/g;
const SAFE_URL_SEGMENT = /^[A-Za-z0-9._-]+$/;

export type ImageExt = ".jpg" | ".png" | ".webp";

export interface BookMetadata {
  sourceUrl: string;
  normalizedUrl: string;
  title: string;
  fileName: string;
  pageCount: number;
  pageUrls: string[];
}

export class AnyFlipError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "AnyFlipError";
    this.status = status;
  }
}

export function isAnyflipHost(rawUrl: string, requireHttps = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (requireHttps) {
    if (parsed.protocol !== "https:") return false;
    if (parsed.port !== "" && parsed.port !== "443") return false;
  } else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  return hostname === "anyflip.com" || hostname.endsWith(".anyflip.com");
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new AnyFlipError("รูปแบบ owner หรือรหัสหนังสือใน URL ไม่ถูกต้อง", 400);
  }
}

export function normalizeAnyflipUrl(rawUrl: string): string {
  let candidate = rawUrl.trim();
  if (!candidate) {
    throw new AnyFlipError("กรุณาระบุ URL ของ AnyFlip", 400);
  }
  if (!candidate.includes("://")) {
    candidate = `https://${candidate}`;
  }
  if (!isAnyflipHost(candidate)) {
    throw new AnyFlipError("รองรับเฉพาะ URL จากโดเมน anyflip.com", 400);
  }

  const parsed = new URL(candidate);
  const rawParts = parsed.pathname.split("/").filter(Boolean);
  if (rawParts.length < 2) {
    throw new AnyFlipError("รูปแบบ URL ไม่ถูกต้อง ควรมี owner และรหัสหนังสือ", 400);
  }

  const owner = safeDecodeSegment(rawParts[0]);
  const book = safeDecodeSegment(rawParts[1]);
  for (const segment of [owner, book]) {
    if (segment === "." || segment === ".." || !SAFE_URL_SEGMENT.test(segment)) {
      throw new AnyFlipError("รูปแบบ owner หรือรหัสหนังสือใน URL ไม่ถูกต้อง", 400);
    }
  }

  return `https://online.anyflip.com/${owner}/${book}`;
}

export function isAnyflipFilesUrl(rawUrl: string): boolean {
  if (!isAnyflipHost(rawUrl, true)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 4) return false;
  const [owner, book, third] = parts;
  if (third !== "files") return false;
  for (const seg of [owner, book]) {
    const decoded = safeDecodeSegment(seg);
    if (decoded === "." || decoded === ".." || !SAFE_URL_SEGMENT.test(decoded)) return false;
  }
  return !parts.some((p) => p === "." || p === ".." || p.includes(".."));
}

export function safePdfFilename(title: string): string {
  let filename = title.replace(INVALID_FILENAME_CHARS, "_").trim().replace(/^\.+|\.+$/g, "");
  filename = filename.replace(/\s+/g, " ");
  if (!filename || !filename.replace(/[._\-\s]/g, "")) {
    filename = "anyflip-download";
  }
  if (filename.length > 140) {
    filename = filename.slice(0, 140).replace(/[ ._]+$/g, "");
  }
  if (!filename) {
    filename = "anyflip-download";
  }
  return `${filename}.pdf`;
}

export function cleanDownloadUrl(rawUrl: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawUrl).replace(/\\/g, "/");
  } catch {
    decoded = rawUrl.replace(/\\/g, "/");
  }

  let parsed: URL;
  try {
    parsed = new URL(decoded);
  } catch {
    return decoded;
  }

  const cleanedParts: string[] = [];
  for (const part of parsed.pathname.split("/")) {
    if (part === "" || part === ".") {
      if (cleanedParts.length === 0) cleanedParts.push("");
      continue;
    }
    if (part === "..") {
      if (cleanedParts.length > 1) cleanedParts.pop();
      continue;
    }
    // Only collapse duplicate "files" from relative AnyFlip configs (e.g. files/large/../files/mobile/1.jpg),
    // never valid identical owner/book pairs like /demo/demo/.
    if (part === "files" && cleanedParts.length > 0 && cleanedParts[cleanedParts.length - 1] === "files") {
      continue;
    }
    cleanedParts.push(part);
  }

  parsed.pathname = cleanedParts.join("/") || "/";
  return parsed.toString();
}

export function parseBookTitle(configJs: string): string | null {
  const patterns = [
    /"?(?:bookConfig\.)?bookTitle"?\s*=\s*"((?:[^"\\]|\\.)+)"/,
    /"bookTitle"\s*:\s*"((?:[^"\\]|\\.)+)"/,
    /"title"\s*:\s*"((?:[^"\\]|\\.)+)"/,
  ];
  for (const pattern of patterns) {
    const match = configJs.match(pattern);
    if (match?.[1]) {
      let raw = match[1];
      try {
        raw = JSON.parse(`"${raw}"`);
      } catch {
        // Keep raw if not valid JSON escape sequence.
      }
      const title = raw.trim();
      if (title) return title;
    }
  }
  return null;
}

export function parsePageCount(configJs: string): number {
  const match = configJs.match(/"?(?:bookConfig\.)?(?:total)?[Pp]ageCount"?\s*[:=]\s*"?(\d+)"?/);
  if (!match) {
    throw new AnyFlipError("ไม่พบจำนวนหน้าใน config.js", 422);
  }
  const pageCount = Number.parseInt(match[1], 10);
  if (!Number.isFinite(pageCount) || pageCount <= 0) {
    throw new AnyFlipError("จำนวนหน้าใน config.js ไม่ถูกต้อง", 422);
  }
  if (pageCount > MAX_PAGES) {
    throw new AnyFlipError(
      `หนังสือมี ${pageCount.toLocaleString("en-US")} หน้า เกินขีดจำกัด ${MAX_PAGES.toLocaleString("en-US")} หน้าต่อครั้ง`,
      422,
    );
  }
  return pageCount;
}

export function parsePageFileNames(configJs: string): string[] {
  const fileNames: string[] = [];
  const blockRe = /"n"\s*:\s*\[([\s\S]*?)\]/g;
  const itemRe = /"([^"]+)"/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRe.exec(configJs)) !== null) {
    let itemMatch: RegExpExecArray | null;
    while ((itemMatch = itemRe.exec(blockMatch[1])) !== null) {
      fileNames.push(itemMatch[1]);
    }
  }
  return fileNames;
}

export function buildPageUrls(
  normalizedUrl: string,
  pageCount: number,
  pageFileNames: readonly string[],
): string[] {
  const parsed = new URL(normalizedUrl);
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const largeBase = `https://online.anyflip.com${basePath}/files/large/`;

  if (pageFileNames.length >= pageCount) {
    const urls: string[] = [];
    for (let i = 0; i < pageCount; i += 1) {
      const name = pageFileNames[i].trim().replace(/\\/g, "/");
      const joined = new URL(name, largeBase).toString();
      urls.push(cleanDownloadUrl(joined));
    }
    return urls;
  }

  const urls: string[] = [];
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    urls.push(`https://online.anyflip.com${basePath}/files/mobile/${pageNumber}.jpg`);
  }
  return urls;
}

export function imageExtension(data: Uint8Array): ImageExt | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return ".jpg";
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return ".png";
  }
  if (
    data.length >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return ".webp";
  }
  return null;
}

export function mimeTypeForExtension(ext: ImageExt): string {
  switch (ext) {
    case ".jpg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
  }
}

export async function fetchAnyflipFollowingRedirects(
  initialUrl: string,
  options: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    fetcher?: typeof fetch;
  } = {},
): Promise<Response> {
  const fetcher = options.fetcher ?? fetch;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAnyflipHost(currentUrl, true)) {
      let origin = currentUrl;
      try {
        const u = new URL(currentUrl);
        origin = `${u.protocol}//${u.host}`;
      } catch {
        // Keep raw string if unparseable.
      }
      throw new AnyFlipError(
        `ปฏิเสธการเชื่อมต่อที่ไม่ปลอดภัยหรือนอกโดเมน anyflip.com: ${origin}`,
        400,
      );
    }

    const response = await fetcher(currentUrl, {
      method: "GET",
      headers: options.headers,
      redirect: "manual",
      signal: options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("Location");
      await response.body?.cancel();
      if (!location) {
        throw new AnyFlipError("AnyFlip ส่งการเปลี่ยนเส้นทาง (redirect) ที่ไม่สมบูรณ์", 502);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return response;
  }

  throw new AnyFlipError("AnyFlip เปลี่ยนเส้นทาง (redirect) มากเกินไป", 502);
}

export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AnyFlipError(
          `ไฟล์ตอบกลับจาก AnyFlip มีขนาดเกินขีดจำกัด (${Math.floor(maxBytes / (1024 * 1024))} MB)`,
          413,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}

export async function streamValidatedImage(
  response: Response,
  maxBytes: number,
): Promise<{ stream: ReadableStream<Uint8Array>; ext: ImageExt; contentType: string }> {
  const contentLength = Number.parseInt(response.headers.get("Content-Length") ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new AnyFlipError(
      `ไฟล์ตอบกลับจาก AnyFlip มีขนาดเกินขีดจำกัด (${Math.floor(maxBytes / (1024 * 1024))} MB)`,
      413,
    );
  }

  if (!response.body) {
    throw new AnyFlipError("ไฟล์ที่ได้ไม่ใช่รูปภาพ (AnyFlip อาจส่งหน้าเว็บแจ้งข้อผิดพลาดกลับมา)", 422);
  }

  const reader = response.body.getReader();
  const headChunks: Uint8Array[] = [];
  let headBytes = 0;

  while (headBytes < 12) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    headBytes += value.byteLength;
    if (headBytes > maxBytes) {
      await reader.cancel();
      reader.releaseLock();
      throw new AnyFlipError(
        `ไฟล์ตอบกลับจาก AnyFlip มีขนาดเกินขีดจำกัด (${Math.floor(maxBytes / (1024 * 1024))} MB)`,
        413,
      );
    }
    headChunks.push(value);
  }

  const probe = new Uint8Array(Math.min(headBytes, 12));
  let probeOffset = 0;
  for (const chunk of headChunks) {
    const take = Math.min(chunk.byteLength, probe.byteLength - probeOffset);
    probe.set(chunk.subarray(0, take), probeOffset);
    probeOffset += take;
    if (probeOffset >= probe.byteLength) break;
  }

  const ext = imageExtension(probe);
  if (!ext) {
    await reader.cancel();
    reader.releaseLock();
    throw new AnyFlipError("ไฟล์ที่ได้ไม่ใช่รูปภาพ (AnyFlip อาจส่งหน้าเว็บแจ้งข้อผิดพลาดกลับมา)", 422);
  }

  let streamedBytes = headBytes;
  let headIndex = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (headIndex < headChunks.length) {
        controller.enqueue(headChunks[headIndex++]);
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        reader.releaseLock();
        controller.close();
        return;
      }
      if (!value || value.byteLength === 0) return;
      streamedBytes += value.byteLength;
      if (streamedBytes > maxBytes) {
        await reader.cancel();
        reader.releaseLock();
        controller.error(
          new AnyFlipError(
            `ไฟล์ตอบกลับจาก AnyFlip มีขนาดเกินขีดจำกัด (${Math.floor(maxBytes / (1024 * 1024))} MB)`,
            413,
          ),
        );
        return;
      }
      controller.enqueue(value);
    },
    async cancel() {
      await reader.cancel();
      reader.releaseLock();
    },
  });

  return { stream, ext, contentType: mimeTypeForExtension(ext) };
}

export function buildBookMetadata(
  rawUrl: string,
  titleOverride: string | null | undefined,
  configJs: string,
): BookMetadata {
  const normalizedUrl = normalizeAnyflipUrl(rawUrl);
  const pathParts = new URL(normalizedUrl).pathname.split("/").filter(Boolean);
  const fallbackName = pathParts[pathParts.length - 1] || "anyflip-download";
  const title = (titleOverride ?? "").trim() || parseBookTitle(configJs) || fallbackName;
  const pageCount = parsePageCount(configJs);
  const pageUrls = buildPageUrls(normalizedUrl, pageCount, parsePageFileNames(configJs));

  return {
    sourceUrl: rawUrl,
    normalizedUrl,
    title,
    fileName: safePdfFilename(title),
    pageCount,
    pageUrls,
  };
}
