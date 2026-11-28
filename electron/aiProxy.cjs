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
  gemini: ['gemini-flash-latest', 'gemini-3.8-flash'],
  openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
  claude: ['claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001', 'claude-3-7-sonnet-latest'],
};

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
    err?.status === 400 ||
    msg.includes('400') ||
    msg.includes('invalid argument') ||
    msg.includes('thinking')
  );
}

function isAbortError(err) {
  return err?.name === 'AbortError' || (err?.message || '').toLowerCase().includes('aborted');
}

function supportsThinkingConfig(modelId) {
  if (!modelId || modelsWithoutThinkingConfig.has(modelId)) return false;
  return /gemini-(2\.5|3)/i.test(modelId) && !/lite/i.test(modelId);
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

  onProgress?.({
    completed: 0,
    total: candidates.length,
    availableCount: 0,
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
      onProgress?.({
        completed,
        total: candidates.length,
        availableCount,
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
    error:
      availableModels.length > 0
        ? null
        : firstFailure || listWarning || 'No models available for this API key.',
  };
}

async function consumeSseStream(response, signal, onDataLine) {
  if (!response.body) {
    throw new Error('Streaming response body unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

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
      const { value, done } = await reader.read();
      if (done) break;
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
  signal,
  onTextChunk,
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

    const res = await fetchImpl(`${OPENAI_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const err = await parseErrorResponse(res, 'OpenAI stream error', apiKey);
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
        if (retried) continue;
      }
      throw err;
    }

    await consumeSseStream(res, signal, (payload) => {
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta) {
          onTextChunk(delta);
        }
      } catch {
        // ignore partial non-JSON lines
      }
    });
    return;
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
  fetchImpl = globalThis.fetch,
}) {
  const messages = buildClaudeMessages(history, parts);

  const res = await fetchImpl(`${ANTHROPIC_API_BASE}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model: modelId,
      system: systemInstruction || '',
      max_tokens: maxOutputTokens,
      temperature: Math.min(1, Math.max(0, temperature)),
      messages,
      stream: true,
    }),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Claude stream error', apiKey);
  }

  await consumeSseStream(res, signal, (payload) => {
    try {
      const json = JSON.parse(payload);
      if (json?.type === 'content_block_delta' && json?.delta?.type === 'text_delta') {
        const text = json.delta.text;
        if (text) onTextChunk(text);
      } else if (json?.type === 'error' && json?.error?.message) {
        throw new Error(redactApiSecrets(json.error.message, apiKey));
      }
    } catch (parseErr) {
      if (parseErr instanceof SyntaxError) return;
      throw parseErr;
    }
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
  } = payload || {};

  const {
    getStoredKey = () => '',
    onChunk = null,
    onMeta = null,
    signal = null,
    fetchImpl = globalThis.fetch,
    createGeminiClientFn = defaultCreateGeminiClient,
  } = deps;

  const secretKey = normalizeSecretInput(getStoredKey(provider));
  if (!secretKey) {
    throw new Error(`No API key stored in Vault for ${provider}. Open Settings (⚙) to add your key.`);
  }

  const defaultFallbacks = FALLBACK_MODELS_BY_PROVIDER[provider] || [];
  const primaryModel = modelId || DEFAULT_MODELS[provider] || DEFAULT_MODELS.gemini;
  const orderedCandidates = Array.from(
    new Set([primaryModel, ...defaultFallbacks, ...(Array.isArray(candidateModels) ? candidateModels : [])])
  )
    .filter(Boolean)
    .slice(0, 4);

  const geminiContents = [
    ...(Array.isArray(history) ? history : []),
    { role: 'user', parts: (Array.isArray(parts) ? parts : []).map((p) => (typeof p === 'string' ? { text: p } : p)) },
  ];

  const geminiClient = provider === 'gemini' ? createGeminiClientFn(secretKey, Boolean(vertexai)) : null;
  let lastErr = null;
  const overallStart = performance.now();

  for (const targetModelId of orderedCandidates) {
    if (signal?.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const usedThinkingConfig =
        provider === 'gemini' && thinkingBudget !== null && supportsThinkingConfig(targetModelId);

      try {
        let fullText = '';
        let ttftMs = null;

        const handlePiece = (text) => {
          if (!text || signal?.aborted) return;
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
            parts,
            temperature,
            maxOutputTokens,
            signal,
            onTextChunk: handlePiece,
            fetchImpl,
          });
        } else if (provider === 'claude') {
          await streamClaudeModel({
            apiKey: secretKey,
            modelId: targetModelId,
            systemInstruction,
            history,
            parts,
            temperature,
            maxOutputTokens,
            signal,
            onTextChunk: handlePiece,
            fetchImpl,
          });
        } else {
          const config = {
            systemInstruction,
            temperature,
            topP,
            maxOutputTokens,
            ...(usedThinkingConfig ? { thinkingConfig: { thinkingBudget } } : {}),
            ...(signal ? { abortSignal: signal } : {}),
          };
          const stream = await geminiClient.models.generateContentStream({
            model: targetModelId,
            contents: geminiContents,
            config,
          });
          for await (const chunk of stream) {
            if (signal?.aborted) break;
            handlePiece(chunk?.text || '');
          }
        }

        const totalMs = Math.round(performance.now() - overallStart);
        onMeta?.({
          ttftMs: ttftMs ?? totalMs,
          totalMs,
          modelId: targetModelId,
          done: true,
        });

        return fullText;
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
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
        break;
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

async function transcribeWithGeminiClient(geminiClient, audioBase64, mimeType = 'audio/wav', onPartialText = null, signal = null) {
  const prompt = `Transcribe the COMPLETE English speech in this live call clip verbatim word-for-word from start to end without omitting or summarizing anything.
- Primary language: English.
- If there is ONLY silence, breathing, or noise with no intelligible words, reply strictly: [SILENCE]
- Otherwise output ONLY the clean spoken text (no quotes, no labels, no commentary).`;

  const streamRes = await geminiClient.models.generateContentStream({
    model: 'gemini-flash-lite-latest',
    contents: [
      {
        role: 'user',
        parts: [{ inlineData: { data: audioBase64, mimeType } }, { text: prompt }],
      },
    ],
    config: {
      temperature: 0.0,
      maxOutputTokens: 280,
      ...(signal ? { abortSignal: signal } : {}),
    },
  });

  let accumulated = '';
  for await (const chunk of streamRes) {
    if (signal?.aborted) break;
    const part = chunk?.text || '';
    if (!part) continue;
    accumulated += part;
    const cleaned = accumulated.trim();
    if (cleaned && !/^\[SILENCE/i.test(cleaned)) {
      onPartialText?.(cleaned);
    }
  }
  const text = accumulated.trim();
  if (!text || /^\[SILENCE\]/i.test(text)) {
    return { isSilence: true, text: '' };
  }
  return { isSilence: false, text };
}

async function transcribeLiveSnippetProxy(payload = {}, deps = {}) {
  const {
    provider = 'gemini',
    vertexai = false,
    audioBase64 = '',
    mimeType = 'audio/wav',
  } = payload || {};

  const {
    getStoredKey = () => '',
    onPartial = null,
    signal = null,
    fetchImpl = globalThis.fetch,
    createGeminiClientFn = defaultCreateGeminiClient,
  } = deps;

  if (!audioBase64) return { isSilence: true, text: '' };

  try {
    const geminiKey = normalizeSecretInput(getStoredKey('gemini'));
    const openAiKey = normalizeSecretInput(getStoredKey('openai'));

    if (provider === 'gemini' && geminiKey) {
      const client = createGeminiClientFn(geminiKey, Boolean(vertexai));
      if (client) {
        return await transcribeWithGeminiClient(
          client,
          audioBase64,
          mimeType,
          onPartial,
          signal
        );
      }
    }

    if (openAiKey) {
      const text = await transcribeWithOpenAI(
        openAiKey,
        audioBase64,
        mimeType,
        signal,
        fetchImpl
      );
      if (!text) return { isSilence: true, text: '' };
      onPartial?.(text);
      return { isSilence: false, text };
    }

    if (geminiKey) {
      const fallbackGemini = createGeminiClientFn(geminiKey, Boolean(vertexai));
      if (fallbackGemini) {
        return await transcribeWithGeminiClient(
          fallbackGemini,
          audioBase64,
          mimeType,
          onPartial,
          signal
        );
      }
    }

    return { isSilence: true, text: '' };
  } catch {
    return { isSilence: true, text: '' };
  }
}

async function warmupProvider(provider = 'gemini', { fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') return false;
  const target =
    provider === 'openai'
      ? 'https://api.openai.com/'
      : provider === 'claude'
      ? 'https://api.anthropic.com/'
      : 'https://generativelanguage.googleapis.com/';
  try {
    await fetchImpl(target, { method: 'HEAD' });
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
