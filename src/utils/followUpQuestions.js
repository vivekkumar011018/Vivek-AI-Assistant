export const FOLLOW_UP_SUGGEST_LIMIT = 5;

const ALLOWED_TAGS = [
  'Deep Dive',
  'Example',
  'Edge Case',
  'Trade-off',
  'System',
  'Coding',
  'Scenario',
  'Follow-Up',
];

export function normalizeQuestionForCompare(text = '') {
  return String(text || '')
    .replace(/^(?:🔊|🎙️|📸|\s)+/u, '')
    .replace(/^\[(?:Meeting|You|Interviewer|[^[\]]+)\]\s*/i, '')
    .replace(/^["“]|["”]$/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function extractCoreQuestionText(rawText = '') {
  const cleaned = String(rawText || '')
    .replace(/^(?:🔊|🎙️|📸|\s)+/u, '')
    .replace(/^\[(?:Meeting|You|Interviewer|[^[\]]+)\]\s*/i, '')
    .trim();

  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith('“') && cleaned.endsWith('”'))
  ) {
    return cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function isGenericScreenPrompt(text = '') {
  const clean = normalizeQuestionForCompare(text);
  if (!clean) return true;
  return (
    clean === 'analyze & solve what is shown on my screen.' ||
    /^analyze & solve all \d+ scrolled screen captures in sequence\.?$/.test(clean)
  );
}

function normalizeTagLabel(rawTag = '') {
  const clean = String(rawTag || '')
    .replace(/[*_`[\]:]/g, '')
    .trim();
  if (!clean) return 'Follow-Up';

  const matched = ALLOWED_TAGS.find((t) => t.toLowerCase() === clean.toLowerCase());
  if (matched) return matched;

  if (/deep|internal|under/i.test(clean)) return 'Deep Dive';
  if (/example|real|use ?case|project/i.test(clean)) return 'Example';
  if (/edge|fail|error|corner|exception/i.test(clean)) return 'Edge Case';
  if (/trade|compare|vs|pros|cons/i.test(clean)) return 'Trade-off';
  if (/scale|arch|system|design/i.test(clean)) return 'System';
  if (/code|refactor|impl|dsa|algo/i.test(clean)) return 'Coding';
  if (/behav|star|conflict|team|scenario/i.test(clean)) return 'Scenario';

  return clean.slice(0, 14);
}

function cleanSuggestedQuestionText(rawQuestion = '') {
  let q = String(rawQuestion || '')
    .replace(/^[-*•]\s*/, '')
    .replace(/^\d+[.)]\s*/, '')
    .replace(/^["“]|["”]$/g, '')
    .trim()
    .replace(/\s+/g, ' ');

  if (!q) return '';
  if (!/[?!.]$/.test(q) && q.length >= 12) {
    q = `${q}?`;
  }
  return q;
}

export function buildFollowUpPrompt({
  question = '',
  answerSnippet = '',
  recentQuestions = [],
  interviewMode = 'quick',
} = {}) {
  const cleanQ = extractCoreQuestionText(question);
  const cleanAnswer = String(answerSnippet || '').trim().slice(0, 650);
  const prior = (Array.isArray(recentQuestions) ? recentQuestions : [])
    .map((q) => extractCoreQuestionText(q))
    .filter((q) => q && normalizeQuestionForCompare(q) !== normalizeQuestionForCompare(cleanQ))
    .slice(-4);

  const modeHint =
    interviewMode === 'coding'
      ? 'Focus on complexity optimization, edge cases, data-structure alternatives, and concurrency/testing follow-ups.'
      : interviewMode === 'design'
      ? 'Focus on bottlenecks, scaling limits, caching/sharding, failure modes, and data consistency trade-offs.'
      : interviewMode === 'star'
      ? 'Focus on interviewer behavioral probing: conflict resolution, metrics/impact, mistakes learned, and ownership.'
      : 'Focus on natural technical & practical follow-ups an interviewer asks right after the candidate finishes explaining this.';

  let prompt = `You are predicting the NEXT likely interview follow-up questions in real time while the candidate is answering.\n`;
  prompt += `Mode focus: ${modeHint}\n\n`;
  prompt += `CURRENT QUESTION ASKED:\n"${cleanQ || 'Screen problem/code captured by candidate'}"\n`;

  if (cleanAnswer) {
    prompt += `\nCONTEXT FROM CURRENT ANSWER / SCREEN:\n${cleanAnswer}\n`;
  }

  if (prior.length > 0) {
    prompt += `\nALREADY DISCUSSED QUESTIONS (do NOT repeat these):\n${prior
      .map((q, idx) => `${idx + 1}. ${q}`)
      .join('\n')}\n`;
  }

  prompt += `\nReturn STRICTLY a JSON array of 5 concise, high-probability next questions the interviewer is likely to ask next.\n`;
  prompt += `Format:\n[{"tag":"Deep Dive","question":"..."},{"tag":"Example","question":"..."},{"tag":"Edge Case","question":"..."},{"tag":"Trade-off","question":"..."},{"tag":"Coding","question":"..."}]\n`;
  prompt += `Rules:\n- Allowed tags: Deep Dive, Example, Edge Case, Trade-off, System, Coding, Scenario, Follow-Up.\n- Each question must be crisp (7 to 18 words), direct, and speakable.\n- Output ONLY the JSON array with no markdown commentary.`;

  return prompt;
}

function tryExtractJsonArray(rawText = '') {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // Strip ```json ... ``` fences if present
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : text;

  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const list = parsed.questions || parsed.suggestions || parsed.items || parsed.followUps;
      if (Array.isArray(list)) return list;
    }
  } catch {
    // Try extracting the outermost [...] JSON slice
  }

  const firstBracket = candidate.indexOf('[');
  const lastBracket = candidate.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    const slice = candidate.slice(firstBracket, lastBracket + 1);
    try {
      const parsed = JSON.parse(slice);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through to line-based parser
    }
  }

  return null;
}

export function parseSuggestedQuestions(
  rawText = '',
  { excludeQuestions = [], maxCount = FOLLOW_UP_SUGGEST_LIMIT } = {}
) {
  const seen = new Set(
    (Array.isArray(excludeQuestions) ? excludeQuestions : [])
      .map((q) => normalizeQuestionForCompare(q))
      .filter(Boolean)
  );

  const rawItems = [];
  const jsonArray = tryExtractJsonArray(rawText);

  if (Array.isArray(jsonArray)) {
    for (const item of jsonArray) {
      if (typeof item === 'string') {
        rawItems.push({ tag: 'Follow-Up', question: item });
      } else if (item && typeof item === 'object') {
        const q = item.question || item.text || item.prompt || item.q || '';
        const tag = item.tag || item.category || item.type || 'Follow-Up';
        if (q) rawItems.push({ tag, question: q });
      }
    }
  } else {
    // Fallback line-based parser for numbered/bulleted lists
    const lines = String(rawText || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    for (const line of lines) {
      if (/^```/.test(line) || line === '[' || line === ']') continue;
      // Match optional **[Tag]** or Tag: prefix
      const taggedMatch = line.match(
        /^(?:[-*•]|\d+[.)])\s*(?:\*\*([A-Za-z -]{2,18})\*\*|\[([A-Za-z -]{2,18})\])\s*[:\-–]?\s*(.+)$/
      );
      if (taggedMatch) {
        rawItems.push({
          tag: taggedMatch[1] || taggedMatch[2],
          question: taggedMatch[3],
        });
        continue;
      }

      const plainMatch = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (plainMatch) {
        rawItems.push({ tag: 'Follow-Up', question: plainMatch[1] });
      } else if (line.endsWith('?') && line.length >= 12) {
        rawItems.push({ tag: 'Follow-Up', question: line });
      }
    }
  }

  const results = [];
  for (let i = 0; i < rawItems.length; i++) {
    const cleanQ = cleanSuggestedQuestionText(rawItems[i].question);
    if (!cleanQ || cleanQ.length < 8) continue;

    const norm = normalizeQuestionForCompare(cleanQ);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);

    results.push({
      id: `sq-${i}-${norm.slice(0, 24).replace(/[^a-z0-9]/g, '')}`,
      tag: normalizeTagLabel(rawItems[i].tag),
      question: cleanQ,
    });

    if (results.length >= maxCount) break;
  }

  return results;
}
