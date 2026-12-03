const http2 = require('node:http2');
const https = require('node:https');
const crypto = require('node:crypto');
const { GoogleGenAI } = require('@google/genai');
const {
  normalizeSecretInput,
  isMaskedApiKeyHint,
  redactApiSecrets,
} = require('./security.cjs');

const PROVIDER_MODELS = {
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
const HTTP2_PING_INTERVAL_MS = 25000;
const HTTP2_PING_TIMEOUT_MS = 3000;

const GEMINI_MODELS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const OPENAI_API_BASE = 'https://api.openai.com/v1';
const ANTHROPIC_API_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';

const GEMINI_NON_CHAT_PATTERN = /(embedding|imagen|veo|lyria|aqa|tts|native-audio|robotics|computer-use|bisect)/i;
const OPENAI_NON_CHAT_PATTERN = /(embedding|tts|whisper|transcribe|dall-e|sora|moderation|realtime|audio|search|instruct|image|babbage|davinci|codex-mini)/i;
const OPENAI_DATED_SNAPSHOT_PATTERN = /-\d{4}(-\d{2}-\d{2})?$/;

const modelsWithoutThinkingConfig = new Set();
const openaiModelsWithoutTemperature = new Set();
const openaiModelsUsingLegacyMaxTokens = new Set();
const openaiModelsWithoutReasoningEffort = new Set();

const http2Sessions = new Map();
const http2UnsupportedOrigins = new Set();
const demotedModels = new Map();
const livePartialSttCooldownByProvider = new Map();
const cachedGeminiClients = new Map();
const keepAliveHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 60000,
  maxSockets: 16,
  maxFreeSockets: 6,
  scheduling: 'lifo',
});
if (typeof keepAliveHttpsAgent.unref === 'function') {
  keepAliveHttpsAgent.unref();
}

function detectProviderFromKey(rawKey = '') {
  const clean = normalizeSecretInput(rawKey);
  if (!clean) return null;
  if (/^sk-ant-/i.test(clean)) return 'claude';
  if (/^sk-/i.test(clean)) return 'openai';
  if (/^(AIza|AQ\.)/.test(clean)) return 'gemini';
  return null;
}

function defaultCreateGeminiClient(apiKey, vertexai = false) {
  const cleanKey = normalizeSecretInput(apiKey);
  if (!cleanKey) return null;
  const keyDigest = crypto.createHash('sha256').update(cleanKey).digest('hex').slice(0, 16);
  const cacheKey = `${keyDigest}:${vertexai ? 'v' : 'g'}`;
  const cached = cachedGeminiClients.get(cacheKey);
  if (cached) return cached;

  const client = new GoogleGenAI({
    apiKey: cleanKey,
    ...(vertexai ? { vertexai: true } : { apiVersion: 'v1beta' }),
  });
  cachedGeminiClients.set(cacheKey, client);
  if (cachedGeminiClients.size > 12) {
    const oldest = cachedGeminiClients.keys().next().value;
    if (oldest) cachedGeminiClients.delete(oldest);
  }
  return client;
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
    return clean.replace(/^gpt-/i, 'GPT-').replace(/^chatgpt-/i, 'ChatGPT-');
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

function buildModelMetadata(modelId, apiModel = null, provider = 'gemini') {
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
    fullName: formatModelFullName(
      cleanId,
      apiModel?.displayName || apiModel?.display_name,
      inferredProvider
    ),
    desc: shortDesc,
    inputTokenLimit: apiModel?.inputTokenLimit || null,
    outputTokenLimit: apiModel?.outputTokenLimit || null,
  };
}

function isSupportedChatModelId(modelId = '', provider = 'gemini') {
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

function isTransientRateLimit(err) {
  const msg = (err?.message || '').toLowerCase();
  const isZeroLimit =
    msg.includes('limit: 0') ||
    msg.includes('limit:0') ||
    msg.includes('insufficient_quota') ||
    msg.includes('credit balance');
  return !isZeroLimit && (err?.status === 429 || msg.includes('429') || msg.includes('rate limit'));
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
    // Gemini 2.5 Pro rejects thinkingBudget: 0 (HTTP 400) and spins 15-20s on unlimited dynamic thinking
    if (requestedBudget === 0) return 128;
    if (requestedBudget === null || requestedBudget === undefined) return 1024;
    return Math.max(128, Math.min(2048, Number(requestedBudget) || 256));
  }
  if (requestedBudget === null || requestedBudget === undefined) {
    // Cap Deep mode thinking so Gemini doesn't burn 20s and starve output tokens
    return 1024;
  }
  return Math.max(0, Number(requestedBudget) || 0);
}

function buildGeminiThinkingConfig(modelId, requestedBudget) {
  if (!supportsThinkingConfig(modelId)) return null;
  if (/^gemini-3/i.test(modelId)) {
    // Gemini 3 / 3.5+ uses thinkingLevel instead of thinkingBudget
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
      // Gemini counts BOTH thinking + answer inside maxOutputTokens; reserve room above thinkingBudget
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

function getDemotionScope(secretKey = '') {
  if (!secretKey) return 'anon';
  return crypto.createHash('sha256').update(secretKey).digest('hex').slice(0, 12);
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
    const now = Date.now();
    if (demotedModels.size > 32) {
      for (const [k, until] of demotedModels.entries()) {
        if (now >= until) demotedModels.delete(k);
      }
    }
    demotedModels.set(`${scope}:${provider}:${modelId}`, now + ttlMs);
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
    if (isModelDemoted(scope, provider, id)) {
      demoted.push(id);
    } else {
      healthy.push(id);
    }
  }
  return [...healthy, ...demoted];
}

function summarizeProbeError(err, apiKey = '', provider = 'gemini') {
  const rawMsg = redactApiSecrets((err?.message || '').trim(), apiKey);
  const lower = rawMsg.toLowerCase();
  const cleanKey = normalizeSecretInput(apiKey);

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
  return rawMsg.length > 90 ? `${rawMsg.slice(0, 87)}...` : rawMsg || 'Connection failed';
}

function supportsOpenAIReasoningEffort(modelId) {
  if (!modelId || openaiModelsWithoutReasoningEffort.has(modelId)) return false;
  return /^(?:o[134](?:-|$)|gpt-5)/i.test(modelId);
}

function buildApiErrorFromBody(statusCode, rawBody, fallbackPrefix, knownSecret = '') {
  let errMsg = `${fallbackPrefix} (HTTP ${statusCode})`;
  try {
    const errJson = rawBody ? JSON.parse(rawBody) : null;
    if (errJson?.error?.message) {
      errMsg = errJson.error.message;
      const details = Array.isArray(errJson.error.details) ? errJson.error.details : [];
      const reason = details.find((d) => d?.reason)?.reason || errJson.error.type || errJson.error.code;
      if (reason && !errMsg.includes(reason)) {
        errMsg = `${errMsg} (${reason})`;
      }
    }
  } catch {
    // ignore non-JSON body
  }
  const err = new Error(redactApiSecrets(errMsg, knownSecret));
  err.status = statusCode;
  err.isAuthError =
    statusCode === 401 ||
    statusCode === 403 ||
    /api[_ ]?key|authentication_error|access_token_type_unsupported|invalid x-api-key/i.test(errMsg) ||
    (statusCode === 400 && /api[_ ]?key/i.test(errMsg));
  return err;
}

function createAbortError() {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  return err;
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

function destroyHttp2SessionEntry(origin, targetSession = null) {
  const current = http2Sessions.get(origin);
  const sessionToKill = targetSession || current?.session;
  if (current && (!targetSession || current.session === targetSession)) {
    clearInterval(current.pingTimer);
    http2Sessions.delete(origin);
  }
  if (sessionToKill && !sessionToKill.destroyed) {
    try {
      sessionToKill.destroy();
    } catch {
      // ignore destroy errors
    }
  }
}

function getHttp2Session(origin) {
  if (!origin || http2UnsupportedOrigins.has(origin)) return null;
  const existing = http2Sessions.get(origin);
  if (existing && !existing.session.destroyed && !existing.session.closed) {
    return existing.session;
  }
  if (existing) {
    destroyHttp2SessionEntry(origin, existing.session);
  }

  try {
    const session = http2.connect(origin);
    if (typeof session.unref === 'function') session.unref();

    const cleanup = () => {
      const current = http2Sessions.get(origin);
      if (current?.session === session) {
        clearInterval(current.pingTimer);
        http2Sessions.delete(origin);
      }
    };

    const pingTimer = setInterval(() => {
      if (session.destroyed || session.closed) {
        cleanup();
        return;
      }
      let pingDone = false;
      const pingTimeout = setTimeout(() => {
        if (!pingDone) {
          pingDone = true;
          destroyHttp2SessionEntry(origin, session);
        }
      }, HTTP2_PING_TIMEOUT_MS);
      if (typeof pingTimeout.unref === 'function') pingTimeout.unref();

      try {
        session.ping((err) => {
          if (pingDone) return;
          pingDone = true;
          clearTimeout(pingTimeout);
          if (err) {
            destroyHttp2SessionEntry(origin, session);
          }
        });
      } catch {
        pingDone = true;
        clearTimeout(pingTimeout);
        destroyHttp2SessionEntry(origin, session);
      }
    }, HTTP2_PING_INTERVAL_MS);
    if (typeof pingTimer.unref === 'function') pingTimer.unref();

    session.on('close', cleanup);
    session.on('goaway', () => destroyHttp2SessionEntry(origin, session));
    session.on('frameError', () => destroyHttp2SessionEntry(origin, session));
    session.on('error', () => destroyHttp2SessionEntry(origin, session));

    http2Sessions.set(origin, { session, pingTimer });
    return session;
  } catch {
    http2UnsupportedOrigins.add(origin);
    return null;
  }
}

function normalizeLowercaseHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && v !== null) {
      out[k.toLowerCase()] = v;
    }
  }
  return out;
}

function streamOverHttp2({
  urlObj,
  headers,
  bodyBuffer,
  fallbackPrefix,
  knownSecret,
  signal,
  onDataLine,
  firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
}) {
  const session = getHttp2Session(urlObj.origin);
  if (!session) return Promise.reject(Object.assign(new Error('HTTP/2 unavailable'), { isH2TransportFail: true }));

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let settled = false;
    let headersReceived = false;
    let receivedData = false;
    let statusCode = 200;
    const decoder = new TextDecoder();
    let lineBuffer = '';
    const errorChunks = [];
    let firstByteTimer = null;
    let idleTimer = null;

    const h2Headers = {
      ':method': 'POST',
      ':path': `${urlObj.pathname}${urlObj.search}`,
      ...normalizeLowercaseHeaders(headers),
      'content-length': Buffer.byteLength(bodyBuffer),
    };

    let req;
    try {
      req = session.request(h2Headers);
    } catch (err) {
      destroyHttp2SessionEntry(urlObj.origin, session);
      reject(Object.assign(err, { isH2TransportFail: true }));
      return;
    }

    const finishCleanup = () => {
      if (firstByteTimer) {
        clearTimeout(firstByteTimer);
        firstByteTimer = null;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const failWith = (err) => {
      if (settled) return;
      settled = true;
      finishCleanup();
      try {
        req.close(http2.constants.NGHTTP2_CANCEL);
      } catch {
        // ignore
      }
      reject(err);
    };

    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          failWith(createTimeoutError('AI stream stalled waiting for next chunk'));
        }, idleTimeoutMs);
        if (typeof idleTimer.unref === 'function') idleTimer.unref();
      }
    };

    if (firstByteTimeoutMs > 0) {
      firstByteTimer = setTimeout(() => {
        if (!headersReceived) {
          destroyHttp2SessionEntry(urlObj.origin, session);
        }
        const err = createTimeoutError('Timed out waiting for first token from AI');
        if (!headersReceived) {
          err.isH2TransportFail = true;
        }
        failWith(err);
      }, firstByteTimeoutMs);
      if (typeof firstByteTimer.unref === 'function') firstByteTimer.unref();
    }

    const onAbort = () => {
      try {
        req.close(http2.constants.NGHTTP2_CANCEL);
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        finishCleanup();
        reject(createAbortError());
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const processLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      onDataLine(payload);
    };

    req.on('response', (respHeaders) => {
      headersReceived = true;
      statusCode = Number(respHeaders[':status'] || 200);
      armIdleTimer();
    });

    req.on('data', (chunk) => {
      if (signal?.aborted || settled) return;
      receivedData = true;
      if (firstByteTimer) {
        clearTimeout(firstByteTimer);
        firstByteTimer = null;
      }
      armIdleTimer();

      if (statusCode >= 400) {
        errorChunks.push(chunk);
        return;
      }
      lineBuffer += decoder.decode(chunk, { stream: true });
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() || '';
      try {
        for (const line of lines) {
          processLine(line);
        }
      } catch (cbErr) {
        failWith(cbErr);
      }
    });

    const handleComplete = () => {
      if (settled) return;
      settled = true;
      finishCleanup();
      if (statusCode >= 400) {
        const rawErrBody = Buffer.concat(errorChunks).toString('utf-8');
        reject(buildApiErrorFromBody(statusCode, rawErrBody, fallbackPrefix, knownSecret));
        return;
      }
      try {
        const tail = lineBuffer + decoder.decode();
        if (tail.trim()) {
          for (const line of tail.split(/\r?\n/)) {
            processLine(line);
          }
        }
        resolve();
      } catch (cbErr) {
        reject(cbErr);
      }
    };

    req.on('end', handleComplete);

    req.on('close', () => {
      if (settled) return;
      if (signal?.aborted) {
        settled = true;
        finishCleanup();
        reject(createAbortError());
        return;
      }
      if (!headersReceived || !receivedData) {
        settled = true;
        finishCleanup();
        if (!headersReceived) {
          destroyHttp2SessionEntry(urlObj.origin, session);
        }
        reject(
          Object.assign(new Error('HTTP/2 stream closed before response arrived'), {
            isH2TransportFail: !headersReceived,
          })
        );
        return;
      }
      handleComplete();
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      finishCleanup();
      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }
      if (!headersReceived) {
        destroyHttp2SessionEntry(urlObj.origin, session);
        err.isH2TransportFail = true;
      }
      reject(err);
    });

    req.end(bodyBuffer);
  });
}

function streamOverHttpsKeepAlive({
  urlObj,
  headers,
  bodyBuffer,
  fallbackPrefix,
  knownSecret,
  signal,
  onDataLine,
  firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let settled = false;
    let receivedData = false;
    const decoder = new TextDecoder();
    let lineBuffer = '';
    const errorChunks = [];
    let firstByteTimer = null;
    let idleTimer = null;

    const cleanupTimers = () => {
      if (firstByteTimer) {
        clearTimeout(firstByteTimer);
        firstByteTimer = null;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const req = https.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port || 443,
        path: `${urlObj.pathname}${urlObj.search}`,
        method: 'POST',
        agent: keepAliveHttpsAgent,
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(bodyBuffer),
        },
      },
      (res) => {
        const statusCode = res.statusCode || 200;
        const processLine = (rawLine) => {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) return;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') return;
          onDataLine(payload);
        };

        const armIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          if (idleTimeoutMs > 0) {
            idleTimer = setTimeout(() => {
              if (!settled) {
                settled = true;
                cleanupTimers();
                req.destroy();
                reject(createTimeoutError('AI stream stalled waiting for next chunk'));
              }
            }, idleTimeoutMs);
            if (typeof idleTimer.unref === 'function') idleTimer.unref();
          }
        };

        armIdle();

        res.on('data', (chunk) => {
          if (signal?.aborted || settled) return;
          receivedData = true;
          if (firstByteTimer) {
            clearTimeout(firstByteTimer);
            firstByteTimer = null;
          }
          armIdle();

          if (statusCode >= 400) {
            errorChunks.push(chunk);
            return;
          }
          lineBuffer += decoder.decode(chunk, { stream: true });
          const lines = lineBuffer.split(/\r?\n/);
          lineBuffer = lines.pop() || '';
          try {
            for (const line of lines) {
              processLine(line);
            }
          } catch (cbErr) {
            if (!settled) {
              settled = true;
              cleanupTimers();
              req.destroy();
              reject(cbErr);
            }
          }
        });

        const handleComplete = () => {
          if (settled) return;
          settled = true;
          cleanupTimers();
          if (statusCode >= 400) {
            const rawErrBody = Buffer.concat(errorChunks).toString('utf-8');
            reject(buildApiErrorFromBody(statusCode, rawErrBody, fallbackPrefix, knownSecret));
            return;
          }
          try {
            const tail = lineBuffer + decoder.decode();
            if (tail.trim()) {
              for (const line of tail.split(/\r?\n/)) {
                processLine(line);
              }
            }
            resolve();
          } catch (cbErr) {
            reject(cbErr);
          }
        };

        res.on('end', handleComplete);

        res.on('close', () => {
          if (settled) return;
          if (signal?.aborted) {
            settled = true;
            cleanupTimers();
            reject(createAbortError());
            return;
          }
          if (!receivedData) {
            settled = true;
            cleanupTimers();
            reject(new Error('HTTPS stream closed before response arrived'));
            return;
          }
          handleComplete();
        });

        res.on('error', (err) => {
          if (settled) return;
          settled = true;
          cleanupTimers();
          reject(signal?.aborted ? createAbortError() : err);
        });
      }
    );

    if (firstByteTimeoutMs > 0) {
      firstByteTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanupTimers();
          req.destroy();
          reject(createTimeoutError('Timed out waiting for first token from AI'));
        }
      }, firstByteTimeoutMs);
      if (typeof firstByteTimer.unref === 'function') firstByteTimer.unref();
    }

    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanupTimers();
        req.destroy();
        reject(createAbortError());
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(signal?.aborted ? createAbortError() : err);
    });

    req.end(bodyBuffer);
  });
}

async function postSseStream({
  url,
  headers,
  bodyObj,
  fallbackPrefix,
  knownSecret = '',
  signal = null,
  onDataLine,
  fetchImpl = globalThis.fetch,
  firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
}) {
  const jsonText = JSON.stringify(bodyObj);

  if (fetchImpl !== globalThis.fetch) {
    let fetchTimeoutId = null;
    let fetchAbortCtrl = null;
    let effectiveSignal = signal;
    const onParentAbort = () => fetchAbortCtrl?.abort();
    if (firstByteTimeoutMs > 0 && typeof AbortController !== 'undefined') {
      fetchAbortCtrl = new AbortController();
      if (signal) {
        if (signal.aborted) throw createAbortError();
        signal.addEventListener('abort', onParentAbort, { once: true });
      }
      effectiveSignal = fetchAbortCtrl.signal;
      fetchTimeoutId = setTimeout(() => {
        fetchAbortCtrl.abort();
      }, firstByteTimeoutMs);
      if (typeof fetchTimeoutId.unref === 'function') fetchTimeoutId.unref();
    }

    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: jsonText,
        signal: effectiveSignal,
      });
    } catch (err) {
      if (fetchAbortCtrl?.signal?.aborted && !signal?.aborted) {
        throw createTimeoutError('Timed out waiting for AI response');
      }
      throw err;
    } finally {
      if (fetchTimeoutId) clearTimeout(fetchTimeoutId);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }

    if (!res.ok) {
      throw await parseErrorResponse(res, fallbackPrefix, knownSecret);
    }
    await consumeSseStream(res, signal, onDataLine, { firstByteTimeoutMs, idleTimeoutMs });
    return;
  }

  const urlObj = new URL(url);
  const bodyBuffer = Buffer.from(jsonText, 'utf-8');

  if (!http2UnsupportedOrigins.has(urlObj.origin)) {
    try {
      await streamOverHttp2({
        urlObj,
        headers,
        bodyBuffer,
        fallbackPrefix,
        knownSecret,
        signal,
        onDataLine,
        firstByteTimeoutMs,
        idleTimeoutMs,
      });
      return;
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      if (!err?.isH2TransportFail) throw err;
      if (/(protocol|alpn|unsupported|settings|goaway)/i.test(`${err?.code || ''} ${err?.message || ''}`)) {
        http2UnsupportedOrigins.add(urlObj.origin);
      }
    }
  }

  await streamOverHttpsKeepAlive({
    urlObj,
    headers,
    bodyBuffer,
    fallbackPrefix,
    knownSecret,
    signal,
    onDataLine,
    firstByteTimeoutMs,
    idleTimeoutMs,
  });
}

async function parseErrorResponse(res, fallbackPrefix, knownSecret = '') {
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
  const err = new Error(redactApiSecrets(errMsg, knownSecret));
  err.status = res.status;
  err.isAuthError =
    res.status === 401 ||
    res.status === 403 ||
    /api[_ ]?key|authentication_error|access_token_type_unsupported|invalid x-api-key/i.test(errMsg) ||
    (res.status === 400 && /api[_ ]?key/i.test(errMsg));
  return err;
}

async function fetchProviderModels(
  apiKey,
  { provider = null, fetchImpl = globalThis.fetch, signal } = {}
) {
  const cleanKey = normalizeSecretInput(apiKey);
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
      throw await parseErrorResponse(res, 'OpenAI API error', cleanKey);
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
    // Main process Node HTTP request — no browser CORS preflight or dangerous-direct-browser-access header needed
    const res = await fetchImpl(`${ANTHROPIC_API_BASE}/models?limit=100`, {
      method: 'GET',
      headers: {
        'x-api-key': cleanKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      signal,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res, 'Anthropic API error', cleanKey);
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
      throw await parseErrorResponse(res, 'Gemini API error', cleanKey);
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
      throw await parseErrorResponse(res, 'OpenAI probe error', cleanKey);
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
    },
    body: JSON.stringify({
      model: modelId,
      max_tokens: 4,
      messages: [{ role: 'user', content: 'ping' }],
    }),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Claude probe error', cleanKey);
  }
  return await res.json();
}

async function probeSingleModel(
  cleanKey,
  modelInfo,
  {
    provider = 'gemini',
    clientInstance = null,
    createGeminiClientFn = defaultCreateGeminiClient,
    timeoutMs = 9000,
    signal = null,
    generateFn = null,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  const start = performance.now();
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
      const client = clientInstance || createGeminiClientFn(cleanKey, false);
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
      return {
        ...modelInfo,
        provider,
        available: true,
        statusCode: 200,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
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
      return {
        ...modelInfo,
        provider,
        available: false,
        statusCode: typeof err?.status === 'number' ? err.status : null,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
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
  createGeminiClientFn,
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
        createGeminiClientFn,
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

async function discoverAndTestModelsProxy(payload = {}, deps = {}) {
  const {
    apiKey = '',
    useStoredKey = false,
    provider: explicitProvider = null,
    concurrency = 4,
    timeoutMs = 9000,
  } = payload || {};

  const {
    getStoredKey = () => '',
    onProgress = null,
    signal = null,
    fetchImpl = globalThis.fetch,
    createGeminiClientFn = defaultCreateGeminiClient,
    generateFn = null,
  } = deps;

  const incomingClean = normalizeSecretInput(apiKey);
  const resolvedInput =
    useStoredKey || !incomingClean || isMaskedApiKeyHint(incomingClean)
      ? normalizeSecretInput(getStoredKey(explicitProvider || 'gemini'))
      : incomingClean;

  const targetProvider =
    detectProviderFromKey(resolvedInput) || explicitProvider || 'gemini';

  if (!resolvedInput) {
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
    const providerModels = await fetchProviderModels(resolvedInput, {
      provider: targetProvider,
      fetchImpl,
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
      listWarning = redactApiSecrets(err?.message || '', resolvedInput) || null;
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
    if (targetProvider === 'gemini' && resolvedInput.startsWith('AQ.') && !generateFn) {
      const vertexCandidates = [...PROVIDER_MODELS.gemini];
      const vertexClient = createGeminiClientFn(resolvedInput, true);
      const vertexTested = await probeCandidates({
        cleanKey: resolvedInput,
        provider: 'gemini',
        candidates: vertexCandidates,
        clientInstance: vertexClient,
        createGeminiClientFn,
        concurrency,
        timeoutMs,
        signal,
        fetchImpl,
        onProgress,
      });
      const vertexAvailable = vertexTested.filter((r) => r.available);
      const vertexUnavailable = vertexTested.filter((r) => !r.available);
      if (vertexAvailable.length > 0) {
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
      error: summarizeProbeError(listAuthError, resolvedInput, targetProvider),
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
    targetProvider === 'gemini' && !generateFn ? createGeminiClientFn(resolvedInput, false) : null;

  const allTested = await probeCandidates({
    cleanKey: resolvedInput,
    provider: targetProvider,
    candidates,
    clientInstance,
    createGeminiClientFn,
    concurrency,
    timeoutMs,
    signal,
    generateFn,
    fetchImpl,
    onProgress,
  });

  const availableModels = allTested.filter((r) => r.available);
  const unavailableModels = allTested.filter((r) => !r.available);
  const firstFailure = unavailableModels.find((u) => u.error)?.error;

  return {
    ok: availableModels.length > 0,
    provider: targetProvider,
    vertexai: false,
    availableModels,
    unavailableModels,
    allTested,
    checkedAt: Date.now(),
    error:
      availableModels.length > 0
        ? null
        : firstFailure || listWarning || 'No models available for this API key.',
  };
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
      reject(createAbortError());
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
    if (typeof timer.unref === 'function') timer.unref();
    if (signal) {
      if (signal.aborted) {
        settled = true;
        clearTimeout(timer);
        reject(createAbortError());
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

function normalizePartsToOpenAIContent(parts = []) {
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

function normalizePartsToClaudeContent(parts = []) {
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

function buildOpenAIMessages(systemInstruction, history = [], parts = []) {
  const messages = [{ role: 'system', content: systemInstruction || '' }];
  for (const turn of history) {
    const role = turn.role === 'model' ? 'assistant' : 'user';
    const text = (turn.parts || []).map((p) => p.text || '').join('\n').trim();
    if (text) messages.push({ role, content: text });
  }
  messages.push({ role: 'user', content: normalizePartsToOpenAIContent(parts) });
  return messages;
}

function buildClaudeMessages(history = [], parts = []) {
  const raw = [];
  for (const turn of history) {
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

async function streamOpenAIModel({
  apiKey,
  modelId,
  systemInstruction,
  history,
  parts,
  temperature,
  maxOutputTokens,
  reasoningEffort = null,
  signal,
  onTextChunk,
  onFinishReason = null,
  firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  const messages = buildOpenAIMessages(systemInstruction, history, parts);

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
      body.temperature = temperature;
    }
    if (reasoningEffort && supportsOpenAIReasoningEffort(modelId)) {
      body.reasoning_effort = reasoningEffort;
    }

    try {
      await postSseStream({
        url: `${OPENAI_API_BASE}/chat/completions`,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        bodyObj: body,
        fallbackPrefix: 'OpenAI stream error',
        knownSecret: apiKey,
        signal,
        firstByteTimeoutMs,
        idleTimeoutMs,
        fetchImpl,
        onDataLine: (payload) => {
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
      });
      return;
    } catch (err) {
      if (attempt === 0 && err?.status === 400) {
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
  }
}

async function streamClaudeModel({
  apiKey,
  modelId,
  systemInstruction,
  history,
  parts,
  temperature,
  maxOutputTokens,
  signal,
  onTextChunk,
  onFinishReason = null,
  firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  const messages = buildClaudeMessages(history, parts);
  const cleanSystem = systemInstruction || '';
  const systemPayload =
    cleanSystem.length >= 1024
      ? [{ type: 'text', text: cleanSystem, cache_control: { type: 'ephemeral' } }]
      : cleanSystem;

  await postSseStream({
    url: `${ANTHROPIC_API_BASE}/messages`,
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    bodyObj: {
      model: modelId,
      system: systemPayload,
      max_tokens: maxOutputTokens,
      temperature: Math.min(1, Math.max(0, temperature)),
      messages,
      stream: true,
    },
    fallbackPrefix: 'Claude stream error',
    knownSecret: apiKey,
    signal,
    firstByteTimeoutMs,
    idleTimeoutMs,
    fetchImpl,
    onDataLine: (payload) => {
      try {
        const json = JSON.parse(payload);
        if (json?.type === 'content_block_delta' && json?.delta?.type === 'text_delta') {
          const text = json.delta.text;
          if (text) onTextChunk(text);
        } else if (json?.type === 'message_delta' && json?.delta?.stop_reason) {
          onFinishReason?.(json.delta.stop_reason);
        } else if (json?.type === 'error' && json?.error?.message) {
          throw new Error(redactApiSecrets(json.error.message, apiKey));
        }
      } catch (parseErr) {
        if (parseErr instanceof SyntaxError) return;
        throw parseErr;
      }
    },
  });
}

async function streamGeminiDirectSSE({
  apiKey,
  modelId,
  systemInstruction,
  contents,
  temperature,
  topP,
  maxOutputTokens,
  thinkingBudget = null,
  thinkingConfig = null,
  signal,
  onTextChunk,
  onFinishReason = null,
  firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  const cleanModel = encodeURIComponent(String(modelId || '').replace(/^models\//, ''));
  const generationConfig = {
    temperature,
    topP,
    maxOutputTokens,
  };
  if (thinkingConfig) {
    generationConfig.thinkingConfig = thinkingConfig;
  } else if (thinkingBudget !== null) {
    generationConfig.thinkingConfig = { thinkingBudget };
  }

  const bodyObj = {
    contents,
    generationConfig,
  };
  if (systemInstruction) {
    bodyObj.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  await postSseStream({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:streamGenerateContent?alt=sse`,
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
      accept: 'text/event-stream',
    },
    bodyObj,
    fallbackPrefix: 'Gemini stream error',
    knownSecret: apiKey,
    signal,
    firstByteTimeoutMs,
    idleTimeoutMs,
    fetchImpl,
    onDataLine: (payload) => {
      try {
        const json = JSON.parse(payload);
        if (json?.error?.message) {
          throw new Error(redactApiSecrets(json.error.message, apiKey));
        }
        const blockReason = json?.promptFeedback?.blockReason;
        if (blockReason) onFinishReason?.(blockReason);
        const candReason = json?.candidates?.[0]?.finishReason;
        if (candReason) onFinishReason?.(candReason);
        const partsOut = json?.candidates?.[0]?.content?.parts;
        if (Array.isArray(partsOut)) {
          for (const part of partsOut) {
            if (part?.text && !part.thought) {
              onTextChunk(part.text);
            }
          }
        }
      } catch (parseErr) {
        if (parseErr instanceof SyntaxError) return;
        throw parseErr;
      }
    },
  });
}

async function streamAIRequestProxy(payload = {}, deps = {}) {
  const {
    provider = 'gemini',
    modelId = '',
    vertexai = false,
    candidateModels = [],
    systemInstruction = '',
    history = [],
    parts = [],
    temperature = 0.25,
    topP = 0.85,
    maxOutputTokens = 400,
    thinkingBudget = null,
    reasoningEffort = null,
  } = payload || {};

  const {
    getStoredKey = () => '',
    getAudioBuffer = null,
    onChunk = null,
    onMeta = null,
    signal = null,
    fetchImpl = globalThis.fetch,
    createGeminiClientFn = null,
    firstByteTimeoutMs: customFirstByteTimeoutMs = null,
    idleTimeoutMs: customIdleTimeoutMs = null,
  } = deps;

  const secretKey = normalizeSecretInput(getStoredKey(provider));
  if (!secretKey) {
    throw new Error(`No API key stored in Vault for ${provider}. Open Settings (⚙) to add your key.`);
  }

  const hydratedParts = (Array.isArray(parts) ? parts : []).map((p) => {
    if (typeof p === 'string') return { text: p };
    if (p?.inlineAudioRef?.id && typeof getAudioBuffer === 'function') {
      const cached = getAudioBuffer(p.inlineAudioRef.id);
      if (cached?.base64) {
        return {
          inlineData: {
            data: cached.base64,
            mimeType: p.inlineAudioRef.mimeType || cached.mimeType || 'audio/wav',
          },
        };
      }
    }
    return p;
  });

  const keyScope = getDemotionScope(secretKey);
  const defaultFallbacks = FALLBACK_MODELS_BY_PROVIDER[provider] || [];
  const primaryModel = modelId || DEFAULT_MODELS[provider] || DEFAULT_MODELS.gemini;
  const callerCandidates = Array.isArray(candidateModels) ? candidateModels : [];
  const rawOrdered = Array.from(
    new Set([primaryModel, ...callerCandidates, ...defaultFallbacks])
  )
    .filter(Boolean)
    .slice(0, 4);
  const orderedCandidates = prioritizeCandidates(keyScope, provider, rawOrdered);

  const geminiContents = [
    ...(Array.isArray(history) ? history : []),
    { role: 'user', parts: hydratedParts },
  ];

  const hasMediaPart = hydratedParts.some((p) => Boolean(p?.inlineData));
  const firstByteTimeoutMs =
    typeof customFirstByteTimeoutMs === 'number'
      ? customFirstByteTimeoutMs
      : hasMediaPart
      ? DEFAULT_MEDIA_FIRST_BYTE_TIMEOUT_MS
      : DEFAULT_FIRST_BYTE_TIMEOUT_MS;
  const idleTimeoutMs =
    typeof customIdleTimeoutMs === 'number' ? customIdleTimeoutMs : DEFAULT_STREAM_IDLE_TIMEOUT_MS;

  const useDirectGeminiSse = provider === 'gemini' && !vertexai && !createGeminiClientFn;
  const geminiClient =
    provider === 'gemini' && !useDirectGeminiSse
      ? (createGeminiClientFn || defaultCreateGeminiClient)(secretKey, Boolean(vertexai))
      : null;
  let lastErr = null;
  const overallStart = performance.now();

  for (const targetModelId of orderedCandidates) {
    if (signal?.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }

    let attemptMaxTokens = maxOutputTokens;
    let attemptThinkingBudget = thinkingBudget;

    for (let attempt = 0; attempt < 2; attempt++) {
      const effectiveThinkingConfig =
        provider === 'gemini'
          ? buildGeminiThinkingConfig(targetModelId, attemptThinkingBudget)
          : null;
      const effectiveThinkingBudget =
        typeof effectiveThinkingConfig?.thinkingBudget === 'number'
          ? effectiveThinkingConfig.thinkingBudget
          : null;
      const usedThinkingConfig = effectiveThinkingConfig !== null;
      const effectiveMaxTokens = computeEffectiveMaxOutputTokens({
        provider,
        modelId: targetModelId,
        maxOutputTokens: attemptMaxTokens,
        effectiveThinkingBudget,
        effectiveThinkingConfig,
        reasoningEffort,
      });

      const attemptController = new AbortController();
      const onParentAbort = () => attemptController.abort();
      if (signal) {
        if (signal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }
        signal.addEventListener('abort', onParentAbort, { once: true });
      }

      try {
        let fullText = '';
        let ttftMs = null;
        let finishReason = '';

        const handlePiece = (text) => {
          if (!text || signal?.aborted || attemptController.signal.aborted) return;
          if (ttftMs === null) {
            ttftMs = Math.round(performance.now() - overallStart);
            onMeta?.({ ttftMs, modelId: targetModelId, done: false });
          }
          fullText += text;
          onChunk?.(text);
        };

        if (provider === 'openai') {
          await streamOpenAIModel({
            apiKey: secretKey,
            modelId: targetModelId,
            systemInstruction,
            history,
            parts: hydratedParts,
            temperature,
            maxOutputTokens: effectiveMaxTokens,
            reasoningEffort,
            signal: attemptController.signal,
            onTextChunk: handlePiece,
            onFinishReason: (r) => {
              if (r) finishReason = r;
            },
            firstByteTimeoutMs,
            idleTimeoutMs,
            fetchImpl,
          });
        } else if (provider === 'claude') {
          await streamClaudeModel({
            apiKey: secretKey,
            modelId: targetModelId,
            systemInstruction,
            history,
            parts: hydratedParts,
            temperature,
            maxOutputTokens: effectiveMaxTokens,
            signal: attemptController.signal,
            onTextChunk: handlePiece,
            onFinishReason: (r) => {
              if (r) finishReason = r;
            },
            firstByteTimeoutMs,
            idleTimeoutMs,
            fetchImpl,
          });
        } else if (useDirectGeminiSse) {
          await streamGeminiDirectSSE({
            apiKey: secretKey,
            modelId: targetModelId,
            systemInstruction,
            contents: geminiContents,
            temperature,
            topP,
            maxOutputTokens: effectiveMaxTokens,
            thinkingBudget: effectiveThinkingBudget,
            thinkingConfig: effectiveThinkingConfig,
            signal: attemptController.signal,
            onTextChunk: handlePiece,
            onFinishReason: (r) => {
              if (r) finishReason = r;
            },
            firstByteTimeoutMs,
            idleTimeoutMs,
            fetchImpl,
          });
        } else {
          const sdkConfig = {
            systemInstruction,
            temperature,
            topP,
            maxOutputTokens: effectiveMaxTokens,
            ...(usedThinkingConfig ? { thinkingConfig: effectiveThinkingConfig } : {}),
            abortSignal: attemptController.signal,
          };
          const stream = await geminiClient.models.generateContentStream({
            model: targetModelId,
            contents: geminiContents,
            config: sdkConfig,
          });
          for await (const chunk of stream) {
            if (signal?.aborted || attemptController.signal.aborted) break;
            const reason = chunk?.candidates?.[0]?.finishReason || chunk?.promptFeedback?.blockReason;
            if (reason) finishReason = reason;
            handlePiece(chunk?.text || '');
          }
        }

        if (!fullText.trim()) {
          if (
            attempt === 0 &&
            (finishReason === 'MAX_TOKENS' ||
              finishReason === 'length' ||
              (typeof effectiveThinkingBudget === 'number' && effectiveThinkingBudget > 0) ||
              Boolean(effectiveThinkingConfig?.thinkingLevel && effectiveThinkingConfig.thinkingLevel !== 'MINIMAL'))
          ) {
            attemptMaxTokens = Math.min(8192, Math.max(effectiveMaxTokens * 2, 1200));
            if (provider === 'gemini' && !requiresGeminiThinking(targetModelId)) {
              attemptThinkingBudget = 0;
            }
            continue;
          }
          throw createEmptyResponseError(targetModelId, finishReason);
        }

        clearModelDemotion(keyScope, provider, targetModelId);
        const totalMs = Math.round(performance.now() - overallStart);
        onMeta?.({
          ttftMs: ttftMs ?? totalMs,
          totalMs,
          modelId: targetModelId,
          done: true,
        });

        return fullText;
      } catch (err) {
        if (signal?.aborted || (isAbortError(err) && !err?.isTimeout)) {
          throw err;
        }
        if (isAuthError(err)) {
          throw new Error(
            `${summarizeProbeError(err, secretKey, provider)} Open Settings (⚙) and click "⚡ Re-Scan Saved Key" to verify your key.`,
            { cause: err }
          );
        }
        lastErr = err;
        if (provider === 'gemini' && attempt === 0 && isBadArgumentWithThinkingConfig(err, usedThinkingConfig)) {
          modelsWithoutThinkingConfig.add(targetModelId);
          continue;
        }
        markModelDemoted(keyScope, provider, targetModelId, err);
        break;
      } finally {
        if (signal) signal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  throw new Error(redactApiSecrets(lastErr?.message || 'AI stream failed', secretKey), {
    cause: lastErr,
  });
}

async function transcribeWithOpenAI(openAiKey, audioBase64, mimeType = 'audio/wav', signal = null, fetchImpl = globalThis.fetch) {
  const bytes = Buffer.from(audioBase64, 'base64');
  const blob = new Blob([bytes], { type: mimeType });
  const ext = mimeType.includes('webm') ? 'webm' : mimeType.includes('mp3') ? 'mp3' : 'wav';

  for (const sttModel of ['gpt-4o-mini-transcribe', 'whisper-1']) {
    const form = new FormData();
    form.append('file', blob, `audio.${ext}`);
    form.append('model', sttModel);
    form.append('language', 'en');
    const res = await fetchImpl(`${OPENAI_API_BASE}/audio/transcriptions`, {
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

async function transcribeWithGeminiDirectSSE(
  apiKey,
  audioBase64,
  mimeType = 'audio/wav',
  onPartialText = null,
  signal = null,
  fetchImpl = globalThis.fetch,
  candidateModels = null,
  keyScope = ''
) {
  const prompt = `Transcribe English speech verbatim. If silence/noise only, reply: [SILENCE]. Output text only.`;
  const modelsToTry =
    Array.isArray(candidateModels) && candidateModels.length > 0
      ? candidateModels
      : ['gemini-flash-lite-latest', 'gemini-flash-latest'];
  let lastErr = null;

  for (const sttModel of modelsToTry) {
    if (signal?.aborted) break;
    const attemptCtrl = new AbortController();
    const onParentAbort = () => attemptCtrl.abort();
    const timeoutId = setTimeout(() => attemptCtrl.abort(), 8000);
    if (typeof timeoutId.unref === 'function') timeoutId.unref();
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

    try {
      const thinkingConfig = buildGeminiThinkingConfig(sttModel, 0);
      let accumulated = '';
      await streamGeminiDirectSSE({
        apiKey,
        modelId: sttModel,
        systemInstruction: '',
        contents: [
          {
            role: 'user',
            parts: [{ inlineData: { data: audioBase64, mimeType } }, { text: prompt }],
          },
        ],
        temperature: 0.0,
        topP: 0.9,
        maxOutputTokens: 240,
        thinkingConfig,
        signal: attemptCtrl.signal,
        firstByteTimeoutMs: 7000,
        idleTimeoutMs: 7000,
        fetchImpl,
        onTextChunk: (part) => {
          if (!part) return;
          accumulated += part;
          const cleaned = accumulated.trim();
          if (cleaned && !/^\[SILENCE/i.test(cleaned)) {
            onPartialText?.(cleaned);
          }
        },
      });
      if (keyScope) clearModelDemotion(keyScope, 'gemini', sttModel);
      const text = accumulated.trim();
      if (/^\[SILENCE\]/i.test(text)) {
        return { isSilence: true, text: '' };
      }
      if (!text) continue;
      return { isSilence: false, text };
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || isAuthError(err)) throw err;
      if (keyScope) markModelDemoted(keyScope, 'gemini', sttModel, err);
      if (isTransientRateLimit(err) || /resource_exhausted|429/i.test(err?.message || '')) {
        livePartialSttCooldownByProvider.set('gemini', Date.now() + 8000);
      }
    } finally {
      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  }

  if (lastErr) throw lastErr;
  return { isSilence: true, text: '' };
}

async function transcribeWithGeminiClient(
  geminiClient,
  audioBase64,
  mimeType = 'audio/wav',
  onPartialText = null,
  signal = null,
  candidateModels = null,
  keyScope = ''
) {
  const prompt = `Transcribe English speech verbatim. If silence/noise only, reply: [SILENCE]. Output text only.`;
  const modelsToTry =
    Array.isArray(candidateModels) && candidateModels.length > 0
      ? candidateModels
      : ['gemini-flash-lite-latest', 'gemini-flash-latest'];

  let lastErr = null;
  for (const sttModel of modelsToTry) {
    if (signal?.aborted) break;
    const attemptCtrl = new AbortController();
    const onParentAbort = () => attemptCtrl.abort();
    const timeoutId = setTimeout(() => attemptCtrl.abort(), 8000);
    if (typeof timeoutId.unref === 'function') timeoutId.unref();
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
      if (keyScope) clearModelDemotion(keyScope, 'gemini', sttModel);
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
      if (keyScope) markModelDemoted(keyScope, 'gemini', sttModel, err);
      if (isTransientRateLimit(err) || /resource_exhausted|429/i.test(err?.message || '')) {
        livePartialSttCooldownByProvider.set('gemini', Date.now() + 8000);
      }
    } finally {
      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  }

  if (lastErr) throw lastErr;
  return { isSilence: true, text: '' };
}

async function transcribeLiveSnippetProxy(payload = {}, deps = {}) {
  const {
    provider = 'gemini',
    modelId = '',
    candidateModels = [],
    vertexai = false,
    audioBase64 = '',
    audioRefId = '',
    mimeType = 'audio/wav',
    isPartial = false,
  } = payload || {};

  const {
    getStoredKey = () => '',
    getAudioBuffer = null,
    onPartial = null,
    signal = null,
    fetchImpl = globalThis.fetch,
    createGeminiClientFn = null,
  } = deps;

  let resolvedBase64 = audioBase64;
  let resolvedMime = mimeType;
  if (!resolvedBase64 && audioRefId && typeof getAudioBuffer === 'function') {
    const cached = getAudioBuffer(audioRefId);
    if (cached?.base64) {
      resolvedBase64 = cached.base64;
      resolvedMime = cached.mimeType || mimeType;
    }
  }

  if (!resolvedBase64) return { isSilence: true, text: '' };

  const geminiKey = normalizeSecretInput(getStoredKey('gemini'));
  const openAiKey = normalizeSecretInput(getStoredKey('openai'));
  const activeSttProvider =
    provider === 'gemini' && geminiKey ? 'gemini' : openAiKey ? 'openai' : geminiKey ? 'gemini' : provider;

  const cooldownUntil = livePartialSttCooldownByProvider.get(activeSttProvider) || 0;
  if (isPartial && Date.now() < cooldownUntil) {
    return { isSilence: true, text: '', throttled: true };
  }

  const runGeminiStt = async (key) => {
    const keyScope = getDemotionScope(key);
    const rawCandidates = Array.from(
      new Set(
        [
          ...(provider === 'gemini' && modelId ? [modelId] : []),
          ...(Array.isArray(candidateModels) ? candidateModels : []),
          'gemini-flash-lite-latest',
          'gemini-flash-latest',
        ].filter((id) => typeof id === 'string' && id.trim() && /^(?:gemini|gemma)-/i.test(id.trim()))
      )
    ).slice(0, 5);
    const orderedCandidates = prioritizeCandidates(keyScope, 'gemini', rawCandidates);

    if (!vertexai && !createGeminiClientFn) {
      return await transcribeWithGeminiDirectSSE(
        key,
        resolvedBase64,
        resolvedMime,
        onPartial,
        signal,
        fetchImpl,
        orderedCandidates,
        keyScope
      );
    }
    const client = (createGeminiClientFn || defaultCreateGeminiClient)(key, Boolean(vertexai));
    if (!client) return { isSilence: true, text: '' };
    return await transcribeWithGeminiClient(
      client,
      resolvedBase64,
      resolvedMime,
      onPartial,
      signal,
      orderedCandidates,
      keyScope
    );
  };

  try {
    if (provider === 'gemini' && geminiKey) {
      return await runGeminiStt(geminiKey);
    }

    if (openAiKey) {
      const text = await transcribeWithOpenAI(
        openAiKey,
        resolvedBase64,
        resolvedMime,
        signal,
        fetchImpl
      );
      if (!text) return { isSilence: true, text: '' };
      onPartial?.(text);
      return { isSilence: false, text };
    }

    if (geminiKey) {
      return await runGeminiStt(geminiKey);
    }

    return { isSilence: true, text: '' };
  } catch (err) {
    if (isTransientRateLimit(err) || /resource_exhausted|429/i.test(err?.message || '')) {
      livePartialSttCooldownByProvider.set(activeSttProvider, Date.now() + 8000);
    }
    return { isSilence: true, text: '', error: err?.message || null };
  }
}

async function warmupProvider(provider = 'gemini', { fetchImpl = globalThis.fetch } = {}) {
  const target =
    provider === 'openai'
      ? 'https://api.openai.com'
      : provider === 'claude'
      ? 'https://api.anthropic.com'
      : 'https://generativelanguage.googleapis.com';

  if (fetchImpl !== globalThis.fetch && typeof fetchImpl === 'function') {
    try {
      await fetchImpl(`${target}/`, { method: 'HEAD' });
      return true;
    } catch {
      return false;
    }
  }

  const session = getHttp2Session(target);
  if (session) {
    try {
      const ok = await new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => {
          if (!done) {
            done = true;
            destroyHttp2SessionEntry(target, session);
            resolve(false);
          }
        }, 2500);
        if (typeof timer.unref === 'function') timer.unref();
        session.ping((err) => {
          if (!done) {
            done = true;
            clearTimeout(timer);
            if (err) destroyHttp2SessionEntry(target, session);
            resolve(!err);
          }
        });
      });
      if (ok) return true;
    } catch {
      destroyHttp2SessionEntry(target, session);
      // fall through to HTTPS keep-alive HEAD warmup
    }
  }

  try {
    await new Promise((resolve) => {
      const req = https.request(
        `${target}/`,
        { method: 'HEAD', agent: keepAliveHttpsAgent, timeout: 2500 },
        (res) => {
          res.resume();
          resolve(true);
        }
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.end();
    });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  PROVIDER_MODELS,
  DEFAULT_MODELS,
  FALLBACK_MODELS_BY_PROVIDER,
  discoverAndTestModelsProxy,
  streamAIRequestProxy,
  transcribeLiveSnippetProxy,
  warmupProvider,
  summarizeProbeError,
  isAuthError,
};
