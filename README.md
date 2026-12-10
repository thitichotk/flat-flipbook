# Flat-Flipbook

**Live: [flatflipbook.thitichotk.com](https://flatflipbook.thitichotk.com)** (Thai interface)

Flat-Flipbook (ระบบดาวน์โหลดเอกสาร AnyFlip เป็น PDF) turns an AnyFlip flipbook into a flat PDF. You paste the
book's link. A Cloudflare Worker reads the book's public viewer settings and streams each page image, and your browser
binds the pages in order into one PDF.

> Only use Flat-Flipbook on documents whose owner explicitly allows downloading. You are responsible for copyright,
> the publisher's terms and AnyFlip's terms of service. The app doesn't check your rights for you, and it doesn't get
> around logins or access controls.

![The Flat-Flipbook form: the AnyFlip link, the PDF name, advanced options and the permission checkbox](assets/screenshot.png)

## Using it

1. Paste the book link, for example `https://online.anyflip.com/owner/book/`.
2. Type a file name if you want one.
3. Confirm that the owner allows downloading, then press **เริ่มดาวน์โหลดและสร้าง PDF**.
4. Download the PDF from the result.

Advanced options:

| Option | Default | What it does |
|---|---:|---|
| Concurrent downloads | 4 (up to 12) | Number of pages fetched at the same time. Lower it on a shaky connection. |
| Retries per page | 1 | Extra attempts per page before the final slow pass |
| Retry delay | 1 second | Wait between attempts |

## What it does

- Accepts standard and mobile `anyflip.com` links, and keeps every request on `anyflip.com`, redirects included.
- Names the PDF after the book (Thai titles included), or after a name you type.
- Downloads up to 12 pages at a time with retries, then makes one slower pass over any pages that failed. If a page
  still fails, the error lists which pages.
- Embeds JPEG pages verbatim via `pdf-lib`, so the PDF stays close to the size of the source images. Non-JPEG or
  non-RGB pages are flattened onto a white background and encoded as JPEG at quality 90.
- Builds the PDF directly in your browser without storing files or history on the server. Books are capped at 2,000 pages.

## Run it locally

Needs Node.js 22+ and `pnpm`.

```bash
git clone https://github.com/thitichotk/flat-flipbook.git
cd flat-flipbook
pnpm install
pnpm dev          # local Cloudflare Worker + Vite dev server
pnpm test         # unit tests, no live AnyFlip calls
pnpm build        # production Cloudflare Workers build
pnpm deploy       # deploy to Cloudflare Workers (requires `cf auth login`)
```

## How it works

1. The link is reduced to its owner and book IDs on `online.anyflip.com`.
2. `/api/config` fetches the viewer's `mobile/javascript/config.js` and extracts the title, page count and page file names.
3. The browser downloads pages in parallel through `/api/page`, which streams each response after verifying its JPEG,
   PNG or WebP magic bytes and enforcing a 25 MB cap.
4. `pdf-lib` binds the pages in order into an image-only PDF in memory and exposes a download link.

| Path | Role |
|---|---|
| `index.html`, `src/` | Browser UI, parallel retry downloader, client-side PDF builder |
| `worker/` | Cloudflare Worker API (`/api/config`, `/api/page`) with SSRF & magic-byte validation |
| `cloudflare.config.ts` | Cloudflare Workers + Static Assets + custom domain config |
| `tests/` | Vitest unit tests for URL/config parsing, Worker guards, retries and PDF building |

Built with TypeScript, Vite, `pdf-lib`, and Cloudflare Workers + Static Assets.

## Limits

- Only public books whose viewer settings and page images can be fetched without logging in.
- The PDF contains images only: no selectable text, links or outline.
- Very large high-resolution books are bounded by browser tab memory.
- If AnyFlip changes its viewer format, the parser may need updating.

## Credits and licence

Flat-Flipbook started as a fork of [Lofter1/anyflip-downloader](https://github.com/Lofter1/anyflip-downloader), a Go
command-line tool. This version is a TypeScript and Cloudflare Workers rewrite by Thitichot K. (2026), and it takes the
same approach: read `config.js`, then fetch the page images.

Licensed under the [GNU General Public License v3.0](LICENSE), like the original.

- Copyright (C) 2023 Lofter1 and contributors (original Go version)
- Copyright (C) 2026 Thitichot K. (modified: rewritten for Cloudflare Workers and browser PDF assembly)

Not affiliated with AnyFlip or the Bank of Thailand. AnyFlip and its logo belong to their owner, and the styling
follows the Bank of Thailand's design system.
