/**
 * Live Spoken Progress & Rescue Cue Engine
 * Runs 100% locally (<2ms per update) with weighted technical-term recall,
 * stem/prefix normalization, Big-O/metric recognition, and pause-triggered rescue cues.
 */

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'while',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'about', 'into', 'from', 'as', 'that',
  'this', 'these', 'those', 'it', 'its', 'they', 'them', 'their', 'we', 'our', 'you', 'your',
  'i', 'my', 'me', 'so', 'very', 'just', 'also', 'more', 'most', 'some', 'any', 'all', 'each',
  'such', 'than', 'too', 'only', 'own', 'same', 'here', 'there', 'how', 'what', 'which', 'who',
  'use', 'using', 'used', 'make', 'makes', 'ensure', 'ensures', 'direct', 'answer',
]);

const CRITICAL_LABEL_PATTERN =
  /\b(?:direct answer|complexity|time|space|big[- ]?o|edge cases?|trade[- ]?offs?|bottlenecks?|results?|impact|metrics?|failover|consistency|scalability|security|takeaway|summary|conclusion)\b/i;

const TECH_TOKEN_PATTERN =
  /(?:o\([a-z0-9\s+*^/-]+\)|\d+(?:\.\d+)?[%kmbx]?|[a-z]+\d+[a-z]*)/i;

function stripMarkdown(raw = '') {
  return String(raw || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*•+]|\d+[.)])\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemToken(word = '') {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ied') && w.length > 5) w = w.slice(0, -3) + 'y';
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('ies') && w.length > 5) w = w.slice(0, -3) + 'y';
  else if (w.endsWith('es') && w.length > 4 && !w.endsWith('ses')) w = w.slice(0, -2);
  else if (w.endsWith('s') && w.length > 4 && !w.endsWith('ss')) w = w.slice(0, -1);
  return w;
}

function normalizeSpokenUnits(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/\bo\s*\(\s*log\s*n\s*\)/gi, 'ologn')
    .replace(/\bo\s+log\s+n\b/gi, 'ologn')
    .replace(/\bo\s*\(\s*n\s*log\s*n\s*\)/gi, 'onlogn')
    .replace(/\bo\s+n\s+log\s+n\b/gi, 'onlogn')
    .replace(/\bo\s*\(\s*1\s*\)/gi, 'o1')
    .replace(/\bconstant time\b/gi, 'o1 constant')
    .replace(/\bo\s*\(\s*n\s*\)/gi, 'on')
    .replace(/\blinear time\b/gi, 'on linear')
    .replace(/\bo\s*\(\s*n\s*(?:\^2|²|\*\s*n)\s*\)/gi, 'on2')
    .replace(/\bquadratic\b/gi, 'on2 quadratic')
    .replace(/(\d+)\s*percent\b/gi, '$1%')
    .replace(/[^a-z0-9%+\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractWeightedKeywords(rawText = '') {
  const clean = stripMarkdown(rawText);
  const normalized = normalizeSpokenUnits(clean);
  if (!normalized) return [];

  const tokens = normalized.split(' ').filter(Boolean);
  const weighted = new Map();

  for (const tok of tokens) {
    if (tok.length <= 1 || STOP_WORDS.has(tok)) continue;
    const stem = stemToken(tok);
    if (!stem || STOP_WORDS.has(stem)) continue;

    let weight = 1.0;
    if (TECH_TOKEN_PATTERN.test(tok) || /^(?:ologn|onlogn|o1|on2)$/.test(tok)) {
      weight = 2.2;
    } else if (tok.length >= 7) {
      weight = 1.4;
    }

    const existing = weighted.get(stem);
    if (!existing || weight > existing.weight) {
      weighted.set(stem, { stem, raw: tok, weight });
    }
  }

  return Array.from(weighted.values());
}

function buildCheckpointLabel(rawLine = '', cleanText = '') {
  const boldMatch = rawLine.match(/\*\*([^*]{2,48})\*\*/);
  if (boldMatch) {
    const boldLabel = boldMatch[1].replace(/[:\-–—]+$/, '').trim();
    if (boldLabel && !/^direct answer$/i.test(boldLabel)) {
      return boldLabel.slice(0, 42);
    }
  }
  const strippedDirect = cleanText.replace(/^Direct Answer:\s*/i, '').trim();
  const words = strippedDirect.split(/\s+/).filter(Boolean);
  if (words.length <= 6) return strippedDirect;
  return `${words.slice(0, 6).join(' ')}…`;
}

/**
 * Parses an assistant Markdown answer into speakable checkpoints (skipping fenced code blocks).
 */
export function extractAnswerCheckpoints(markdownText = '') {
  const text = String(markdownText || '').trim();
  if (!text) return [];

  const lines = text.split(/\r?\n/);
  const checkpoints = [];
  let inCodeFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^\|.*\|$/.test(trimmed)) continue; // skip markdown tables

    const isBullet = /^(?:[-*•+]|\d+[.)])\s+/.test(trimmed);
    const isHeading = /^#{1,4}\s+/.test(trimmed);
    const clean = stripMarkdown(trimmed);
    if (!clean || clean.length < 12) continue;

    // Skip standalone short section headings that have no substantive content
    if (isHeading && clean.split(/\s+/).length <= 4) continue;

    const keywords = extractWeightedKeywords(clean);
    if (keywords.length < 2) continue;

    const isFirst = checkpoints.length === 0;
    const isCritical = isFirst || CRITICAL_LABEL_PATTERN.test(clean);
    const label = buildCheckpointLabel(trimmed, clean);
    const id = `cp-${checkpoints.length}`;

    checkpoints.push({
      id,
      index: checkpoints.length,
      isBullet,
      rawText: trimmed,
      cleanText: clean,
      matchKey: normalizeSpokenUnits(clean).slice(0, 96),
      label,
      keywords,
      priority: isCritical ? 'critical' : 'normal',
    });

    if (checkpoints.length >= 8) break;
  }

  return checkpoints;
}

/**
 * Evaluates live candidate speech against extracted answer checkpoints in <2ms.
 */
export function evaluateSpokenProgress(
  checkpoints = [],
  spokenChunks = [],
  { manualCoveredIds = null } = {}
) {
  if (!Array.isArray(checkpoints) || checkpoints.length === 0) {
    return {
      checkpoints: [],
      coveredCount: 0,
      totalCount: 0,
      progressPct: 0,
      activeCheckpointId: null,
      nextUncovered: null,
      missedCritical: [],
      hasSpoken: false,
    };
  }

  const combinedSpoken = (Array.isArray(spokenChunks) ? spokenChunks : [spokenChunks])
    .filter(Boolean)
    .join(' ')
    .trim();
  const normalizedSpoken = normalizeSpokenUnits(combinedSpoken);
  const spokenStems = new Set(
    normalizedSpoken
      .split(' ')
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
      .map((w) => stemToken(w))
  );
  const hasSpoken = spokenStems.size > 0;
  const manualSet = manualCoveredIds instanceof Set ? manualCoveredIds : new Set();

  let coveredCount = 0;
  let activeCheckpointId = null;
  let bestPartialScore = 0;

  const evaluated = checkpoints.map((cp) => {
    if (manualSet.has(cp.id)) {
      coveredCount += 1;
      return {
        ...cp,
        status: 'covered',
        score: 1,
        matchedTerms: ['manual'],
        manual: true,
      };
    }

    if (!hasSpoken || !cp.keywords || cp.keywords.length === 0) {
      return { ...cp, status: 'pending', score: 0, matchedTerms: [], manual: false };
    }

    let totalWeight = 0;
    let matchedWeight = 0;
    let highValueMatches = 0;
    const matchedTerms = [];

    for (const kw of cp.keywords) {
      totalWeight += kw.weight;
      let hit = spokenStems.has(kw.stem);
      if (!hit && kw.stem.length >= 5) {
        // Prefix match catches natural spoken inflections (e.g. "distributed" vs "distribute")
        const prefix = kw.stem.slice(0, 5);
        for (const s of spokenStems) {
          if (s.startsWith(prefix)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) {
        matchedWeight += kw.weight;
        matchedTerms.push(kw.raw);
        if (kw.weight >= 1.4) highValueMatches += 1;
      }
    }

    const score = totalWeight > 0 ? matchedWeight / totalWeight : 0;
    let status = 'pending';
    if (score >= 0.42 || (highValueMatches >= 2 && score >= 0.28) || matchedTerms.length >= 4) {
      status = 'covered';
      coveredCount += 1;
    } else if (score >= 0.18 || matchedTerms.length >= 1) {
      status = 'partial';
      if (score > bestPartialScore) {
        bestPartialScore = score;
        activeCheckpointId = cp.id;
      }
    }

    return {
      ...cp,
      status,
      score: Number(score.toFixed(2)),
      matchedTerms,
      manual: false,
    };
  });

  const missedCritical = evaluated.filter((cp) => cp.priority === 'critical' && cp.status !== 'covered');
  const nextUncovered =
    evaluated.find((cp) => cp.status === 'partial') ||
    missedCritical[0] ||
    evaluated.find((cp) => cp.status === 'pending') ||
    null;

  if (!activeCheckpointId && nextUncovered) {
    activeCheckpointId = nextUncovered.id;
  }

  const totalCount = evaluated.length;
  const progressPct = totalCount > 0 ? Math.round((coveredCount / totalCount) * 100) : 0;

  return {
    checkpoints: evaluated,
    coveredCount,
    totalCount,
    progressPct,
    activeCheckpointId,
    nextUncovered,
    missedCritical,
    hasSpoken,
  };
}

/**
 * Generates an ultra-crisp 1-line whisper rescue cue when the candidate pauses
 * mid-answer or finishes without covering key points.
 */
export function buildRescueCue(
  progressState,
  { pauseMs = 0, isCandidateSpeaking = false, pauseThresholdMs = 2400 } = {}
) {
  if (!progressState || progressState.totalCount === 0) return null;

  if (progressState.coveredCount === progressState.totalCount) {
    return {
      type: 'complete',
      headline: 'All key points covered — wrap up cleanly!',
      detail: '',
      targetCheckpointId: null,
    };
  }

  if (isCandidateSpeaking || !progressState.hasSpoken || pauseMs < pauseThresholdMs) {
    return null;
  }

  const target = progressState.missedCritical?.[0] || progressState.nextUncovered;
  if (!target) return null;

  const isCritical = target.priority === 'critical';
  const snippet =
    target.cleanText.length > 92 ? `${target.cleanText.slice(0, 89).trimEnd()}…` : target.cleanText;

  return {
    type: isCritical ? 'critical' : 'next',
    headline: isCritical ? `Don't miss: ${target.label}` : `Say next: ${target.label}`,
    detail: snippet,
    targetCheckpointId: target.id,
  };
}

/**
 * Matches a rendered Markdown text block against evaluated checkpoints for live visual dimming.
 */
export function matchRenderedBlockToCheckpoint(blockText = '', checkpoints = []) {
  if (!blockText || !Array.isArray(checkpoints) || checkpoints.length === 0) return null;
  const normBlock = normalizeSpokenUnits(blockText);
  if (!normBlock || normBlock.length < 10) return null;

  const blockPrefix = normBlock.slice(0, 72);
  for (const cp of checkpoints) {
    if (!cp.matchKey) continue;
    const cpPrefix = cp.matchKey.slice(0, 72);
    if (normBlock === cp.matchKey || normBlock.startsWith(cpPrefix) || cp.matchKey.startsWith(blockPrefix)) {
      return cp;
    }
  }
  return null;
}
