/**
 * Multi-layer Smart Hearing Intent Engine.
 * Separates real interview/technical/task questions (including implicit & follow-up prompts)
 * from casual chatter, greetings, AV/screen checks, backchannels, and non-question statements.
 */

const FILLER_PHRASES = new Set([
  'um', 'uh', 'uhh', 'umm', 'hmm', 'hm', 'er', 'ah', 'oh', 'mhm', 'mm', 'mm-hmm', 'mmhmm',
  'ok', 'okay', 'k', 'alright', 'all right', 'right', 'sure', 'yes', 'yeah', 'yep', 'yup',
  'no', 'nope', 'nah', 'got it', 'gotcha', 'makes sense', 'that makes sense', 'i see',
  'understood', 'cool', 'nice', 'great', 'awesome', 'perfect', 'wonderful', 'amazing',
  'sounds good', 'fair enough', 'good', 'fine', 'fine by me', 'no problem', 'no worries',
  'thank you', 'thanks', 'thanks a lot', 'thank you so much', 'you are welcome', 'youre welcome',
  'welcome', 'sorry', 'pardon', 'excuse me', 'all good', 'looks good', 'that works', 'works for me',
]);

const GREETING_PATTERNS = [
  /^(?:hi|hello|hey|good morning|good afternoon|good evening|greetings)(?:\s+(?:everyone|guys|folks|team|there|all|[a-z]+))?$/i,
  /^(?:how are you(?: doing)?|how(?:'s| is) it going|how have you been|hope you(?:'re| are) doing well|nice to meet you|pleasure meeting you|glad to meet you|thanks for joining(?: us)?|thank you for joining(?: us)?)$/i,
  /^(?:bye|goodbye|see you(?: soon| later)?|take care|have a (?:good|great|nice) (?:day|evening|weekend|one)|talk (?:to you )?soon)$/i,
];

const AV_LOGISTICS_PATTERNS = [
  /^(?:can you|could you|are you able to)\s+(?:hear me|see me|see my screen|see the screen|see my slides)(?:\s+(?:now|clearly|okay|ok|properly|well))?$/i,
  /^(?:am i|is my (?:audio|voice|mic|microphone))\s+(?:audible|clear|working|on|muted)(?:\s+now)?$/i,
  /^(?:is (?:my|the) screen)\s+(?:visible|shared|showing)(?:\s+now)?$/i,
  /^(?:you(?:'re| are)|i(?:'m| am))\s+(?:on )?mute(?:d)?$/i,
  /^(?:let me|i(?:'ll| will) just|just)\s+(?:share my screen|pull (?:that|it) up|open (?:the|that)|paste (?:it|that|the link)|check|unmute|mute)$/i,
  /^(?:hold on|hang on|one second|just a second|give me a second|give me a moment|one moment|wait a (?:second|minute|moment))$/i,
  /^(?:are you ready|ready to (?:start|begin|go)|shall we (?:start|begin|get started|proceed)|can we (?:start|begin|get started)|let(?:'s| us) (?:get started|start|begin|move on|continue|wrap up))$/i,
  /^(?:do you mind|would you mind)\s+if i\s+(?:record|take notes|share)/i,
  /^(?:check(?:ing)?|look(?:ing)? at)\s+the\s+chat$/i,
  /^(?:i(?:'ve| have)|i)\s+(?:pasted|sent|shared|dropped)\s+(?:the |a )?(?:link|code|question|problem)\s+in(?: the)? chat$/i,
  /^that(?:'s| is)\s+all\s+from\s+my\s+side$/i,
];

const QUESTION_WORD_START =
  /^(?:what|why|how|when|where|who|whom|whose|which|explain|describe|define|compare|contrast|differentiate|distinguish|elaborate|clarify|tell me|walk me through|take me through|give me|show me|write|implement|code|build|design|architect|solve|debug|fix|optimize|refactor|analyze|evaluate|suppose|imagine|assume|let's say|say we have|what if|how about|what about)\b/i;

const INTERROGATIVE_AUX_START =
  /^(?:can you|could you|would you|will you|do you|did you|have you|has|had|are you|is there|are there|were there|was there|should we|should you|might|may i ask)\b/i;

const TECHNICAL_SHORT_FOLLOWUP =
  /\b(?:time complexity|space complexity|big[- ]?o|edge cases?|trade[- ]?offs?|bottleneck|scalability|scale|latency|throughput|concurrency|consistency|locking|index(?:ing)?|caching|example|architecture|diagram|why|how)\b/i;

const CANDIDATE_QUESTION_INVITE =
  /\b(?:any questions?\s+for\s+(?:me|us)|questions?\s+you\s+(?:have|want to ask)|anything\s+you(?:'d| would)\s+like\s+to\s+ask)\b/i;

function stripEdgePunctuation(text = '') {
  return String(text || '')
    .trim()
    .replace(/^[\s"'“”‘’.,!?;:–—-]+|[\s"'“”‘’.,!?;:–—-]+$/g, '')
    .replace(/\s+/g, ' ');
}

function splitClauses(text = '') {
  return String(text || '')
    .split(/(?:[.!?]+|\s*(?:,\s*(?:so|now|anyway|by the way|also)\s+|\band\s+(?=(?:what|why|how|tell|explain|design|implement|walk|could|can|would)\b)))/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

function isSingleNonQuestionClause(rawClause = '') {
  const clean = stripEdgePunctuation(rawClause);
  if (!clean) return true;
  const lower = clean.toLowerCase();

  if (FILLER_PHRASES.has(lower)) return true;
  if (GREETING_PATTERNS.some((re) => re.test(clean))) return true;
  if (AV_LOGISTICS_PATTERNS.some((re) => re.test(clean))) return true;
  return false;
}

/**
 * Classifies finalized spoken text as either:
 * - { intent: 'silence', reason }
 * - { intent: 'ignore', reason }
 * - { intent: 'question', reason }
 */
export function classifyUtteranceIntent(rawText = '', { transcriptContext = '' } = {}) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { intent: 'silence', reason: 'empty' };
  }

  const stripped = stripEdgePunctuation(trimmed);
  if (!stripped || stripped.length < 2) {
    return { intent: 'silence', reason: 'too-short' };
  }

  // Interviewer inviting candidate questions is always actionable
  if (CANDIDATE_QUESTION_INVITE.test(trimmed)) {
    return { intent: 'question', reason: 'candidate-question-invite' };
  }

  // Check clause by clause so "Hi, can you hear me? Great, what is CAP theorem?" still catches CAP theorem,
  // while "Hi, can you hear me? Let me share my screen." is completely ignored.
  const clauses = splitClauses(trimmed);
  const substantiveClauses = clauses.filter((c) => !isSingleNonQuestionClause(c));

  if (substantiveClauses.length === 0) {
    return { intent: 'ignore', reason: 'smalltalk-or-logistics' };
  }

  const hasQuestionMark = trimmed.includes('?');

  for (const clause of substantiveClauses) {
    const cleanClause = stripEdgePunctuation(clause);
    if (!cleanClause) continue;

    if (QUESTION_WORD_START.test(cleanClause)) {
      return { intent: 'question', reason: 'interrogative-or-imperative' };
    }
    if (INTERROGATIVE_AUX_START.test(cleanClause)) {
      return { intent: 'question', reason: 'modal-question' };
    }
    if (
      /\b(?:what|why|how|which|explain|describe|design|implement|compare|tell me|walk me through)\b/i.test(
        cleanClause
      )
    ) {
      return { intent: 'question', reason: 'embedded-question' };
    }
    if (hasQuestionMark && cleanClause.split(/\s+/).length >= 2) {
      return { intent: 'question', reason: 'question-mark' };
    }
    if (
      transcriptContext &&
      cleanClause.split(/\s+/).length <= 8 &&
      TECHNICAL_SHORT_FOLLOWUP.test(cleanClause)
    ) {
      return { intent: 'question', reason: 'contextual-followup' };
    }
  }

  // Short declarative statements without question mark or question/task syntax
  // e.g. "Our team uses Go and Postgres", "Today we have 45 minutes", "I joined two years ago"
  const wordCount = stripped.split(/\s+/).length;
  if (!hasQuestionMark && wordCount <= 22) {
    return { intent: 'ignore', reason: 'declarative-statement' };
  }

  // Longer ambiguous speech -> defer to the multimodal/LLM classifier rather than risking a false drop
  return { intent: 'question', reason: 'ambiguous-long-utterance' };
}

/**
 * Returns true if an ignored utterance is just tiny filler noise that shouldn't clutter the transcript strip.
 */
export function isTrivialFillerOnly(rawText = '') {
  const clean = stripEdgePunctuation(rawText).toLowerCase();
  if (!clean) return true;
  if (FILLER_PHRASES.has(clean)) return true;
  const words = clean.split(/\s+/);
  return words.length <= 2 && words.every((w) => FILLER_PHRASES.has(w));
}

const NOISE_HALLUCINATION_PATTERNS = [
  /^\[(?:silence|inaudible|noise|music|applause|laughter|blank_audio|crosstalk|unintelligible)\]$/i,
  /^\((?:silence|inaudible|noise|music|applause|laughter|sighs?|coughing|background noise|static|engine|horn|wind)\)$/i,
  /^(?:thanks?\s+for\s+watching|please\s+subscribe|like\s+and\s+subscribe|subtitles?\s+by|captions?\s+by|amara\.org|mbc|copyright|www\.|http)/i,
  /^(?:you|bye|bye-bye|goodbye|thank you|thanks|okay|ok|um+|uh+|ah+|oh+|hmm+|mm+)\.?$/i,
];

const DEDUP_STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'about', 'into', 'from',
  'me', 'my', 'your', 'you', 'we', 'us', 'it', 'this', 'that', 'these', 'those',
  'can', 'could', 'would', 'will', 'please', 'just', 'so', 'well', 'actually',
]);

/**
 * Filters common STT hallucinations produced on motorbike/fan/ambient noise or silence.
 */
export function isNoiseHallucination(rawText = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return true;
  if (NOISE_HALLUCINATION_PATTERNS.some((re) => re.test(trimmed))) return true;

  const stripped = stripEdgePunctuation(trimmed);
  if (!stripped || stripped.length < 2) return true;
  if (!/[a-z0-9]/i.test(stripped)) return true;

  const words = stripped.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 2 && new Set(words).size === 1) return true;
  if (words.length === 1 && words[0].length <= 2 && !trimmed.includes('?')) return true;

  return false;
}

function tokenizeForDedup(text = '') {
  const clean = stripEdgePunctuation(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];
  const all = clean.split(' ').filter(Boolean);
  const meaningful = all.filter((w) => w.length > 1 && !DEDUP_STOP_WORDS.has(w));
  return meaningful.length >= 2 ? meaningful : all;
}

/**
 * Computes normalized lexical similarity (max of Jaccard and subset containment) in [0, 1].
 */
export function computeQuestionSimilarity(a = '', b = '') {
  const normA = stripEdgePunctuation(a).toLowerCase();
  const normB = stripEdgePunctuation(b).toLowerCase();
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const setA = new Set(tokenizeForDedup(normA));
  const setB = new Set(tokenizeForDedup(normB));
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const minSize = Math.min(setA.size, setB.size);
  const containment = minSize >= 3 ? intersection / minSize : 0;
  return Math.max(jaccard, containment * 0.92);
}

/**
 * Checks whether a candidate question duplicates a recently answered question
 * within the cooldown window (prevents phantom re-answering on noise/echo).
 */
export function isDuplicateQuestion(
  candidateText = '',
  recentAnswered = [],
  { windowMs = 45000, threshold = 0.72, nowMs = Date.now() } = {}
) {
  if (!candidateText || !Array.isArray(recentAnswered) || recentAnswered.length === 0) {
    return { isDuplicate: false, matchedText: '', similarity: 0 };
  }

  let bestSim = 0;
  let bestText = '';

  for (const item of recentAnswered) {
    const text = typeof item === 'string' ? item : item?.text || '';
    const ts = typeof item === 'object' && typeof item?.answeredAtMs === 'number' ? item.answeredAtMs : nowMs;
    if (nowMs - ts > windowMs) continue;
    const sim = computeQuestionSimilarity(candidateText, text);
    if (sim > bestSim) {
      bestSim = sim;
      bestText = text;
    }
  }

  return {
    isDuplicate: bestSim >= threshold,
    matchedText: bestText,
    similarity: bestSim,
  };
}

