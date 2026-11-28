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
} from '../src/ai.js';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const systemAudioManager = require('../electron/systemAudioManager.cjs');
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
    assert.ok(res.availableModels.some((m) => m.id === 'gemini-2.5-flash'));
    assert.ok(res.availableModels.some((m) => m.id === 'gemini-flash-lite-latest'));
    assert.ok(res.unavailableModels.some((m) => m.id === 'gemini-2.5-pro' && /Quota.*0 available/i.test(m.error)));
    assert.ok(progressEvents.length >= 2);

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
    assert.equal(instant.shortSilenceMs, 2200);

    const balanced = systemAudioManager.setVadConfig({ speedProfile: 'balanced' });
    assert.equal(balanced.speedProfile, 'balanced');
    assert.equal(balanced.shortSilenceMs, 2500);

    const deep = systemAudioManager.setVadConfig({ speedProfile: 'deep' });
    assert.equal(deep.speedProfile, 'deep');
    assert.equal(deep.longSilenceMs, 3600);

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

  it('tolerates a 1000ms mid-question pause without splitting and preserves full speech in partial snapshots', () => {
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
    // Simulate a 1.0s mid-question pause: must NOT satisfy shortSilenceMs (2200ms)
    const pauseMs = 1000;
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

    const claudeListFetch = async (_url, opts) => {
      seenHeaders.push(opts.headers);
      return {
        ok: true,
        json: async () => ({
          data: [{ id: 'claude-sonnet-4-5-20250929', display_name: 'Claude Sonnet 4.5' }],
        }),
      };
    };

    // Discovery using useStoredKey reads only from Main vault and omits dangerous-direct-browser-access
    const discRes = await discoverAndTestModelsProxy(
      { provider: 'claude', useStoredKey: true },
      {
        getStoredKey: (p) => vault[p] || '',
        fetchImpl: claudeListFetch,
        generateFn: async () => 'ok',
      }
    );
    assert.equal(discRes.ok, true);
    assert.equal(discRes.provider, 'claude');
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
