import "./styles.css";
import anyflipLogoUrl from "../assets/anyflip.jpg";
import { downloadBook, formatBytes, type ProgressStage } from "./downloader";

const logoImg = document.getElementById("anyflip-logo") as HTMLImageElement;
logoImg.src = anyflipLogoUrl;

const form = document.getElementById("download-form") as HTMLFormElement;
const urlInput = document.getElementById("url-input") as HTMLInputElement;
const titleInput = document.getElementById("title-input") as HTMLInputElement;
const threadsInput = document.getElementById("threads-input") as HTMLInputElement;
const threadsValue = document.getElementById("threads-value") as HTMLElement;
const retriesInput = document.getElementById("retries-input") as HTMLInputElement;
const delayInput = document.getElementById("delay-input") as HTMLInputElement;
const allowedInput = document.getElementById("allowed-input") as HTMLInputElement;
const submitBtn = document.getElementById("submit-btn") as HTMLButtonElement;
const cancelBtn = document.getElementById("cancel-btn") as HTMLButtonElement;

const alertBox = document.getElementById("alert-box") as HTMLDivElement;
const progressSection = document.getElementById("progress-section") as HTMLElement;
const progressTrack = progressSection.querySelector(".progress-track") as HTMLElement;
const progressFill = document.getElementById("progress-fill") as HTMLElement;
const statusText = document.getElementById("status-text") as HTMLParagraphElement;

const resultSection = document.getElementById("result-section") as HTMLElement;
const resultSource = document.getElementById("result-source") as HTMLParagraphElement;
const resultFilename = document.getElementById("result-filename") as HTMLElement;
const metricPages = document.getElementById("metric-pages") as HTMLElement;
const metricDownloaded = document.getElementById("metric-downloaded") as HTMLElement;
const metricSize = document.getElementById("metric-size") as HTMLElement;
const metricElapsed = document.getElementById("metric-elapsed") as HTMLElement;
const downloadLink = document.getElementById("download-link") as HTMLAnchorElement;
const statusLogEl = document.getElementById("status-log") as HTMLPreElement;

let currentObjectUrl: string | null = null;
let activeController: AbortController | null = null;

threadsInput.addEventListener("input", () => {
  threadsValue.textContent = threadsInput.value;
});

function showAlert(kind: "info" | "success" | "warning" | "error", message: string): void {
  alertBox.className = `alert alert-${kind}`;
  alertBox.textContent = message;
  alertBox.hidden = false;
}

function clearAlert(): void {
  alertBox.hidden = true;
  alertBox.textContent = "";
}

function revokePreviousPdf(): void {
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
}

function setProgress(stage: ProgressStage, completed: number, total: number, message: string): void {
  const safeTotal = Math.max(total, 1);
  const ratio = Math.max(0, Math.min(completed / safeTotal, 1));
  const ranges: Record<ProgressStage, [number, number]> = {
    prepare: [0.0, 0.12],
    download: [0.12, 0.7],
    pdf: [0.82, 0.17],
    done: [1.0, 0.0],
  };
  const [base, weight] = ranges[stage];
  const pct = Math.round(Math.max(0, Math.min(base + weight * ratio, 1)) * 100);
  progressFill.style.width = `${pct}%`;
  progressTrack.setAttribute("aria-valuenow", String(pct));
  statusText.textContent = message;
}

function setRunning(running: boolean): void {
  submitBtn.disabled = running;
  cancelBtn.hidden = !running;
}

cancelBtn.addEventListener("click", () => {
  activeController?.abort();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearAlert();

  const rawUrl = urlInput.value.trim();
  if (!rawUrl) {
    showAlert("error", "กรุณาระบุลิงก์ AnyFlip ก่อนเริ่มทำงาน");
    urlInput.focus();
    return;
  }

  if (!allowedInput.checked) {
    showAlert("error", "กรุณายืนยันสิทธิ์การดาวน์โหลดก่อนเริ่มทำงาน");
    allowedInput.focus();
    return;
  }

  revokePreviousPdf();
  resultSection.hidden = true;
  progressSection.hidden = false;
  setProgress("prepare", 0, 1, "กำลังเริ่มทำงาน...");
  setRunning(true);

  const controller = new AbortController();
  activeController = controller;

  try {
    const result = await downloadBook({
      rawUrl,
      titleOverride: titleInput.value,
      options: {
        threads: Number.parseInt(threadsInput.value, 10),
        retries: Number.parseInt(retriesInput.value, 10),
        retryDelaySeconds: Number.parseFloat(delayInput.value),
      },
      onProgress: setProgress,
      signal: controller.signal,
    });

    setProgress("done", 1, 1, "สร้างไฟล์ PDF เสร็จสมบูรณ์");
    showAlert("success", "สร้างไฟล์ PDF เสร็จสมบูรณ์ พร้อมดาวน์โหลดแล้ว");

    const blob = new Blob([result.pdfBytes as BlobPart], { type: "application/pdf" });
    currentObjectUrl = URL.createObjectURL(blob);

    resultSource.textContent = `แหล่งข้อมูล AnyFlip: ${result.normalizedUrl}`;
    resultFilename.textContent = result.fileName;
    metricPages.textContent = result.pageCount.toLocaleString("en-US");
    metricDownloaded.textContent = result.downloadedPages.toLocaleString("en-US");
    metricSize.textContent = formatBytes(result.fileSizeBytes);
    metricElapsed.textContent = `${result.elapsedSeconds.toFixed(1)} วินาที`;
    downloadLink.href = currentObjectUrl;
    downloadLink.download = result.fileName;
    statusLogEl.textContent = result.statusLog.join("\n");
    resultSection.hidden = false;
  } catch (err) {
    progressSection.hidden = true;
    if (err instanceof DOMException && err.name === "AbortError") {
      showAlert("warning", "ยกเลิกการดาวน์โหลดแล้ว");
    } else if (err instanceof Error) {
      showAlert("error", err.message);
    } else {
      showAlert("error", `เกิดข้อผิดพลาดที่ไม่คาดคิด: ${String(err)}`);
    }
  } finally {
    if (activeController === controller) {
      activeController = null;
    }
    setRunning(false);
  }
});

window.addEventListener("beforeunload", revokePreviousPdf);
