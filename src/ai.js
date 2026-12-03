import { GoogleGenAI } from '@google/genai';
import {
  buildFollowUpPrompt,
  parseSuggestedQuestions,
  normalizeQuestionForCompare,
  extractCoreQuestionText,
} from './utils/followUpQuestions.js';
import { classifyUtteranceIntent } from './utils/smartHearing.js';

export const PROVIDERS = [
  {
    id: 'gemini',
    label: '✨ Gemini',
    shortLabel: 'Gemini',
    company: 'Google',
    keyPlaceholder: 'Paste Gemini API key (AQ... or AIza...)',
    keyHintUrl: 'https://aistudio.google.com/apikey',
    keyHintLabel: 'aistudio.google.com',
  },
  {
    id: 'openai',
    label: '🤖 ChatGPT',
    shortLabel: 'ChatGPT',
    company: 'OpenAI',
    keyPlaceholder: 'Paste OpenAI API key (sk-... or sk-proj-...)',
    keyHintUrl: 'https://platform.openai.com/api-keys',
    keyHintLabel: 'platform.openai.com',
  },
  {
    id: 'claude',
    label: '🧠 Claude',
    shortLabel: 'Claude',
    company: 'Anthropic',
    keyPlaceholder: 'Paste Claude API key (sk-ant-...)',
    keyHintUrl: 'https://console.anthropic.com/settings/keys',
    keyHintLabel: 'console.anthropic.com',
  },
];

export const PROVIDER_MODELS = {
  gemini: [
    { id: 'gemini-flash-lite-latest', provider: 'gemini', shortName: 'Flash-Lite', fullName: 'Gemini Flash-Lite', desc: 'Fast & responsive (recommended)' },
    { id: 'gemini-flash-latest', provider: 'gemini', shortName: 'Flash', fullName: 'Gemini Flash', desc: 'Standard multimodal' },
    { id: 'gemini-3.8-flash', provider: 'gemini', shortName: '3.8-Flash', fullName: 'Gemini 3.8 Flash', desc: 'Latest preview' },
    { id: 'gemini-2.5-pro', provider: 'gemini', shortName: '2.5-Pro', fullName: 'Gemini 2.5 Pro', desc: 'Complex reasoning' },
  ],
  openai: [
    { id: 'gpt-4o-mini', provider: 'openai', shortName: '4o-mini', fullName: 'GPT-4o mini', desc: 'Fast & low-cost multimodal (recommended)' },
    { id: 'gpt-4.1-mini', provider: 'openai', shortName: '4.1-mini', fullName: 'GPT-4.1 mini', desc: 'Fast coding & instruction following' },
    { id: 'gpt-4o', provider: 'openai', shortName: 'GPT-4o', fullName: 'GPT-4o', desc: 'Balanced multimodal flagship' },
    { id: 'gpt-4.1', provider: 'openai', shortName: '4.1', fullName: 'GPT-4.1', desc: 'Deep coding & complex reasoning' },
    { id: 'o4-mini', provider: 'openai', shortName: 'o4-mini', fullName: 'OpenAI o4-mini', desc: 'Fast reasoning model' },
  ],
  claude: [
    { id: 'claude-sonnet-4-5-20250929', provider: 'claude', shortName: 'Sonnet 4.5', fullName: 'Claude Sonnet 4.5', desc: 'Balanced speed & coding intelligence' },
    { id: 'claude-haiku-4-5-20251001', provider: 'claude', shortName: 'Haiku 4.5', fullName: 'Claude Haiku 4.5', desc: 'Ultra-fast responses' },
    { id: 'claude-3-7-sonnet-latest', provider: 'claude', shortName: 'Sonnet 3.7', fullName: 'Claude 3.7 Sonnet', desc: 'Extended reasoning & coding' },
    { id: 'claude-3-5-haiku-latest', provider: 'claude', shortName: 'Haiku 3.5', fullName: 'Claude 3.5 Haiku', desc: 'Fast & concise' },
  ],
};

export const AVAILABLE_MODELS = PROVIDER_MODELS.gemini;

export const INTERVIEW_MODES = [
  {
    id: 'quick',
    label: '⚡ Quick',
    desc: 'Crisp 3-bullet spoken summary',
    promptRule: `Mode: QUICK COPILOT
- Line 1 MUST be a crisp, speakable 1-sentence direct answer (**Direct Answer:** ...).
- Follow immediately with 2–3 ultra-short glanceable bullets ready to say aloud.
- Zero filler intros, zero fluff.`,
  },
  {
    id: 'coding',
    label: '💻 Coding',
    desc: 'Intuition + Optimal Code + Complexity + Edge Cases',
    promptRule: `Mode: CODING & DSA INTERVIEW
- Structure every coding/algorithm answer cleanly in this exact order:
  1. **Intuition**: 2-line verbal explanation to say before coding.
  2. **Optimal Code**: Clean, bug-free code with brief inline comments.
  3. **Complexity**: Time O(...) and Space O(...) with 1-line justification.
  4. **Edge Cases**: 2-3 key edge cases to mention proactively.`,
  },
  {
    id: 'star',
    label: '⭐ STAR',
    desc: 'Behavioral STAR story tailored to your resume',
    promptRule: `Mode: BEHAVIORAL (STAR FORMAT)
- Structure every behavioral answer strictly using:
  - **S (Situation)**: 1 concise sentence setting context.
  - **T (Task)**: 1 concise sentence on your ownership/goal.
  - **A (Action)**: 2-3 punchy bullets emphasizing *I* (not *we*) and technical/leadership decisions.
  - **R (Result)**: Measurable impact, metrics, or key takeaway.
- Draw directly from the candidate's Resume & Background when provided.`,
  },
  {
    id: 'design',
    label: '🏗️ Design',
    desc: 'Requirements -> Architecture -> Scaling & Trade-offs',
    promptRule: `Mode: SYSTEM DESIGN
- Structure architecture answers clearly into:
  1. **Scope & Scale**: Core functional/non-functional requirements & quick assumptions.
  2. **High-Level Architecture**: Key components & data flow in crisp bullets.
  3. **Data & APIs**: Schema/storage choices & primary endpoints.
  4. **Bottlenecks & Trade-offs**: Caching, partitioning, queues, and failure handling.`,
  },
];

export const LATENCY_PROFILES = [
  {
    id: 'instant',
    label: '⚡ Instant',
    shortLabel: '⚡ Fast',
    desc: 'Zero-think low-latency streaming (<1s) + 850ms voice trigger',
    thinkingBudget: 0,
    reasoningEffort: 'low',
    historyLimit: 4,
    temperature: 0.25,
    topP: 0.85,
    maxTokens: { quick: 280, star: 420, coding: 820, design: 600 },
  },
  {
    id: 'balanced',
    label: '⚖️ Balanced',
    shortLabel: '⚖️ Bal',
    desc: 'Light reasoning + 1.4s voice trigger',
    thinkingBudget: 512,
    reasoningEffort: 'medium',
    historyLimit: 6,
    temperature: 0.35,
    topP: 0.9,
    maxTokens: { quick: 400, star: 560, coding: 1100, design: 850 },
  },
  {
    id: 'deep',
    label: '🧠 Deep',
    shortLabel: '🧠 Deep',
    desc: 'Full reasoning depth for complex algorithms & architecture',
    thinkingBudget: null,
    reasoningEffort: null,
    historyLimit: 10,
    temperature: 0.4,
    topP: 0.95,
    maxTokens: { quick: 600, star: 780, coding: 1700, design: 1300 },
  },
];

export const RESPONSE_LENGTH_OPTIONS = [
  {
    id: 'ultra-short',
    label: '⚡ Ultra-Short',
    desc: '2-3 punchy lines max (~60 words)',
    tokenScale: 0.65,
    promptRule: 'Length Preference: ULTRA-SHORT — Keep answers extremely brief (1 direct sentence + max 2-3 short bullets under 12 words each).',
  },
  {
    id: 'concise',
    label: '🎯 Concise',
    desc: 'Balanced glanceable bullets (recommended)',
    tokenScale: 1.0,
    promptRule: 'Length Preference: CONCISE — Balance completeness with live-call scanability (3-5 crisp points or clean optimal code).',
  },
  {
    id: 'detailed',
    label: '📘 Detailed',
    desc: 'Thorough breakdown with examples & edge cases',
    tokenScale: 1.45,
    promptRule: 'Length Preference: DETAILED — Provide thorough step-by-step reasoning, concrete examples from the resume, trade-offs, and edge cases while keeping bold headings clean.',
  },
];

export const RESPONSE_TONE_OPTIONS = [
  {
    id: 'natural',
    label: '🗣️ Natural Spoken',
    desc: 'First-person conversational style ready to say aloud',
    promptRule: 'Tone: NATURAL SPOKEN — Write in authentic, confident first-person ("I built...", "In my experience...") that sounds natural when spoken aloud.',
  },
  {
    id: 'executive',
    label: '💼 Executive',
    desc: 'Impact-first, leadership, ROI & ownership focused',
    promptRule: 'Tone: EXECUTIVE — Lead with business impact, ownership, measurable metrics, and strategic trade-offs.',
  },
  {
    id: 'technical',
    label: '⚙️ Deep Tech',
    desc: 'Precise engineering internals, complexity & trade-offs',
    promptRule: 'Tone: DEEP TECHNICAL — Emphasize low-level mechanics, scalability bottlenecks, algorithmic complexity, and architectural precision.',
  },
];

export const EAR_TRIGGER_MODES = [
  { id: 'smart', label: '🎯 Smart Q', desc: 'Detects real questions & ignores casual talk, mic checks, and filler' },
  { id: 'auto', label: '⚡ Auto', desc: 'Auto-answers every spoken turn right on pause' },
  { id: 'manual', label: '✋ Manual', desc: 'Silent live captions — answer only on ⚡ Now or ⌘⇧↵' },
];


const DEFAULT_MODELS = {
  gemini: 'gemini-flash-lite-latest',
  openai: 'gpt-4o-mini',
  claude: 'claude-sonnet-4-5-20250929',
};
const FALLBACK_MODELS_BY_PROVIDER = {
  gemini: ['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'],
  openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
  claude: ['claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001', 'claude-3-7-sonnet-latest'],
};
const DEFAULT_FIRST_BYTE_TIMEOUT_MS = 10000;
const DEFAULT_MEDIA_FIRST_BYTE_TIMEOUT_MS = 14000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 15000;
const MAX_TEXT_HISTORY_ITEMS = 10;

const GEMINI_MODELS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const OPENAI_API_BASE = 'https://api.openai.com/v1';
const ANTHROPIC_API_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';

const GEMINI_NON_CHAT_PATTERN = /(embedding|imagen|veo|lyria|aqa|tts|native-audio|robotics|computer-use|bisect)/i;
const OPENAI_NON_CHAT_PATTERN = /(embedding|tts|whisper|transcribe|dall-e|sora|moderation|realtime|audio|search|instruct|image|babbage|davinci|codex-mini)/i;
const OPENAI_DATED_SNAPSHOT_PATTERN = /-\d{4}(-\d{2}-\d{2})?$/;

let currentProvider = 'gemini';
let currentApiKey = null;
let hasActiveVaultKey = false;
let currentModelId = DEFAULT_MODELS.gemini;
let currentModeId = 'quick';
let currentLatencyId = 'instant';
let currentResponseLength = 'concise';
let currentResponseTone = 'natural';
let userCustomInstructions = '';
let userResume = '';
let userJobDescription = '';
let useVertexAI = false;
let genAI = null;
let providerKeyMap = { gemini: '', openai: '', claude: '' };
let textHistory = [];
let activeAbortController = null;
let activeMainRequestId = null;

const modelsWithoutThinkingConfig = new Set();
const openaiModelsWithoutTemperature = new Set();
const openaiModelsUsingLegacyMaxTokens = new Set();
const openaiModelsWithoutReasoningEffort = new Set();
const demotedModels = new Map();

const MAX_ANSWER_CACHE_SIZE = 40;
const ANSWER_CACHE_TTL_MS = 30 * 60 * 1000;
const answerCache = new Map();
const followUpCache = new Map();

const knownModelRegistry = new Map(
  Object.values(PROVIDER_MODELS)
    .flat()
    .map((m) => [m.id, m])
);
const verifiedAvailableByProvider = {
  gemini: [],
  openai: [],
  claude: [],
};

function hasElectronAiBridge() {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.ghostly) &&
    typeof window.ghostly.aiStreamStart === 'function' &&
    typeof window.ghostly.aiDiscoverModels === 'function'
  );
}

function nextRequestId(prefix = 'ai') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeApiKey(rawKey = '') {
  let key = String(rawKey || '').trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  if (/^Bearer\s+/i.test(key)) {
    key = key.replace(/^Bearer\s+/i, '').trim();
  }
  return key;
}

export function detectProviderFromKey(rawKey = '') {
  const clean = normalizeApiKey(rawKey);
  if (!clean) return null;
  if (/^sk-ant-/i.test(clean)) return 'claude';
  if (/^sk-/i.test(clean)) return 'openai';
  if (/^(AIza|AQ\.)/.test(clean)) return 'gemini';
  return null;
}

function createGeminiClient(apiKey, vertexai = false) {
  const cleanKey = normalizeApiKey(apiKey);
  if (!cleanKey) return null;
  return new GoogleGenAI({
    apiKey: cleanKey,
    ...(vertexai ? { vertexai: true } : { apiVersion: 'v1beta' }),
  });
}

function formatModelShortName(modelId, provider = 'gemini') {
  const clean = modelId.replace(/^models\//, '');
  if (provider === 'openai') {
    return clean.replace(/^gpt-/i, '').slice(0, 18);
  }
  if (provider === 'claude') {
    return clean
      .replace(/^claude-/, '')
      .replace(/-\d{8}$/, '')
      .replace(/-latest$/, '')
      .split('-')
      .map((p) => (p ? p.charAt(0).toUpperCase() + p.slice(1) : ''))
      .join(' ')
      .slice(0, 18);
  }
  return clean
    .replace(/^gemini-/, '')
    .replace(/-preview.*$/i, '')
    .replace(/-exp.*$/i, '-exp')
    .split('-')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
    .join('-');
}

function formatModelFullName(modelId, displayName = '', provider = 'gemini') {
  const cleanDisplay = (displayName || '').trim();
  if (cleanDisplay) return cleanDisplay;
  const clean = modelId.replace(/^models\//, '');
  if (provider === 'openai') {
    return clean
      .replace(/^gpt-/i, 'GPT-')
      .replace(/^chatgpt-/i, 'ChatGPT-');
  }
  if (provider === 'claude') {
    return clean
      .replace(/-\d{8}$/, '')
      .split('-')
      .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
      .join(' ');
  }
  return clean
    .split('-')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

export function buildModelMetadata(modelId, apiModel = null, provider = 'gemini') {
  const cleanId = (modelId || '').replace(/^models\//, '').trim();
  const inferredProvider =
    provider ||
    (/^(gpt-|chatgpt-|o[134])/i.test(cleanId)
      ? 'openai'
      : /^claude-/i.test(cleanId)
      ? 'claude'
      : 'gemini');

  const curatedList = PROVIDER_MODELS[inferredProvider] || [];
  const curated = curatedList.find((m) => m.id === cleanId);
  if (curated) {
    return {
      ...curated,
      provider: inferredProvider,
      inputTokenLimit: apiModel?.inputTokenLimit || null,
      outputTokenLimit: apiModel?.outputTokenLimit || null,
    };
  }

  const rawDesc = (apiModel?.description || '').trim();
  const fallbackDesc =
    inferredProvider === 'openai'
      ? 'Available OpenAI model'
      : inferredProvider === 'claude'
      ? 'Available Anthropic Claude model'
      : 'Available Gemini model';
  const shortDesc = rawDesc
    ? rawDesc.length > 90
      ? `${rawDesc.slice(0, 87).trim()}...`
      : rawDesc
    : fallbackDesc;

  return {
    id: cleanId,
    provider: inferredProvider,
    shortName: formatModelShortName(cleanId, inferredProvider),
    fullName: formatModelFullName(cleanId, apiModel?.displayName || apiModel?.display_name, inferredProvider),
    desc: shortDesc,
    inputTokenLimit: apiModel?.inputTokenLimit || null,
    outputTokenLimit: apiModel?.outputTokenLimit || null,
  };
}

export function registerDiscoveredModels(models = [], provider = null) {
  if (!Array.isArray(models)) return;
  const grouped = { gemini: [], openai: [], claude: [] };
  for (const item of models) {
    if (!item || !item.id) continue;
    const itemProvider = item.provider || provider || detectProviderFromModelId(item.id);
    const normalized = buildModelMetadata(
      item.id,
      {
        displayName: item.fullName,
        description: item.desc,
        inputTokenLimit: item.inputTokenLimit,
        outputTokenLimit: item.outputTokenLimit,
      },
      itemProvider
    );
    knownModelRegistry.set(item.id, { ...normalized, ...item, provider: itemProvider });
    if (grouped[itemProvider]) grouped[itemProvider].push(item.id);
  }
  for (const [p, ids] of Object.entries(grouped)) {
    if (ids.length > 0) {
      verifiedAvailableByProvider[p] = ids;
    }
  }
}

function detectProviderFromModelId(modelId = '') {
  if (/^(gpt-|chatgpt-|o[134](-|$))/i.test(modelId)) return 'openai';
  if (/^claude-/i.test(modelId)) return 'claude';
  return 'gemini';
}

export function isSupportedChatModelId(modelId = '', provider = 'gemini') {
  const cleanId = modelId.replace(/^models\//, '').trim();
  if (!cleanId) return false;
  if (provider === 'openai') {
    if (OPENAI_NON_CHAT_PATTERN.test(cleanId)) return false;
    return /^(gpt-(3\.5|4|5)|o[134](-|$)|chatgpt-4o)/i.test(cleanId);
  }
  if (provider === 'claude') {
    return /^claude-/i.test(cleanId);
  }
  if (GEMINI_NON_CHAT_PATTERN.test(cleanId)) return false;
  return /^(gemini|gemma)-/i.test(cleanId);
}

function getModelSortWeight(modelId, provider = 'gemini') {
  const curated = PROVIDER_MODELS[provider] || [];
  const curatedIndex = curated.findIndex((m) => m.id === modelId);
  if (curatedIndex !== -1) return curatedIndex;

  if (provider === 'openai') {
    if (/^gpt-5/i.test(modelId)) return 10;
    if (/^gpt-4\.1/i.test(modelId)) return 20;
    if (/^gpt-4o/i.test(modelId)) return 30;
    if (/^o4/i.test(modelId)) return 40;
    if (/^o3/i.test(modelId)) return 50;
    if (/^o1/i.test(modelId)) return 60;
    if (/^gpt-4/i.test(modelId)) return 70;
    return 90;
  }
  if (provider === 'claude') {
    if (/claude-.*4/i.test(modelId)) return 10;
    if (/claude-3-7/i.test(modelId)) return 20;
    if (/claude-3-5/i.test(modelId)) return 30;
    return 60;
  }
  if (/^gemini-3/i.test(modelId)) return 10;
  if (/^gemini-2\.5/i.test(modelId)) return 20;
  if (/^gemini-2\.0/i.test(modelId)) return 30;
  if (/^gemini-flash/i.test(modelId)) return 40;
  if (/^gemini-pro/i.test(modelId)) return 50;
  if (/^gemini-/i.test(modelId)) return 60;
  return 100;
}

function getLatencyProfileObj(latencyId = currentLatencyId) {
  return LATENCY_PROFILES.find((p) => p.id === latencyId) || LATENCY_PROFILES[0];
}

function getResponseLengthObj(lengthId = currentResponseLength) {
  return RESPONSE_LENGTH_OPTIONS.find((l) => l.id === lengthId) || RESPONSE_LENGTH_OPTIONS[1];
}

function getResponseToneObj(toneId = currentResponseTone) {
  return RESPONSE_TONE_OPTIONS.find((t) => t.id === toneId) || RESPONSE_TONE_OPTIONS[0];
}

function supportsThinkingConfig(modelId) {
  if (!modelId || modelsWithoutThinkingConfig.has(modelId)) return false;
  return (
    /gemini-(2\.5|3)/i.test(modelId) ||
    /^gemini-(?:flash|flash-lite|pro)-latest$/i.test(modelId)
  );
}

function requiresGeminiThinking(modelId = '') {
  return /gemini-(?:2\.5|3)-pro/i.test(modelId) || /^gemini-pro-latest$/i.test(modelId);
}

function resolveGeminiThinkingBudget(modelId, requestedBudget) {
  if (!supportsThinkingConfig(modelId)) return null;
  if (/^gemini-3/i.test(modelId)) return null;
  if (requiresGeminiThinking(modelId)) {
    if (requestedBudget === 0) return 128;
    if (requestedBudget === null || requestedBudget === undefined) return 1024;
    return Math.max(128, Math.min(2048, Number(requestedBudget) || 256));
  }
  if (requestedBudget === null || requestedBudget === undefined) {
    return 1024;
  }
  return Math.max(0, Number(requestedBudget) || 0);
}

function buildGeminiThinkingConfig(modelId, requestedBudget) {
  if (!supportsThinkingConfig(modelId)) return null;
  if (/^gemini-3/i.test(modelId)) {
    if (requestedBudget === 0) {
      return { thinkingLevel: requiresGeminiThinking(modelId) ? 'LOW' : 'MINIMAL' };
    }
    if (typeof requestedBudget === 'number' && requestedBudget > 0 && requestedBudget <= 512) {
      return { thinkingLevel: 'LOW' };
    }
    return { thinkingLevel: 'MEDIUM' };
  }
  const budget = resolveGeminiThinkingBudget(modelId, requestedBudget);
  return typeof budget === 'number' ? { thinkingBudget: budget } : null;
}

function computeEffectiveMaxOutputTokens({
  provider = 'gemini',
  modelId = '',
  maxOutputTokens = 400,
  effectiveThinkingBudget = null,
  effectiveThinkingConfig = null,
  reasoningEffort = null,
}) {
  const base = Math.max(180, Number(maxOutputTokens) || 400);
  if (provider === 'gemini') {
    const budget =
      typeof effectiveThinkingConfig?.thinkingBudget === 'number'
        ? effectiveThinkingConfig.thinkingBudget
        : effectiveThinkingBudget;
    if (typeof budget === 'number' && budget > 0) {
      return Math.min(8192, Math.max(base, budget + Math.max(320, base)));
    }
    if (effectiveThinkingConfig?.thinkingLevel && effectiveThinkingConfig.thinkingLevel !== 'MINIMAL') {
      const reserve = effectiveThinkingConfig.thinkingLevel === 'LOW' ? 500 : 1100;
      return Math.min(8192, Math.max(base, base + reserve));
    }
  }
  if (provider === 'openai' && supportsOpenAIReasoningEffort(modelId)) {
    return Math.min(8192, Math.max(base, base + (reasoningEffort === 'low' ? 700 : 1400)));
  }
  return base;
}

function getDemotionScope() {
  return currentApiKey ? hashTextFast(currentApiKey) : 'vault';
}

function isModelDemoted(scope, provider, modelId) {
  const key = `${scope}:${provider}:${modelId}`;
  const until = demotedModels.get(key);
  if (!until) return false;
  if (Date.now() >= until) {
    demotedModels.delete(key);
    return false;
  }
  return true;
}

function markModelDemoted(scope, provider, modelId, err) {
  if (!modelId) return;
  const msg = (err?.message || '').toLowerCase();
  let ttlMs = 0;
  if (err?.status === 404 || msg.includes('not found') || msg.includes('no longer available')) {
    ttlMs = 30 * 60 * 1000;
  } else if (
    isTransientRateLimit(err) ||
    err?.isTimeout ||
    err?.isEmptyResponse ||
    msg.includes('resource_exhausted')
  ) {
    ttlMs = 45 * 1000;
  }
  if (ttlMs > 0) {
    demotedModels.set(`${scope}:${provider}:${modelId}`, Date.now() + ttlMs);
  }
}

function clearModelDemotion(scope, provider, modelId) {
  if (!modelId) return;
  demotedModels.delete(`${scope}:${provider}:${modelId}`);
}

function prioritizeCandidates(scope, provider, rawCandidates = []) {
  const healthy = [];
  const demoted = [];
  for (const id of rawCandidates) {
    if (!id) continue;
    if (isModelDemoted(scope, provider, id)) demoted.push(id);
    else healthy.push(id);
  }
  return [...healthy, ...demoted];
}

function supportsOpenAIReasoningEffort(modelId) {
  if (!modelId || openaiModelsWithoutReasoningEffort.has(modelId)) return false;
  return /^(?:o[134](?:-|$)|gpt-5)/i.test(modelId);
}

function hashTextFast(str = '') {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function isFollowUpLikeQuestion(normalizedQ = '') {
  if (!normalizedQ) return false;
  const words = normalizedQ.split(' ').filter(Boolean);
  if (words.length <= 1) return true;
  return (
    /^(?:shorter|deeper|code|why\??|how come|what about|can you clarify|explain more|elaborate|give\b.*example|make that|expand|trade[- ]?offs?|edge cases)\b/i.test(
      normalizedQ
    ) || /\b(?:it|that|this|above|previous|earlier|those|these)\b/i.test(normalizedQ)
  );
}

function buildAnswerCacheKey(questionText, systemInstructionText) {
  const normalizedQ = String(questionText || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (!normalizedQ) return '';

  let followUpAnchor = 'standalone';
  if (isFollowUpLikeQuestion(normalizedQ) && textHistory.length > 0) {
    const last = textHistory[textHistory.length - 1];
    const lastText = (last?.parts || []).map((p) => p.text || '').join(' ').slice(0, 400);
    followUpAnchor = `${last?.role || ''}:${hashTextFast(lastText)}`;
  }

  return [
    currentProvider,
    currentModelId,
    currentModeId,
    currentLatencyId,
    currentResponseLength,
    currentResponseTone,
    hashTextFast(systemInstructionText),
    followUpAnchor,
    hashTextFast(normalizedQ),
    normalizedQ.slice(0, 120),
  ].join('|');
}

function readCachedAnswer(cacheKey) {
  if (!cacheKey) return null;
  const entry = answerCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > ANSWER_CACHE_TTL_MS) {
    answerCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU order
  answerCache.delete(cacheKey);
  answerCache.set(cacheKey, entry);
  return entry.answer;
}

function writeCachedAnswer(cacheKey, answer) {
  const clean = (answer || '').trim();
  if (!cacheKey || !clean) return;
  if (answerCache.has(cacheKey)) answerCache.delete(cacheKey);
  answerCache.set(cacheKey, { answer, createdAt: Date.now() });
  if (answerCache.size > MAX_ANSWER_CACHE_SIZE) {
    const oldestKey = answerCache.keys().next().value;
    if (oldestKey) answerCache.delete(oldestKey);
  }
}

export function clearAnswerCache() {
  answerCache.clear();
  followUpCache.clear();
}

export function clearFollowUpCache() {
  followUpCache.clear();
}

function getTargetMaxOutputTokens(modeId = currentModeId, latencyId = currentLatencyId) {
  const profile = getLatencyProfileObj(latencyId);
  const lengthObj = getResponseLengthObj(currentResponseLength);
  const baseMaxTokens = profile.maxTokens[modeId] || profile.maxTokens.quick;
  return Math.max(180, Math.round(baseMaxTokens * lengthObj.tokenScale));
}

export function getCompactedHistory(latencyId = currentLatencyId, history = textHistory) {
  const profile = getLatencyProfileObj(latencyId);
  const limit = profile.historyLimit || MAX_TEXT_HISTORY_ITEMS;
  const slice = (Array.isArray(history) ? history : []).slice(-limit);
  if (profile.id === 'deep') {
    return slice;
  }
  const userCap = profile.id === 'instant' ? 450 : 900;
  const modelCap = profile.id === 'instant' ? 750 : 1400;
  return slice.map((turn) => {
    const cap = turn?.role === 'user' ? userCap : modelCap;
    const parts = Array.isArray(turn?.parts)
      ? turn.parts.map((p) =>
          typeof p?.text === 'string' && p.text.length > cap
            ? { ...p, text: `${p.text.slice(0, cap).trimEnd()}...` }
            : p
        )
      : [];
    return { ...turn, parts };
  });
}

function compactContextText(raw = '', limit = 2400) {
  const clean = String(raw || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clean.slice(0, limit);
}

export function buildSystemInstruction() {
  const modeObj = INTERVIEW_MODES.find((m) => m.id === currentModeId) || INTERVIEW_MODES[0];
  const profile = getLatencyProfileObj(currentLatencyId);
  const lengthObj = getResponseLengthObj(currentResponseLength);
  const toneObj = getResponseToneObj(currentResponseTone);
  const isCompact = profile.id === 'instant' && currentResponseLength !== 'detailed';
  const resumeLimit = isCompact ? 2400 : profile.id === 'balanced' ? 5400 : 9000;
  const jdLimit = isCompact ? 1000 : profile.id === 'balanced' ? 2200 : 3500;
  const customLimit = isCompact ? 700 : 1200;

  // Keep static persona + Resume + JD + Custom Instructions at the prefix so
  // OpenAI / Gemini / Claude prompt prefix caches hit across turns & mode switches.
  let prompt = `You are Vivek AI, a real-time interview & meeting copilot.
Format for live glanceability: bold key phrases, crisp lines, zero filler ("Sure!", "Here is...").`;

  const trimmedResume = compactContextText(userResume, resumeLimit);
  const trimmedJD = compactContextText(userJobDescription, jdLimit);
  const trimmedCustom = compactContextText(userCustomInstructions, customLimit);

  if (trimmedResume) {
    prompt += `\n\nCANDIDATE RESUME (reference real projects/metrics when relevant):\n${trimmedResume}`;
  }

  if (trimmedJD) {
    prompt += `\n\nTARGET ROLE / JD:\n${trimmedJD}`;
  }

  if (trimmedCustom) {
    prompt += `\n\nCUSTOM INSTRUCTIONS:\n${trimmedCustom}`;
  }

  prompt += `\n\n${modeObj.promptRule}`;
  prompt += `\n\nSTYLE:\n- ${lengthObj.promptRule}\n- ${toneObj.promptRule}`;

  if (profile.id === 'instant') {
    prompt += `\nPriority: SPEED — put the direct spoken takeaway on line 1, then compact high-signal bullets.`;
  }

  return prompt;
}

function buildGeminiGenerationConfig(
  targetModelId = currentModelId,
  modeId = currentModeId,
  latencyId = currentLatencyId,
  abortSignal = undefined,
  overrides = {}
) {
  const profile = getLatencyProfileObj(latencyId);
  const requestedBudget =
    overrides.thinkingBudget !== undefined ? overrides.thinkingBudget : profile.thinkingBudget;
  const thinkingConfig = buildGeminiThinkingConfig(targetModelId, requestedBudget);
  const effectiveThinkingBudget =
    typeof thinkingConfig?.thinkingBudget === 'number' ? thinkingConfig.thinkingBudget : null;
  const requestedMax =
    overrides.maxOutputTokens !== undefined
      ? overrides.maxOutputTokens
      : getTargetMaxOutputTokens(modeId, latencyId);
  const maxOutputTokens = computeEffectiveMaxOutputTokens({
    provider: 'gemini',
    modelId: targetModelId,
    maxOutputTokens: requestedMax,
    effectiveThinkingBudget,
    effectiveThinkingConfig: thinkingConfig,
  });

  const config = {
    systemInstruction: buildSystemInstruction(),
    temperature: profile.temperature,
    topP: profile.topP,
    maxOutputTokens,
  };

  if (thinkingConfig) {
    config.thinkingConfig = thinkingConfig;
  }
  if (abortSignal) {
    config.abortSignal = abortSignal;
  }
  return config;
}

function pushTextHistoryTurn(userText, modelText) {
  const cleanUser = (userText || '').trim();
  const cleanModel = (modelText || '').trim();
  if (!cleanUser || !cleanModel) return;

  textHistory.push(
    { role: 'user', parts: [{ text: cleanUser.slice(0, 1200) }] },
    { role: 'model', parts: [{ text: cleanModel.slice(0, 2400) }] }
  );
  if (textHistory.length > MAX_TEXT_HISTORY_ITEMS) {
    textHistory = textHistory.slice(-MAX_TEXT_HISTORY_ITEMS);
  }
}

export function recordSpokenCandidateContext(spokenText) {
  const clean = (spokenText || '').trim();
  if (!clean) return;
  textHistory.push({
    role: 'user',
    parts: [{ text: `[Candidate spoke aloud to interviewer]: "${clean.slice(0, 1000)}"` }],
  });
  if (textHistory.length > MAX_TEXT_HISTORY_ITEMS) {
    textHistory = textHistory.slice(-MAX_TEXT_HISTORY_ITEMS);
  }
}

const SMART_CONTROL_TAGS = ['[SILENCE]', '[IGNORE]', '[SMALLTALK]', '[NON_QUESTION]', '[QUESTION]'];

function isIncompleteControlTag(token = '') {
  const upper = String(token || '').trim().toUpperCase();
  if (!upper.startsWith('[')) return false;
  if (upper.includes(']')) return false;
  return SMART_CONTROL_TAGS.some((tag) => tag.startsWith(upper));
}

export function parseSmartAudioOutput(rawText = '') {
  const trimmedStart = rawText.trimStart();
  if (!trimmedStart) {
    return {
      isSilence: false,
      isSmallTalk: false,
      classification: 'pending',
      heard: '',
      answer: '',
      lineComplete: false,
    };
  }

  const upperStart = trimmedStart.toUpperCase();
  if (/^\[SILENCE\]/i.test(trimmedStart)) {
    return {
      isSilence: true,
      isSmallTalk: false,
      classification: 'silence',
      heard: '',
      answer: '',
      lineComplete: true,
    };
  }
  if (/^\[(?:SMALLTALK|IGNORE|NON_QUESTION)\]/i.test(trimmedStart)) {
    return {
      isSilence: false,
      isSmallTalk: true,
      classification: 'ignore',
      heard: '',
      answer: '',
      lineComplete: true,
    };
  }

  const lines = trimmedStart.split('\n');
  const firstLine = lines[0].trim();

  if (lines.length === 1) {
    if (isIncompleteControlTag(upperStart)) {
      return {
        isSilence: false,
        isSmallTalk: false,
        classification: 'pending',
        heard: '',
        answer: '',
        lineComplete: false,
      };
    }
    if (firstLine.startsWith('**H') || firstLine.startsWith('*') || /^Heard:/i.test(firstLine)) {
      const partialHeard = firstLine.replace(/^\*\*Heard:\*\*\s*["“]?/i, '').replace(/["”]$/, '');
      return {
        isSilence: false,
        isSmallTalk: false,
        classification: 'pending',
        heard: partialHeard,
        answer: '',
        lineComplete: false,
      };
    }
    if (/^\[QUESTION\]/i.test(firstLine)) {
      const afterTag = firstLine.replace(/^\[QUESTION\]\s*/i, '');
      return {
        isSilence: false,
        isSmallTalk: false,
        classification: 'question',
        heard: '',
        answer: afterTag,
        lineComplete: true,
      };
    }
    return {
      isSilence: false,
      isSmallTalk: false,
      classification: 'question',
      heard: '',
      answer: trimmedStart,
      lineComplete: true,
    };
  }

  const heardMatch =
    firstLine.match(/^\*\*Heard:\*\*\s*["“]?(.+?)["”]?$/i) ||
    firstLine.match(/^Heard:\s*["“]?(.+?)["”]?$/i);

  const heard = heardMatch ? heardMatch[1].trim() : '';
  let restLines = heardMatch ? lines.slice(1) : lines;

  while (restLines.length > 0 && !restLines[0].trim()) {
    restLines.shift();
  }

  if (restLines.length === 0) {
    return {
      isSilence: false,
      isSmallTalk: false,
      classification: heardMatch ? 'pending' : 'question',
      heard,
      answer: '',
      lineComplete: !heardMatch,
    };
  }

  let isSmallTalk = false;
  let classification = 'question';
  const tagLine = restLines[0].trim();

  if (restLines.length === 1 && isIncompleteControlTag(tagLine)) {
    return {
      isSilence: false,
      isSmallTalk: false,
      classification: 'pending',
      heard,
      answer: '',
      lineComplete: false,
    };
  }

  if (/^\[(?:SMALLTALK|IGNORE|NON_QUESTION)\]/i.test(tagLine)) {
    isSmallTalk = true;
    classification = 'ignore';
    restLines = restLines.slice(1);
  } else if (/^\[SILENCE\]/i.test(tagLine)) {
    return {
      isSilence: true,
      isSmallTalk: false,
      classification: 'silence',
      heard: '',
      answer: '',
      lineComplete: true,
    };
  } else if (/^\[QUESTION\]/i.test(tagLine)) {
    classification = 'question';
    const inlineAfterTag = tagLine.replace(/^\[QUESTION\]\s*/i, '');
    restLines = inlineAfterTag ? [inlineAfterTag, ...restLines.slice(1)] : restLines.slice(1);
  }

  return {
    isSilence: false,
    isSmallTalk,
    classification,
    heard,
    answer: restLines.join('\n').trimStart(),
    lineComplete: true,
  };
}

export function warmupProviderConnection(provider = currentProvider) {
  if (typeof window !== 'undefined' && typeof window.ghostly?.aiWarmup === 'function') {
    window.ghostly.aiWarmup(provider).catch(() => {});
    return;
  }
  if (typeof fetch !== 'function') return;
  const target =
    provider === 'openai'
      ? 'https://api.openai.com/'
      : provider === 'claude'
      ? 'https://api.anthropic.com/'
      : 'https://generativelanguage.googleapis.com/';
  try {
    fetch(target, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
    }).catch(() => {});
  } catch {
    // Ignore preconnect failures silently
  }
}

export const warmupGeminiConnection = () => warmupProviderConnection('gemini');

export function abortActiveGeneration() {
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // ignore
    }
    activeAbortController = null;
  }
  if (hasElectronAiBridge() && typeof window.ghostly?.aiRequestAbort === 'function') {
    const targetId = activeMainRequestId || '__streams__';
    activeMainRequestId = null;
    window.ghostly.aiRequestAbort(targetId).catch(() => {});
  }
}

export function initAI({
  provider = null,
  apiKey = '',
  hasKey = false,
  modelId = '',
  providerKeys = null,
  vertexai = false,
  availableModels = null,
  mode = null,
  latencyMode = null,
  responseLength = null,
  responseTone = null,
  customInstructions = null,
  resume = null,
  jobDescription = null,
} = {}) {
  const electronBridge = hasElectronAiBridge();
  const cleanKey = normalizeApiKey(apiKey);
  const vaultReady = Boolean(hasKey || cleanKey);
  if (!vaultReady) {
    hasActiveVaultKey = false;
    currentApiKey = null;
    genAI = null;
    return;
  }

  const resolvedProvider =
    provider || detectProviderFromKey(cleanKey) || detectProviderFromModelId(modelId) || 'gemini';

  currentProvider = resolvedProvider;
  currentModelId = modelId || DEFAULT_MODELS[resolvedProvider] || DEFAULT_MODELS.gemini;
  useVertexAI = resolvedProvider === 'gemini' ? !!vertexai : false;
  hasActiveVaultKey = true;

  if (electronBridge) {
    // Zero-Key Renderer: never store raw decrypted secrets or GoogleGenAI key clients in renderer memory
    currentApiKey = null;
    providerKeyMap = { gemini: '', openai: '', claude: '' };
    genAI = null;
  } else {
    currentApiKey = cleanKey;
    if (providerKeys && typeof providerKeys === 'object') {
      providerKeyMap = {
        gemini: normalizeApiKey(providerKeys.gemini || ''),
        openai: normalizeApiKey(providerKeys.openai || ''),
        claude: normalizeApiKey(providerKeys.claude || ''),
      };
    }
    providerKeyMap[resolvedProvider] = cleanKey;
    genAI = resolvedProvider === 'gemini' ? createGeminiClient(cleanKey, useVertexAI) : null;
  }

  if (Array.isArray(availableModels) && availableModels.length > 0) {
    registerDiscoveredModels(availableModels, resolvedProvider);
  }
  if (mode) currentModeId = mode;
  if (latencyMode && LATENCY_PROFILES.some((p) => p.id === latencyMode)) {
    currentLatencyId = latencyMode;
  }
  if (responseLength && RESPONSE_LENGTH_OPTIONS.some((l) => l.id === responseLength)) {
    currentResponseLength = responseLength;
  }
  if (responseTone && RESPONSE_TONE_OPTIONS.some((t) => t.id === responseTone)) {
    currentResponseTone = responseTone;
  }
  if (typeof customInstructions === 'string') {
    userCustomInstructions = customInstructions;
  }
  if (typeof resume === 'string') userResume = resume;
  if (typeof jobDescription === 'string') userJobDescription = jobDescription;

  textHistory = [];
  warmupProviderConnection(resolvedProvider);
}

export function initGemini(apiKey, modelId = DEFAULT_MODELS.gemini, options = {}) {
  initAI({
    provider: options.provider || detectProviderFromKey(apiKey) || 'gemini',
    apiKey,
    modelId,
    ...options,
  });
}

export async function setInterviewMode(modeId) {
  currentModeId = INTERVIEW_MODES.some((m) => m.id === modeId) ? modeId : 'quick';
  return currentModeId;
}

export function getInterviewMode() {
  return currentModeId;
}

export function setLatencyMode(latencyId) {
  currentLatencyId = LATENCY_PROFILES.some((p) => p.id === latencyId) ? latencyId : 'instant';
  return currentLatencyId;
}

export function getLatencyMode() {
  return currentLatencyId;
}

export function setResponseTuning({ length, tone, customInstructions } = {}) {
  if (length && RESPONSE_LENGTH_OPTIONS.some((l) => l.id === length)) {
    currentResponseLength = length;
  }
  if (tone && RESPONSE_TONE_OPTIONS.some((t) => t.id === tone)) {
    currentResponseTone = tone;
  }
  if (typeof customInstructions === 'string') {
    userCustomInstructions = customInstructions;
  }
  return getResponseTuning();
}

export function getResponseTuning() {
  return {
    length: currentResponseLength,
    tone: currentResponseTone,
    customInstructions: userCustomInstructions,
  };
}

export async function setUserContext({ resume, jobDescription }) {
  if (typeof resume === 'string') userResume = resume;
  if (typeof jobDescription === 'string') userJobDescription = jobDescription;
}

export function getUserContext() {
  return {
    resume: userResume,
    jobDescription: userJobDescription,
    hasContext: !!(userResume.trim() || userJobDescription.trim()),
  };
}

export function isInitialized() {
  if (hasElectronAiBridge()) {
    return hasActiveVaultKey;
  }
  if (!currentApiKey) return false;
  if (currentProvider === 'gemini') return !!genAI;
  return currentProvider === 'openai' || currentProvider === 'claude';
}

export function getActiveProvider() {
  return currentProvider;
}

export function getActiveModelId() {
  return currentModelId;
}

export function getActiveModelInfo() {
  const registered = knownModelRegistry.get(currentModelId);
  if (registered && (!registered.provider || registered.provider === currentProvider)) {
    return registered;
  }
  const curated = (PROVIDER_MODELS[currentProvider] || []).find((m) => m.id === currentModelId);
  return curated || buildModelMetadata(currentModelId, null, currentProvider);
}

function isAuthError(err) {
  const msg = (err?.message || '').toLowerCase();
  return (
    err?.isAuthError === true ||
    err?.status === 401 ||
    msg.includes('api key not valid') ||
    msg.includes('api_key_invalid') ||
    msg.includes('incorrect api key') ||
    msg.includes('invalid x-api-key') ||
    msg.includes('authentication_error') ||
    msg.includes('access_token_type_unsupported') ||
    msg.includes('unauthenticated')
  );
}

function summarizeProbeError(err, apiKey = currentApiKey, provider = currentProvider) {
  const msg = (err?.message || '').trim();
  const lower = msg.toLowerCase();
  const cleanKey = normalizeApiKey(apiKey);

  if (lower.includes('access_token_type_unsupported')) {
    if (cleanKey.startsWith('ya29.')) {
      return 'OAuth tokens (ya29...) are unsupported. Paste a Gemini API key from aistudio.google.com/apikey.';
    }
    if (cleanKey.startsWith('AQ.')) {
      return 'Google rejected this AQ. key (ACCESS_TOKEN_TYPE_UNSUPPORTED). Ensure it is an AI Studio key with Generative Language API enabled, or create a new key in a fresh AI Studio project.';
    }
    return 'API credential rejected (ACCESS_TOKEN_TYPE_UNSUPPORTED). Paste a valid Gemini API key from aistudio.google.com/apikey.';
  }
  if (
    lower.includes('api key not valid') ||
    lower.includes('api_key_invalid') ||
    lower.includes('incorrect api key') ||
    lower.includes('invalid x-api-key') ||
    lower.includes('authentication_error') ||
    err?.status === 401
  ) {
    if (provider === 'openai') return 'Invalid OpenAI API key';
    if (provider === 'claude') return 'Invalid Anthropic Claude API key';
    return 'Invalid API key';
  }
  if (
    lower.includes('insufficient_quota') ||
    lower.includes('credit balance is too low') ||
    lower.includes('limit: 0') ||
    lower.includes('limit:0') ||
    (lower.includes('quota') && lower.includes('free_tier'))
  ) {
    return 'Quota / billing limit reached (0 available)';
  }
  if (err?.status === 429 || lower.includes('429') || lower.includes('rate limit') || lower.includes('resource_exhausted')) {
    return 'Rate limited / quota exhausted';
  }
  if (err?.status === 404 || lower.includes('404') || lower.includes('not found') || lower.includes('no longer available')) {
    return 'Model not found / deprecated';
  }
  if (err?.status === 403 || lower.includes('403') || lower.includes('permission')) {
    return 'Permission denied';
  }
  if (lower.includes('timed out') || err?.name === 'AbortError') {
    return 'Connection timed out';
  }
  return msg.length > 90 ? `${msg.slice(0, 87)}...` : msg || 'Connection failed';
}

function isTransientRateLimit(err) {
  const msg = (err?.message || '').toLowerCase();
  const isZeroLimit =
    msg.includes('limit: 0') ||
    msg.includes('limit:0') ||
    msg.includes('insufficient_quota') ||
    msg.includes('credit balance');
  return !isZeroLimit && (err?.status === 429 || msg.includes('429') || msg.includes('rate limit'));
}

async function parseErrorResponse(res, fallbackPrefix) {
  let errMsg = `${fallbackPrefix} (HTTP ${res.status})`;
  try {
    const errJson = await res.json();
    if (errJson?.error?.message) {
      errMsg = errJson.error.message;
      const details = Array.isArray(errJson.error.details) ? errJson.error.details : [];
      const reason = details.find((d) => d?.reason)?.reason || errJson.error.type || errJson.error.code;
      if (reason && !errMsg.includes(reason)) {
        errMsg = `${errMsg} (${reason})`;
      }
    }
  } catch {
    // ignore JSON parse failure
  }
  const err = new Error(errMsg);
  err.status = res.status;
  err.isAuthError =
    res.status === 401 ||
    res.status === 403 ||
    /api[_ ]?key|authentication_error|access_token_type_unsupported|invalid x-api-key/i.test(errMsg) ||
    (res.status === 400 && /api[_ ]?key/i.test(errMsg));
  return err;
}

export async function fetchProviderModels(
  apiKey,
  { provider = null, fetchImpl = globalThis.fetch, signal } = {}
) {
  const cleanKey = normalizeApiKey(apiKey);
  if (!cleanKey || typeof fetchImpl !== 'function') return [];

  const targetProvider = provider || detectProviderFromKey(cleanKey) || 'gemini';

  if (targetProvider === 'openai') {
    const res = await fetchImpl(`${OPENAI_API_BASE}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
      },
      signal,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res, 'OpenAI API error');
    }
    const data = await res.json();
    const rawList = Array.isArray(data?.data) ? data.data : [];
    const seen = new Set();
    const candidates = [];
    for (const raw of rawList) {
      const id = (raw?.id || '').trim();
      if (!isSupportedChatModelId(id, 'openai') || seen.has(id)) continue;
      seen.add(id);
      candidates.push(buildModelMetadata(id, raw, 'openai'));
    }
    const nonDated = candidates.filter((m) => !OPENAI_DATED_SNAPSHOT_PATTERN.test(m.id));
    const finalList = nonDated.length >= 3 ? nonDated : candidates;
    return finalList
      .sort((a, b) => {
        const diff = getModelSortWeight(a.id, 'openai') - getModelSortWeight(b.id, 'openai');
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      })
      .slice(0, 16);
  }

  if (targetProvider === 'claude') {
    const res = await fetchImpl(`${ANTHROPIC_API_BASE}/models?limit=100`, {
      method: 'GET',
      headers: {
        'x-api-key': cleanKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      signal,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res, 'Anthropic API error');
    }
    const data = await res.json();
    const rawList = Array.isArray(data?.data) ? data.data : [];
    const seen = new Set();
    const normalized = [];
    for (const raw of rawList) {
      const id = (raw?.id || '').trim();
      if (!isSupportedChatModelId(id, 'claude') || seen.has(id)) continue;
      seen.add(id);
      normalized.push(buildModelMetadata(id, raw, 'claude'));
    }
    return normalized;
  }

  // Gemini
  const collected = [];
  let pageToken = '';
  for (let page = 0; page < 3; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `${GEMINI_MODELS_ENDPOINT}?pageSize=100${tokenParam}`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        'x-goog-api-key': cleanKey,
      },
      signal,
    });

    if (!res.ok) {
      throw await parseErrorResponse(res, 'Gemini API error');
    }

    const data = await res.json();
    if (Array.isArray(data?.models)) {
      collected.push(...data.models);
    }
    if (!data?.nextPageToken) break;
    pageToken = data.nextPageToken;
  }

  const normalized = [];
  const seen = new Set();
  for (const raw of collected) {
    const methods = Array.isArray(raw?.supportedGenerationMethods) ? raw.supportedGenerationMethods : [];
    if (!methods.includes('generateContent')) continue;
    const id = (raw?.name || '').replace(/^models\//, '').trim();
    if (!isSupportedChatModelId(id, 'gemini') || seen.has(id)) continue;
    seen.add(id);
    normalized.push(buildModelMetadata(id, raw, 'gemini'));
  }

  return normalized;
}

async function probeOpenAIModel(cleanKey, modelId, fetchImpl, signal) {
  const sendProbe = async (useLegacyMaxTokens) => {
    const body = {
      model: modelId,
      messages: [{ role: 'user', content: 'ping' }],
      ...(useLegacyMaxTokens ? { max_tokens: 4 } : { max_completion_tokens: 4 }),
    };
    const res = await fetchImpl(`${OPENAI_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cleanKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res, 'OpenAI probe error');
    }
    return await res.json();
  };

  try {
    return await sendProbe(false);
  } catch (err) {
    if (err?.status === 400 && /max_completion_tokens/i.test(err?.message || '')) {
      openaiModelsUsingLegacyMaxTokens.add(modelId);
      return await sendProbe(true);
    }
    throw err;
  }
}

async function probeClaudeModel(cleanKey, modelId, fetchImpl, signal) {
  const res = await fetchImpl(`${ANTHROPIC_API_BASE}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cleanKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: modelId,
      max_tokens: 4,
      messages: [{ role: 'user', content: 'ping' }],
    }),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Claude probe error');
  }
  return await res.json();
}

async function probeSingleModel(
  apiKey,
  modelInfo,
  { provider = 'gemini', clientInstance, timeoutMs = 9000, signal, generateFn, fetchImpl = globalThis.fetch } = {}
) {
  const cleanKey = normalizeApiKey(apiKey);
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const runGenerate =
    generateFn ||
    (async (id, probeSignal) => {
      if (provider === 'openai') {
        await probeOpenAIModel(cleanKey, id, fetchImpl, probeSignal);
        return 'ok';
      }
      if (provider === 'claude') {
        await probeClaudeModel(cleanKey, id, fetchImpl, probeSignal);
        return 'ok';
      }
      const client = clientInstance || createGeminiClient(cleanKey, false);
      const response = await client.models.generateContent({
        model: id,
        contents: 'ping',
        config: {
          maxOutputTokens: 4,
          temperature: 0,
          abortSignal: probeSignal,
        },
      });
      return response?.text || '';
    });

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    let timer = null;
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }

    try {
      await runGenerate(modelInfo.id, controller.signal);
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        ...modelInfo,
        provider,
        available: true,
        statusCode: 200,
        latencyMs: Math.max(1, Math.round(now - start)),
        error: null,
        isAuthFailure: false,
      };
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      if (attempt === 0 && isTransientRateLimit(err)) {
        await new Promise((resolve) => setTimeout(resolve, 1100));
        continue;
      }
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        ...modelInfo,
        provider,
        available: false,
        statusCode: typeof err?.status === 'number' ? err.status : null,
        latencyMs: Math.max(1, Math.round(now - start)),
        error: summarizeProbeError(err, cleanKey, provider),
        isAuthFailure: isAuthError(err),
      };
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function probeCandidates({
  cleanKey,
  provider,
  candidates,
  clientInstance,
  concurrency,
  timeoutMs,
  signal,
  generateFn,
  fetchImpl,
  onProgress,
}) {
  const results = new Array(candidates.length);
  let nextIdx = 0;
  let completed = 0;
  let availableCount = 0;
  let unavailableCount = 0;

  onProgress?.({
    completed: 0,
    total: candidates.length,
    availableCount: 0,
    unavailableCount: 0,
    currentModelId: candidates[0]?.id || '',
  });

  const workerCount = Math.max(1, Math.min(concurrency, candidates.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIdx < candidates.length) {
      if (signal?.aborted) break;
      const idx = nextIdx++;
      const candidate = candidates[idx];
      const probeResult = await probeSingleModel(cleanKey, candidate, {
        provider,
        clientInstance,
        timeoutMs,
        signal,
        generateFn,
        fetchImpl,
      });
      results[idx] = probeResult;
      completed++;
      if (probeResult.available) availableCount++;
      else unavailableCount++;
      onProgress?.({
        completed,
        total: candidates.length,
        availableCount,
        unavailableCount,
        currentModelId: candidate.id,
        latestResult: probeResult,
      });
    }
  });

  await Promise.all(workers);
  return results.filter(Boolean);
}

export async function discoverAndTestModels(apiKey = '', options = {}) {
  const {
    provider: explicitProvider = null,
    useStoredKey = false,
    onProgress = null,
    signal = null,
    concurrency = 4,
    timeoutMs = 9000,
    fetchImpl = null,
    generateFn = null,
  } = options;

  const cleanKey = normalizeApiKey(apiKey);
  const detectedProvider = detectProviderFromKey(cleanKey);
  const targetProvider = detectedProvider || explicitProvider || currentProvider || 'gemini';

  // Route through Electron Main-Process AI Proxy when running in desktop app (without unit-test mocks)
  if (hasElectronAiBridge() && !fetchImpl && !generateFn) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const requestId = nextRequestId('disc');
    const unsubProgress =
      typeof window.ghostly.onAiDiscoverProgress === 'function'
        ? window.ghostly.onAiDiscoverProgress((evt) => {
            if (evt?.requestId === requestId && !signal?.aborted) {
              onProgress?.(evt);
            }
          })
        : null;
    const onAbort = () => {
      window.ghostly.aiRequestAbort?.(requestId).catch(() => {});
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const res = await window.ghostly.aiDiscoverModels({
        requestId,
        provider: targetProvider,
        apiKey: useStoredKey ? '' : cleanKey,
        useStoredKey: Boolean(useStoredKey || !cleanKey),
        concurrency,
        timeoutMs,
      });
      if (signal?.aborted || res?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (res?.availableModels?.length > 0) {
        registerDiscoveredModels(res.availableModels, res.provider || targetProvider);
      }
      return res;
    } finally {
      if (typeof unsubProgress === 'function') unsubProgress();
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  const effectiveFetch = fetchImpl || globalThis.fetch;
  if (!cleanKey) {
    return {
      ok: false,
      provider: targetProvider,
      error: 'Enter an API key first.',
      vertexai: false,
      availableModels: [],
      unavailableModels: [],
      allTested: [],
      checkedAt: Date.now(),
    };
  }

  const candidateMap = new Map();
  let listAuthError = null;
  let listWarning = null;
  let fetchedCount = 0;

  try {
    const providerModels = await fetchProviderModels(cleanKey, {
      provider: targetProvider,
      fetchImpl: effectiveFetch,
      signal,
    });
    fetchedCount = providerModels.length;
    for (const pm of providerModels) {
      candidateMap.set(pm.id, pm);
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw err;
    }
    if (err?.isAuthError) {
      listAuthError = err;
    } else {
      listWarning = err?.message || null;
    }
  }

  const curatedDefaults = PROVIDER_MODELS[targetProvider] || [];
  if (targetProvider === 'gemini' || fetchedCount === 0) {
    for (const curated of curatedDefaults) {
      if (!candidateMap.has(curated.id)) {
        candidateMap.set(curated.id, curated);
      } else {
        const existing = candidateMap.get(curated.id);
        candidateMap.set(curated.id, {
          ...curated,
          inputTokenLimit: existing.inputTokenLimit || null,
          outputTokenLimit: existing.outputTokenLimit || null,
        });
      }
    }
  } else {
    for (const curated of curatedDefaults) {
      if (candidateMap.has(curated.id)) {
        const existing = candidateMap.get(curated.id);
        candidateMap.set(curated.id, {
          ...curated,
          inputTokenLimit: existing.inputTokenLimit || null,
          outputTokenLimit: existing.outputTokenLimit || null,
        });
      }
    }
  }

  if (listAuthError) {
    if (targetProvider === 'gemini' && cleanKey.startsWith('AQ.') && !generateFn) {
      const vertexCandidates = [...PROVIDER_MODELS.gemini];
      const vertexClient = createGeminiClient(cleanKey, true);
      const vertexTested = await probeCandidates({
        cleanKey,
        provider: 'gemini',
        candidates: vertexCandidates,
        clientInstance: vertexClient,
        concurrency,
        timeoutMs,
        signal,
        fetchImpl: effectiveFetch,
        onProgress,
      });
      const vertexAvailable = vertexTested.filter((r) => r.available);
      const vertexUnavailable = vertexTested.filter((r) => !r.available);
      if (vertexAvailable.length > 0) {
        registerDiscoveredModels(vertexAvailable, 'gemini');
        return {
          ok: true,
          provider: 'gemini',
          vertexai: true,
          availableModels: vertexAvailable,
          unavailableModels: vertexUnavailable,
          allTested: vertexTested,
          checkedAt: Date.now(),
          error: null,
        };
      }
    }

    return {
      ok: false,
      provider: targetProvider,
      error: summarizeProbeError(listAuthError, cleanKey, targetProvider),
      vertexai: false,
      availableModels: [],
      unavailableModels: [],
      allTested: [],
      checkedAt: Date.now(),
    };
  }

  const candidates = Array.from(candidateMap.values()).sort((a, b) => {
    const diff = getModelSortWeight(a.id, targetProvider) - getModelSortWeight(b.id, targetProvider);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });

  const clientInstance =
    targetProvider === 'gemini' && !generateFn ? createGeminiClient(cleanKey, false) : null;

  const allTested = await probeCandidates({
    cleanKey,
    provider: targetProvider,
    candidates,
    clientInstance,
    concurrency,
    timeoutMs,
    signal,
    generateFn,
    fetchImpl: effectiveFetch,
    onProgress,
  });

  const availableModels = allTested.filter((r) => r.available);
  const unavailableModels = allTested.filter((r) => !r.available);

  if (availableModels.length > 0) {
    registerDiscoveredModels(availableModels, targetProvider);
  }

  const firstFailure = unavailableModels.find((u) => u.error)?.error;
  return {
    ok: availableModels.length > 0,
    provider: targetProvider,
    vertexai: false,
    availableModels,
    unavailableModels,
    allTested,
    checkedAt: Date.now(),
    error: availableModels.length > 0 ? null : firstFailure || listWarning || 'No models available for this API key.',
  };
}

export async function validateApiKey(apiKey, modelId = '', options = {}) {
  const cleanKey = normalizeApiKey(apiKey);
  const targetProvider = options.provider || detectProviderFromKey(cleanKey) || currentProvider || 'gemini';
  const targetModel = modelId || DEFAULT_MODELS[targetProvider];

  if (targetProvider !== 'gemini') {
    const res = await probeSingleModel(
      cleanKey,
      buildModelMetadata(targetModel, null, targetProvider),
      { provider: targetProvider, fetchImpl: options.fetchImpl }
    );
    if (res.available) {
      return { ok: true, text: 'ok', modelId: targetModel, provider: targetProvider, vertexai: false };
    }
    return { ok: false, error: res.error, provider: targetProvider };
  }

  try {
    const client = createGeminiClient(cleanKey, false);
    const response = await client.models.generateContent({
      model: targetModel,
      contents: 'ping',
      config: { maxOutputTokens: 4, temperature: 0 },
    });
    return { ok: true, text: response?.text || '', modelId: targetModel, provider: 'gemini', vertexai: false };
  } catch (err) {
    if (isAuthError(err)) {
      if (cleanKey.startsWith('AQ.')) {
        try {
          const vertexClient = createGeminiClient(cleanKey, true);
          const response = await vertexClient.models.generateContent({
            model: targetModel,
            contents: 'ping',
            config: { maxOutputTokens: 4, temperature: 0 },
          });
          return { ok: true, text: response?.text || '', modelId: targetModel, provider: 'gemini', vertexai: true };
        } catch {
          // fall through
        }
      }
      return { ok: false, error: summarizeProbeError(err, cleanKey, 'gemini'), provider: 'gemini' };
    }
    for (const fbModel of FALLBACK_MODELS_BY_PROVIDER.gemini) {
      if (fbModel === targetModel) continue;
      try {
        const client = createGeminiClient(cleanKey, false);
        const response = await client.models.generateContent({
          model: fbModel,
          contents: 'ping',
          config: { maxOutputTokens: 4, temperature: 0 },
        });
        return { ok: true, text: response?.text || '', modelId: fbModel, provider: 'gemini', vertexai: false };
      } catch {
        // continue
      }
    }
    return { ok: false, error: summarizeProbeError(err, cleanKey, 'gemini'), provider: 'gemini' };
  }
}

function isBadArgumentWithThinkingConfig(err, usedThinkingConfig) {
  if (!usedThinkingConfig) return false;
  const msg = (err?.message || '').toLowerCase();
  return (
    err?.status === 400 &&
    (msg.includes('thinking') || msg.includes('unknown name') || msg.includes('cannot find field'))
  );
}

function isAbortError(err) {
  return err?.name === 'AbortError' || (err?.message || '').toLowerCase().includes('aborted');
}

function createTimeoutError(message = 'AI request timed out waiting for response') {
  const err = new Error(message);
  err.name = 'TimeoutError';
  err.isTimeout = true;
  return err;
}

function createEmptyResponseError(modelId, reason = '') {
  const suffix = reason ? ` (${reason})` : '';
  const err = new Error(`Model ${modelId} returned an empty response${suffix}.`);
  err.isEmptyResponse = true;
  err.finishReason = reason || null;
  return err;
}

function readWithTimeout(reader, timeoutMs, signal) {
  if (!timeoutMs || timeoutMs <= 0) {
    return reader.read();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new DOMException('Request aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      try {
        reader.cancel().catch(() => {});
      } catch {
        // ignore
      }
      reject(createTimeoutError('AI stream stalled waiting for response'));
    }, timeoutMs);
    if (signal) {
      if (signal.aborted) {
        settled = true;
        clearTimeout(timer);
        reject(new DOMException('Request aborted', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    reader.read().then(
      (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function consumeSseStream(response, signal, onDataLine, { firstByteTimeoutMs = 0, idleTimeoutMs = 0 } = {}) {
  if (!response.body) {
    throw new Error('Streaming response body unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedChunk = false;

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    onDataLine(payload);
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      const readTimeout = receivedChunk ? idleTimeoutMs : firstByteTimeoutMs;
      const { value, done } = await readWithTimeout(reader, readTimeout, signal);
      if (done) break;
      receivedChunk = true;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        processLine(line);
      }
    }
    if (buffer.trim()) {
      processLine(buffer);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function normalizePartsToOpenAIContent(parts) {
  const items = [];
  for (const p of parts) {
    if (typeof p === 'string') {
      items.push({ type: 'text', text: p });
    } else if (p?.text) {
      items.push({ type: 'text', text: p.text });
    } else if (p?.inlineData?.data) {
      const mimeType = p.inlineData.mimeType || 'image/png';
      items.push({
        type: 'image_url',
        image_url: { url: `data:${mimeType};base64,${p.inlineData.data}` },
      });
    }
  }
  if (items.length === 1 && items[0].type === 'text') {
    return items[0].text;
  }
  return items;
}

function normalizePartsToClaudeContent(parts) {
  const items = [];
  for (const p of parts) {
    if (typeof p === 'string') {
      items.push({ type: 'text', text: p });
    } else if (p?.text) {
      items.push({ type: 'text', text: p.text });
    } else if (p?.inlineData?.data) {
      const mimeType = p.inlineData.mimeType || 'image/png';
      items.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: mimeType,
          data: p.inlineData.data,
        },
      });
    }
  }
  if (items.length === 1 && items[0].type === 'text') {
    return items[0].text;
  }
  return items;
}

function buildOpenAIMessages(parts) {
  const messages = [{ role: 'system', content: buildSystemInstruction() }];
  for (const turn of getCompactedHistory(currentLatencyId)) {
    const role = turn.role === 'model' ? 'assistant' : 'user';
    const text = (turn.parts || []).map((p) => p.text || '').join('\n').trim();
    if (text) messages.push({ role, content: text });
  }
  messages.push({ role: 'user', content: normalizePartsToOpenAIContent(parts) });
  return messages;
}

function buildClaudeMessages(parts) {
  const raw = [];
  for (const turn of getCompactedHistory(currentLatencyId)) {
    const role = turn.role === 'model' ? 'assistant' : 'user';
    const text = (turn.parts || []).map((p) => p.text || '').join('\n').trim();
    if (text) raw.push({ role, content: text });
  }
  raw.push({ role: 'user', content: normalizePartsToClaudeContent(parts) });

  const normalized = [];
  for (const msg of raw) {
    if (normalized.length === 0 && msg.role !== 'user') continue;
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === msg.role) {
      const prevArr = Array.isArray(prev.content) ? prev.content : [{ type: 'text', text: prev.content }];
      const nextArr = Array.isArray(msg.content) ? msg.content : [{ type: 'text', text: msg.content }];
      prev.content = [...prevArr, ...nextArr];
    } else {
      normalized.push(msg);
    }
  }
  return normalized;
}

async function streamOpenAIModel(
  modelId,
  parts,
  signal,
  onTextChunk,
  onFinishReason = null,
  timeouts = {}
) {
  const profile = getLatencyProfileObj(currentLatencyId);
  const requestedMaxTokens = timeouts.maxOutputTokens ?? getTargetMaxOutputTokens(currentModeId, currentLatencyId);
  const maxOutputTokens = computeEffectiveMaxOutputTokens({
    provider: 'openai',
    modelId,
    maxOutputTokens: requestedMaxTokens,
    reasoningEffort: profile.reasoningEffort || null,
  });
  const messages = buildOpenAIMessages(parts);

  for (let attempt = 0; attempt < 2; attempt++) {
    const body = {
      model: modelId,
      messages,
      stream: true,
    };
    if (openaiModelsUsingLegacyMaxTokens.has(modelId)) {
      body.max_tokens = maxOutputTokens;
    } else {
      body.max_completion_tokens = maxOutputTokens;
    }
    if (!openaiModelsWithoutTemperature.has(modelId)) {
      body.temperature = profile.temperature;
    }
    if (profile.reasoningEffort && supportsOpenAIReasoningEffort(modelId)) {
      body.reasoning_effort = profile.reasoningEffort;
    }

    const res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${currentApiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const err = await parseErrorResponse(res, 'OpenAI stream error');
      if (attempt === 0 && res.status === 400) {
        const msg = (err.message || '').toLowerCase();
        let retried = false;
        if (msg.includes('temperature')) {
          openaiModelsWithoutTemperature.add(modelId);
          retried = true;
        }
        if (msg.includes('max_completion_tokens')) {
          openaiModelsUsingLegacyMaxTokens.add(modelId);
          retried = true;
        }
        if (msg.includes('reasoning_effort')) {
          openaiModelsWithoutReasoningEffort.add(modelId);
          retried = true;
        }
        if (retried) continue;
      }
      throw err;
    }

    await consumeSseStream(
      res,
      signal,
      (payload) => {
        try {
          const json = JSON.parse(payload);
          const delta = json?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            onTextChunk(delta);
          }
          const reason = json?.choices?.[0]?.finish_reason;
          if (reason) onFinishReason?.(reason);
        } catch {
          // ignore partial non-JSON lines
        }
      },
      timeouts
    );
    return;
  }
}

async function streamClaudeModel(
  modelId,
  parts,
  signal,
  onTextChunk,
  onFinishReason = null,
  timeouts = {}
) {
  const profile = getLatencyProfileObj(currentLatencyId);
  const maxOutputTokens = timeouts.maxOutputTokens ?? getTargetMaxOutputTokens(currentModeId, currentLatencyId);
  const messages = buildClaudeMessages(parts);
  const cleanSystem = buildSystemInstruction();
  const systemPayload =
    cleanSystem.length >= 1024
      ? [{ type: 'text', text: cleanSystem, cache_control: { type: 'ephemeral' } }]
      : cleanSystem;

  const res = await fetch(`${ANTHROPIC_API_BASE}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': currentApiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: modelId,
      system: systemPayload,
      max_tokens: maxOutputTokens,
      temperature: Math.min(1, Math.max(0, profile.temperature)),
      messages,
      stream: true,
    }),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Claude stream error');
  }

  await consumeSseStream(
    res,
    signal,
    (payload) => {
      try {
        const json = JSON.parse(payload);
        if (json?.type === 'content_block_delta' && json?.delta?.type === 'text_delta') {
          const text = json.delta.text;
          if (text) onTextChunk(text);
        } else if (json?.type === 'message_delta' && json?.delta?.stop_reason) {
          onFinishReason?.(json.delta.stop_reason);
        } else if (json?.type === 'error' && json?.error?.message) {
          throw new Error(json.error.message);
        }
      } catch (parseErr) {
        if (parseErr instanceof SyntaxError) return;
        throw parseErr;
      }
    },
    timeouts
  );
}

async function runStreamWithFallback(parts, onChunk, onMeta) {
  abortActiveGeneration();
  const controller = new AbortController();
  activeAbortController = controller;

  const verifiedList = verifiedAvailableByProvider[currentProvider] || [];
  const defaultFallbacks = FALLBACK_MODELS_BY_PROVIDER[currentProvider] || [];
  const prioritized =
    verifiedList.length > 0
      ? [currentModelId, ...verifiedList, ...defaultFallbacks]
      : [currentModelId, ...defaultFallbacks];
  const keyScope = getDemotionScope();
  const rawCandidates = Array.from(new Set(prioritized.filter(Boolean))).slice(0, 4);
  const candidates = prioritizeCandidates(keyScope, currentProvider, rawCandidates);

  // Electron Zero-Key Main-Process AI Proxy
  if (hasElectronAiBridge()) {
    const requestId = nextRequestId('stream');
    activeMainRequestId = requestId;
    const profile = getLatencyProfileObj(currentLatencyId);
    const maxOutputTokens = getTargetMaxOutputTokens(currentModeId, currentLatencyId);
    const unsubStream = window.ghostly.onAiStreamEvent((evt) => {
      if (evt?.requestId !== requestId || controller.signal.aborted) return;
      if (evt.type === 'meta') {
        onMeta?.(evt.meta);
      } else if (evt.type === 'chunk') {
        onChunk?.(evt.chunk);
      }
    });

    try {
      const res = await window.ghostly.aiStreamStart({
        requestId,
        provider: currentProvider,
        modelId: currentModelId,
        vertexai: useVertexAI,
        candidateModels: candidates,
        systemInstruction: buildSystemInstruction(),
        history: getCompactedHistory(currentLatencyId),
        parts: parts.map((p) => (typeof p === 'string' ? { text: p } : p)),
        temperature: profile.temperature,
        topP: profile.topP,
        maxOutputTokens,
        thinkingBudget: profile.thinkingBudget,
        reasoningEffort: profile.reasoningEffort || null,
      });

      if (res?.aborted || controller.signal.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }
      if (!res?.ok) {
        throw new Error(res?.error || 'AI stream failed');
      }
      if (!res.fullText || !res.fullText.trim()) {
        throw createEmptyResponseError(currentModelId);
      }
      return res.fullText;
    } finally {
      if (typeof unsubStream === 'function') unsubStream();
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      if (activeMainRequestId === requestId) {
        activeMainRequestId = null;
      }
    }
  }

  const geminiContents = [
    ...getCompactedHistory(currentLatencyId),
    { role: 'user', parts: parts.map((p) => (typeof p === 'string' ? { text: p } : p)) },
  ];

  const hasMediaPart = Array.isArray(parts) && parts.some((p) => Boolean(p?.inlineData));
  const firstByteTimeoutMs = hasMediaPart ? DEFAULT_MEDIA_FIRST_BYTE_TIMEOUT_MS : DEFAULT_FIRST_BYTE_TIMEOUT_MS;
  const idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS;

  let lastErr = null;
  const overallStart = performance.now();

  for (const targetModelId of candidates) {
    if (controller.signal.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }

    let attemptOverrides = {};
    for (let attempt = 0; attempt < 2; attempt++) {
      const attemptController = new AbortController();
      const onParentAbort = () => attemptController.abort();
      controller.signal.addEventListener('abort', onParentAbort, { once: true });

      const geminiConfig =
        currentProvider === 'gemini'
          ? buildGeminiGenerationConfig(
              targetModelId,
              currentModeId,
              currentLatencyId,
              attemptController.signal,
              attemptOverrides
            )
          : null;
      const usedThinkingConfig = geminiConfig?.thinkingConfig !== undefined;

      let firstByteTimer = null;
      try {
        let fullText = '';
        let ttftMs = null;
        let finishReason = '';

        const handlePiece = (text) => {
          if (!text || controller.signal.aborted || attemptController.signal.aborted) return;
          if (firstByteTimer) {
            clearTimeout(firstByteTimer);
            firstByteTimer = null;
          }
          if (ttftMs === null) {
            ttftMs = Math.round(performance.now() - overallStart);
            onMeta?.({ ttftMs, modelId: targetModelId, done: false });
          }
          fullText += text;
          if (onChunk) onChunk(text);
        };

        firstByteTimer = setTimeout(() => {
          attemptController.abort();
        }, firstByteTimeoutMs);

        if (currentProvider === 'openai') {
          await streamOpenAIModel(
            targetModelId,
            parts,
            attemptController.signal,
            handlePiece,
            (r) => {
              if (r) finishReason = r;
            },
            { firstByteTimeoutMs, idleTimeoutMs, ...attemptOverrides }
          );
        } else if (currentProvider === 'claude') {
          await streamClaudeModel(
            targetModelId,
            parts,
            attemptController.signal,
            handlePiece,
            (r) => {
              if (r) finishReason = r;
            },
            { firstByteTimeoutMs, idleTimeoutMs, ...attemptOverrides }
          );
        } else {
          const stream = await genAI.models.generateContentStream({
            model: targetModelId,
            contents: geminiContents,
            config: geminiConfig,
          });
          for await (const chunk of stream) {
            if (controller.signal.aborted || attemptController.signal.aborted) break;
            const reason = chunk?.candidates?.[0]?.finishReason || chunk?.promptFeedback?.blockReason;
            if (reason) finishReason = reason;
            handlePiece(chunk?.text || '');
          }
        }

        if (firstByteTimer) {
          clearTimeout(firstByteTimer);
          firstByteTimer = null;
        }

        if (!fullText.trim()) {
          if (attemptController.signal.aborted && !controller.signal.aborted) {
            throw createTimeoutError(`Model ${targetModelId} timed out waiting for first token.`);
          }
          if (
            attempt === 0 &&
            (finishReason === 'MAX_TOKENS' ||
              finishReason === 'length' ||
              (geminiConfig?.thinkingConfig?.thinkingBudget || 0) > 0 ||
              Boolean(
                geminiConfig?.thinkingConfig?.thinkingLevel &&
                  geminiConfig.thinkingConfig.thinkingLevel !== 'MINIMAL'
              ))
          ) {
            attemptOverrides = {
              maxOutputTokens: Math.min(8192, Math.max(1200, (geminiConfig?.maxOutputTokens || 400) * 2)),
              ...(!requiresGeminiThinking(targetModelId) ? { thinkingBudget: 0 } : {}),
            };
            continue;
          }
          throw createEmptyResponseError(targetModelId, finishReason);
        }

        clearModelDemotion(keyScope, currentProvider, targetModelId);
        const totalMs = Math.round(performance.now() - overallStart);
        onMeta?.({
          ttftMs: ttftMs ?? totalMs,
          totalMs,
          modelId: targetModelId,
          done: true,
        });

        if (activeAbortController === controller) {
          activeAbortController = null;
        }
        return fullText;
      } catch (err) {
        if (firstByteTimer) {
          clearTimeout(firstByteTimer);
          firstByteTimer = null;
        }
        if (controller.signal.aborted || (isAbortError(err) && !err?.isTimeout && !attemptController.signal.aborted)) {
          if (activeAbortController === controller) {
            activeAbortController = null;
          }
          throw err;
        }
        const effectiveErr =
          attemptController.signal.aborted && !controller.signal.aborted && isAbortError(err)
            ? createTimeoutError(`Model ${targetModelId} timed out waiting for response.`)
            : err;

        if (isAuthError(err)) {
          if (activeAbortController === controller) {
            activeAbortController = null;
          }
          throw new Error(
            `${summarizeProbeError(err, currentApiKey, currentProvider)} Open Settings (⚙) and click "⚡ Re-Scan Saved Key" to verify your key.`,
            { cause: err }
          );
        }
        lastErr = effectiveErr;
        if (
          currentProvider === 'gemini' &&
          attempt === 0 &&
          isBadArgumentWithThinkingConfig(effectiveErr, usedThinkingConfig)
        ) {
          modelsWithoutThinkingConfig.add(targetModelId);
          continue;
        }
        markModelDemoted(keyScope, currentProvider, targetModelId, effectiveErr);
        break;
      } finally {
        controller.signal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  if (activeAbortController === controller) {
    activeAbortController = null;
  }
  throw lastErr || new Error('AI stream failed');
}

function base64ToUint8Array(base64) {
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return bytes;
}

async function transcribeWithOpenAI(openAiKey, audioBase64, mimeType = 'audio/wav', signal = null) {
  const bytes = base64ToUint8Array(audioBase64);
  const blob = new Blob([bytes], { type: mimeType });
  const ext = mimeType.includes('webm') ? 'webm' : mimeType.includes('mp3') ? 'mp3' : 'wav';

  for (const sttModel of ['gpt-4o-mini-transcribe', 'whisper-1']) {
    const form = new FormData();
    form.append('file', blob, `audio.${ext}`);
    form.append('model', sttModel);
    form.append('language', 'en');
    const res = await fetch(`${OPENAI_API_BASE}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${openAiKey}` },
      body: form,
      signal,
    });
    if (res.ok) {
      const json = await res.json();
      return (json?.text || '').trim();
    }
    if (res.status === 401 || res.status === 403) break;
  }
  return '';
}

function pickGeminiSttCandidates() {
  const verifiedGemini = verifiedAvailableByProvider.gemini || [];
  const raw = [
    ...(currentProvider === 'gemini' && currentModelId ? [currentModelId] : []),
    ...verifiedGemini,
    'gemini-flash-lite-latest',
    'gemini-flash-latest',
  ].filter((id) => typeof id === 'string' && id.trim() && /^(?:gemini|gemma)-/i.test(id.trim()));
  return Array.from(new Set(raw)).slice(0, 5);
}

async function transcribeWithGeminiClient(
  geminiClient,
  audioBase64,
  mimeType = 'audio/wav',
  onPartialText = null,
  signal = null,
  candidateModels = null
) {
  const prompt = `Transcribe English speech verbatim. If silence/noise only, reply: [SILENCE]. Output text only.`;
  const modelsToTry =
    Array.isArray(candidateModels) && candidateModels.length > 0
      ? candidateModels
      : pickGeminiSttCandidates();

  let lastErr = null;
  for (const sttModel of modelsToTry) {
    if (signal?.aborted) break;
    const attemptCtrl = new AbortController();
    const onParentAbort = () => attemptCtrl.abort();
    const timeoutId = setTimeout(() => attemptCtrl.abort(), 8000);
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

    try {
      const thinkingConfig = buildGeminiThinkingConfig(sttModel, 0);
      const streamRes = await geminiClient.models.generateContentStream({
        model: sttModel,
        contents: [
          {
            role: 'user',
            parts: [{ inlineData: { data: audioBase64, mimeType } }, { text: prompt }],
          },
        ],
        config: {
          temperature: 0.0,
          maxOutputTokens: 240,
          ...(thinkingConfig ? { thinkingConfig } : {}),
          abortSignal: attemptCtrl.signal,
        },
      });
      let accumulated = '';
      for await (const chunk of streamRes) {
        if (signal?.aborted || attemptCtrl.signal.aborted) break;
        const part = chunk?.text || '';
        if (!part) continue;
        accumulated += part;
        const cleaned = accumulated.trim();
        if (cleaned && !/^\[SILENCE/i.test(cleaned)) {
          onPartialText?.(cleaned);
        }
      }
      const text = accumulated.trim();
      if (/^\[SILENCE\]/i.test(text)) {
        return { isSilence: true, text: '' };
      }
      if (!text) {
        continue;
      }
      return { isSilence: false, text };
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || isAuthError(err)) throw err;
    } finally {
      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  }
  if (lastErr) throw lastErr;
  return { isSilence: true, text: '' };
}

/**
 * Lightweight live audio transcription that runs independently of activeAbortController
 * so live captions & dual-track [You] speech capture NEVER interrupt active streaming answers.
 */
export async function transcribeLiveSnippet(audioBase64, mimeType = 'audio/wav', onPartialText = null, signal = null, options = {}) {
  const audioRefId = options?.audioRefId || '';
  if (!audioBase64 && !audioRefId) return { isSilence: true, text: '' };
  const isPartial = Boolean(options?.isPartial);
  const sttCandidates = pickGeminiSttCandidates();

  if (hasElectronAiBridge()) {
    if (!hasActiveVaultKey || signal?.aborted) return { isSilence: true, text: '' };
    const requestId = nextRequestId('stt');
    const unsubPartial =
      typeof window.ghostly.onAiTranscribePartial === 'function'
        ? window.ghostly.onAiTranscribePartial((evt) => {
            if (evt?.requestId === requestId && evt?.text && !signal?.aborted) {
              onPartialText?.(evt.text);
            }
          })
        : null;
    const onAbort = () => {
      window.ghostly.aiRequestAbort?.(requestId).catch(() => {});
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      return await window.ghostly.aiTranscribeSnippet({
        requestId,
        provider: currentProvider,
        modelId: currentProvider === 'gemini' ? currentModelId : '',
        candidateModels: sttCandidates,
        vertexai: useVertexAI,
        audioBase64: audioRefId ? '' : audioBase64,
        audioRefId,
        mimeType,
        isPartial,
      });
    } catch (err) {
      return { isSilence: true, text: '', error: err?.message || null };
    } finally {
      if (typeof unsubPartial === 'function') unsubPartial();
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  if (!currentApiKey) return { isSilence: true, text: '' };
  try {
    if (currentProvider === 'gemini' && genAI) {
      return await transcribeWithGeminiClient(genAI, audioBase64, mimeType, onPartialText, signal, sttCandidates);
    }

    const openAiKey = currentProvider === 'openai' ? currentApiKey : providerKeyMap.openai;
    if (openAiKey) {
      const text = await transcribeWithOpenAI(openAiKey, audioBase64, mimeType, signal);
      if (!text) return { isSilence: true, text: '' };
      onPartialText?.(text);
      return { isSilence: false, text };
    }

    if (providerKeyMap.gemini) {
      const fallbackGemini = createGeminiClient(providerKeyMap.gemini, false);
      if (fallbackGemini) {
        return await transcribeWithGeminiClient(fallbackGemini, audioBase64, mimeType, onPartialText, signal, sttCandidates);
      }
    }

    return { isSilence: true, text: '' };
  } catch (err) {
    return { isSilence: true, text: '', error: err?.message || null };
  }
}

export async function sendMessage(message, onChunk, onMeta, options = {}) {
  if (!isInitialized()) throw new Error('AI not initialized. Set your API key first.');
  const { skipCache = false, cacheQuestionKey = null } = options || {};
  const cacheInput = cacheQuestionKey || message;
  const cacheKey = buildAnswerCacheKey(cacheInput, buildSystemInstruction());
  if (!skipCache && cacheKey) {
    const cachedAnswer = readCachedAnswer(cacheKey);
    if (cachedAnswer) {
      abortActiveGeneration();
      onMeta?.({ ttftMs: 1, totalMs: 1, modelId: currentModelId, done: true, cached: true });
      onChunk?.(cachedAnswer);
      pushTextHistoryTurn(message, cachedAnswer);
      return cachedAnswer;
    }
  }

  const fullText = await runStreamWithFallback([message], onChunk, onMeta);
  if (cacheKey && fullText?.trim()) {
    writeCachedAnswer(cacheKey, fullText);
  }
  pushTextHistoryTurn(message, fullText);
  return fullText;
}

/**
 * Background speculative pre-fetch into answerCache without interrupting active streaming.
 * Enables ~1ms instant answers when clicking predicted follow-up questions.
 */
export async function prefetchAnswer(questionText, { signal = null } = {}) {
  if (!isInitialized()) return false;
  const clean = String(questionText || '').trim();
  if (!clean) return false;

  const sysInstruction = buildSystemInstruction();
  const cacheKey = buildAnswerCacheKey(clean, sysInstruction);
  if (!cacheKey || readCachedAnswer(cacheKey)) return true;
  if (signal?.aborted) return false;

  const profile = getLatencyProfileObj(currentLatencyId);
  const maxOutputTokens = getTargetMaxOutputTokens(currentModeId, currentLatencyId);
  const verifiedList = verifiedAvailableByProvider[currentProvider] || [];
  const defaultFallbacks = FALLBACK_MODELS_BY_PROVIDER[currentProvider] || [];
  const candidates = Array.from(new Set([currentModelId, ...verifiedList, ...defaultFallbacks].filter(Boolean))).slice(0, 3);

  if (hasElectronAiBridge() && typeof window.ghostly?.aiSuggestQuestions === 'function') {
    const requestId = nextRequestId('prefetch');
    const onAbort = () => {
      window.ghostly.aiRequestAbort?.(requestId).catch(() => {});
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await window.ghostly.aiSuggestQuestions({
        requestId,
        provider: currentProvider,
        modelId: currentModelId,
        vertexai: useVertexAI,
        candidateModels: candidates,
        systemInstruction: sysInstruction,
        history: getCompactedHistory(currentLatencyId),
        parts: [{ text: clean }],
        temperature: profile.temperature,
        topP: profile.topP,
        maxOutputTokens,
        thinkingBudget: profile.thinkingBudget,
        reasoningEffort: profile.reasoningEffort || null,
      });
      if (res?.ok && res.fullText?.trim() && !signal?.aborted) {
        writeCachedAnswer(cacheKey, res.fullText);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  return false;
}

export async function sendWithScreenshot(message, screenshotInput, onChunk, onMeta) {
  if (!isInitialized()) throw new Error('AI not initialized. Set your API key first.');

  const dataUrls = (Array.isArray(screenshotInput) ? screenshotInput : [screenshotInput]).filter(Boolean);
  if (dataUrls.length === 0) throw new Error('No screenshot provided.');

  const defaultPrompts = {
    coding: 'Read the coding/technical problem shown on screen and solve it following the Coding interview format (Intuition, Optimal Code, Complexity, Edge Cases).',
    design: 'Analyze the system design prompt or architecture diagram shown on screen and provide a structured Design interview response.',
    star: 'Analyze what is on screen and respond using the STAR format tailored to my background.',
    quick: 'Analyze what is on screen and give a crisp spoken Direct Answer + 3 short glanceable bullet points.',
  };

  const basePrompt = (message || '').trim() || defaultPrompts[currentModeId] || defaultPrompts.quick;
  const isMulti = dataUrls.length > 1;

  const stitchedPrompt = isMulti
    ? `MULTI-PART SCROLLED CAPTURE (${dataUrls.length} sequential screens, top-to-bottom):
- Images 1..${dataUrls.length} are consecutive scrolled sections of the SAME long code file, problem statement, or diagram.
- Mentally stitch them into one continuous document top-to-bottom and deduplicate any overlapping lines at the screen edges without skipping any lines, constraints, function signatures, or examples.
- User Request: ${basePrompt}`
    : basePrompt;

  const parts = [stitchedPrompt];
  dataUrls.forEach((url, idx) => {
    const base64Data = url.split(',')[1];
    const mimeType = url.split(';')[0].split(':')[1] || 'image/png';
    if (isMulti) {
      parts.push(`[Screen Part ${idx + 1} of ${dataUrls.length}]`);
    }
    parts.push({
      inlineData: {
        data: base64Data,
        mimeType,
      },
    });
  });

  const fullText = await runStreamWithFallback(parts, onChunk, onMeta);
  pushTextHistoryTurn(`[${isMulti ? `${dataUrls.length} Scrolled Screens` : 'Screen Capture'}] ${basePrompt}`, fullText);
  return fullText;
}

/**
 * Send live audio clip from Meeting Ear directly to AI.
 * Gemini receives native multimodal audio; OpenAI/Claude transcribe via STT first then stream answer.
 */
export async function sendAudioTurn(audioBase64, mimeType = 'audio/wav', onChunk, onMeta, options = {}) {
  if (!isInitialized()) throw new Error('AI not initialized. Set your API key first.');

  const { triggerMode = 'auto', transcriptContext = '', audioRefId = '' } = options;
  const ctxBlock = transcriptContext.trim()
    ? `\nRECENT LIVE CALL TRANSCRIPT CONTEXT:\n${transcriptContext.trim()}\n`
    : '';

  if (currentProvider !== 'gemini') {
    const transcription = await transcribeLiveSnippet(audioBase64, mimeType, null, null, { audioRefId });
    if (transcription?.error) {
      throw new Error(transcription.error);
    }
    if (transcription.isSilence || !transcription.text) {
      return '[SILENCE]';
    }
    const heardText = transcription.text;
    if (triggerMode === 'smart') {
      const localCheck = classifyUtteranceIntent(heardText, { transcriptContext });
      if (localCheck.intent === 'silence') {
        return '[SILENCE]';
      }
      if (localCheck.intent === 'ignore') {
        const ignoredOut = `**Heard:** "${heardText}"\n[IGNORE]`;
        onChunk?.(ignoredOut);
        return ignoredOut;
      }
    }

    const textPrompt =
      triggerMode === 'smart'
        ? `Spoken transcript from live interview/meeting: "${heardText}"${ctxBlock}
Classify strictly whether this contains a genuine question/task to answer vs casual/non-question communication.
Follow this EXACT format:
Line 1: **Heard:** "${heardText}"
Line 2: Output [IGNORE] for ANY greetings, farewells, mic/screen checks ("can you hear me?", "see my screen?"), backchannels ("okay", "got it", "makes sense"), scheduling/logistics, meta-narration ("let me open the doc", "moving on"), or statements/comments that do NOT ask a question or request an answer. Stop immediately after [IGNORE].
Output [QUESTION] ONLY if the speaker asks an interview/technical/behavioral/coding/design/follow-up question or gives a problem/prompt expecting an answer.
Line 3+ (ONLY if Line 2 is [QUESTION]): Direct, high-relevance interview answer tailored to Candidate Resume, Target JD, Mode, and transcript context.`
        : `Spoken transcript from live interview/meeting: "${heardText}"${ctxBlock}
1. Line 1 MUST be: **Heard:** "${heardText}"
2. Immediately on the next line (after one blank line), give the direct, high-relevance interview answer tailored to the Candidate Resume, Target JD, active Mode, and recent conversation history above.`;

    const fullText = await runStreamWithFallback([textPrompt], onChunk, onMeta);
    const parsed = parseSmartAudioOutput(fullText);
    if (!parsed.isSilence && !parsed.isSmallTalk && (parsed.answer || fullText.trim())) {
      pushTextHistoryTurn(heardText, parsed.answer || fullText.trim());
    }
    return fullText;
  }

  const audioPart =
    audioRefId && hasElectronAiBridge()
      ? { inlineAudioRef: { id: audioRefId, mimeType } }
      : {
          inlineData: {
            data: audioBase64,
            mimeType,
          },
        };

  const prompt =
    triggerMode === 'smart'
      ? `Live interview audio.${ctxBlock}
If silence/noise/unintelligible only: [SILENCE]
Else:
Line 1: **Heard:** "<verbatim speech>"
Line 2: [IGNORE] if greetings, mic/screen checks ("can you hear me?", "on mute"), filler/backchannels ("okay", "got it", "sure"), logistics/narration ("sharing my screen", "let's start", "we use React"), or statements with NO question/task to answer — stop immediately after [IGNORE].
Output [QUESTION] ONLY for real direct, indirect, technical, behavioral, coding, design, or follow-up questions/prompts needing an answer.
Line 3+ (ONLY if [QUESTION]): Direct interview answer.`
      : `Live interview audio.${ctxBlock}
If silence/noise/filler only: [SILENCE]
Else:
Line 1: **Heard:** "<verbatim speech>"

Direct interview answer.`;

  const fullText = await runStreamWithFallback([audioPart, prompt], onChunk, onMeta);
  const parsed = parseSmartAudioOutput(fullText);
  if (!parsed.isSilence && !parsed.isSmallTalk && (parsed.answer || fullText.trim())) {
    const questionSummary = parsed.heard || 'Live Meeting Question';
    pushTextHistoryTurn(questionSummary, parsed.answer || fullText.trim());
  }
  return fullText;
}

export async function answerFromTranscript(questionText, transcriptContext = '', onChunk, onMeta, options = {}) {
  if (!isInitialized()) throw new Error('AI not initialized. Set your API key first.');
  const ctxSection = transcriptContext.trim()
    ? `[RECENT CALL TRANSCRIPT]:\n${transcriptContext.trim()}\n\n`
    : '';
  const prompt = `${ctxSection}[TARGET QUESTION / PROMPT TO ANSWER NOW]: "${questionText}"\nGive an optimal, high-relevance answer tailored to my Resume & Target Role that I can speak aloud right now:`;
  return sendMessage(prompt, onChunk, onMeta, {
    ...(options || {}),
    cacheQuestionKey: `${transcriptContext.trim()}::${questionText}`,
  });
}

export function resetChat(seedMessages = []) {
  abortActiveGeneration();
  textHistory = (seedMessages || [])
    .filter((m) => m.text && !m.isError)
    .slice(-MAX_TEXT_HISTORY_ITEMS)
    .map((m) => ({
      role: m.role === 'user' ? 'user' : 'model',
      parts: [{ text: m.text.slice(0, 2000) }],
    }));
}

export async function sendInterviewQuestion(questionText, onChunk, onMeta) {
  if (!isInitialized()) throw new Error('AI not initialized. Set your API key first.');
  const prompt = `[INTERVIEW QUESTION]: "${questionText}"\nGive an optimal, structured answer I can speak aloud right now:`;
  return sendMessage(prompt, onChunk, onMeta);
}

function buildFollowUpCacheKey(cleanQuestion, recentQuestions = []) {
  const normQ = normalizeQuestionForCompare(cleanQuestion);
  if (!normQ) return '';
  const recentHash = hashTextFast(
    (Array.isArray(recentQuestions) ? recentQuestions : [])
      .map((q) => normalizeQuestionForCompare(q))
      .filter(Boolean)
      .slice(-3)
      .join('|')
  );
  const contextHash = hashTextFast(
    `${(userResume || '').slice(0, 600)}|${(userJobDescription || '').slice(0, 400)}`
  );
  return `${currentProvider}|${currentModeId}|${contextHash}|${recentHash}|${hashTextFast(normQ)}|${normQ.slice(0, 100)}`;
}

function pickFastSuggestionCandidates() {
  const verified = verifiedAvailableByProvider[currentProvider] || [];
  const defaults = FALLBACK_MODELS_BY_PROVIDER[currentProvider] || [];
  const preferredFast =
    currentProvider === 'openai'
      ? ['gpt-4o-mini', 'gpt-4.1-mini']
      : currentProvider === 'claude'
      ? ['claude-haiku-4-5-20251001', 'claude-3-5-haiku-latest']
      : ['gemini-flash-lite-latest', 'gemini-flash-latest'];

  const ordered = [];
  for (const id of preferredFast) {
    if (verified.length === 0 || verified.includes(id)) {
      ordered.push(id);
    }
  }
  ordered.push(currentModelId, ...defaults, ...verified);
  return Array.from(new Set(ordered.filter(Boolean))).slice(0, 4);
}

function buildFollowUpSystemInstruction() {
  let sys = `You are an expert technical & behavioral interview strategist predicting what the interviewer is most likely to ask NEXT while the candidate is answering the current question.`;
  const trimmedResume = (userResume || '').trim();
  const trimmedJD = (userJobDescription || '').trim();
  if (trimmedResume) {
    sys += `\nCandidate background summary:\n${trimmedResume.slice(0, 1800)}`;
  }
  if (trimmedJD) {
    sys += `\nTarget role summary:\n${trimmedJD.slice(0, 1000)}`;
  }
  return sys;
}

export async function predictFollowUpQuestions({
  question = '',
  answerSnippet = '',
  recentQuestions = [],
  signal = null,
  forceRefresh = false,
} = {}) {
  if (!isInitialized()) {
    return { questions: [], cached: false, sourceQuestion: '', latencyMs: 0 };
  }
  const cleanQ = extractCoreQuestionText(question);
  if (!cleanQ && !String(answerSnippet || '').trim()) {
    return { questions: [], cached: false, sourceQuestion: '', latencyMs: 0 };
  }

  const cacheKey = buildFollowUpCacheKey(cleanQ || answerSnippet.slice(0, 120), recentQuestions);
  if (!forceRefresh && cacheKey && followUpCache.has(cacheKey)) {
    const entry = followUpCache.get(cacheKey);
    if (Date.now() - entry.createdAt <= ANSWER_CACHE_TTL_MS && Array.isArray(entry.questions) && entry.questions.length > 0) {
      followUpCache.delete(cacheKey);
      followUpCache.set(cacheKey, entry);
      return {
        questions: entry.questions,
        cached: true,
        sourceQuestion: cleanQ,
        latencyMs: 1,
      };
    }
    followUpCache.delete(cacheKey);
  }

  const start = performance.now();
  const candidates = pickFastSuggestionCandidates();
  const primaryModel = candidates[0] || currentModelId;
  const systemInstruction = buildFollowUpSystemInstruction();
  const userPrompt = buildFollowUpPrompt({
    question: cleanQ,
    answerSnippet,
    recentQuestions,
    interviewMode: currentModeId,
  });

  let rawOutput;

  if (hasElectronAiBridge() && typeof window.ghostly?.aiSuggestQuestions === 'function') {
    const requestId = nextRequestId('sugg');
    const onAbort = () => {
      window.ghostly.aiRequestAbort?.(requestId).catch(() => {});
    };
    if (signal) {
      if (signal.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const res = await window.ghostly.aiSuggestQuestions({
        requestId,
        provider: currentProvider,
        modelId: primaryModel,
        vertexai: useVertexAI,
        candidateModels: candidates,
        systemInstruction,
        history: [],
        parts: [{ text: userPrompt }],
        temperature: 0.35,
        topP: 0.9,
        maxOutputTokens: 300,
        thinkingBudget: 0,
        reasoningEffort: 'low',
      });
      if (res?.aborted || signal?.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }
      if (!res?.ok) {
        throw new Error(res?.error || 'Failed to generate follow-up questions');
      }
      rawOutput = res.fullText || '';
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  } else if (currentProvider === 'gemini' && genAI) {
    const response = await genAI.models.generateContent({
      model: primaryModel,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      config: {
        systemInstruction,
        temperature: 0.35,
        topP: 0.9,
        maxOutputTokens: 300,
        ...(buildGeminiThinkingConfig(primaryModel, 0) ? { thinkingConfig: buildGeminiThinkingConfig(primaryModel, 0) } : {}),
        ...(signal ? { abortSignal: signal } : {}),
      },
    });
    rawOutput = response?.text || '';
  } else if (currentProvider === 'openai' && currentApiKey) {
    const res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${currentApiKey}`,
      },
      body: JSON.stringify({
        model: primaryModel,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.35,
        max_tokens: 300,
      }),
      signal,
    });
    if (!res.ok) throw await parseErrorResponse(res, 'OpenAI suggestion error');
    const data = await res.json();
    rawOutput = data?.choices?.[0]?.message?.content || '';
  } else if (currentProvider === 'claude' && currentApiKey) {
    const res = await fetch(`${ANTHROPIC_API_BASE}/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': currentApiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: primaryModel,
        system: systemInstruction,
        max_tokens: 300,
        temperature: 0.35,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      signal,
    });
    if (!res.ok) throw await parseErrorResponse(res, 'Claude suggestion error');
    const data = await res.json();
    rawOutput = (data?.content || []).map((c) => c?.text || '').join('\n');
  } else {
    throw new Error('Suggestion service unavailable');
  }

  const parsed = parseSuggestedQuestions(rawOutput, {
    excludeQuestions: [cleanQ, ...(Array.isArray(recentQuestions) ? recentQuestions : [])],
  });
  const latencyMs = Math.max(1, Math.round(performance.now() - start));

  if (cacheKey && parsed.length > 0) {
    followUpCache.set(cacheKey, { questions: parsed, createdAt: Date.now() });
    if (followUpCache.size > MAX_ANSWER_CACHE_SIZE) {
      const oldestKey = followUpCache.keys().next().value;
      if (oldestKey) followUpCache.delete(oldestKey);
    }
  }

  return {
    questions: parsed,
    cached: false,
    sourceQuestion: cleanQ,
    latencyMs,
  };
}
