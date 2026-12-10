import { describe, expect, it } from "vitest";
import {
  AnyFlipError,
  MAX_PAGES,
  buildBookMetadata,
  buildPageUrls,
  cleanDownloadUrl,
  fetchAnyflipFollowingRedirects,
  imageExtension,
  isAnyflipFilesUrl,
  normalizeAnyflipUrl,
  parseBookTitle,
  parsePageCount,
  parsePageFileNames,
  readBoundedText,
  safePdfFilename,
  streamValidatedImage,
} from "../worker/anyflip";
import { handleApiRequest } from "../worker/index";
import { downloadPages, formatBytes, normalizeOptions } from "../src/downloader";

const CONFIG_JS = `
var bookConfig = {};
bookConfig.bookTitle = "Rice Market Report";
bookConfig.totalPageCount = "3";
var pages = [{"n":["page-1.webp"]},{"n":["page-2.webp"]},{"n":["page-3.webp"]}];
`;

// Minimal valid 1x1 JPEG bytes.
const TINY_JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x03, 0x02, 0x02, 0x03, 0x02, 0x02, 0x03,
  0x03, 0x03, 0x03, 0x04, 0x03, 0x03, 0x04, 0x05, 0x08, 0x05, 0x05, 0x04, 0x04, 0x05, 0x0a, 0x07,
  0x07, 0x06, 0x08, 0x0c, 0x0a, 0x0c, 0x0c, 0x0b, 0x0a, 0x0b, 0x0b, 0x0d, 0x0e, 0x12, 0x10, 0x0d,
  0x0e, 0x11, 0x0e, 0x0b, 0x0b, 0x10, 0x16, 0x10, 0x11, 0x13, 0x14, 0x15, 0x15, 0x15, 0x0c, 0x0f,
  0x17, 0x18, 0x16, 0x14, 0x18, 0x12, 0x14, 0x15, 0x14, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0xff, 0xc4, 0x00, 0x14,
  0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0x00, 0xff, 0xd9,
]);

describe("anyflip URL, config parsing, and security rules", () => {
  it("normalizes standard and mobile anyflip URLs", () => {
    expect(normalizeAnyflipUrl("https://online.anyflip.com/abcd/efgh/mobile/index.html")).toBe(
      "https://online.anyflip.com/abcd/efgh",
    );
    expect(normalizeAnyflipUrl("online.anyflip.com/abcd/efgh/")).toBe(
      "https://online.anyflip.com/abcd/efgh",
    );
  });

  it("rejects non-anyflip domains and path traversal", () => {
    for (const bad of [
      "https://example.com/abcd/efgh",
      "https://notanyflip.com/abcd/efgh",
      "https://online.anyflip.com/owner/book%2F..%2Fadmin",
      "https://online.anyflip.com/../secret",
      "https://online.anyflip.com/owner/..",
      "https://online.anyflip.com/owner/book%20name",
    ]) {
      expect(() => normalizeAnyflipUrl(bad)).toThrow(AnyFlipError);
    }
  });

  it("parses title (including Thai unicode and escaped quotes), page count, and file names", () => {
    expect(parseBookTitle(CONFIG_JS)).toBe("Rice Market Report");
    expect(parsePageCount(CONFIG_JS)).toBe(3);
    expect(parsePageFileNames(CONFIG_JS)).toEqual(["page-1.webp", "page-2.webp", "page-3.webp"]);

    expect(parseBookTitle('bookConfig.bookTitle = "\\u0e23\\u0e32\\u0e22\\u0e07\\u0e32\\u0e19";')).toBe(
      "รายงาน",
    );
    expect(parseBookTitle('bookConfig.bookTitle = "Annual \\"2026\\" Report";')).toBe(
      'Annual "2026" Report',
    );
  });

  it("enforces page count bounds", () => {
    expect(() => parsePageCount("var bookConfig = {};")).toThrow(AnyFlipError);
    expect(() => parsePageCount('bookConfig.totalPageCount = "0";')).toThrow(AnyFlipError);
    expect(() => parsePageCount(`bookConfig.totalPageCount = "${MAX_PAGES + 1}";`)).toThrow(
      AnyFlipError,
    );
  });

  it("builds large page URLs when present and falls back to mobile JPEGs", () => {
    expect(buildPageUrls("https://online.anyflip.com/abcd/efgh", 2, ["p1.webp", "p2.webp"])).toEqual([
      "https://online.anyflip.com/abcd/efgh/files/large/p1.webp",
      "https://online.anyflip.com/abcd/efgh/files/large/p2.webp",
    ]);
    expect(buildPageUrls("https://online.anyflip.com/abcd/efgh", 2, [])).toEqual([
      "https://online.anyflip.com/abcd/efgh/files/mobile/1.jpg",
      "https://online.anyflip.com/abcd/efgh/files/mobile/2.jpg",
    ]);
  });

  it("cleans duplicate files segments without breaking identical owner/book pairs", () => {
    expect(
      cleanDownloadUrl("https://online.anyflip.com/a/b/files/large/../files/mobile/1.jpg"),
    ).toBe("https://online.anyflip.com/a/b/files/mobile/1.jpg");
    expect(cleanDownloadUrl("https://online.anyflip.com/demo/demo/files/large/1.jpg")).toBe(
      "https://online.anyflip.com/demo/demo/files/large/1.jpg",
    );
  });

  it("sanitizes filenames and applies title override", () => {
    expect(safePdfFilename("///")).toBe("anyflip-download.pdf");
    const meta = buildBookMetadata("https://online.anyflip.com/abcd/efgh/", "Q1/Rice:Report", CONFIG_JS);
    expect(meta.title).toBe("Q1/Rice:Report");
    expect(meta.fileName).toBe("Q1_Rice_Report.pdf");
    expect(meta.pageCount).toBe(3);
  });

  it("validates image magic bytes and files URL paths", () => {
    expect(imageExtension(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(".jpg");
    expect(
      imageExtension(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe(".png");
    expect(
      imageExtension(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    ).toBe(".webp");
    expect(imageExtension(new TextEncoder().encode("<!DOCTYPE html><html>"))).toBeNull();

    expect(isAnyflipFilesUrl("https://online.anyflip.com/a/b/files/large/1.jpg")).toBe(true);
    expect(isAnyflipFilesUrl("https://online.anyflip.com/a/b/mobile/index.html")).toBe(false);
    expect(isAnyflipFilesUrl("http://online.anyflip.com/a/b/files/large/1.jpg")).toBe(false);
  });

  it("refuses SSRF redirects off anyflip.com and HTTPS downgrades", async () => {
    const ssrfFetcher: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      });
    await expect(
      fetchAnyflipFollowingRedirects("https://online.anyflip.com/abcd/efgh/files/mobile/1.jpg", {
        fetcher: ssrfFetcher,
      }),
    ).rejects.toThrow(AnyFlipError);

    const downgradeFetcher: typeof fetch = async () =>
      new Response(null, {
        status: 301,
        headers: { Location: "http://online.anyflip.com/abcd/efgh" },
      });
    await expect(
      fetchAnyflipFollowingRedirects("https://online.anyflip.com/abcd/efgh", {
        fetcher: downgradeFetcher,
      }),
    ).rejects.toThrow(AnyFlipError);
  });

  it("enforces bounded text and streaming image byte caps", async () => {
    await expect(readBoundedText(new Response("x".repeat(200)), 100)).rejects.toThrow(AnyFlipError);

    // Single oversized chunk rejected immediately before streaming begins.
    const bigImage = new Uint8Array(200);
    bigImage.set(TINY_JPEG.subarray(0, 12), 0);
    await expect(streamValidatedImage(new Response(bigImage), 100)).rejects.toThrow(AnyFlipError);

    // Multi-chunk stream exceeding cap mid-stream errors cleanly while pulling.
    const chunked = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(TINY_JPEG.subarray(0, 20));
        controller.enqueue(new Uint8Array(120));
        controller.close();
      },
    });
    const { stream } = await streamValidatedImage(new Response(chunked), 100);
    await expect(new Response(stream).arrayBuffer()).rejects.toThrow();

    await expect(
      streamValidatedImage(new Response("<!DOCTYPE html><html>error</html>"), 1024),
    ).rejects.toThrow(AnyFlipError);
  });
});

describe("Worker API handlers and client retry loop", () => {
  it("blocks cross-site Sec-Fetch-Site and cross-origin requests", async () => {
    const crossSite = new Request(
      "https://flatflipbook.thitichotk.com/api/config?url=https://online.anyflip.com/a/b",
      { headers: { "Sec-Fetch-Site": "cross-site" } },
    );
    expect((await handleApiRequest(crossSite)).status).toBe(403);

    const crossOrigin = new Request(
      "https://flatflipbook.thitichotk.com/api/config?url=https://online.anyflip.com/a/b",
      { headers: { Origin: "https://evil.example" } },
    );
    expect((await handleApiRequest(crossOrigin)).status).toBe(403);

    const postReq = new Request("https://flatflipbook.thitichotk.com/api/config", { method: "POST" });
    expect((await handleApiRequest(postReq)).status).toBe(405);
  });

  it("serves /api/config and streams validated /api/page responses", async () => {
    const mockUpstream: typeof fetch = async (input) => {
      const target = String(input);
      if (target.endsWith("config.js")) {
        return new Response(CONFIG_JS, { status: 200 });
      }
      return new Response(TINY_JPEG, { status: 200 });
    };

    const configRes = await handleApiRequest(
      new Request(
        "https://flatflipbook.thitichotk.com/api/config?url=https://online.anyflip.com/a/b/",
        { headers: { "Sec-Fetch-Site": "same-origin" } },
      ),
      mockUpstream,
    );
    expect(configRes.status).toBe(200);
    const meta = (await configRes.json()) as { pageCount: number; title: string };
    expect(meta.title).toBe("Rice Market Report");
    expect(meta.pageCount).toBe(3);

    const pageRes = await handleApiRequest(
      new Request(
        "https://flatflipbook.thitichotk.com/api/page?url=https://online.anyflip.com/a/b/files/large/1.jpg&referer=https://online.anyflip.com/a/b",
        { headers: { "Sec-Fetch-Site": "same-origin" } },
      ),
      mockUpstream,
    );
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await pageRes.arrayBuffer())).toEqual(TINY_JPEG);

    const badPathRes = await handleApiRequest(
      new Request(
        "https://flatflipbook.thitichotk.com/api/page?url=https://online.anyflip.com/a/b/secret.txt&referer=https://online.anyflip.com/a/b",
      ),
      mockUpstream,
    );
    expect(badPathRes.status).toBe(400);
  });

  it("retries transient parallel failures in the sequential pass", async () => {
    const attempts = new Map<string, number>();
    const fakeFetch: typeof fetch = async (input) => {
      const url = new URL(String(input), "https://flatflipbook.thitichotk.com");
      const target = url.searchParams.get("url") ?? "";
      const key = target.endsWith("1.jpg") ? "1.jpg" : "2.jpg";
      const count = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, count);
      if (key === "2.jpg" && count === 1) {
        return new Response(JSON.stringify({ error: "HTTP 503" }), { status: 503 });
      }
      return new Response(TINY_JPEG, { status: 200 });
    };

    const milestones: string[] = [];
    const metadata = {
      sourceUrl: "https://online.anyflip.com/a/b",
      normalizedUrl: "https://online.anyflip.com/a/b",
      title: "Test",
      fileName: "Test.pdf",
      pageCount: 2,
      pageUrls: [
        "https://online.anyflip.com/a/b/files/large/1.jpg",
        "https://online.anyflip.com/a/b/files/large/2.jpg",
      ],
    };

    const records = await downloadPages(
      metadata,
      normalizeOptions({ threads: 2, retries: 0, retryDelaySeconds: 0 }),
      (_s, _c, _t, m) => milestones.push(m),
      () => {},
      fakeFetch,
    );

    expect(records.map((r) => r.pageNumber)).toEqual([1, 2]);
    expect(attempts.get("2.jpg")).toBe(2);
    expect(milestones.some((m) => m.includes("ลองดาวน์โหลดซ้ำ"))).toBe(true);
    expect(formatBytes(1536)).toBe("1.5 KB");
  });
});
