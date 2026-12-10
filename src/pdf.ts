import { imageExtension, type ImageExt } from "../worker/anyflip";

export type PdfProgressCallback = (completed: number, total: number, message: string) => void;

export type RasterizeToJpeg = (bytes: Uint8Array, mimeType: string) => Promise<Uint8Array>;

export interface PageImagePayload {
  pageNumber: number;
  bytes: Uint8Array;
  ext: ImageExt;
}

async function browserRasterizeToJpeg(
  bytes: Uint8Array,
  mimeType: string,
  canvas: HTMLCanvasElement,
): Promise<Uint8Array> {
  const blob = new Blob([bytes as BlobPart], { type: mimeType });
  const bitmap = await createImageBitmap(blob);
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("เบราว์เซอร์ไม่รองรับ Canvas 2D สำหรับแปลงรูปภาพ");
    }
    // Flatten transparent pages onto white, matching Pillow behavior.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (out) => (out ? resolve(out) : reject(new Error("แปลงรูปภาพเป็น JPEG ไม่สำเร็จ"))),
        "image/jpeg",
        0.9,
      );
    });
    return new Uint8Array(await jpegBlob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

function mimeForExt(ext: ImageExt): string {
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

export async function buildPdfBytes(
  pages: PageImagePayload[],
  options: {
    title?: string;
    onProgress?: PdfProgressCallback;
    rasterize?: RasterizeToJpeg;
  } = {},
): Promise<Uint8Array> {
  if (pages.length === 0) {
    throw new Error("ไม่พบรูปภาพสำหรับสร้าง PDF");
  }

  const { PDFDocument } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.create();
  if (options.title) {
    pdfDoc.setTitle(options.title);
  }

  const canvas =
    !options.rasterize && typeof document !== "undefined" ? document.createElement("canvas") : null;
  const rasterize: RasterizeToJpeg =
    options.rasterize ??
    (async (bytes, mime) => {
      if (!canvas) {
        throw new Error("ต้องใช้เบราว์เซอร์สำหรับแปลงรูปภาพที่ไม่ใช่ JPEG");
      }
      return browserRasterizeToJpeg(bytes, mime, canvas);
    });

  const total = pages.length;
  options.onProgress?.(0, total, `กำลังรวมรูปภาพเป็นไฟล์ PDF (${total.toLocaleString("en-US")} หน้า)...`);

  try {
    for (let i = 0; i < total; i += 1) {
      const pagePayload = pages[i];
      const detectedExt = imageExtension(pagePayload.bytes) ?? pagePayload.ext;
      let embedded;

      if (detectedExt === ".jpg") {
        try {
          embedded = await pdfDoc.embedJpg(pagePayload.bytes);
        } catch {
          // CMYK or unusual JPEG encoding: re-encode to clean RGB JPEG on white.
          const rgbJpeg = await rasterize(pagePayload.bytes, "image/jpeg");
          embedded = await pdfDoc.embedJpg(rgbJpeg);
        }
      } else {
        const rgbJpeg = await rasterize(pagePayload.bytes, mimeForExt(detectedExt));
        embedded = await pdfDoc.embedJpg(rgbJpeg);
      }

      const page = pdfDoc.addPage([embedded.width, embedded.height]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: embedded.width,
        height: embedded.height,
      });

      // Release raw page buffer immediately so peak memory stays bounded.
      pagePayload.bytes = new Uint8Array(0);

      const completed = i + 1;
      if (completed % 10 === 0 || completed === total) {
        options.onProgress?.(
          completed,
          total,
          `แปลงเป็น PDF แล้ว ${completed.toLocaleString("en-US")}/${total.toLocaleString("en-US")} หน้า`,
        );
      }
    }
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  return pdfDoc.save();
}
