/**
 * Vivek AI "Meeting Ear" Service
 * Tri-Mode Cross-Platform Audio Engine (macOS + Windows):
 *   1. 'system' (DEFAULT — Mic Isolated):
 *      - macOS: Native ScreenCaptureKit System/App Audio Loopback.
 *      - Windows: Electron WASAPI System Audio Loopback via getDisplayMedia.
 *   2. 'dual' (ADVANCED — Interviewer + You): Simultaneous System Loopback [Interviewer]
 *      + echo-guarded Web Audio Mic [You] track so AI knows what YOU spoke aloud!
 *   3. 'mic': Standard microphone capture via Web Audio VAD + MediaRecorder.
 */

const MIC_VAD_PROFILES = {
  instant: { shortSilenceMs: 850, longSilenceMs: 1250, minSpeechDurationMs: 320 },
  balanced: { shortSilenceMs: 1450, longSilenceMs: 1950, minSpeechDurationMs: 420 },
  deep: { shortSilenceMs: 2200, longSilenceMs: 2800, minSpeechDurationMs: 500 },
};
const MIC_PARTIAL_INTERVAL_MS = 1250;

function isMacEnv() {
  if (typeof window !== 'undefined' && window.ghostly?.platform) {
    return window.ghostly.platform === 'darwin';
  }
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || '');
}

class MeetingEarService {
  constructor() {
    this.sourceMode = 'system'; // 'system' | 'dual' | 'mic'
    this.targetApp = 'all';
    this.speedProfile = 'instant';

    // Mic mode / secondary track state
    this.stream = null;
    this.audioCtx = null;
    this.analyser = null;
    this.mediaRecorder = null;
    this.chunks = [];
    this.mimeType = 'audio/webm';
    this.vadTimer = null;

    // Windows DisplayMedia system loopback track state
    this.sysStream = null;
    this.sysAudioCtx = null;
    this.sysAnalyser = null;
    this.sysMediaRecorder = null;
    this.sysChunks = [];
    this.sysMimeType = 'audio/webm';
    this.sysVadTimer = null;
    this.sysLoopbackActive = false;
    this.sysLoopbackUtteranceCounter = 0;
    this.sysSpeechStartTime = 0;
    this.sysLastSpeechTime = 0;
    this.sysRecorderStartTime = 0;
    this.sysDiscardCurrentSegment = false;
    this.sysForceSendCurrentSegment = false;
    this.currentSysUtteranceId = null;
    this.sysPartialSeq = 0;
    this.lastSysPartialEmitAt = 0;
    this.sysPartialInFlight = false;

    this.isListening = false;
    this.isSpeaking = false;
    this.systemIsSpeaking = false;
    this.lastSystemVoiceAt = 0;
    this.micIsSpeaking = false;
    this.speechStartTime = 0;
    this.lastSpeechTime = 0;
    this.recorderStartTime = 0;
    this.discardCurrentSegment = false;
    this.forceSendCurrentSegment = false;
    this.micUtteranceCounter = 0;
    this.currentMicUtteranceId = null;
    this.micPartialSeq = 0;
    this.lastMicPartialEmitAt = 0;
    this.micPartialInFlight = false;
    this.quickEndpointUtteranceId = null;
    this.activeGenerationCount = 0;
    this.volumeListeners = new Set();

    // Adaptive noise floor + onset confirmation (blocks bike/fan/click false triggers)
    this.micNoiseFloor = 0;
    this.micVoicedTicks = 0;
    this.sysNoiseFloor = 0;
    this.sysVoicedTicks = 0;

    // Tier 2: Real-Time Deepgram Streaming STT state
    this.liveSttActive = false;
    this.liveSttUnsubs = [];
    this.pcmProcessor = null;
    this.pcmSinkGain = null;

    this.speechVolumeThreshold = 6;
    this.shortSilenceMs = MIC_VAD_PROFILES.instant.shortSilenceMs;
    this.longSilenceMs = MIC_VAD_PROFILES.instant.longSilenceMs;
    this.minSpeechDurationMs = MIC_VAD_PROFILES.instant.minSpeechDurationMs;
    this.idleRecycleMs = 2600;

    // System mode IPC unsubscribers
    this.sysUnsubs = [];

    // Callbacks
    this.onStatusChange = null; // ('idle' | 'listening' | 'speaking' | 'generating')
    this.onStatusDetail = null; // (string detail)
    this.onVolumeChange = null; // (0..100)
    this.onPartialAudioCaptured = null; // ({ utteranceId, seq, base64, mimeType, durationMs, targetApp })
    this.onAudioCaptured = null; // ({ utteranceId, base64, mimeType, durationMs, sourceMode, targetApp })
    this.onCandidateAudioCaptured = null; // ({ base64, mimeType, durationMs })
    this.onCandidatePartialAudioCaptured = null; // ({ utteranceId, seq, base64, mimeType, durationMs })
    this.onCandidateSpeakingChange = null; // (boolean isSpeaking)
    this.onLiveTranscriptInterim = null; // ({ utteranceId, seq, text, confidence })
    this.onLiveTranscriptFinal = null; // ({ utteranceId, text, confidence, sourceMode, targetApp })
    this.onError = null; // (message)
  }

  attachVoiceBandChain(audioCtx, sourceNode) {
    const highpass = audioCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 260;
    highpass.Q.value = 0.7;

    const lowpass = audioCtx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 3400;
    lowpass.Q.value = 0.7;

    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.4;

    sourceNode.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(analyser);
    return analyser;
  }

  cleanupLiveSttListeners() {
    for (const unsub of this.liveSttUnsubs) {
      if (typeof unsub === 'function') unsub();
    }
    this.liveSttUnsubs = [];
  }

  cleanupPcmStreamer() {
    if (this.pcmProcessor) {
      try {
        this.pcmProcessor.onaudioprocess = null;
        this.pcmProcessor.disconnect();
      } catch {
        // ignore
      }
      this.pcmProcessor = null;
    }
    if (this.pcmSinkGain) {
      try {
        this.pcmSinkGain.disconnect();
      } catch {
        // ignore
      }
      this.pcmSinkGain = null;
    }
  }

  attachPcmStreamer(audioCtx, sourceNode) {
    this.cleanupPcmStreamer();
    if (!audioCtx || !sourceNode || typeof audioCtx.createScriptProcessor !== 'function') return false;
    if (!window.ghostly?.liveSttSendPcm) return false;

    const inputRate = audioCtx.sampleRate || 48000;
    const targetRate = 16000;
    const processor = audioCtx.createScriptProcessor(4096, 1, 1);
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (event) => {
      if (!this.isListening || !this.liveSttActive) return;
      const input = event.inputBuffer.getChannelData(0);
      if (!input || input.length === 0) return;

      const ratio = inputRate / targetRate;
      const outLen = Math.max(1, Math.floor(input.length / ratio));
      const pcm16 = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const idx = Math.min(input.length - 1, Math.floor(i * ratio));
        const s = Math.max(-1, Math.min(1, input[idx]));
        pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      window.ghostly.liveSttSendPcm(new Uint8Array(pcm16.buffer)).catch(() => {});
    };

    sourceNode.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(audioCtx.destination);
    this.pcmProcessor = processor;
    this.pcmSinkGain = silentGain;
    return true;
  }

  subscribeLiveSttEvents(sourceModeLabel) {
    this.cleanupLiveSttListeners();
    if (!window.ghostly?.onLiveSttFinal) return;

    this.liveSttUnsubs.push(
      window.ghostly.onLiveSttStatus?.((evt) => {
        if (!this.isListening) return;
        this.liveSttActive = Boolean(evt?.connected);
        if (evt?.detail) {
          this.onStatusDetail?.(evt.detail);
        }
      })
    );

    this.liveSttUnsubs.push(
      window.ghostly.onLiveSttInterim?.((payload) => {
        if (!this.isListening || !payload?.text) return;
        if (this.activeGenerationCount === 0) {
          this.isSpeaking = true;
          this.onStatusChange?.('speaking');
        }
        this.onLiveTranscriptInterim?.(payload);
      })
    );

    this.liveSttUnsubs.push(
      window.ghostly.onLiveSttFinal?.(async (payload) => {
        if (!this.isListening || !payload?.text) return;
        this.isSpeaking = false;
        this.activeGenerationCount += 1;
        this.onStatusChange?.('generating');
        try {
          await this.onLiveTranscriptFinal?.({
            ...payload,
            sourceMode: sourceModeLabel,
            targetApp: sourceModeLabel === 'mic' ? 'microphone' : this.targetApp || 'all',
          });
        } finally {
          this.activeGenerationCount = Math.max(0, this.activeGenerationCount - 1);
          if (this.isListening && this.activeGenerationCount === 0) {
            this.onStatusChange?.(this.isSpeaking ? 'speaking' : 'listening');
          }
        }
      })
    );

    this.liveSttUnsubs.push(
      window.ghostly.onLiveSttError?.((msg) => {
        this.liveSttActive = false;
        this.cleanupPcmStreamer();
        if (msg) this.onStatusDetail?.(msg);
      })
    );
  }

  subscribeVolume(listener) {
    if (typeof listener !== 'function') return () => {};
    this.volumeListeners.add(listener);
    return () => this.volumeListeners.delete(listener);
  }

  emitVolume(level) {
    this.onVolumeChange?.(level);
    for (const cb of this.volumeListeners) {
      try {
        cb(level);
      } catch {
        // ignore listener errors
      }
    }
  }

  notifyQuickEndpointHint(utteranceId, isCompleteQuestion = false) {
    if (!utteranceId) return;
    if (isCompleteQuestion && (utteranceId === this.currentMicUtteranceId || utteranceId === this.currentSysUtteranceId)) {
      this.quickEndpointUtteranceId = utteranceId;
    } else if (!isCompleteQuestion && this.quickEndpointUtteranceId === utteranceId) {
      this.quickEndpointUtteranceId = null;
    }
    if (window.ghostly?.setAudioEndpointHint) {
      window.ghostly.setAudioEndpointHint({ utteranceId, isCompleteQuestion }).catch(() => {});
    }
  }

  async setSpeedProfile(profile = 'instant') {
    const key = MIC_VAD_PROFILES[profile] ? profile : 'instant';
    this.speedProfile = key;
    const cfg = MIC_VAD_PROFILES[key];
    this.shortSilenceMs = cfg.shortSilenceMs;
    this.longSilenceMs = cfg.longSilenceMs;
    this.minSpeechDurationMs = cfg.minSpeechDurationMs;

    if (window.ghostly?.setAudioVadConfig) {
      try {
        await window.ghostly.setAudioVadConfig({ speedProfile: key });
      } catch {
        // ignore IPC mismatch in browser preview
      }
    }
  }

  isSystemAudioSupported() {
    return (
      typeof window !== 'undefined' &&
      (!!window.ghostly?.startSystemAudio || !!navigator.mediaDevices?.getDisplayMedia)
    );
  }

  isMicSupported() {
    return (
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined'
    );
  }

  async listAudioApps() {
    if (window.ghostly?.listAudioApps) {
      return await window.ghostly.listAudioApps();
    }
    return [];
  }

  async setSourceMode(mode) {
    const nextMode = mode === 'mic' ? 'mic' : mode === 'dual' ? 'dual' : 'system';
    if (this.sourceMode === nextMode) return;
    const wasListening = this.isListening;
    if (wasListening) {
      await this.stopListening();
    }
    this.sourceMode = nextMode;
    if (wasListening) {
      await this.startListening();
    }
  }

  async setTargetApp(appName) {
    this.targetApp = appName || 'all';
    if (this.isListening && (this.sourceMode === 'system' || this.sourceMode === 'dual')) {
      await this.stopListening();
      await this.startListening();
    }
  }

  async startListening() {
    if (this.isListening) return true;
    await this.setSpeedProfile(this.speedProfile);

    if ((this.sourceMode === 'system' || this.sourceMode === 'dual') && this.isSystemAudioSupported()) {
      const sysOk = await this.startSystemAudioListening();
      if (!sysOk) return false;
      if (this.sourceMode === 'dual' && this.isMicSupported()) {
        // Start secondary mic track gracefully (if denied, keep system audio running cleanly)
        const micStarted = await this.startMicListening({ secondaryTrack: true });
        if (!micStarted) {
          this.onStatusDetail?.('Dual fallback -> System Audio Only (mic unavailable)');
        }
      }
      return true;
    }

    return await this.startMicListening({ secondaryTrack: false });
  }

  // ─── MODE 1: NATIVE SYSTEM / MEETING AUDIO (macOS ScreenCaptureKit + Windows Loopback) ─
  async startSystemAudioListening() {
    this.cleanupSystemListeners();
    this.subscribeLiveSttEvents('system');

    this.sysUnsubs.push(
      window.ghostly.onSystemAudioLevel(({ level, isSpeaking }) => {
        if (!this.isListening) return;
        this.emitVolume(level || 0);
        this.systemIsSpeaking = !!isSpeaking;
        if (isSpeaking) {
          this.lastSystemVoiceAt = Date.now();
        }
        if (isSpeaking && !this.isSpeaking) {
          this.isSpeaking = true;
          if (this.activeGenerationCount === 0) {
            this.onStatusChange?.('speaking');
          }
        } else if (!isSpeaking && this.isSpeaking) {
          this.isSpeaking = false;
        }
      })
    );

    this.sysUnsubs.push(
      window.ghostly.onSystemAudioStatus(({ status, message }) => {
        if (!this.isListening && status !== 'idle') return;
        if (message) this.onStatusDetail?.(message);
        if (status === 'speaking') {
          this.systemIsSpeaking = true;
          this.lastSystemVoiceAt = Date.now();
          this.isSpeaking = true;
          if (this.activeGenerationCount === 0) {
            this.onStatusChange?.('speaking');
          }
        } else if (status === 'listening') {
          this.systemIsSpeaking = false;
          this.isSpeaking = false;
          if (this.activeGenerationCount === 0) {
            this.onStatusChange?.('listening');
          }
        } else if (status === 'idle') {
          this.systemIsSpeaking = false;
          this.isListening = false;
          this.isSpeaking = false;
          this.activeGenerationCount = 0;
          this.onStatusChange?.('idle');
        }
      })
    );

    if (window.ghostly?.onSystemAudioPartial) {
      this.sysUnsubs.push(
        window.ghostly.onSystemAudioPartial((payload) => {
          if (!this.isListening || (!payload?.base64 && !payload?.audioRefId)) return;
          this.onPartialAudioCaptured?.(payload);
        })
      );
    }

    this.sysUnsubs.push(
      window.ghostly.onSystemAudioCaptured(async (payload) => {
        if (!payload?.base64 && !payload?.audioRefId) return;
        this.activeGenerationCount += 1;
        this.onStatusChange?.('generating');
        try {
          await this.onAudioCaptured?.({
            utteranceId: payload.utteranceId,
            base64: payload.base64 || '',
            audioRefId: payload.audioRefId || '',
            mimeType: payload.mimeType || 'audio/wav',
            durationMs: payload.durationMs || 0,
            sourceMode: 'system',
            targetApp: payload.targetApp || this.targetApp,
          });
        } finally {
          this.activeGenerationCount = Math.max(0, this.activeGenerationCount - 1);
          if (this.isListening && this.activeGenerationCount === 0) {
            this.onStatusChange?.(this.isSpeaking ? 'speaking' : 'listening');
          }
        }
      })
    );

    this.sysUnsubs.push(
      window.ghostly.onSystemAudioError((msg) => {
        this.onError?.(msg || 'System audio capture error');
        this.stopListening();
      })
    );

    const res = window.ghostly?.startSystemAudio
      ? await window.ghostly.startSystemAudio(this.targetApp)
      : { success: false, useDisplayMediaLoopback: true };

    if (!res?.success && res?.useDisplayMediaLoopback) {
      this.cleanupSystemListeners();
      return await this.startDisplayMediaSystemAudio();
    }

    if (!res?.success) {
      this.cleanupSystemListeners();
      this.isListening = false;
      this.onError?.(res?.message || 'Could not start System Audio capture.');
      this.onStatusChange?.('idle');
      return false;
    }

    this.liveSttActive = Boolean(res?.streamingSttActive);
    this.isListening = true;
    this.isSpeaking = false;
    this.systemIsSpeaking = false;
    this.onStatusChange?.('listening');
    return true;
  }

  // ─── WINDOWS WASAPI SYSTEM AUDIO LOOPBACK (getDisplayMedia) ──────
  async startDisplayMediaSystemAudio() {
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
      this.onError?.('System audio loopback is unavailable on this device. Switch Audio Track to Mic.');
      this.onStatusChange?.('idle');
      return false;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });

      // Immediately release video frames — we only want Windows WASAPI loopback audio
      displayStream.getVideoTracks().forEach((track) => {
        track.stop();
        displayStream.removeTrack(track);
      });

      const audioTracks = displayStream.getAudioTracks();
      if (audioTracks.length === 0) {
        this.onError?.('No system audio track found. Switch Audio Track to Mic or check audio output.');
        this.onStatusChange?.('idle');
        return false;
      }

      this.sysStream = new MediaStream(audioTracks);
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.sysAudioCtx = new AudioCtx();
      const source = this.sysAudioCtx.createMediaStreamSource(this.sysStream);
      this.sysAnalyser = this.attachVoiceBandChain(this.sysAudioCtx, source);

      this.sysMimeType = this.getSupportedMimeType();
      this.sysLoopbackActive = true;
      this.isListening = true;
      this.isSpeaking = false;
      this.systemIsSpeaking = false;
      this.sysSpeechStartTime = 0;
      this.sysLastSpeechTime = 0;
      this.sysNoiseFloor = 0;
      this.sysVoicedTicks = 0;

      this.subscribeLiveSttEvents('system');
      if (window.ghostly?.liveSttStart) {
        const sttRes = await window.ghostly.liveSttStart({ speedProfile: this.speedProfile }).catch(() => null);
        if (sttRes?.ok) {
          this.liveSttActive = true;
          this.attachPcmStreamer(this.sysAudioCtx, source);
        }
      }

      this.startNewSysLoopbackSegment();
      this.startSysLoopbackVadLoop();

      this.onStatusDetail?.(this.liveSttActive ? 'Deepgram Live STT · System Audio' : 'Windows System Audio Loopback');
      this.onStatusChange?.('listening');
      return true;
    } catch (err) {
      console.error('Windows System Audio loopback error:', err);
      this.cleanupSysLoopback();
      this.isListening = false;
      this.onError?.(
        err?.message || 'Could not capture Windows system audio. Switch Audio Track to Mic.'
      );
      this.onStatusChange?.('idle');
      return false;
    }
  }

  startNewSysLoopbackSegment() {
    if (!this.sysStream || !this.isListening || !this.sysLoopbackActive) return;
    this.sysChunks = [];
    this.sysDiscardCurrentSegment = false;
    this.sysForceSendCurrentSegment = false;
    this.sysRecorderStartTime = Date.now();
    this.currentSysUtteranceId = null;
    this.sysPartialSeq = 0;
    this.lastSysPartialEmitAt = 0;

    try {
      this.sysMediaRecorder = new MediaRecorder(this.sysStream, { mimeType: this.sysMimeType });
    } catch {
      this.sysMediaRecorder = new MediaRecorder(this.sysStream);
      this.sysMimeType = this.sysMediaRecorder.mimeType || 'audio/webm';
    }

    this.sysMediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.sysChunks.push(e.data);
      }
    };

    this.sysMediaRecorder.onstop = async () => {
      const shouldDiscard = this.sysDiscardCurrentSegment;
      const wasForced = this.sysForceSendCurrentSegment;
      const utteranceId = this.currentSysUtteranceId;
      const recordedChunks = [...this.sysChunks];
      const durationMs = this.sysSpeechStartTime
        ? Date.now() - this.sysSpeechStartTime
        : Date.now() - this.sysRecorderStartTime;

      const keepLoopbackAlive =
        this.isListening &&
        this.sysLoopbackActive &&
        (this.sourceMode === 'system' || this.sourceMode === 'dual');

      if (keepLoopbackAlive) {
        this.systemIsSpeaking = false;
        this.isSpeaking = false;
        this.sysSpeechStartTime = 0;
        this.sysLastSpeechTime = 0;
        this.startNewSysLoopbackSegment();
      }

      if (shouldDiscard || recordedChunks.length === 0) {
        return;
      }

      const blob = new Blob(recordedChunks, { type: this.sysMimeType });
      if (blob.size < 1500 && !wasForced) {
        return;
      }

      this.activeGenerationCount += 1;
      try {
        const base64 = await this.blobToBase64(blob);
        const cleanMime = this.sysMimeType.split(';')[0] || 'audio/webm';
        this.onStatusChange?.('generating');
        await this.onAudioCaptured?.({
          utteranceId: utteranceId || `sys-${Date.now()}-${++this.sysLoopbackUtteranceCounter}`,
          base64,
          mimeType: cleanMime,
          durationMs,
          sourceMode: 'system',
          targetApp: this.targetApp || 'all',
        });
      } catch (err) {
        console.error('Error dispatching Windows loopback segment:', err);
        this.onError?.('Failed to process system audio segment: ' + err.message);
      } finally {
        this.activeGenerationCount = Math.max(0, this.activeGenerationCount - 1);
        if (this.isListening && this.activeGenerationCount === 0) {
          this.onStatusChange?.(this.isSpeaking ? 'speaking' : 'listening');
        }
      }
    };

    this.sysMediaRecorder.start(100);
  }

  startSysLoopbackVadLoop() {
    if (this.sysVadTimer) clearInterval(this.sysVadTimer);
    const dataArray = new Uint8Array(this.sysAnalyser.frequencyBinCount);

    this.sysVadTimer = setInterval(() => {
      if (!this.isListening || !this.sysLoopbackActive || !this.sysAnalyser) return;

      this.sysAnalyser.getByteTimeDomainData(dataArray);
      let sumSquares = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sumSquares += normalized * normalized;
      }
      const rms = Math.sqrt(sumSquares / dataArray.length);
      const level = Math.min(100, Math.round(rms * 380));

      this.emitVolume(level);
      if (this.liveSttActive) return;

      const now = Date.now();
      const effectiveThreshold = Math.max(
        this.speechVolumeThreshold,
        Math.round(this.sysNoiseFloor * 2.2 + 3)
      );

      if (level >= effectiveThreshold) {
        this.sysVoicedTicks += 1;
        if (!this.systemIsSpeaking && this.sysVoicedTicks >= 4) {
          this.systemIsSpeaking = true;
          this.isSpeaking = true;
          this.sysSpeechStartTime = now;
          this.lastSysPartialEmitAt = now;
          this.sysPartialSeq = 0;
          this.quickEndpointUtteranceId = null;
          this.currentSysUtteranceId = `sys-${now}-${++this.sysLoopbackUtteranceCounter}`;
          if (this.activeGenerationCount === 0) {
            this.onStatusChange?.('speaking');
          }
        }
        if (this.systemIsSpeaking) {
          this.sysLastSpeechTime = now;
          this.lastSystemVoiceAt = now;
        }

        const firstDue = this.sysPartialSeq === 0 && now - this.sysSpeechStartTime >= 320;
        const repeatDue =
          this.sysPartialSeq > 0 && now - this.lastSysPartialEmitAt >= MIC_PARTIAL_INTERVAL_MS;
        if (
          this.onPartialAudioCaptured &&
          !this.sysPartialInFlight &&
          this.sysChunks.length >= 2 &&
          (firstDue || repeatDue)
        ) {
          this.lastSysPartialEmitAt = now;
          this.emitSysLoopbackPartialSnapshot();
        }
      } else if (this.systemIsSpeaking) {
        const silenceDuration = now - this.sysLastSpeechTime;
        const speechDuration = this.sysLastSpeechTime - this.sysSpeechStartTime;
        const useQuick =
          this.speedProfile === 'instant' &&
          this.quickEndpointUtteranceId &&
          this.quickEndpointUtteranceId === this.currentSysUtteranceId;
        const baseSilenceMs = speechDuration >= 4500 ? this.longSilenceMs : this.shortSilenceMs;
        const targetSilenceMs = useQuick ? Math.min(baseSilenceMs, 480) : baseSilenceMs;

        if (silenceDuration >= targetSilenceMs) {
          if (speechDuration >= this.minSpeechDurationMs) {
            this.flushSysLoopbackSegment(false);
          } else {
            this.systemIsSpeaking = false;
            this.isSpeaking = false;
            this.sysSpeechStartTime = 0;
            this.currentSysUtteranceId = null;
            this.sysPartialSeq = 0;
            this.onStatusChange?.('listening');
          }
        } else if (silenceDuration < 320) {
          const firstDue = this.sysPartialSeq === 0 && now - this.sysSpeechStartTime >= 320;
          const repeatDue =
            this.sysPartialSeq > 0 && now - this.lastSysPartialEmitAt >= MIC_PARTIAL_INTERVAL_MS;
          if (
            this.onPartialAudioCaptured &&
            !this.sysPartialInFlight &&
            this.sysChunks.length >= 2 &&
            (firstDue || repeatDue)
          ) {
            this.lastSysPartialEmitAt = now;
            this.emitSysLoopbackPartialSnapshot();
          }
        }
      } else {
        this.sysVoicedTicks = 0;
        const clampedSample = Math.min(18, level);
        this.sysNoiseFloor = this.sysNoiseFloor === 0
          ? clampedSample * 0.25
          : this.sysNoiseFloor * 0.96 + clampedSample * 0.04;
        if (now - this.sysRecorderStartTime >= this.idleRecycleMs) {
          this.recycleSilentSysLoopbackSegment();
        }
      }
    }, 35);
  }

  async emitSysLoopbackPartialSnapshot() {
    if (!this.onPartialAudioCaptured || this.sysChunks.length === 0 || !this.currentSysUtteranceId) return;
    this.sysPartialInFlight = true;
    const utteranceId = this.currentSysUtteranceId;
    const seq = ++this.sysPartialSeq;
    try {
      const snapshotBlob = new Blob([...this.sysChunks], { type: this.sysMimeType });
      if (snapshotBlob.size < 1200) return;
      const base64 = await this.blobToBase64(snapshotBlob);
      if (!this.isListening || !this.systemIsSpeaking || this.currentSysUtteranceId !== utteranceId) return;
      const cleanMime = this.sysMimeType.split(';')[0] || 'audio/webm';
      this.onPartialAudioCaptured({
        utteranceId,
        seq,
        base64,
        mimeType: cleanMime,
        durationMs: Math.max(0, Date.now() - this.sysSpeechStartTime),
        targetApp: this.targetApp || 'all',
      });
    } catch {
      // Ignore transient partial read errors
    } finally {
      this.sysPartialInFlight = false;
    }
  }

  recycleSilentSysLoopbackSegment() {
    if (this.sysMediaRecorder && this.sysMediaRecorder.state === 'recording') {
      this.sysDiscardCurrentSegment = true;
      try {
        this.sysMediaRecorder.stop();
      } catch {
        // ignore
      }
    }
  }

  flushSysLoopbackSegment(forced = true) {
    if (this.sysMediaRecorder && this.sysMediaRecorder.state === 'recording') {
      this.sysDiscardCurrentSegment = false;
      this.sysForceSendCurrentSegment = forced;
      try {
        this.sysMediaRecorder.stop();
      } catch {
        // ignore
      }
    }
  }

  cleanupSysLoopback() {
    this.sysLoopbackActive = false;
    if (this.sysVadTimer) {
      clearInterval(this.sysVadTimer);
      this.sysVadTimer = null;
    }
    if (this.sysMediaRecorder) {
      this.sysDiscardCurrentSegment = true;
      try {
        if (this.sysMediaRecorder.state !== 'inactive') {
          this.sysMediaRecorder.stop();
        }
      } catch {
        // ignore
      }
      this.sysMediaRecorder = null;
    }
    if (this.sysAudioCtx) {
      try {
        this.sysAudioCtx.close();
      } catch {
        // ignore
      }
      this.sysAudioCtx = null;
    }
    if (this.sysStream) {
      this.sysStream.getTracks().forEach((t) => t.stop());
      this.sysStream = null;
    }
    this.sysAnalyser = null;
    this.sysChunks = [];
  }

  cleanupSystemListeners() {
    for (const unsub of this.sysUnsubs) {
      if (typeof unsub === 'function') unsub();
    }
    this.sysUnsubs = [];
  }

  // ─── MODE 2 & 3: MICROPHONE TRACK (SOLO OR SECONDARY DUAL TRACK) ─
  getSupportedMimeType() {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    for (const type of candidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
        return type;
      }
    }
    return 'audio/webm';
  }

  async startMicListening({ secondaryTrack = false } = {}) {
    if (!this.isMicSupported()) {
      if (!secondaryTrack) this.onError?.('Microphone audio capture is not supported.');
      return false;
    }

    const osSettingsHint = isMacEnv()
      ? 'macOS System Settings -> Privacy & Security -> Microphone'
      : 'Windows Settings -> Privacy & security -> Microphone';

    if (window.ghostly?.requestMicPermission) {
      try {
        const perm = await window.ghostly.requestMicPermission();
        if (!perm?.granted) {
          if (!secondaryTrack) {
            this.onError?.(`Microphone permission denied. Enable access in ${osSettingsHint}.`);
          }
          return false;
        }
      } catch (err) {
        console.warn('Mic permission bridge warning:', err);
      }
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      const source = this.audioCtx.createMediaStreamSource(this.stream);
      this.analyser = this.attachVoiceBandChain(this.audioCtx, source);

      this.mimeType = this.getSupportedMimeType();
      this.isListening = true;
      if (!secondaryTrack) {
        this.isSpeaking = false;
      }
      this.micIsSpeaking = false;
      this.speechStartTime = 0;
      this.lastSpeechTime = 0;
      this.micNoiseFloor = 0;
      this.micVoicedTicks = 0;

      if (!secondaryTrack && window.ghostly?.liveSttStart) {
        this.subscribeLiveSttEvents('mic');
        const sttRes = await window.ghostly.liveSttStart({ speedProfile: this.speedProfile }).catch(() => null);
        if (sttRes?.ok) {
          this.liveSttActive = true;
          this.attachPcmStreamer(this.audioCtx, source);
        }
      }

      this.startNewRecorderSegment(secondaryTrack);
      this.startMicVadLoop(secondaryTrack);

      if (!secondaryTrack) {
        this.onStatusDetail?.(this.liveSttActive ? 'Deepgram Live STT · Microphone' : 'Microphone · Voice-Band Adaptive VAD');
        this.onStatusChange?.('listening');
      } else {
        this.onStatusDetail?.('Dual Track: Remote Speaker + Your Mic Context');
      }
      return true;
    } catch (err) {
      console.error('Failed to start Mic Meeting Ear:', err);
      this.cleanupMic();
      if (!secondaryTrack) {
        const msg =
          err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError'
            ? `Microphone access blocked. Open ${osSettingsHint}.`
            : err.message || 'Could not access microphone.';
        this.onError?.(msg);
      }
      return false;
    }
  }

  startNewRecorderSegment(secondaryTrack = false) {
    if (!this.stream || !this.isListening) return;
    this.chunks = [];
    this.discardCurrentSegment = false;
    this.forceSendCurrentSegment = false;
    this.recorderStartTime = Date.now();
    this.currentMicUtteranceId = null;
    this.micPartialSeq = 0;
    this.lastMicPartialEmitAt = 0;

    try {
      this.mediaRecorder = new MediaRecorder(this.stream, { mimeType: this.mimeType });
    } catch {
      this.mediaRecorder = new MediaRecorder(this.stream);
      this.mimeType = this.mediaRecorder.mimeType || 'audio/webm';
    }

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.chunks.push(e.data);
      }
    };

    this.mediaRecorder.onstop = async () => {
      const shouldDiscard = this.discardCurrentSegment;
      const wasForced = this.forceSendCurrentSegment;
      const utteranceId = this.currentMicUtteranceId;
      const recordedChunks = [...this.chunks];
      const durationMs = this.speechStartTime
        ? Date.now() - this.speechStartTime
        : Date.now() - this.recorderStartTime;

      const keepMicAlive =
        this.isListening && (this.sourceMode === 'mic' || (secondaryTrack && this.sourceMode === 'dual'));

      if (keepMicAlive) {
        const wasSpeaking = this.micIsSpeaking;
        this.micIsSpeaking = false;
        if (secondaryTrack && wasSpeaking) this.onCandidateSpeakingChange?.(false);
        if (!secondaryTrack) this.isSpeaking = false;
        this.speechStartTime = 0;
        this.lastSpeechTime = 0;
        this.startNewRecorderSegment(secondaryTrack);
      }

      if (shouldDiscard || recordedChunks.length === 0) {
        return;
      }

      const blob = new Blob(recordedChunks, { type: this.mimeType });
      if (blob.size < 1500 && !wasForced) {
        return;
      }

      try {
        const base64 = await this.blobToBase64(blob);
        const cleanMime = this.mimeType.split(';')[0] || 'audio/webm';
        if (secondaryTrack) {
          await this.onCandidateAudioCaptured?.({
            base64,
            mimeType: cleanMime,
            durationMs,
          });
        } else {
          this.activeGenerationCount += 1;
          this.onStatusChange?.('generating');
          await this.onAudioCaptured?.({
            utteranceId: utteranceId || `mic-${Date.now()}-${++this.micUtteranceCounter}`,
            base64,
            mimeType: cleanMime,
            durationMs,
            sourceMode: 'mic',
            targetApp: 'microphone',
          });
        }
      } catch (err) {
        console.error('Error dispatching mic audio segment:', err);
        if (!secondaryTrack) {
          this.onError?.('Failed to process audio segment: ' + err.message);
        }
      } finally {
        if (!secondaryTrack) {
          this.activeGenerationCount = Math.max(0, this.activeGenerationCount - 1);
          if (this.isListening && this.activeGenerationCount === 0) {
            this.onStatusChange?.(this.isSpeaking ? 'speaking' : 'listening');
          }
        }
      }
    };

    this.mediaRecorder.start(100);
  }

  startMicVadLoop(secondaryTrack = false) {
    if (this.vadTimer) clearInterval(this.vadTimer);
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);

    this.vadTimer = setInterval(() => {
      if (!this.isListening || !this.analyser) return;

      this.analyser.getByteTimeDomainData(dataArray);
      let sumSquares = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sumSquares += normalized * normalized;
      }
      const rms = Math.sqrt(sumSquares / dataArray.length);
      const level = Math.min(100, Math.round(rms * 350));

      if (!secondaryTrack) {
        this.emitVolume(level);
        if (this.liveSttActive) return;
      }

      const now = Date.now();
      // Echo suppression in Dual mode: avoid starting a [You] segment while remote speaker audio is active
      const systemJustSpoke = secondaryTrack && (this.systemIsSpeaking || now - this.lastSystemVoiceAt < 450);
      const baseThreshold = secondaryTrack ? (systemJustSpoke ? 18 : 8) : this.speechVolumeThreshold;
      const threshold = Math.max(baseThreshold, Math.round(this.micNoiseFloor * 2.3 + 4));

      if (level >= threshold && (!systemJustSpoke || level >= 18)) {
        this.micVoicedTicks += 1;
        if (!this.micIsSpeaking && this.micVoicedTicks >= 4) {
          this.micIsSpeaking = true;
          this.speechStartTime = now;
          this.lastMicPartialEmitAt = now;
          this.micPartialSeq = 0;
          this.quickEndpointUtteranceId = null;
          this.currentMicUtteranceId = `mic-${now}-${++this.micUtteranceCounter}`;
          if (secondaryTrack) {
            this.onCandidateSpeakingChange?.(true);
          } else {
            this.isSpeaking = true;
            if (this.activeGenerationCount === 0) {
              this.onStatusChange?.('speaking');
            }
          }
        }
        if (this.micIsSpeaking) {
          this.lastSpeechTime = now;
        }
        const partialHandler = secondaryTrack ? this.onCandidatePartialAudioCaptured : this.onPartialAudioCaptured;
        const firstDelay = secondaryTrack ? 750 : 320;
        const repeatDelay = secondaryTrack ? 1500 : MIC_PARTIAL_INTERVAL_MS;
        const firstDue = this.micPartialSeq === 0 && now - this.speechStartTime >= firstDelay;
        const repeatDue = this.micPartialSeq > 0 && now - this.lastMicPartialEmitAt >= repeatDelay;
        if (
          partialHandler &&
          !this.micPartialInFlight &&
          this.chunks.length >= 2 &&
          (firstDue || repeatDue)
        ) {
          this.lastMicPartialEmitAt = now;
          this.emitMicPartialSnapshot(secondaryTrack);
        }
      } else if (this.micIsSpeaking) {
        const silenceDuration = now - this.lastSpeechTime;
        const speechDuration = this.lastSpeechTime - this.speechStartTime;
        const useQuick =
          !secondaryTrack &&
          this.speedProfile === 'instant' &&
          this.quickEndpointUtteranceId &&
          this.quickEndpointUtteranceId === this.currentMicUtteranceId;
        const baseSilenceMs = speechDuration >= 4500 ? this.longSilenceMs : this.shortSilenceMs;
        const targetSilenceMs = useQuick ? Math.min(baseSilenceMs, 480) : baseSilenceMs;

        if (silenceDuration >= targetSilenceMs) {
          if (speechDuration >= this.minSpeechDurationMs) {
            this.flushMicSegment(false);
          } else {
            this.micIsSpeaking = false;
            this.speechStartTime = 0;
            this.currentMicUtteranceId = null;
            this.micPartialSeq = 0;
            if (secondaryTrack) {
              this.onCandidateSpeakingChange?.(false);
            } else {
              this.isSpeaking = false;
              this.onStatusChange?.('listening');
            }
          }
        } else if (silenceDuration < 320) {
          const partialHandler = secondaryTrack ? this.onCandidatePartialAudioCaptured : this.onPartialAudioCaptured;
          const firstDelay = secondaryTrack ? 750 : 320;
          const repeatDelay = secondaryTrack ? 1500 : MIC_PARTIAL_INTERVAL_MS;
          const firstDue = this.micPartialSeq === 0 && now - this.speechStartTime >= firstDelay;
          const repeatDue = this.micPartialSeq > 0 && now - this.lastMicPartialEmitAt >= repeatDelay;
          if (
            partialHandler &&
            !this.micPartialInFlight &&
            this.chunks.length >= 2 &&
            (firstDue || repeatDue)
          ) {
            this.lastMicPartialEmitAt = now;
            this.emitMicPartialSnapshot(secondaryTrack);
          }
        }
      } else {
        this.micVoicedTicks = 0;
        const clampedSample = Math.min(18, level);
        this.micNoiseFloor = this.micNoiseFloor === 0
          ? clampedSample * 0.25
          : this.micNoiseFloor * 0.96 + clampedSample * 0.04;
        if (now - this.recorderStartTime >= this.idleRecycleMs) {
          this.recycleSilentMicSegment();
        }
      }
    }, 35);
  }

  async emitMicPartialSnapshot(secondaryTrack = false) {
    const targetHandler = secondaryTrack ? this.onCandidatePartialAudioCaptured : this.onPartialAudioCaptured;
    if (!targetHandler || this.chunks.length === 0 || !this.currentMicUtteranceId) return;
    this.micPartialInFlight = true;
    const utteranceId = this.currentMicUtteranceId;
    const seq = ++this.micPartialSeq;
    try {
      const snapshotBlob = new Blob([...this.chunks], { type: this.mimeType });
      if (snapshotBlob.size < 1200) return;
      const base64 = await this.blobToBase64(snapshotBlob);
      if (!this.isListening || !this.micIsSpeaking || this.currentMicUtteranceId !== utteranceId) return;
      const cleanMime = this.mimeType.split(';')[0] || 'audio/webm';
      targetHandler({
        utteranceId,
        seq,
        base64,
        mimeType: cleanMime,
        durationMs: Math.max(0, Date.now() - this.speechStartTime),
        targetApp: 'microphone',
      });
    } catch {
      // Ignore transient partial read errors
    } finally {
      this.micPartialInFlight = false;
    }
  }

  recycleSilentMicSegment() {
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      this.discardCurrentSegment = true;
      try {
        this.mediaRecorder.stop();
      } catch {
        // ignore
      }
    }
  }

  flushMicSegment(forced = true) {
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      this.discardCurrentSegment = false;
      this.forceSendCurrentSegment = forced;
      try {
        this.mediaRecorder.stop();
      } catch {
        // ignore
      }
    }
  }

  async forceTriggerNow() {
    if (!this.isListening) return false;
    if (this.liveSttActive && window.ghostly?.liveSttForceFinalize) {
      const res = await window.ghostly.liveSttForceFinalize().catch(() => null);
      if (res?.triggered) return true;
    }
    if (this.sysLoopbackActive) {
      this.flushSysLoopbackSegment(true);
      return true;
    }
    if ((this.sourceMode === 'system' || this.sourceMode === 'dual') && window.ghostly?.forceSystemAudioTrigger) {
      const res = await window.ghostly.forceSystemAudioTrigger();
      return !!res?.triggered;
    }
    this.flushMicSegment(true);
    return true;
  }

  async blobToBase64(blob) {
    if (blob && typeof blob.arrayBuffer === 'function' && typeof btoa === 'function') {
      try {
        const buffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const chunkSize = 0x8000;
        let binary = '';
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
      } catch {
        // fallback to FileReader
      }
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = reader.result;
        const base64 = typeof dataUrl === 'string' ? dataUrl.split(',')[1] : '';
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  cleanupMic() {
    if (this.vadTimer) {
      clearInterval(this.vadTimer);
      this.vadTimer = null;
    }

    if (this.mediaRecorder) {
      this.discardCurrentSegment = true;
      try {
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        }
      } catch {
        // ignore
      }
      this.mediaRecorder = null;
    }

    if (this.audioCtx) {
      try {
        this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }

    this.analyser = null;
    this.chunks = [];
    this.micIsSpeaking = false;
  }

  async stopListening() {
    this.isListening = false;
    this.isSpeaking = false;
    this.systemIsSpeaking = false;
    this.micIsSpeaking = false;
    this.liveSttActive = false;

    this.cleanupLiveSttListeners();
    this.cleanupPcmStreamer();
    if (window.ghostly?.liveSttStop) {
      try {
        await window.ghostly.liveSttStop();
      } catch {
        // ignore
      }
    }

    this.cleanupSystemListeners();
    this.cleanupSysLoopback();
    if (window.ghostly?.stopSystemAudio) {
      try {
        await window.ghostly.stopSystemAudio();
      } catch {
        // ignore
      }
    }

    this.cleanupMic();
    this.activeGenerationCount = 0;
    this.quickEndpointUtteranceId = null;
    this.micNoiseFloor = 0;
    this.micVoicedTicks = 0;
    this.sysNoiseFloor = 0;
    this.sysVoicedTicks = 0;
    this.emitVolume(0);
    this.onStatusDetail?.('');
    this.onStatusChange?.('idle');
  }

  async toggle() {
    if (this.isListening) {
      await this.stopListening();
      return false;
    } else {
      return await this.startListening();
    }
  }
}

export const meetingEar = new MeetingEarService();
export default meetingEar;
