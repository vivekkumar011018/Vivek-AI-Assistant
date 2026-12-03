/**
 * Tier 2 Real-Time Streaming STT Engine (Deepgram Nova-3 / Nova-2 WebSocket).
 * Runs in Electron Main using Node 24's built-in WHATWG WebSocket with Zero-Key
 * vault isolation, built-in neural VAD/endpointing, sub-200ms interim captions,
 * and automatic KeepAlive + Nova-2 fallback.
 */

const DEEPGRAM_WS_BASE = 'wss://api.deepgram.com/v1/listen';
const MIN_FINAL_CONFIDENCE = 0.55;
const MAX_PENDING_PCM_FRAMES = 28;
const KEEPALIVE_INTERVAL_MS = 8000;

class DeepgramLiveClient {
  constructor() {
    this.ws = null;
    this.isActive = false;
    this.isOpen = false;
    this.apiKey = '';
    this.model = 'nova-3';
    this.endpointingMs = 380;
    this.utteranceEndMs = 1000;
    this.didFallbackModel = false;
    this.keepAliveTimer = null;
    this.pendingFrames = [];

    this.utteranceCounter = 0;
    this.currentUtteranceId = null;
    this.finalizedSegments = [];
    this.lastInterimText = '';
    this.lastConfidence = 1;

    // Callbacks
    this.onStatus = null; // ({ connected, model, detail })
    this.onSpeechStarted = null; // ({ utteranceId })
    this.onInterim = null; // ({ utteranceId, seq, text, confidence })
    this.onFinal = null; // ({ utteranceId, text, confidence, isUtteranceEnd })
    this.onError = null; // (message)
    this.interimSeq = 0;
  }

  isSupported() {
    return typeof globalThis.WebSocket === 'function';
  }

  buildUrl(model = 'nova-3') {
    const params = new URLSearchParams({
      model,
      language: 'en',
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      vad_events: 'true',
      endpointing: String(this.endpointingMs),
      utterance_end_ms: String(this.utteranceEndMs),
    });
    return `${DEEPGRAM_WS_BASE}?${params.toString()}`;
  }

  configureSpeedProfile(speedProfile = 'instant') {
    if (speedProfile === 'deep') {
      this.endpointingMs = 800;
      this.utteranceEndMs = 1700;
    } else if (speedProfile === 'balanced') {
      this.endpointingMs = 550;
      this.utteranceEndMs = 1300;
    } else {
      this.endpointingMs = 380;
      this.utteranceEndMs = 1000;
    }
  }

  start({ apiKey, speedProfile = 'instant', model = 'nova-3' } = {}) {
    this.stop();
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey || !this.isSupported()) {
      return { ok: false, reason: !cleanKey ? 'No Deepgram API key configured' : 'WebSocket unavailable' };
    }

    this.apiKey = cleanKey;
    this.model = model;
    this.didFallbackModel = false;
    this.configureSpeedProfile(speedProfile);
    this.isActive = true;
    this.openSocket(this.model);
    return { ok: true, model: this.model };
  }

  openSocket(modelName) {
    if (!this.isActive) return;
    const url = this.buildUrl(modelName);
    let ws;
    try {
      ws = new globalThis.WebSocket(url, ['token', this.apiKey]);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      this.onError?.(`Deepgram connection error: ${err?.message || 'failed to open WebSocket'}`);
      this.stop();
      return;
    }

    this.ws = ws;
    this.isOpen = false;

    ws.onopen = () => {
      if (this.ws !== ws || !this.isActive) {
        try { ws.close(); } catch { /* ignore */ }
        return;
      }
      this.isOpen = true;
      this.onStatus?.({
        connected: true,
        model: modelName,
        detail: `Deepgram ${modelName} Live STT`,
      });

      // Flush buffered opening frames so initial syllables aren't clipped
      while (this.pendingFrames.length > 0 && this.isOpen) {
        const frame = this.pendingFrames.shift();
        try {
          ws.send(frame);
        } catch {
          break;
        }
      }

      if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = setInterval(() => {
        if (this.ws === ws && this.isOpen) {
          try {
            ws.send(JSON.stringify({ type: 'KeepAlive' }));
          } catch {
            // ignore keepalive send errors
          }
        }
      }, KEEPALIVE_INTERVAL_MS);
    };

    ws.onmessage = (evt) => {
      if (this.ws !== ws || !this.isActive) return;
      if (typeof evt.data !== 'string') return;
      try {
        const msg = JSON.parse(evt.data);
        this.handleMessage(msg);
      } catch {
        // ignore malformed packet
      }
    };

    ws.onerror = () => {
      // onclose handles fallback & error reporting cleanly
    };

    ws.onclose = (evt) => {
      const wasOpen = this.isOpen;
      if (this.ws === ws) {
        this.ws = null;
        this.isOpen = false;
      }
      if (this.keepAliveTimer) {
        clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = null;
      }
      if (!this.isActive) return;

      // If nova-3 failed before opening, fall back once to nova-2 automatically
      if (!wasOpen && !this.didFallbackModel && modelName === 'nova-3') {
        this.didFallbackModel = true;
        this.model = 'nova-2';
        this.openSocket('nova-2');
        return;
      }

      this.isActive = false;
      this.onStatus?.({ connected: false, model: modelName, detail: '' });
      if (evt?.code && evt.code !== 1000 && evt.code !== 1005) {
        this.onError?.(`Deepgram stream closed (code ${evt.code}). Falling back to built-in STT.`);
      }
    };
  }

  ensureUtteranceId() {
    if (!this.currentUtteranceId) {
      this.currentUtteranceId = `dg-${Date.now()}-${++this.utteranceCounter}`;
      this.interimSeq = 0;
    }
    return this.currentUtteranceId;
  }

  handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'SpeechStarted') {
      const utteranceId = this.ensureUtteranceId();
      this.onSpeechStarted?.({ utteranceId });
      return;
    }

    if (msg.type === 'UtteranceEnd') {
      this.flushAccumulatedUtterance(true);
      return;
    }

    if (msg.type === 'Results') {
      const alt = msg?.channel?.alternatives?.[0];
      const transcript = String(alt?.transcript || '').trim();
      const confidence = typeof alt?.confidence === 'number' ? alt.confidence : 1;
      const isFinal = Boolean(msg.is_final);
      const speechFinal = Boolean(msg.speech_final);

      if (!transcript) {
        if (speechFinal && this.finalizedSegments.length > 0) {
          this.flushAccumulatedUtterance(true);
        }
        return;
      }

      const utteranceId = this.ensureUtteranceId();

      if (isFinal) {
        if (confidence >= MIN_FINAL_CONFIDENCE) {
          this.finalizedSegments.push(transcript);
          this.lastConfidence = confidence;
        }
        this.lastInterimText = '';
        const combined = this.finalizedSegments.join(' ').trim();
        if (combined) {
          this.onInterim?.({
            utteranceId,
            seq: ++this.interimSeq,
            text: combined,
            confidence,
          });
        }
        if (speechFinal) {
          this.flushAccumulatedUtterance(true);
        }
      } else {
        this.lastInterimText = transcript;
        const preview = [...this.finalizedSegments, transcript].join(' ').trim();
        if (preview) {
          this.onInterim?.({
            utteranceId,
            seq: ++this.interimSeq,
            text: preview,
            confidence,
          });
        }
      }
    }
  }

  flushAccumulatedUtterance(isUtteranceEnd = true) {
    const combined = [...this.finalizedSegments, this.lastInterimText]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ')
      .trim();
    const utteranceId = this.currentUtteranceId;
    const confidence = this.lastConfidence;

    this.finalizedSegments = [];
    this.lastInterimText = '';
    this.currentUtteranceId = null;
    this.interimSeq = 0;

    if (!combined || !utteranceId) return false;
    this.onFinal?.({
      utteranceId,
      text: combined,
      confidence,
      isUtteranceEnd,
    });
    return true;
  }

  sendPcmChunk(chunk) {
    if (!this.isActive || !chunk || chunk.length === 0) return;
    if (this.isOpen && this.ws) {
      try {
        this.ws.send(chunk);
      } catch {
        // ignore transient socket error
      }
      return;
    }
    this.pendingFrames.push(Buffer.from(chunk));
    if (this.pendingFrames.length > MAX_PENDING_PCM_FRAMES) {
      this.pendingFrames.shift();
    }
  }

  forceFinalize() {
    if (!this.isActive) return false;
    return this.flushAccumulatedUtterance(true);
  }

  stop() {
    this.isActive = false;
    this.isOpen = false;
    this.pendingFrames = [];
    this.finalizedSegments = [];
    this.lastInterimText = '';
    this.currentUtteranceId = null;
    this.interimSeq = 0;
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.ws) {
      try {
        if (this.ws.readyState === 1) {
          this.ws.send(JSON.stringify({ type: 'CloseStream' }));
        }
        this.ws.close(1000, 'stop');
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

module.exports = new DeepgramLiveClient();
