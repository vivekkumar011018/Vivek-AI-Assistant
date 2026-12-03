/**
 * Utilities for fast screenshot compression, near-duplicate detection,
 * and smart vertical stitching of consecutive scrolled screenshots.
 */

function releaseCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    if (!dataUrl || typeof Image === 'undefined') {
      return reject(new Error('Invalid image source'));
    }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode screenshot'));
    img.src = dataUrl;
  });
}

/**
 * Downscale Retina 3K+ screenshots to max 1600px JPEG (~14x smaller payload)
 * for dramatic vision latency reduction while keeping full Retina PNG for Lightbox/Preview.
 */
export async function compressScreenshotForAI(dataUrl, maxDim = 1600, quality = 0.86) {
  let canvas = null;
  try {
    const img = await loadImage(dataUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const targetW = Math.max(1, Math.round(w * scale));
    const targetH = Math.max(1, Math.round(h * scale));
    canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const compressed = canvas.toDataURL('image/jpeg', quality);
    return compressed && compressed.length < dataUrl.length ? compressed : dataUrl;
  } catch {
    return dataUrl;
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * Fast 96x54 grayscale fingerprint comparison to catch accidental double-snaps
 * without false-positives when only an inner code pane scrolls.
 */
export async function areScreenshotsIdentical(dataUrlA, dataUrlB) {
  if (!dataUrlA || !dataUrlB) return false;
  if (dataUrlA === dataUrlB) return true;
  let cA = null;
  let cB = null;
  try {
    const [imgA, imgB] = await Promise.all([loadImage(dataUrlA), loadImage(dataUrlB)]);
    const w = 96;
    const h = 54;
    cA = document.createElement('canvas');
    cB = document.createElement('canvas');
    cA.width = cB.width = w;
    cA.height = cB.height = h;
    const ctxA = cA.getContext('2d');
    const ctxB = cB.getContext('2d');
    ctxA.drawImage(imgA, 0, 0, w, h);
    ctxB.drawImage(imgB, 0, 0, w, h);
    const dA = ctxA.getImageData(0, 0, w, h).data;
    const dB = ctxB.getImageData(0, 0, w, h).data;

    let diffSum = 0;
    const totalPixels = w * h;
    for (let i = 0; i < dA.length; i += 4) {
      diffSum +=
        (Math.abs(dA[i] - dB[i]) +
          Math.abs(dA[i + 1] - dB[i + 1]) +
          Math.abs(dA[i + 2] - dB[i + 2])) /
        3;
    }
    const meanDiff = diffSum / totalPixels;
    return meanDiff < 0.25;
  } catch {
    return false;
  } finally {
    releaseCanvas(cA);
    releaseCanvas(cB);
  }
}

/**
 * Stitches an ordered list of scrolled screenshots vertically into one continuous
 * panorama image for Lightbox inspection / Mac Preview export.
 */
export async function stitchScreenshotsVertically(dataUrls, maxWidth = 1440) {
  if (!Array.isArray(dataUrls) || dataUrls.length === 0) return null;
  if (dataUrls.length === 1) return dataUrls[0];

  let canvas = null;
  try {
    const imgs = await Promise.all(dataUrls.map(loadImage));
    const scaledFrames = imgs.map((img) => {
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      const scale = Math.min(1, maxWidth / natW);
      return {
        img,
        w: Math.max(1, Math.round(natW * scale)),
        h: Math.max(1, Math.round(natH * scale)),
      };
    });

    const dividerH = 26;
    const outW = Math.max(...scaledFrames.map((f) => f.w));
    const outH =
      scaledFrames.reduce((sum, f) => sum + f.h, 0) +
      Math.max(0, scaledFrames.length - 1) * dividerH;

    canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0f1016';
    ctx.fillRect(0, 0, outW, outH);

    let y = 0;
    scaledFrames.forEach((frame, idx) => {
      if (idx > 0) {
        ctx.fillStyle = 'rgba(99, 102, 241, 0.22)';
        ctx.fillRect(0, y, outW, dividerH);
        ctx.fillStyle = '#c7d2fe';
        ctx.font = '600 13px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `─── Part ${idx + 1} of ${scaledFrames.length} (Scrolled Section) ───`,
          outW / 2,
          y + dividerH / 2
        );
        y += dividerH;
      }
      const offsetX = Math.round((outW - frame.w) / 2);
      ctx.drawImage(frame.img, offsetX, y, frame.w, frame.h);
      y += frame.h;
    });

    return canvas.toDataURL('image/png');
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * Builds the send payload when submitting staged screenshots (via Send, Enter,
 * ⚡ Solve, or Smart Trigger), preserving any optional query typed by the user.
 */
export function resolveQueuedSnapSubmission(userInput = "", queuedScreenshots = []) {
  const cleanText = typeof userInput === "string" ? userInput.trim() : "";
  const list = Array.isArray(queuedScreenshots) ? queuedScreenshots.filter(Boolean) : [];
  return {
    text: cleanText,
    screenshots: list,
    hasPayload: list.length > 0 || cleanText.length > 0,
  };
}

/**
 * Decides what Cmd/Ctrl+Shift+Enter (Smart Trigger) should execute without
 * dropping any optional query text typed alongside staged screenshots.
 */
export function resolveSmartTriggerPlan({
  isLoading = false,
  queuedScreenshots = [],
  inputText = "",
  isEarListening = false,
} = {}) {
  const cleanText = typeof inputText === "string" ? inputText.trim() : "";
  const shots = Array.isArray(queuedScreenshots) ? queuedScreenshots.filter(Boolean) : [];
  if (shots.length > 0 && !isLoading) {
    return { action: "solve-queued", text: cleanText, screenshots: shots };
  }
  if (isEarListening) {
    return { action: "answer-ear", text: "", screenshots: [] };
  }
  if (!isLoading) {
    return { action: "capture-and-solve", text: cleanText, screenshots: [] };
  }
  return { action: "noop", text: "", screenshots: [] };
}

/**
 * User-facing status notice shown when a screenshot is staged for optional
 * follow-up querying or multi-part stacking.
 */
export function getCaptureStageHint(snapCount, modSLabel = "⌘S") {
  const count = Number(snapCount) || 1;
  if (count <= 1) {
    return `📸 Screen attached — type an optional query below, click ⚡ Solve / ↑ Send, or press ${modSLabel} to stack`;
  }
  return `✅ Part #${count} stacked — type an optional query or click ⚡ Solve All (${count})`;
}
