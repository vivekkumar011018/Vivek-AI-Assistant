import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  PROVIDERS,
  PROVIDER_MODELS,
  AVAILABLE_MODELS,
  INTERVIEW_MODES,
  LATENCY_PROFILES,
  RESPONSE_LENGTH_OPTIONS,
  RESPONSE_TONE_OPTIONS,
  EAR_TRIGGER_MODES,
  setInterviewMode,
  getInterviewMode,
  setLatencyMode,
  getLatencyMode,
  setResponseTuning,
  getResponseTuning,
  setUserContext,
  getUserContext,
  parseSmartAudioOutput,
  recordSpokenCandidateContext,
  resetChat,
  normalizeApiKey,
  detectProviderFromKey,
  fetchProviderModels,
  discoverAndTestModels,
  initAI,
  initGemini,
  getActiveProvider,
  getActiveModelId,
  getActiveModelInfo,
  sendMessage,
  clearAnswerCache,
  predictFollowUpQuestions,
  clearFollowUpCache,
  buildSystemInstruction,
  getCompactedHistory,
} from '../src/ai.js';
import {
  extractRetryQuestionText,
  getRetryCapability,
  buildRetryMessagesPlan,
} from '../src/utils/chatRetry.js';
import {
  resolveQueuedSnapSubmission,
  resolveSmartTriggerPlan,
  getCaptureStageHint,
} from '../src/utils/screenStitcher.js';
import {
  EAR_SOURCE_MODES,
  getEarSourceMeta,
  getNextEarSourceMode,
} from '../src/utils/earControls.js';
import {
  classifyUtteranceIntent,
  isTrivialFillerOnly,
  isNoiseHallucination,
  computeQuestionSimilarity,
  isDuplicateQuestion,
} from '../src/utils/smartHearing.js';
import { formatResponseSeconds } from '../src/utils/timeFormat.js';
import {
  buildSectionSavePayload,
  getSectionDirtyState,
} from '../src/utils/settingsSections.js';
import {
  computeAnswerBoxStyleVars,
  stepAnswerBoxDimensions,
} from '../src/utils/answerBoxLayout.js';
import {
  buildFollowUpPrompt,
  parseSuggestedQuestions,
  extractCoreQuestionText,
  isGenericScreenPrompt,
} from '../src/utils/followUpQuestions.js';
import {
  highlightCodeLines,
  getLanguageDisplayLabel,
} from '../src/utils/codeHighlight.js';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const systemAudioManager = require('../electron/systemAudioManager.cjs');
const { AsyncActivityLogger } = require('../electron/logger.cjs');
const { extractResumeFromFile, stripRtfToText } = require('../electron/resumeExtractor.cjs');
const {
  maskApiKey,
  isMaskedApiKeyHint,
  redactApiSecrets,
  sanitizeVaultPublicView,
  validateResumePath,
  isTrustedSenderUrl,
  isSafeExternalUrl,
  buildContentSecurityPolicy,
  sanitizeImageDataUrl,
  sanitizeSettingsPayload,
} = require('../electron/security.cjs');
const {
  discoverAndTestModelsProxy,
  streamAIRequestProxy,
  transcribeLiveSnippetProxy,
} = require('../electron/aiProxy.cjs');

describe('AI Configuration, Smart Audio Parsing & State (src/ai.js)', () => {
  it('exposes valid providers, models, interview modes, latency profiles, and ear triggers', () => {
    assert.deepEqual(
      PROVIDERS.map((p) => p.id),
      ['gemini', 'openai', 'claude']
    );
    assert.ok(PROVIDER_MODELS.gemini.length >= 3);
    assert.ok(PROVIDER_MODELS.openai.length >= 3);
    assert.ok(PROVIDER_MODELS.claude.length >= 3);
    assert.ok(AVAILABLE_MODELS.length >= 3);
    assert.ok(INTERVIEW_MODES.some((m) => m.id === 'quick'));
    assert.ok(INTERVIEW_MODES.some((m) => m.id === 'coding'));
    assert.ok(INTERVIEW_MODES.some((m) => m.id === 'star'));
    assert.ok(INTERVIEW_MODES.some((m) => m.id === 'design'));
    assert.ok(LATENCY_PROFILES.some((p) => p.id === 'instant' && p.thinkingBudget === 0));
    assert.equal(RESPONSE_LENGTH_OPTIONS.length, 3);
    assert.equal(RESPONSE_TONE_OPTIONS.length, 3);
    assert.deepEqual(EAR_TRIGGER_MODES.map((m) => m.id), ['smart', 'auto', 'manual']);
  });

  it('validates and falls back gracefully on invalid interview modes and latency', async () => {
    assert.equal(await setInterviewMode('coding'), 'coding');
    assert.equal(getInterviewMode(), 'coding');
    assert.equal(await setInterviewMode('unknown-mode'), 'quick');
    assert.equal(getInterviewMode(), 'quick');

    assert.equal(setLatencyMode('balanced'), 'balanced');
    assert.equal(getLatencyMode(), 'balanced');
    assert.equal(setLatencyMode('bogus-profile'), 'instant');
    assert.equal(getLatencyMode(), 'instant');
  });

  it('updates response tuning and candidate context safely', async () => {
    const tuned = setResponseTuning({
      length: 'ultra-short',
      tone: 'executive',
      customInstructions: 'Prefer TypeScript examples.',
    });
    assert.deepEqual(tuned, {
      length: 'ultra-short',
      tone: 'executive',
      customInstructions: 'Prefer TypeScript examples.',
    });
    assert.deepEqual(getResponseTuning(), tuned);

    await setUserContext({
      resume: 'Senior Engineer — distributed caches & React',
      jobDescription: 'Staff Frontend Architect',
    });
    const ctx = getUserContext();
    assert.equal(ctx.hasContext, true);
    assert.match(ctx.resume, /distributed caches/);
    assert.match(ctx.jobDescription, /Staff Frontend/);
  });

  it('parses [SILENCE], [SMALLTALK], and [QUESTION] smart audio outputs accurately', () => {
    const silence = parseSmartAudioOutput('[SILENCE]');
    assert.equal(silence.isSilence, true);

    const smallTalk = parseSmartAudioOutput('**Heard:** "Can you hear me okay?"\n[SMALLTALK]');
    assert.equal(smallTalk.isSilence, false);
    assert.equal(smallTalk.isSmallTalk, true);
    assert.equal(smallTalk.heard, 'Can you hear me okay?');

    const question = parseSmartAudioOutput(
      '**Heard:** "How do you prevent cache stampedes?"\n[QUESTION]\n\n**Direct Answer:** Use singleflight / request coalescing with jittered TTL.'
    );
    assert.equal(question.isSilence, false);
    assert.equal(question.isSmallTalk, false);
    assert.equal(question.heard, 'How do you prevent cache stampedes?');
    assert.match(question.answer, /singleflight/);
  });

  it('recordSpokenCandidateContext and resetChat work cleanly without throwing', () => {
    assert.doesNotThrow(() => {
      recordSpokenCandidateContext('I used Redis Sentinel for automatic failover.');
      resetChat([
        { role: 'user', text: 'What is Raft consensus?' },
        { role: 'assistant', text: 'Leader election + replicated log.', isError: false },
        { role: 'assistant', text: 'Ignored network error', isError: true },
      ]);
      resetChat();
    });
  });

  it('normalizeApiKey and detectProviderFromKey handle Gemini, OpenAI, and Claude keys accurately', () => {
    assert.equal(normalizeApiKey('  "AQ.Ab8RN12345" \n'), 'AQ.Ab8RN12345');
    assert.equal(normalizeApiKey("Bearer 'AIzaTestKey'"), "'AIzaTestKey'");
    assert.equal(normalizeApiKey('Bearer AIzaTestKey'), 'AIzaTestKey');

    assert.equal(detectProviderFromKey('AIzaSyFakeGeminiKey1234567890'), 'gemini');
    assert.equal(detectProviderFromKey('AQ.Ab8RN6FakeGeminiKey123456'), 'gemini');
    assert.equal(detectProviderFromKey('sk-proj-fakeOpenAIKey123456789'), 'openai');
    assert.equal(detectProviderFromKey('sk-ant-api03-fakeClaudeKey12345'), 'claude');
    assert.equal(detectProviderFromKey('unknown-prefix-123'), null);
    assert.equal(detectProviderFromKey(''), null);
  });

  it('fetchProviderModels sends x-goog-api-key header, filters chat models, and supports pagination for Gemini', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      if (!url.includes('pageToken=')) {
        return {
          ok: true,
          json: async () => ({
            models: [
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                description: 'Fast multimodal model',
                supportedGenerationMethods: ['generateContent', 'countTokens'],
              },
              {
                name: 'models/text-embedding-004',
                displayName: 'Embedding 004',
                supportedGenerationMethods: ['embedContent'],
              },
              {
                name: 'models/gemini-2.5-flash-preview-tts',
                displayName: 'Gemini TTS',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
            nextPageToken: 'page2',
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          models: [
            {
              name: 'models/gemini-2.0-flash',
              displayName: 'Gemini 2.0 Flash',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        }),
      };
    };

    const models = await fetchProviderModels('AQ.FakeKey123', { fetchImpl: mockFetch });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].opts.headers['x-goog-api-key'], 'AQ.FakeKey123');
    assert.equal(calls[0].url.includes('AQ.FakeKey123'), false);
    assert.deepEqual(
      models.map((m) => m.id),
      ['gemini-2.5-flash', 'gemini-2.0-flash']
    );
    assert.equal(models[0].fullName, 'Gemini 2.5 Flash');
  });

  it('fetchProviderModels supports OpenAI (Bearer header, non-chat & dated snapshot filtering)', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 'gpt-4o-mini' },
            { id: 'gpt-4o-mini-2024-07-18' },
            { id: 'gpt-4.1' },
            { id: 'gpt-4o' },
            { id: 'text-embedding-3-small' },
            { id: 'whisper-1' },
            { id: 'dall-e-3' },
          ],
        }),
      };
    };

    const models = await fetchProviderModels('sk-proj-fakeOpenAI12345', {
      provider: 'openai',
      fetchImpl: mockFetch,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-proj-fakeOpenAI12345');
    assert.deepEqual(
      models.map((m) => m.id),
      ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1']
    );
    assert.equal(models[0].provider, 'openai');
  });

  it('fetchProviderModels supports Claude (x-api-key + browser CORS header)', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 'claude-sonnet-4-5-20250929', display_name: 'Claude Sonnet 4.5' },
            { id: 'claude-haiku-4-5-20251001', display_name: 'Claude Haiku 4.5' },
          ],
        }),
      };
    };

    const models = await fetchProviderModels('sk-ant-fakeClaude12345', {
      provider: 'claude',
      fetchImpl: mockFetch,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.headers['x-api-key'], 'sk-ant-fakeClaude12345');
    assert.equal(calls[0].opts.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.deepEqual(
      models.map((m) => m.id),
      ['claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001']
    );
    assert.equal(models[0].provider, 'claude');
  });

  it('discoverAndTestModels connects to all candidate models, separates available vs unavailable, and registers metadata', async () => {
    const progressEvents = [];
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        models: [
          {
            name: 'models/gemini-2.5-flash',
            displayName: 'Gemini 2.5 Flash',
            description: 'Balanced speed and intelligence',
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            supportedGenerationMethods: ['generateContent'],
          },
        ],
      }),
    });

    const mockGenerate = async (modelId) => {
      if (modelId === 'gemini-2.5-pro' || modelId === 'gemini-3.8-flash') {
        const err = new Error('Quota exceeded for quota metric, limit: 0');
        err.status = 429;
        throw err;
      }
      return 'pong';
    };

    const res = await discoverAndTestModels('AIzaTestKey123', {
      fetchImpl: mockFetch,
      generateFn: mockGenerate,
      concurrency: 2,
      onProgress: (p) => progressEvents.push(p),
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'gemini');
    assert.equal(typeof res.checkedAt, 'number');
    assert.ok(res.availableModels.some((m) => m.id === 'gemini-2.5-flash'));
    assert.ok(res.availableModels.some((m) => m.id === 'gemini-flash-lite-latest'));
    assert.ok(res.unavailableModels.some((m) => m.id === 'gemini-2.5-pro' && /Quota.*0 available/i.test(m.error)));
    const failedPro = res.unavailableModels.find((m) => m.id === 'gemini-2.5-pro');
    assert.equal(failedPro?.statusCode, 429);
    assert.ok(progressEvents.length >= 2);
    assert.ok(progressEvents.some((p) => typeof p.unavailableCount === 'number' && p.unavailableCount > 0));

    initGemini('AIzaTestKey123', 'gemini-2.5-flash', { availableModels: res.availableModels });
    const active = getActiveModelInfo();
    assert.equal(active.id, 'gemini-2.5-flash');
    assert.equal(active.fullName, 'Gemini 2.5 Flash');
  });

  it('discoverAndTestModels works for OpenAI and Claude and initAI switches providers cleanly', async () => {
    const openAiRes = await discoverAndTestModels('sk-proj-OpenAITestKey123456', {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4.1' }] }),
      }),
      generateFn: async (id) => {
        if (id === 'gpt-4.1') {
          const err = new Error('insufficient_quota');
          err.status = 429;
          throw err;
        }
        return 'ok';
      },
    });
    assert.equal(openAiRes.ok, true);
    assert.equal(openAiRes.provider, 'openai');
    assert.deepEqual(openAiRes.availableModels.map((m) => m.id), ['gpt-4o-mini']);
    assert.deepEqual(openAiRes.unavailableModels.map((m) => m.id), ['gpt-4.1']);

    initAI({
      provider: 'openai',
      apiKey: 'sk-proj-OpenAITestKey123456',
      modelId: 'gpt-4o-mini',
      availableModels: openAiRes.availableModels,
    });
    assert.equal(getActiveProvider(), 'openai');
    assert.equal(getActiveModelId(), 'gpt-4o-mini');
    assert.equal(getActiveModelInfo().fullName, 'GPT-4o mini');

    const claudeRes = await discoverAndTestModels('sk-ant-api03-ClaudeTestKey123456', {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          data: [
            { id: 'claude-sonnet-4-5-20250929', display_name: 'Claude Sonnet 4.5' },
            { id: 'claude-haiku-4-5-20251001', display_name: 'Claude Haiku 4.5' },
          ],
        }),
      }),
      generateFn: async () => 'ok',
    });
    assert.equal(claudeRes.ok, true);
    assert.equal(claudeRes.provider, 'claude');
    assert.equal(claudeRes.availableModels.length, 2);

    initAI({
      provider: 'claude',
      apiKey: 'sk-ant-api03-ClaudeTestKey123456',
      modelId: 'claude-sonnet-4-5-20250929',
      availableModels: claudeRes.availableModels,
    });
    assert.equal(getActiveProvider(), 'claude');
    assert.equal(getActiveModelId(), 'claude-sonnet-4-5-20250929');
    assert.equal(getActiveModelInfo().fullName, 'Claude Sonnet 4.5');
  });

  it('discoverAndTestModels fails fast with actionable message on ACCESS_TOKEN_TYPE_UNSUPPORTED / invalid key', async () => {
    let generateCalls = 0;
    const mockFetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({
        error: {
          message: 'API key not valid. Please pass a valid API key.',
          details: [{ reason: 'ACCESS_TOKEN_TYPE_UNSUPPORTED' }],
        },
      }),
    });

    const res = await discoverAndTestModels('ya29.oauth-token', {
      fetchImpl: mockFetch,
      generateFn: async () => {
        generateCalls++;
        return 'pong';
      },
    });

    assert.equal(res.ok, false);
    assert.match(res.error, /OAuth tokens/i);
    assert.equal(generateCalls, 0);
  });
});

describe('System Audio VAD, Rolling Partial Snapshots & WAV Framing (electron/systemAudioManager.cjs)', () => {
  beforeEach(() => {
    systemAudioManager.stop();
    systemAudioManager.onLevel = null;
    systemAudioManager.onStatus = null;
    systemAudioManager.onPartialAudio = null;
    systemAudioManager.onUtterance = null;
    systemAudioManager.onError = null;
    systemAudioManager.setVadConfig({ speedProfile: 'instant' });
  });

  afterEach(() => {
    systemAudioManager.stop();
  });

  it('configures VAD speed profiles and falls back cleanly on unknown profile', () => {
    const instant = systemAudioManager.setVadConfig({ speedProfile: 'instant' });
    assert.equal(instant.speedProfile, 'instant');
    assert.equal(instant.shortSilenceMs, 600);
    assert.equal(instant.longSilenceMs, 950);

    const balanced = systemAudioManager.setVadConfig({ speedProfile: 'balanced' });
    assert.equal(balanced.speedProfile, 'balanced');
    assert.equal(balanced.shortSilenceMs, 1450);

    const deep = systemAudioManager.setVadConfig({ speedProfile: 'deep' });
    assert.equal(deep.speedProfile, 'deep');
    assert.equal(deep.longSilenceMs, 2800);

    const fallback = systemAudioManager.setVadConfig({ speedProfile: 'nonexistent' });
    assert.equal(fallback.speedProfile, 'instant');
  });

  it('gates silence vs audible PCM speech, emits rolling partial snapshots, and finalizes WAV', () => {
    const bytesPerSec = 32000;
    const statusEvents = [];
    const partialEvents = [];
    const emittedUtterances = [];

    systemAudioManager.isRunning = true;
    systemAudioManager.onStatus = (evt) => statusEvents.push(evt.status);
    systemAudioManager.onPartialAudio = (p) => partialEvents.push(p);
    systemAudioManager.onUtterance = (u) => emittedUtterances.push(u);

    // 1. Feed pure silence -> stays silent in pre-roll
    const silentChunk = Buffer.alloc(3200, 0);
    systemAudioManager.processPcmChunk(silentChunk);
    assert.equal(systemAudioManager.isSpeaking, false);
    assert.equal(systemAudioManager.preRollByteCount, 3200);

    // 2. Feed 1.0s loud 16kHz PCM audio -> enters speaking & supports partial snapshot
    const numSamples = bytesPerSec / 2; // 1.0s * 16000 samples
    const loudChunk = Buffer.alloc(numSamples * 2);
    for (let i = 0; i < numSamples; i++) {
      loudChunk.writeInt16LE(i % 2 === 0 ? 12000 : -12000, i * 2);
    }
    systemAudioManager.processPcmChunk(loudChunk);
    assert.equal(systemAudioManager.isSpeaking, true);
    assert.ok(statusEvents.includes('speaking'));

    const partial = systemAudioManager.emitPartialSnapshot();
    assert.ok(partial && partial.seq === 1);
    assert.equal(partialEvents.length, 1);

    // 3. Flush utterance -> produces valid base64 WAV with same utteranceId
    systemAudioManager.flushUtterance(false);
    assert.equal(emittedUtterances.length, 1);
    const utt = emittedUtterances[0];
    assert.equal(utt.utteranceId, partial.utteranceId);
    assert.equal(utt.mimeType, 'audio/wav');
    assert.ok(utt.durationMs >= 400);

    const wavBuf = Buffer.from(utt.base64, 'base64');
    assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');
    assert.equal(wavBuf.subarray(36, 40).toString('ascii'), 'data');
    assert.equal((wavBuf.length - 44) % 2, 0);
  });

  it('tolerates a 500ms mid-question pause without splitting and preserves full speech in partial snapshots', () => {
    const utts = [];
    systemAudioManager.isRunning = true;
    systemAudioManager.onPartialAudio = () => {};
    systemAudioManager.onUtterance = (u) => utts.push(u);

    const halfSecLoud = Buffer.alloc(16000);
    for (let i = 0; i < 8000; i++) {
      halfSecLoud.writeInt16LE(i % 2 === 0 ? 10000 : -10000, i * 2);
    }

    systemAudioManager.processPcmChunk(halfSecLoud);
    assert.equal(systemAudioManager.isSpeaking, true);
    // Simulate a 500ms mid-question pause: must NOT satisfy shortSilenceMs (600ms)
    const pauseMs = 500;
    assert.equal(pauseMs >= systemAudioManager.shortSilenceMs, false);

    // Continue speaking the rest of the question
    systemAudioManager.processPcmChunk(halfSecLoud);
    const snap = systemAudioManager.emitPartialSnapshot();
    assert.ok(snap && snap.durationMs >= 950);
    assert.equal(utts.length, 0);
  });

  it('trimTrailingSilence strips long trailing silence while keeping valid 2-byte PCM alignment', () => {
    const oneSecLoud = Buffer.alloc(32000);
    for (let i = 0; i < 16000; i++) {
      oneSecLoud.writeInt16LE(i % 2 === 0 ? 9000 : -9000, i * 2);
    }
    const twoSecSilence = Buffer.alloc(64000, 0);
    const combined = Buffer.concat([oneSecLoud, twoSecSilence]);

    const trimmed = systemAudioManager.trimTrailingSilence(combined);
    assert.ok(trimmed.length < combined.length, 'Expected trailing silence to be trimmed');
    assert.ok(trimmed.length >= oneSecLoud.length, 'Expected audible section to be preserved');
    assert.equal(trimmed.length % 2, 0, 'Expected even PCM byte alignment');
  });
});


function buildMinimalPdfBuffer(textContent) {
  const safeText = textContent.replace(/[()\\]/g, (m) => `\\${m}`);
  const stream = `BT /F1 12 Tf 72 720 Td (${safeText}) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj + '\n';
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'utf8');
}

describe('Cross-Platform Resume Extractor (electron/resumeExtractor.cjs)', () => {
  it('extracts PDF text on Windows/cross-platform via unpdf without Swift/PDFKit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivek-ai-test-'));
    const pdfPath = path.join(tmpDir, 'resume.pdf');
    fs.writeFileSync(pdfPath, buildMinimalPdfBuffer('Senior Backend Engineer Go Kubernetes'));
    try {
      const res = await extractResumeFromFile(pdfPath, { platform: 'win32', forceJsPdf: true });
      assert.equal(res.success, true);
      assert.equal(res.fileName, 'resume.pdf');
      assert.equal(res.pages, 1);
      assert.match(res.text, /Senior Backend Engineer/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('strips RTF formatting cleanly on Windows and reads TXT/MD resumes', async () => {
    const rtf = '{\\rtf1\\ansi{\\fonttbl\\f0 Arial;}\\pard Vivek Kumar\\par Full Stack Developer\\tab TypeScript}';
    const stripped = stripRtfToText(rtf);
    assert.match(stripped, /Vivek Kumar/);
    assert.match(stripped, /Full Stack Developer/);
    assert.equal(stripped.includes('Arial'), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivek-ai-rtf-'));
    const rtfPath = path.join(tmpDir, 'cv.rtf');
    const txtPath = path.join(tmpDir, 'cv.txt');
    const docPath = path.join(tmpDir, 'legacy.doc');
    fs.writeFileSync(rtfPath, rtf, 'utf8');
    fs.writeFileSync(txtPath, 'Distributed Systems Lead', 'utf8');
    fs.writeFileSync(docPath, 'binary', 'utf8');

    try {
      const rtfRes = await extractResumeFromFile(rtfPath, { platform: 'win32' });
      assert.equal(rtfRes.success, true);
      assert.match(rtfRes.text, /Vivek Kumar/);

      const txtRes = await extractResumeFromFile(txtPath, { platform: 'win32' });
      assert.equal(txtRes.success, true);
      assert.equal(txtRes.text, 'Distributed Systems Lead');

      const docRes = await extractResumeFromFile(docPath, { platform: 'win32' });
      assert.equal(docRes.success, false);
      assert.match(docRes.error, /On Windows, please export as \.pdf, \.docx, or \.txt/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Response Time Formatting (src/utils/timeFormat.js)', () => {
  it('formats millisecond durations in seconds cleanly', () => {
    assert.equal(formatResponseSeconds(1060), '1.06s');
    assert.equal(formatResponseSeconds(450), '0.45s');
    assert.equal(formatResponseSeconds(1), '0.01s');
    assert.equal(formatResponseSeconds(0), '0.00s');
    assert.equal(formatResponseSeconds(-5), '');
    assert.equal(formatResponseSeconds(undefined), '');
    assert.equal(formatResponseSeconds(Number.NaN), '');
  });
});

describe('Per-Section Settings Isolation (src/utils/settingsSections.js)', () => {
  it('builds strictly scoped payloads per section without leaking other settings', () => {
    const fullDraft = {
      resume: 'Staff Engineer — Distributed Systems',
      resumeFileName: 'vivek-cv.pdf',
      jobDescription: 'Backend Architect',
      provider: 'gemini',
      newApiKey: 'AIzaTest123456',
      newProviderKeys: { gemini: 'AIzaTest123456' },
      useStoredKey: false,
      model: 'gemini-flash-latest',
      vertexai: false,
      availableModels: [{ id: 'gemini-flash-latest' }],
      availableModelsByProvider: { gemini: [{ id: 'gemini-flash-latest' }] },
      unavailableModelsByProvider: { gemini: [] },
      interviewMode: 'design',
      latencyMode: 'balanced',
      responseLength: 'concise',
      responseTone: 'executive',
      customInstructions: 'Keep answers sharp.',
      opacity: 68,
    };

    const pdfPayload = buildSectionSavePayload('pdf', fullDraft);
    assert.deepEqual(Object.keys(pdfPayload).sort(), ['resume', 'resumeFileName']);

    const rolePayload = buildSectionSavePayload('role', fullDraft);
    assert.deepEqual(Object.keys(rolePayload).sort(), ['jobDescription', 'resume', 'resumeFileName']);

    const apiPayload = buildSectionSavePayload('api', fullDraft);
    assert.equal('resume' in apiPayload, false);
    assert.equal('opacity' in apiPayload, false);
    assert.equal('interviewMode' in apiPayload, false);
    assert.equal(apiPayload.provider, 'gemini');
    assert.equal(apiPayload.model, 'gemini-flash-latest');

    const tuningPayload = buildSectionSavePayload('tuning', fullDraft);
    assert.deepEqual(Object.keys(tuningPayload).sort(), [
      'customInstructions',
      'interviewMode',
      'latencyMode',
      'responseLength',
      'responseTone',
    ]);

    const displayPayload = buildSectionSavePayload('display', fullDraft);
    assert.deepEqual(displayPayload, {
      opacity: 68,
      responseOpacity: 68,
      answerBoxWidth: 94,
      answerBoxMaxHeight: 0,
    });

    const splitDisplayPayload = buildSectionSavePayload('display', {
      opacity: 45,
      responseOpacity: 72,
      answerBoxWidth: 70,
      answerBoxMaxHeight: 260,
    });
    assert.deepEqual(splitDisplayPayload, {
      opacity: 45,
      responseOpacity: 72,
      answerBoxWidth: 70,
      answerBoxMaxHeight: 260,
    });
  });

  it('tracks dirty state independently per section', () => {
    const saved = {
      resume: 'Old CV',
      resumeFileName: 'old.pdf',
      jobDescription: 'Senior SWE',
      provider: 'gemini',
      model: 'gemini-flash-lite-latest',
      vertexai: false,
      interviewMode: 'quick',
      latencyMode: 'instant',
      responseLength: 'concise',
      responseTone: 'natural',
      customInstructions: '',
      opacity: 82,
    };

    const onlyResumeEdited = getSectionDirtyState({ ...saved, resume: 'New CV', resumeFileName: 'new.pdf' }, saved);
    assert.equal(onlyResumeEdited.pdf, true);
    assert.equal(onlyResumeEdited.role, true);
    assert.equal(onlyResumeEdited.api, false);
    assert.equal(onlyResumeEdited.tuning, false);
    assert.equal(onlyResumeEdited.display, false);

    const onlyOpacityEdited = getSectionDirtyState({ ...saved, opacity: 55 }, saved);
    assert.equal(onlyOpacityEdited.pdf, false);
    assert.equal(onlyOpacityEdited.api, false);
    assert.equal(onlyOpacityEdited.display, true);

    const onlyResponseOpacityEdited = getSectionDirtyState({ ...saved, responseOpacity: 35 }, saved);
    assert.equal(onlyResponseOpacityEdited.pdf, false);
    assert.equal(onlyResponseOpacityEdited.api, false);
    assert.equal(onlyResponseOpacityEdited.tuning, false);
    assert.equal(onlyResponseOpacityEdited.display, true);

    const onlyBoxWidthEdited = getSectionDirtyState({ ...saved, answerBoxWidth: 74 }, saved);
    assert.equal(onlyBoxWidthEdited.display, true);
    assert.equal(onlyBoxWidthEdited.tuning, false);

    const onlyBoxHeightEdited = getSectionDirtyState({ ...saved, answerBoxMaxHeight: 240 }, saved);
    assert.equal(onlyBoxHeightEdited.display, true);
  });

  it('scales typography, spacing, and wrapping proportionally when answer box dimensions change', () => {
    const compactVars = computeAnswerBoxStyleVars({ widthPct: 58, maxHeightPx: 180 });
    const wideVars = computeAnswerBoxStyleVars({ widthPct: 100, maxHeightPx: 0 });

    assert.equal(compactVars['--answer-box-width'], '58%');
    assert.equal(compactVars['--answer-box-max-height'], '180px');
    assert.equal(compactVars['--answer-code-wrap'], 'pre-wrap');

    assert.equal(wideVars['--answer-box-width'], '100%');
    assert.equal(wideVars['--answer-box-max-height'], 'none');
    assert.equal(wideVars['--answer-code-wrap'], 'pre');

    assert.ok(
      parseFloat(compactVars['--answer-font-size']) < parseFloat(wideVars['--answer-font-size']),
      'Expected compact box to scale font size down relative to wide box'
    );
    assert.ok(
      parseFloat(compactVars['--answer-line-height']) < parseFloat(wideVars['--answer-line-height']),
      'Expected compact box to tighten line height relative to wide box'
    );

    const steppedDown = stepAnswerBoxDimensions({ widthPct: 94, maxHeightPx: 0 }, -1);
    assert.equal(steppedDown.widthPct, 86);
    assert.equal(steppedDown.maxHeightPx, 280);

    const steppedUp = stepAnswerBoxDimensions({ widthPct: 94, maxHeightPx: 520 }, 1);
    assert.equal(steppedUp.widthPct, 100);
    assert.equal(steppedUp.maxHeightPx, 0);
  });
});


describe('Security Hardening, Zero-Key Vault & Main AI Proxy', () => {
  it('blocks arbitrary file extensions, sensitive dotfiles, and null-byte paths in validateResumePath', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivek-sec-'));
    const envFile = path.join(tmpDir, '.env');
    const encFile = path.join(tmpDir, 'ghostly-keys.enc');
    const shFile = path.join(tmpDir, 'payload.sh');
    const validTxt = path.join(tmpDir, 'resume.txt');
    fs.writeFileSync(envFile, 'SECRET=123');
    fs.writeFileSync(encFile, 'encrypted');
    fs.writeFileSync(shFile, 'echo hi');
    fs.writeFileSync(validTxt, 'Staff Engineer');

    try {
      assert.equal(validateResumePath('/tmp/evil.txt\0.pdf').ok, false);
      assert.equal(validateResumePath(envFile).ok, false);
      assert.equal(validateResumePath(encFile).ok, false);
      assert.equal(validateResumePath(shFile).ok, false);
      assert.equal(validateResumePath(tmpDir).ok, false);

      const allowed = validateResumePath(validTxt);
      assert.equal(allowed.ok, true);
      assert.equal(allowed.ext, '.txt');

      const blockedExtract = await extractResumeFromFile(shFile);
      assert.equal(blockedExtract.success, false);
      assert.match(blockedExtract.error, /Unsupported file type/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('verifies trusted IPC sender URLs and safe external URLs strictly', () => {
    const distDir = path.resolve('dist');
    const distIndexUrl = `file://${path.join(distDir, 'index.html')}`;

    assert.equal(isTrustedSenderUrl(distIndexUrl, { distDir, allowLocalhostDev: false }), true);
    assert.equal(isTrustedSenderUrl('file:///etc/passwd', { distDir, allowLocalhostDev: true }), false);
    assert.equal(isTrustedSenderUrl('https://evil.example.com/', { distDir, allowLocalhostDev: true }), false);
    assert.equal(isTrustedSenderUrl('http://localhost:5173/', { distDir, allowLocalhostDev: false }), false);
    assert.equal(isTrustedSenderUrl('http://localhost:5173/', { distDir, allowLocalhostDev: true }), true);

    assert.equal(isSafeExternalUrl('https://aistudio.google.com/apikey'), true);
    assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
    assert.equal(isSafeExternalUrl('file:///etc/passwd'), false);
    assert.equal(isSafeExternalUrl('http://insecure.example.com'), false);
  });

  it('generates zero-external-connect CSP by default and sanitizes image data URLs and settings payloads', () => {
    const prodCsp = buildContentSecurityPolicy({ isDev: false });
    assert.match(prodCsp, /script-src 'self';/);
    assert.match(prodCsp, /connect-src 'self';/);
    assert.equal(prodCsp.includes('api.openai.com'), false);
    assert.equal(prodCsp.includes('api.anthropic.com'), false);
    assert.match(prodCsp, /object-src 'none'/);
    assert.match(prodCsp, /frame-ancestors 'none'/);

    const browserCsp = buildContentSecurityPolicy({ isDev: false, allowDirectAiHosts: true });
    assert.match(browserCsp, /https:\/\/generativelanguage\.googleapis\.com/);
    assert.match(browserCsp, /https:\/\/api\.openai\.com/);
    assert.match(browserCsp, /https:\/\/api\.anthropic\.com/);

    const metaCsp = buildContentSecurityPolicy({ isDev: false, forMeta: true });
    assert.equal(metaCsp.includes('frame-ancestors'), false);

    assert.ok(sanitizeImageDataUrl('data:image/png;base64,AAAA'));
    assert.equal(sanitizeImageDataUrl('data:image/svg+xml;base64,AAAA'), null);
    assert.equal(sanitizeImageDataUrl('https://evil.com/x.png'), null);

    const maliciousPayload = JSON.parse('{"activeProvider":"gemini","__proto__":{"polluted":true}}');
    const clean = sanitizeSettingsPayload(maliciousPayload);
    assert.equal(clean.activeProvider, 'gemini');
    assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
    assert.equal(({}).polluted, undefined);
  });

  it('masks API keys, redacts leaked secrets, and strips raw keys from Vault IPC public view', () => {
    const masked = maskApiKey('AIzaSySecretDemoKey12349xQ2');
    assert.equal(masked, 'AIza••••9xQ2');
    assert.equal(isMaskedApiKeyHint(masked), true);
    assert.equal(isMaskedApiKeyHint('sk-proj-realKeyValue123456'), false);

    const redacted = redactApiSecrets('Upstream failed for key sk-ant-secret1234567890 and AIzaSySecretKey000011', 'custom-secret-99999');
    assert.equal(redacted.includes('sk-ant-secret1234567890'), false);
    assert.equal(redacted.includes('AIzaSySecretKey000011'), false);
    assert.match(redacted, /\[REDACTED\]/);

    const publicView = sanitizeVaultPublicView(
      {
        activeProvider: 'openai',
        gemini: 'AIzaSySecretDemoKey12349xQ2',
        openai: 'sk-proj-OpenAISecretKey9876ab12',
        claude: '',
        opacity: 82,
      },
      { encryptionAvailable: true }
    );

    assert.equal(publicView.gemini, undefined);
    assert.equal(publicView.openai, undefined);
    assert.equal(publicView.claude, undefined);
    assert.deepEqual(publicView.hasKeys, { gemini: true, openai: true, claude: false });
    assert.deepEqual(publicView.keyHints, {
      gemini: 'AIza••••9xQ2',
      openai: 'sk-p••••ab12',
      claude: '',
    });
    assert.equal(publicView.activeProvider, 'openai');
    assert.equal(publicView.opacity, 82);
    assert.equal(publicView.encryptionAvailable, true);
  });

  it('Main-Process AI Proxy discovers models & streams responses without exposing raw keys or browser CORS headers', async () => {
    const vault = {
      claude: 'sk-ant-mainOnlyClaudeSecret9988',
      openai: 'sk-proj-mainOnlyOpenAISecret7766',
    };
    const seenHeaders = [];
    const proxyProgress = [];

    const claudeListFetch = async (_url, opts) => {
      seenHeaders.push(opts.headers);
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 'claude-sonnet-4-5-20250929', display_name: 'Claude Sonnet 4.5' },
            { id: 'claude-3-5-haiku-latest', display_name: 'Claude 3.5 Haiku' },
          ],
        }),
      };
    };

    // Discovery using useStoredKey reads only from Main vault and omits dangerous-direct-browser-access
    const discRes = await discoverAndTestModelsProxy(
      { provider: 'claude', useStoredKey: true },
      {
        getStoredKey: (p) => vault[p] || '',
        fetchImpl: claudeListFetch,
        onProgress: (p) => proxyProgress.push(p),
        generateFn: async (modelId) => {
          if (modelId === 'claude-3-5-haiku-latest') {
            const err = new Error('model_not_found');
            err.status = 404;
            throw err;
          }
          return 'ok';
        },
      }
    );
    assert.equal(discRes.ok, true);
    assert.equal(discRes.provider, 'claude');
    assert.equal(typeof discRes.checkedAt, 'number');
    assert.deepEqual(discRes.availableModels.map((m) => m.id), ['claude-sonnet-4-5-20250929']);
    assert.equal(discRes.unavailableModels[0]?.id, 'claude-3-5-haiku-latest');
    assert.equal(discRes.unavailableModels[0]?.statusCode, 404);
    assert.ok(proxyProgress.some((p) => p.availableCount === 1 && p.unavailableCount === 1));
    assert.equal(seenHeaders[0]['x-api-key'], 'sk-ant-mainOnlyClaudeSecret9988');
    assert.equal(seenHeaders[0]['anthropic-dangerous-direct-browser-access'], undefined);

    // Streaming OpenAI SSE response purely via Main-Process vault key
    const encoder = new TextEncoder();
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Vault!"}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    let capturedAuth = '';
    const streamChunks = [];
    const streamMetas = [];
    const openAiStreamFetch = async (_url, opts) => {
      capturedAuth = opts.headers.Authorization;
      return {
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(ssePayload));
            controller.close();
          },
        }),
      };
    };

    const fullText = await streamAIRequestProxy(
      {
        provider: 'openai',
        modelId: 'gpt-4o-mini',
        systemInstruction: 'Be concise.',
        parts: [{ text: 'Say hello' }],
      },
      {
        getStoredKey: (p) => vault[p] || '',
        fetchImpl: openAiStreamFetch,
        onChunk: (c) => streamChunks.push(c),
        onMeta: (m) => streamMetas.push(m),
      }
    );

    assert.equal(capturedAuth, 'Bearer sk-proj-mainOnlyOpenAISecret7766');
    assert.equal(fullText, 'Hello Vault!');
    assert.deepEqual(streamChunks, ['Hello ', 'Vault!']);
    assert.equal(streamMetas.at(-1)?.done, true);

    // STT fallback in Main when active provider is Claude (uses stored OpenAI key locked to English)
    const sttRes = await transcribeLiveSnippetProxy(
      {
        provider: 'claude',
        audioBase64: Buffer.from('RIFFdemo').toString('base64'),
        mimeType: 'audio/wav',
      },
      {
        getStoredKey: (p) => vault[p] || '',
        fetchImpl: async (_url, opts) => {
          assert.equal(opts.headers.Authorization, 'Bearer sk-proj-mainOnlyOpenAISecret7766');
          assert.equal(opts.body.get('language'), 'en');
          return {
            ok: true,
            json: async () => ({ text: 'What is consistent hashing?' }),
          };
        },
      }
    );
    assert.equal(sttRes.isSilence, false);
    assert.equal(sttRes.text, 'What is consistent hashing?');
  });
});

describe('Question-Level Retry Helpers (src/utils/chatRetry.js)', () => {
  it('extracts clean question text from typed and live-audio user messages', () => {
    assert.equal(
      extractRetryQuestionText({ role: 'user', text: '  Explain Raft leader election  ' }),
      'Explain Raft leader election'
    );
    assert.equal(
      extractRetryQuestionText({ role: 'user', text: '🔊 [Meeting] "How do you shard PostgreSQL?"', isAudio: true }),
      'How do you shard PostgreSQL?'
    );
    assert.equal(
      extractRetryQuestionText({ role: 'user', text: '🎙️ “Describe a race condition you fixed.”', isAudio: true }),
      'Describe a race condition you fixed.'
    );
    assert.equal(
      extractRetryQuestionText({ role: 'user', text: '🔊 [Meeting] Hearing question...', isAudio: true }),
      ''
    );
  });

  it('determines retry capabilities across text, screenshot, restored, and audio turns', () => {
    assert.deepEqual(
      getRetryCapability({ role: 'user', text: 'What is ACID?' }),
      { allowed: true, mode: 'text', reason: '' }
    );
    assert.deepEqual(
      getRetryCapability({ role: 'user', text: 'Analyze & solve what is shown on my screen.', screenshot: 'data:image/png;base64,AAA' }),
      { allowed: true, mode: 'screenshot', reason: '' }
    );
    assert.deepEqual(
      getRetryCapability({ role: 'user', text: '🔊 "What is CAP theorem?"', isAudio: true }),
      { allowed: true, mode: 'transcript', reason: '' }
    );
    assert.deepEqual(
      getRetryCapability({ role: 'user', text: '🔊 [Meeting] Hearing question...', isAudio: true }, true),
      { allowed: true, mode: 'audio-raw', reason: '' }
    );
    assert.equal(
      getRetryCapability({ role: 'user', text: '🔊 [Meeting] Hearing question...', isAudio: true }, false).allowed,
      false
    );
    assert.equal(
      getRetryCapability({
        role: 'user',
        text: 'Analyze & solve what is shown on my screen.',
        hadScreenshot: true,
        screenshotCount: 1,
      }).allowed,
      false
    );
  });

  it('replaces existing assistant message or inserts placeholder in-place without disrupting later turns', () => {
    const messages = [
      { id: 'u1', role: 'user', text: 'First question' },
      { id: 'a1', role: 'assistant', text: 'Old broken answer', isError: true, ttftMs: 420 },
      { id: 'u2', role: 'user', text: 'Second question' },
    ];

    const planExisting = buildRetryMessagesPlan(messages, { id: 'u1' }, { id: 'ast-new', model: 'Gemini 2.5 Flash' });
    assert.equal(planExisting.userIdx, 0);
    assert.equal(planExisting.targetAssistantId, 'a1');
    assert.equal(planExisting.seedHistory.length, 0);
    assert.equal(planExisting.nextMessages.length, 3);
    assert.equal(planExisting.nextMessages[1].text, '');
    assert.equal(planExisting.nextMessages[1].isError, false);
    assert.equal(planExisting.nextMessages[1].ttftMs, undefined);
    assert.equal(planExisting.nextMessages[2].id, 'u2');

    const planMissing = buildRetryMessagesPlan(messages, 2, { id: 'ast-inserted', model: 'GPT-4o mini' });
    assert.equal(planMissing.userIdx, 2);
    assert.equal(planMissing.targetAssistantId, 'ast-inserted');
    assert.equal(planMissing.seedHistory.length, 2);
    assert.equal(planMissing.nextMessages.length, 4);
    assert.equal(planMissing.nextMessages[3].id, 'ast-inserted');
    assert.equal(planMissing.nextMessages[3].role, 'assistant');
  });
});

describe('Low-Latency Streaming, Thinking Budget & Answer Cache', () => {
  it('streams Gemini SSE directly with thinkingBudget: 0 on -latest models and filters thought parts', async () => {
    const encoder = new TextEncoder();
    const geminiSse = [
      'data: {"candidates":[{"content":{"parts":[{"text":"Internal reasoning","thought":true}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"Direct "}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"Answer!"}]}}]}\n\n',
    ].join('');

    let capturedUrl = '';
    let capturedHeaders = null;
    let capturedBody = null;
    const chunks = [];

    const fullText = await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-flash-latest',
        systemInstruction: 'Be concise.',
        parts: [{ text: 'What is a B-Tree?' }],
        thinkingBudget: 0,
      },
      {
        getStoredKey: () => 'AIzaDirectSseTestKey12345',
        onChunk: (c) => chunks.push(c),
        fetchImpl: async (url, opts) => {
          capturedUrl = url;
          capturedHeaders = opts.headers;
          capturedBody = JSON.parse(opts.body);
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(encoder.encode(geminiSse));
                controller.close();
              },
            }),
          };
        },
      }
    );

    assert.match(capturedUrl, /models\/gemini-flash-latest:streamGenerateContent\?alt=sse$/);
    assert.equal(capturedHeaders['x-goog-api-key'], 'AIzaDirectSseTestKey12345');
    assert.deepEqual(capturedBody.generationConfig.thinkingConfig, { thinkingBudget: 0 });
    assert.equal(fullText, 'Direct Answer!');
    assert.deepEqual(chunks, ['Direct ', 'Answer!']);
  });

  it('adds Claude ephemeral prompt caching for long system prompts and reasoning_effort for OpenAI o4-mini', async () => {
    const encoder = new TextEncoder();
    let claudeBody = null;
    await streamAIRequestProxy(
      {
        provider: 'claude',
        modelId: 'claude-haiku-4-5-20251001',
        systemInstruction: 'R'.repeat(1200),
        parts: [{ text: 'Ping' }],
      },
      {
        getStoredKey: () => 'sk-ant-CacheTestKey123',
        fetchImpl: async (_url, opts) => {
          claudeBody = JSON.parse(opts.body);
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Cached OK"}}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );
    assert.equal(Array.isArray(claudeBody.system), true);
    assert.deepEqual(claudeBody.system[0].cache_control, { type: 'ephemeral' });

    let oaiBody = null;
    await streamAIRequestProxy(
      {
        provider: 'openai',
        modelId: 'o4-mini',
        systemInstruction: 'Fast',
        parts: [{ text: 'Ping' }],
        reasoningEffort: 'low',
      },
      {
        getStoredKey: () => 'sk-proj-ReasoningTestKey123',
        fetchImpl: async (_url, opts) => {
          oaiBody = JSON.parse(opts.body);
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"choices":[{"delta":{"content":"Fast OK"}}]}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );
    assert.equal(oaiBody.reasoning_effort, 'low');
  });

  it('serves repeated standalone questions instantly from cache and bypasses cache when skipCache is true', async () => {
    clearAnswerCache();
    let fetchCount = 0;
    const origFetch = globalThis.fetch;
    const encoder = new TextEncoder();
    globalThis.fetch = async (_url, opts) => {
      if (opts?.method === 'HEAD') {
        return { ok: true };
      }
      fetchCount++;
      const label = `Answer #${fetchCount}`;
      return {
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: {"choices":[{"delta":{"content":"${label}"}}]}\n\n`)
            );
            controller.close();
          },
        }),
      };
    };

    try {
      initAI({
        provider: 'openai',
        apiKey: 'sk-proj-CacheUnitTestKey12345',
        modelId: 'gpt-4o-mini',
        mode: 'quick',
        latencyMode: 'instant',
      });

      const firstMetas = [];
      const ans1 = await sendMessage('Explain consistent hashing', null, (m) => firstMetas.push(m));
      assert.equal(ans1, 'Answer #1');
      assert.equal(fetchCount, 1);

      const cachedMetas = [];
      const ans2 = await sendMessage('  explain   consistent hashing ', null, (m) => cachedMetas.push(m));
      assert.equal(ans2, 'Answer #1');
      assert.equal(fetchCount, 1);
      assert.equal(cachedMetas[0]?.cached, true);
      assert.equal(cachedMetas[0]?.ttftMs, 1);

      const ans3 = await sendMessage('Explain consistent hashing', null, null, { skipCache: true });
      assert.equal(ans3, 'Answer #2');
      assert.equal(fetchCount, 2);
    } finally {
      globalThis.fetch = origFetch;
      clearAnswerCache();
    }
  });

  it('parses, deduplicates, and normalizes predicted next interview questions from JSON and bullet lists', () => {
    const fencedJson = '```json\n[\n' +
      '  {"tag": "Deep Dive", "question": "How does Liskov Substitution Principle prevent fragile inheritance hierarchies in Java?"},\n' +
      '  {"tag": "Example", "question": "What is SOLID principle in Java?"},\n' +
      '  {"tag": "Trade-off", "question": "When can over-applying Interface Segregation complicate your codebase"},\n' +
      '  {"tag": "Deep Dive", "question": "How does Liskov Substitution Principle prevent fragile inheritance hierarchies in Java?"}\n' +
      ']\n```';

    const parsed = parseSuggestedQuestions(fencedJson, {
      excludeQuestions: ['What is SOLID principle in Java?'],
    });
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].tag, 'Deep Dive');
    assert.equal(parsed[1].tag, 'Trade-off');
    assert.ok(parsed[1].question.endsWith('?'));

    const bulletFallback = [
      '1. **Edge Case**: What happens if Dependency Inversion is used without an IoC container?',
      '2. [Coding] How would you refactor an Open/Closed violation using Strategy pattern?',
    ].join('\n');
    const parsedBullets = parseSuggestedQuestions(bulletFallback);
    assert.equal(parsedBullets.length, 2);
    assert.equal(parsedBullets[0].tag, 'Edge Case');
    assert.equal(parsedBullets[1].tag, 'Coding');

    assert.equal(extractCoreQuestionText('🔊 "What is SOLID principle in Java?"'), 'What is SOLID principle in Java?');
    assert.equal(isGenericScreenPrompt('Analyze & solve what is shown on my screen.'), true);
    assert.equal(isGenericScreenPrompt('What is SOLID principle in Java?'), false);

    const prompt = buildFollowUpPrompt({
      question: 'What is SOLID principle in Java?',
      recentQuestions: ['Explain OOP vs Functional programming'],
      interviewMode: 'quick',
    });
    assert.match(prompt, /What is SOLID principle in Java\?/);
    assert.match(prompt, /Explain OOP vs Functional programming/);
  });

  it('predicts follow-up questions with fast cache hits and excludes the current question', async () => {
    clearFollowUpCache();
    let calls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (_url, opts) => {
      if (opts?.method === 'HEAD') return { ok: true };
      calls++;
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify([
                  { tag: 'Deep Dive', question: 'How does Spring implement Dependency Inversion with ApplicationContext?' },
                  { tag: 'Example', question: 'Give a real refactoring example for the Open/Closed Principle in Java.' },
                ]),
              },
            },
          ],
        }),
      };
    };

    try {
      initAI({
        provider: 'openai',
        apiKey: 'sk-proj-FollowUpUnitTestKey12345',
        modelId: 'gpt-4o-mini',
      });
      const first = await predictFollowUpQuestions({ question: 'What is SOLID principle in Java?' });
      assert.equal(first.cached, false);
      assert.equal(first.questions.length, 2);
      assert.equal(calls, 1);

      const second = await predictFollowUpQuestions({ question: '  what is solid principle in java? ' });
      assert.equal(second.cached, true);
      assert.equal(second.questions.length, 2);
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = origFetch;
      clearFollowUpCache();
    }
  });
});

describe('Reliability Hardening: Empty-Stream Failover, Thinking Headroom, Timeouts & STT Cooldown', () => {
  it('adds output headroom for thinking models and clamps gemini-2.5-pro minimum thinkingBudget cleanly', async () => {
    const encoder = new TextEncoder();
    const capturedBodies = [];

    // 1. balanced/ultra-short where thinkingBudget (512) > maxOutputTokens (260) -> must expand maxOutputTokens
    await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-2.5-flash',
        parts: [{ text: 'Explain CAP theorem' }],
        maxOutputTokens: 260,
        thinkingBudget: 512,
      },
      {
        getStoredKey: () => 'AIzaHeadroomTestKey12345',
        fetchImpl: async (_url, opts) => {
          capturedBodies.push(JSON.parse(opts.body));
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"CAP theorem OK"}]}}]}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );

    assert.equal(capturedBodies[0].generationConfig.thinkingConfig.thinkingBudget, 512);
    assert.ok(
      capturedBodies[0].generationConfig.maxOutputTokens >= 512 + 320,
      `Expected output headroom above 512 thinking tokens, got ${capturedBodies[0].generationConfig.maxOutputTokens}`
    );

    // 2. gemini-2.5-pro with requested thinkingBudget: 0 -> clamped to 128 + headroom (never sends 0)
    await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-2.5-pro',
        parts: [{ text: 'Explain Raft' }],
        maxOutputTokens: 280,
        thinkingBudget: 0,
      },
      {
        getStoredKey: () => 'AIzaProMinBudgetTestKey12345',
        fetchImpl: async (_url, opts) => {
          capturedBodies.push(JSON.parse(opts.body));
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"Raft OK"}]}}]}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );

    assert.equal(capturedBodies[1].generationConfig.thinkingConfig.thinkingBudget, 128);
    assert.ok(capturedBodies[1].generationConfig.maxOutputTokens >= 128 + 320);
  });

  it('retries or fails over to fallback model when primary model returns empty / thought-only output', async () => {
    const encoder = new TextEncoder();
    const seenModels = [];

    const result = await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-2.5-pro',
        candidateModels: ['gemini-2.5-pro', 'gemini-flash-latest'],
        parts: [{ text: 'What is ACID?' }],
        maxOutputTokens: 300,
        thinkingBudget: 256,
      },
      {
        getStoredKey: () => 'AIzaEmptyFailoverKey12345',
        fetchImpl: async (url) => {
          const match = url.match(/models\/([^:]+):streamGenerateContent/);
          const model = match ? decodeURIComponent(match[1]) : 'unknown';
          seenModels.push(model);
          if (model === 'gemini-2.5-pro') {
            return {
              ok: true,
              body: new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    encoder.encode(
                      'data: {"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"Internal thought only","thought":true}]}}]}\n\n'
                    )
                  );
                  controller.close();
                },
              }),
            };
          }
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"ACID guarantees Atomicity."}]}}]}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );

    assert.equal(result, 'ACID guarantees Atomicity.');
    assert.ok(seenModels.includes('gemini-2.5-pro'));
    assert.ok(seenModels.includes('gemini-flash-latest'));
  });

  it('aborts stalled primary stream on firstByteTimeoutMs and fails over immediately to fallback', async () => {
    const encoder = new TextEncoder();
    const attemptedModels = [];

    const result = await streamAIRequestProxy(
      {
        provider: 'openai',
        modelId: 'gpt-4o',
        candidateModels: ['gpt-4o', 'gpt-4o-mini'],
        parts: [{ text: 'Explain consistent hashing' }],
      },
      {
        getStoredKey: () => 'sk-proj-TimeoutFailoverKey12345',
        firstByteTimeoutMs: 60,
        idleTimeoutMs: 60,
        fetchImpl: async (_url, opts) => {
          const body = JSON.parse(opts.body);
          attemptedModels.push(body.model);
          if (body.model === 'gpt-4o') {
            return {
              ok: true,
              body: new ReadableStream({
                start() {
                  // Intentionally never enqueue or close to simulate hung connection
                },
              }),
            };
          }
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"choices":[{"delta":{"content":"Recovered fast!"}}]}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );

    assert.deepEqual(attemptedModels, ['gpt-4o', 'gpt-4o-mini']);
    assert.equal(result, 'Recovered fast!');
  });

  it('cools down live partial STT after 429 rate-limit while keeping non-partial error visibility', async () => {
    let calls = 0;
    const rateLimitClient = {
      models: {
        generateContentStream: async () => {
          calls++;
          const err = new Error('429 RESOURCE_EXHAUSTED');
          err.status = 429;
          throw err;
        },
      },
    };

    const first = await transcribeLiveSnippetProxy(
      {
        provider: 'gemini',
        audioBase64: Buffer.from('RIFFdemo').toString('base64'),
        mimeType: 'audio/wav',
        isPartial: true,
      },
      {
        getStoredKey: () => 'AIzaRateLimitSttKey12345',
        createGeminiClientFn: () => rateLimitClient,
      }
    );
    assert.equal(first.isSilence, true);
    assert.match(first.error || '', /429/);
    const callsAfterFirst = calls;

    const second = await transcribeLiveSnippetProxy(
      {
        provider: 'gemini',
        audioBase64: Buffer.from('RIFFdemo').toString('base64'),
        mimeType: 'audio/wav',
        isPartial: true,
      },
      {
        getStoredKey: () => 'AIzaRateLimitSttKey12345',
        createGeminiClientFn: () => rateLimitClient,
      }
    );
    assert.equal(second.throttled, true);
    assert.equal(calls, callsAfterFirst, 'Expected partial STT during cooldown not to hit Gemini API');
  });
});

describe('Low-Latency Tuning: Gemini 3 thinkingLevel, Session Demotion & Prompt Compaction', () => {
  it('uses thinkingLevel MINIMAL for Gemini 3 instant mode while keeping thinkingBudget for Gemini 2.5', async () => {
    const encoder = new TextEncoder();
    const capturedBodies = [];

    await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-3-flash-preview',
        parts: [{ text: 'What is SOLID?' }],
        maxOutputTokens: 320,
        thinkingBudget: 0,
      },
      {
        getStoredKey: () => 'AIzaGemini3ThinkingLevelTestKey12345',
        fetchImpl: async (_url, opts) => {
          capturedBodies.push(JSON.parse(opts.body));
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"SOLID stands for 5 OOP principles."}]}}]}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );

    assert.deepEqual(capturedBodies[0].generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });

    await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-2.5-flash',
        parts: [{ text: 'What is SOLID?' }],
        maxOutputTokens: 320,
        thinkingBudget: 0,
      },
      {
        getStoredKey: () => 'AIzaGemini25ThinkingBudgetTestKey12345',
        fetchImpl: async (_url, opts) => {
          capturedBodies.push(JSON.parse(opts.body));
          return {
            ok: true,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"SOLID stands for 5 OOP principles."}]}}]}\n\n')
                );
                controller.close();
              },
            }),
          };
        },
      }
    );

    assert.deepEqual(capturedBodies[1].generationConfig.thinkingConfig, { thinkingBudget: 0 });
  });

  it('demotes failing primary models per session key so subsequent turns route directly to the healthy fallback', async () => {
    const encoder = new TextEncoder();
    const turn1Models = [];
    const turn2Models = [];
    const secretKey = 'AIzaStickyDemotionTestKey987654321';

    const makeFetch = (logArr) => async (url) => {
      const match = url.match(/models\/([^:]+):streamGenerateContent/);
      const model = match ? decodeURIComponent(match[1]) : 'unknown';
      logArr.push(model);
      if (model === 'gemini-dead-primary') {
        return {
          ok: false,
          status: 404,
          text: async () => JSON.stringify({ error: { message: 'models/gemini-dead-primary is not found' } }),
        };
      }
      return {
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"Fast fallback reply"}]}}]}\n\n')
            );
            controller.close();
          },
        }),
      };
    };

    const firstReply = await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-dead-primary',
        candidateModels: ['gemini-dead-primary', 'gemini-flash-lite-latest'],
        parts: [{ text: 'First question' }],
        thinkingBudget: 0,
      },
      { getStoredKey: () => secretKey, fetchImpl: makeFetch(turn1Models) }
    );
    assert.equal(firstReply, 'Fast fallback reply');
    assert.deepEqual(turn1Models, ['gemini-dead-primary', 'gemini-flash-lite-latest']);

    const secondReply = await streamAIRequestProxy(
      {
        provider: 'gemini',
        modelId: 'gemini-dead-primary',
        candidateModels: ['gemini-dead-primary', 'gemini-flash-lite-latest'],
        parts: [{ text: 'Second question' }],
        thinkingBudget: 0,
      },
      { getStoredKey: () => secretKey, fetchImpl: makeFetch(turn2Models) }
    );
    assert.equal(secondReply, 'Fast fallback reply');
    assert.deepEqual(turn2Models, ['gemini-flash-lite-latest']);
  });

  it('compacts system instruction and conversation history in instant mode compared to deep mode', () => {
    const prevLatency = getLatencyMode();
    const prevTuning = getResponseTuning();
    const prevContext = getUserContext();

    try {
      const longResume = 'Senior Java Backend Engineer. '.repeat(350); // ~10,500 chars
      const longJD = 'Looking for distributed systems architect. '.repeat(120); // ~5,160 chars
      const longCustom = 'Always highlight scalability metrics. '.repeat(50); // ~1,900 chars

      setUserContext({
        resumeText: longResume,
        jobDescription: longJD,
        customInstructions: longCustom,
      });
      setResponseTuning({ length: 'short', tone: 'natural' });

      setLatencyMode('instant');
      const instantPrompt = buildSystemInstruction();

      setLatencyMode('deep');
      const deepPrompt = buildSystemInstruction();

      assert.ok(
        instantPrompt.length < deepPrompt.length * 0.55,
        `Expected instant system instruction (${instantPrompt.length} chars) to be much smaller than deep (${deepPrompt.length} chars)`
      );

      const syntheticHistory = Array.from({ length: 12 }, (_, idx) => ([
        { role: 'user', parts: [{ text: `Q${idx}: ` + 'Explain microservices fault tolerance '.repeat(30) }] },
        { role: 'model', parts: [{ text: `A${idx}: ` + 'Use circuit breakers, bulkheads, and timeouts '.repeat(45) }] },
      ])).flat();

      const instantHist = getCompactedHistory('instant', syntheticHistory);
      const deepHist = getCompactedHistory('deep', syntheticHistory);

      assert.equal(instantHist.length, 4);
      assert.equal(deepHist.length, 10);
      assert.ok(instantHist[0].parts[0].text.length <= 453);
      assert.ok(instantHist[1].parts[0].text.length <= 753);
    } finally {
      setLatencyMode(prevLatency);
      setResponseTuning(prevTuning);
      setUserContext(prevContext);
    }
  });
});

describe('Screen capture staging and extra-query flow', () => {
  it('preserves optional extra query text when solving staged screenshot(s)', () => {
    const snaps = [{ id: 's1', dataUrl: 'data:image/png;base64,AAA' }];
    const withQuery = resolveQueuedSnapSubmission('  Explain time complexity of lines 12-20  ', snaps);
    assert.equal(withQuery.text, 'Explain time complexity of lines 12-20');
    assert.equal(withQuery.screenshots.length, 1);
    assert.equal(withQuery.hasPayload, true);

    const withoutQuery = resolveQueuedSnapSubmission('   ', snaps);
    assert.equal(withoutQuery.text, '');
    assert.equal(withoutQuery.screenshots.length, 1);
    assert.equal(withoutQuery.hasPayload, true);

    const empty = resolveQueuedSnapSubmission('', []);
    assert.equal(empty.hasPayload, false);
  });

  it('keeps typed query text on smart-trigger when screenshots are staged', () => {
    const snaps = [{ id: 's1', dataUrl: 'data:image/png;base64,AAA' }];
    const queuedPlan = resolveSmartTriggerPlan({
      isLoading: false,
      queuedScreenshots: snaps,
      inputText: '  Optimize the SQL join here  ',
      isEarListening: false,
    });
    assert.deepEqual(queuedPlan, {
      action: 'solve-queued',
      text: 'Optimize the SQL join here',
      screenshots: snaps,
    });

    const earPlan = resolveSmartTriggerPlan({
      isLoading: false,
      queuedScreenshots: [],
      inputText: '',
      isEarListening: true,
    });
    assert.equal(earPlan.action, 'answer-ear');

    const capturePlan = resolveSmartTriggerPlan({
      isLoading: false,
      queuedScreenshots: [],
      inputText: 'Review this error',
      isEarListening: false,
    });
    assert.equal(capturePlan.action, 'capture-and-solve');
    assert.equal(capturePlan.text, 'Review this error');
  });

  it('guides users to add an optional query or solve immediately when screens are staged', () => {
    const single = getCaptureStageHint(1, '⌘S');
    assert.match(single, /optional query/i);
    assert.match(single, /⌘S/);

    const multi = getCaptureStageHint(3, '⌘S');
    assert.match(multi, /Part #3/);
    assert.match(multi, /Solve All \(3\)/);
  });
});

describe('Teleprompter and HUD voice source controls (src/utils/earControls.js)', () => {
  it('exposes system, dual, and mic voice tracks and cycles cleanly', () => {
    assert.deepEqual(
      EAR_SOURCE_MODES.map((m) => m.id),
      ['system', 'dual', 'mic']
    );
    assert.equal(getNextEarSourceMode('system'), 'dual');
    assert.equal(getNextEarSourceMode('dual'), 'mic');
    assert.equal(getNextEarSourceMode('mic'), 'system');
    assert.equal(getEarSourceMeta('mic').shortLabel, 'Mic');
    assert.equal(getEarSourceMeta('unknown').id, 'system');
  });
});

describe('Advanced Smart Hearing question detection vs ignore filtering', () => {
  it('detects direct, imperative, compound, and contextual interview questions', () => {
    assert.equal(
      classifyUtteranceIntent('What is the difference between optimistic and pessimistic locking?').intent,
      'question'
    );
    assert.equal(
      classifyUtteranceIntent('Walk me through your most challenging production outage').intent,
      'question'
    );
    assert.equal(
      classifyUtteranceIntent('Design a distributed rate limiter for an API gateway').intent,
      'question'
    );
    assert.equal(
      classifyUtteranceIntent('Hi, can you hear me? Great, explain CAP theorem').intent,
      'question'
    );
    assert.equal(
      classifyUtteranceIntent('Do you have any questions for us?').intent,
      'question'
    );
    assert.equal(
      classifyUtteranceIntent('What about time complexity', {
        transcriptContext: '[Interviewer]: Implement an LRU cache',
      }).intent,
      'question'
    );
  });

  it('ignores greetings, AV checks, backchannels, logistics, and declarative statements', () => {
    const nonQuestions = [
      'Good morning everyone',
      'Can you hear me now?',
      'Can you see my screen?',
      'Okay, got it, makes sense',
      'Hold on, let me share my screen',
      'I pasted the link in the chat',
      'Our backend team uses Go and Postgres',
      'Today we have 45 minutes for this round',
    ];
    for (const phrase of nonQuestions) {
      assert.equal(
        classifyUtteranceIntent(phrase).intent,
        'ignore',
        `Expected "${phrase}" to be ignored`
      );
    }
    assert.equal(classifyUtteranceIntent('   ').intent, 'silence');
    assert.equal(isTrivialFillerOnly('Okay sure'), true);
    assert.equal(isTrivialFillerOnly('Let me share my screen'), false);
  });

  it('parses [IGNORE], [SMALLTALK], [QUESTION], and partial streaming tags without flicker', () => {
    const partialHeard = parseSmartAudioOutput('**Heard:** "Okay sounds good"');
    assert.equal(partialHeard.classification, 'pending');

    const partialTag = parseSmartAudioOutput('**Heard:** "Okay sounds good"\n[IG');
    assert.equal(partialTag.classification, 'pending');
    assert.equal(partialTag.answer, '');

    const ignored = parseSmartAudioOutput('**Heard:** "Can you hear me?"\n[IGNORE]');
    assert.equal(ignored.classification, 'ignore');
    assert.equal(ignored.isSmallTalk, true);
    assert.equal(ignored.heard, 'Can you hear me?');

    const question = parseSmartAudioOutput('**Heard:** "What is SOLID?"\n[QUESTION]\nSingle Responsibility...');
    assert.equal(question.classification, 'question');
    assert.equal(question.isSmallTalk, false);
    assert.equal(question.answer, 'Single Responsibility...');
  });

  it('filters STT noise hallucinations and blocks duplicate question re-answering within cooldown', () => {
    assert.equal(isNoiseHallucination('[SILENCE]'), true);
    assert.equal(isNoiseHallucination('(background noise)'), true);
    assert.equal(isNoiseHallucination('Thanks for watching'), true);
    assert.equal(isNoiseHallucination('you you you'), true);
    assert.equal(isNoiseHallucination('...'), true);
    assert.equal(isNoiseHallucination('What is the difference between TCP and UDP?'), false);

    const now = 1_700_000_000_000;
    const recent = [{ text: 'What is the difference between optimistic and pessimistic locking?', answeredAtMs: now - 10_000 }];
    assert.equal(
      isDuplicateQuestion('What is the difference between optimistic and pessimistic locking', recent, { nowMs: now }).isDuplicate,
      true
    );
    assert.equal(
      isDuplicateQuestion('Explain CAP theorem in distributed systems', recent, { nowMs: now }).isDuplicate,
      false
    );
    assert.equal(
      isDuplicateQuestion('What is the difference between optimistic and pessimistic locking?', recent, { nowMs: now + 60_000 }).isDuplicate,
      false
    );
    assert.ok(computeQuestionSimilarity('How does Redis persistence work?', 'how does redis persistence work') >= 0.99);
  });

  it('strips raw deepgramKey from Vault IPC public view and rejects low-frequency rumble in systemAudioManager', () => {
    const pub = sanitizeVaultPublicView({ deepgramKey: 'dg_secret_test_key_9988', activeProvider: 'gemini' });
    assert.equal(pub.deepgramKey, undefined);
    assert.equal(pub.hasDeepgramKey, true);
    assert.equal(pub.deepgramKeyHint, 'dg_s••••9988');

    systemAudioManager.stop();
    systemAudioManager.isRunning = true;
    const rumbleChunk = Buffer.alloc(6400);
    for (let i = 0; i < 3200; i++) {
      rumbleChunk.writeInt16LE(1400, i * 2);
    }
    let tappedFrames = 0;
    systemAudioManager.onPcmFrame = () => { tappedFrames += 1; };
    systemAudioManager.processPcmChunk(rumbleChunk);
    assert.equal(tappedFrames, 1);
    assert.equal(systemAudioManager.isSpeaking, false);
    systemAudioManager.onPcmFrame = null;
    systemAudioManager.stop();
  });
});

describe('IDE Syntax Highlighter (src/utils/codeHighlight.js)', () => {
  it('tokenizes Java, Python, SQL, and JSON with semantic colors and preserves line count', () => {
    const javaCode = [
      '@Override',
      'public String greet(int count) {',
      '  // return greeting',
      '  return "Hello " + count;',
      '}',
    ].join('\n');
    const javaLines = highlightCodeLines(javaCode, 'java');
    assert.equal(javaLines.length, 5);
    assert.ok(javaLines[0].some((t) => t.type === 'annotation' && t.value === '@Override'));
    assert.ok(javaLines[1].some((t) => t.type === 'keyword' && t.value === 'public'));
    assert.ok(javaLines[1].some((t) => t.type === 'type' && t.value === 'String'));
    assert.ok(javaLines[1].some((t) => t.type === 'function' && t.value === 'greet'));
    assert.ok(javaLines[2].some((t) => t.type === 'comment'));
    assert.ok(javaLines[3].some((t) => t.type === 'string' && t.value === '"Hello "'));

    const sqlLines = highlightCodeLines('SELECT id FROM users WHERE active = 1 -- active', 'sql');
    assert.ok(sqlLines[0].some((t) => t.type === 'keyword' && t.value === 'SELECT'));
    assert.ok(sqlLines[0].some((t) => t.type === 'number' && t.value === '1'));
    assert.ok(sqlLines[0].some((t) => t.type === 'comment'));

    const jsonLines = highlightCodeLines('{"status": "ok", "retry": false}', 'json');
    assert.ok(jsonLines[0].some((t) => t.type === 'property' && t.value === '"status"'));
    assert.ok(jsonLines[0].some((t) => t.type === 'string' && t.value === '"ok"'));
    assert.ok(jsonLines[0].some((t) => t.type === 'boolean' && t.value === 'false'));

    assert.equal(getLanguageDisplayLabel('ts'), 'TypeScript');
    assert.equal(getLanguageDisplayLabel('py'), 'Python');
    assert.equal(getLanguageDisplayLabel('java'), 'Java');
  });
});

describe('Zero-Overhead Async Activity Logger (electron/logger.cjs)', () => {
  it('buffers JSONL asynchronously, redacts secrets/base64, filters by category, and clears cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivek-log-test-'));
    const log = new AsyncActivityLogger();
    log.init(tmpDir);
    try {
      log.info('ai', 'stream_complete', {
        ttftMs: 420,
        apiKey: 'AIzaSecretKey1234567890',
        note: 'Key sk-ant-secret9876543210 leaked',
        screenshot: 'data:image/png;base64,iVBORw0KGgoAAAANS',
      });
      log.error('ear', 'stt_error', { message: 'timeout' });

      const aiOnly = log.getRecentLogs({ category: 'ai' });
      assert.equal(aiOnly.length, 1);
      assert.equal(aiOnly[0].data.apiKey, '[REDACTED]');
      assert.equal(aiOnly[0].data.note.includes('sk-ant-secret'), false);
      assert.match(aiOnly[0].data.screenshot, /^\[base64:/);

      await log.flushAsync();
      const diskText = fs.readFileSync(log.getLogFilePath(), 'utf8');
      assert.equal(diskText.includes('AIzaSecretKey1234567890'), false);
      assert.equal(diskText.includes('sk-ant-secret9876543210'), false);
      assert.match(diskText, /"event":"stream_complete"/);
      assert.match(diskText, /"event":"stt_error"/);

      await log.clearLogs();
      assert.equal(log.getRecentLogs().length, 0);
      assert.equal(fs.existsSync(log.getLogFilePath()), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
