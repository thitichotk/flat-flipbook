import {
  AnyFlipError,
  CONFIG_TIMEOUT_MS,
  MAX_CONFIG_BYTES,
  MAX_PAGE_BYTES,
  PAGE_TIMEOUT_MS,
  USER_AGENT,
  buildBookMetadata,
  cleanDownloadUrl,
  fetchAnyflipFollowingRedirects,
  isAnyflipFilesUrl,
  normalizeAnyflipUrl,
  readBoundedText,
  streamValidatedImage,
} from "./anyflip";

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cache-Control": "no-store",
};

function isLocalhost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

export function checkSameOrigin(request: Request, url: URL): Response | null {
  const secFetchSite = request.headers.get("Sec-Fetch-Site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return jsonError("ปฏิเสธคำขอข้ามโดเมน", 403);
  }

  const origin = request.headers.get("Origin");
  if (origin) {
    let originUrl: URL;
    try {
      originUrl = new URL(origin);
    } catch {
      return jsonError("ปฏิเสธคำขอข้ามโดเมน", 403);
    }
    const allowed =
      originUrl.origin === url.origin ||
      (isLocalhost(url.hostname) && isLocalhost(originUrl.hostname));
    if (!allowed) {
      return jsonError("ปฏิเสธคำขอข้ามโดเมน", 403);
    }
  }
  return null;
}

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
  });
}

export async function handleApiRequest(
  request: Request,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method !== "GET") {
    return jsonError("Method not allowed", 405);
  }

  const originRejection = checkSameOrigin(request, url);
  if (originRejection) return originRejection;

  try {
    if (url.pathname === "/api/config") {
      const rawUrl = url.searchParams.get("url") ?? "";
      const titleOverride = url.searchParams.get("title") ?? "";
      const normalizedUrl = normalizeAnyflipUrl(rawUrl);
      const parsed = new URL(normalizedUrl);
      const configUrl = `https://online.anyflip.com${parsed.pathname}/mobile/javascript/config.js`;

      const upstream = await fetchAnyflipFollowingRedirects(configUrl, {
        headers: { "User-Agent": USER_AGENT },
        timeoutMs: CONFIG_TIMEOUT_MS,
        fetcher,
      });

      if (upstream.status !== 200) {
        await upstream.body?.cancel();
        throw new AnyFlipError(`ไม่สามารถโหลด config.js ได้: HTTP ${upstream.status}`, 502);
      }

      const configJs = await readBoundedText(upstream, MAX_CONFIG_BYTES);
      const metadata = buildBookMetadata(rawUrl, titleOverride, configJs);
      return new Response(JSON.stringify(metadata), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
      });
    }

    if (url.pathname === "/api/page") {
      const rawPageUrl = url.searchParams.get("url") ?? "";
      const rawReferer = url.searchParams.get("referer") ?? "";
      const cleanedPageUrl = cleanDownloadUrl(rawPageUrl);
      const normalizedReferer = normalizeAnyflipUrl(rawReferer);

      if (!isAnyflipFilesUrl(cleanedPageUrl)) {
        throw new AnyFlipError("ปฏิเสธ URL รูปภาพที่ไม่ใช่เส้นทางไฟล์ของ AnyFlip", 400);
      }

      const upstream = await fetchAnyflipFollowingRedirects(cleanedPageUrl, {
        headers: { Referer: normalizedReferer, "User-Agent": USER_AGENT },
        timeoutMs: PAGE_TIMEOUT_MS,
        fetcher,
      });

      if (upstream.status !== 200) {
        await upstream.body?.cancel();
        throw new AnyFlipError(`HTTP ${upstream.status}`, upstream.status >= 500 ? 502 : 422);
      }

      const { stream, ext, contentType } = await streamValidatedImage(upstream, MAX_PAGE_BYTES);
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "X-Image-Ext": ext,
          ...SECURITY_HEADERS,
        },
      });
    }

    return jsonError("Not found", 404);
  } catch (err) {
    if (err instanceof AnyFlipError) {
      return jsonError(err.message, err.status);
    }
    const message = err instanceof Error ? err.message : String(err);
    return jsonError(`เกิดข้อผิดพลาดในการเชื่อมต่อ AnyFlip: ${message}`, 502);
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return handleApiRequest(request);
    }
    return new Response("Not found", { status: 404 });
  },
};
