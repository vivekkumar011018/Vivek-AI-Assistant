/**
 * Responsive dimension & typography adaptation helpers for the AI Answer Box.
 * Computes CSS custom properties so the answer text, spacing, code blocks,
 * and scroll/wrap behavior automatically adapt as the box is resized.
 */

export const DEFAULT_ANSWER_BOX_WIDTH = 94; // percentage (50..100)
export const MIN_ANSWER_BOX_WIDTH = 50;
export const MAX_ANSWER_BOX_WIDTH = 100;

export const DEFAULT_ANSWER_BOX_MAX_HEIGHT = 0; // 0 = Auto (fit content)
export const MIN_ANSWER_BOX_MAX_HEIGHT = 130;
export const MAX_ANSWER_BOX_MAX_HEIGHT = 680;

export function clampAnswerBoxWidth(val, fallback = DEFAULT_ANSWER_BOX_WIDTH) {
  if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
  return Math.max(MIN_ANSWER_BOX_WIDTH, Math.min(MAX_ANSWER_BOX_WIDTH, Math.round(val)));
}

export function clampAnswerBoxMaxHeight(val, fallback = DEFAULT_ANSWER_BOX_MAX_HEIGHT) {
  if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
  if (val <= 0) return 0;
  return Math.max(MIN_ANSWER_BOX_MAX_HEIGHT, Math.min(MAX_ANSWER_BOX_MAX_HEIGHT, Math.round(val)));
}

/**
 * Computes proportional typography, padding, spacing, and wrapping CSS variables
 * so shrinking or enlarging the answer box adjusts the answer content cleanly.
 */
export function computeAnswerBoxStyleVars({
  widthPct = DEFAULT_ANSWER_BOX_WIDTH,
  maxHeightPx = DEFAULT_ANSWER_BOX_MAX_HEIGHT,
} = {}) {
  const safeWidth = clampAnswerBoxWidth(widthPct);
  const safeHeight = clampAnswerBoxMaxHeight(maxHeightPx);

  // Width factor: 0 at 50%, ~0.88 at 94%, 1.0 at 100%
  const widthRatio = (safeWidth - MIN_ANSWER_BOX_WIDTH) / (MAX_ANSWER_BOX_WIDTH - MIN_ANSWER_BOX_WIDTH);

  // Height compaction factor: compact boxes (<= 240px) slightly tighten line-height/margins
  let heightFactor = 0.85;
  if (safeHeight > 0) {
    heightFactor = Math.max(
      0,
      Math.min(1, (safeHeight - MIN_ANSWER_BOX_MAX_HEIGHT) / (420 - MIN_ANSWER_BOX_MAX_HEIGHT))
    );
  }

  // Combined scale (width weighted 70%, height 30%)
  const combined = widthRatio * 0.7 + heightFactor * 0.3;

  const fontSizePx = Number((10.8 + combined * 2.5).toFixed(2)); // 10.8px .. 13.3px (~12.45px at default)
  const lineHeight = Number((1.4 + combined * 0.22).toFixed(2)); // 1.40 .. 1.62 (~1.56 at default)
  const padY = Math.round(7 + combined * 4); // 7px .. 11px (~10px at default)
  const padX = Math.round(9 + widthRatio * 6); // 9px .. 15px (~14px at default)
  const codeFontPx = Number((9.6 + widthRatio * 2.0).toFixed(2)); // 9.6px .. 11.6px (~11.3px at default)
  const blockGapEm = Number((0.28 + combined * 0.24).toFixed(2)); // 0.28em .. 0.52em
  const headingScale = Number((0.88 + combined * 0.18).toFixed(2)); // 0.88 .. 1.06

  const isCustomWidth = safeWidth !== DEFAULT_ANSWER_BOX_WIDTH;
  const isCompactWidth = safeWidth <= 76;

  return {
    '--answer-box-width': isCustomWidth ? `${safeWidth}%` : 'auto',
    '--answer-box-max-width': `${safeWidth}%`,
    '--answer-box-max-height': safeHeight > 0 ? `${safeHeight}px` : 'none',
    '--answer-font-size': `${fontSizePx}px`,
    '--answer-line-height': `${lineHeight}`,
    '--answer-padding-y': `${padY}px`,
    '--answer-padding-x': `${padX}px`,
    '--answer-code-font-size': `${codeFontPx}px`,
    '--answer-block-gap': `${blockGapEm}em`,
    '--answer-heading-scale': `${headingScale}`,
    '--answer-code-wrap': isCompactWidth ? 'pre-wrap' : 'pre',
    '--answer-code-break': isCompactWidth ? 'break-word' : 'normal',
  };
}

export function stepAnswerBoxDimensions(
  { widthPct = DEFAULT_ANSWER_BOX_WIDTH, maxHeightPx = DEFAULT_ANSWER_BOX_MAX_HEIGHT } = {},
  direction = 1
) {
  const safeWidth = clampAnswerBoxWidth(widthPct);
  const safeHeight = clampAnswerBoxMaxHeight(maxHeightPx);
  const nextWidth = clampAnswerBoxWidth(safeWidth + direction * 8);
  let nextHeight = safeHeight;
  if (safeHeight > 0) {
    const candidate = safeHeight + direction * 60;
    nextHeight = direction > 0 && candidate >= 560 ? 0 : clampAnswerBoxMaxHeight(candidate);
  } else if (direction < 0) {
    // Stepping down from Auto -> comfortable constrained height (280px)
    nextHeight = 280;
  }
  return {
    widthPct: nextWidth,
    maxHeightPx: nextHeight,
  };
}
