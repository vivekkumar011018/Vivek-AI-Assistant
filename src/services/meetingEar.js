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
  instant: { shortSilenceMs: 2200, longSilenceMs: 2700, minSpeechDurationMs: 380 },
  balanced: { shortSilenceMs: 2500, longSilenceMs: 3000, minSpeechDurationMs: 480 },
  deep: { shortSilenceMs: 3000, longSilenceMs: 3600, minSpeechDurationMs: 550 },
};
const MIC_PARTIAL_INTERVAL_MS = 550;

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

    this.speechVolumeThreshold = 6;
    this.shortSilenceMs = MIC_VAD_PROFILES.instant.shortSilenceMs;
    this.longSilenceMs = MIC_VAD_PROFILES.instant.longSilenceMs;
    this.minSpeechDurationMs = MIC_VAD_PROFILES.instant.minSpeechDurationMs;
    this.idleRecycleMs = 2800;

    // System mode IPC unsubscribers
    this.sysUnsubs = [];

    // Callbacks
    this.onStatusChange = null; // ('idle' | 'listening' | 'speaking' | 'generating')
    this.onStatusDetail = null; // (string detail)
    this.onVolumeChange = null; // (0..100)
    this.onPartialAudioCaptured = null; // ({ utteranceId, seq, base64, mimeType, durationMs, targetApp })
    this.onAudioCaptured = null; // ({ utteranceId, base64, mimeType, durationMs, sourceMode, targetApp })
    this.onCandidateAudioCaptured = null; // ({ base64, mimeType, durationMs })
    this.onError = null; // (message)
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

    this.sysUnsubs.push(
      window.ghostly.onSystemAudioLevel(({ level, isSpeaking }) => {
        if (!this.isListening) return;
        this.onVolumeChange?.(level || 0);
        this.systemIsSpeaking = !!isSpeaking;
        if (isSpeaking) {
          this.lastSystemVoiceAt = Date.now();
        }
        if (isSpeaking && !this.isSpeaking) {
          this.isSpeaking = true;
          this.onStatusChange?.('speaking');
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
          this.onStatusChange?.('speaking');
        } else if (status === 'listening') {
          this.systemIsSpeaking = false;
          this.isSpeaking = false;
          this.onStatusChange?.('listening');
        } else if (status === 'idle') {
          this.systemIsSpeaking = false;
          this.isListening = false;
          this.isSpeaking = false;
          this.onStatusChange?.('idle');
        }
      })
    );

    if (window.ghostly?.onSystemAudioPartial) {
      this.sysUnsubs.push(
        window.ghostly.onSystemAudioPartial((payload) => {
          if (!this.isListening || !payload?.base64) return;
          this.onPartialAudioCaptured?.(payload);
        })
      );
    }

    this.sysUnsubs.push(
      window.ghostly.onSystemAudioCaptured(async (payload) => {
        if (!payload?.base64) return;
        this.onStatusChange?.('generating');
        try {
          await this.onAudioCaptured?.({
            utteranceId: payload.utteranceId,
            base64: payload.base64,
            mimeType: payload.mimeType || 'audio/wav',
            durationMs: payload.durationMs || 0,
            sourceMode: 'system',
            targetApp: payload.targetApp || this.targetApp,
          });
        } finally {
          if (this.isListening) {
            this.onStatusChange?.('listening');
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
      this.sysAnalyser = this.sysAudioCtx.createAnalyser();
      this.sysAnalyser.fftSize = 512;
      this.sysAnalyser.smoothingTimeConstant = 0.4;
      source.connect(this.sysAnalyser);

      this.sysMimeType = this.getSupportedMimeType();
      this.sysLoopbackActive = true;
      this.isListening = true;
      this.isSpeaking = false;
      this.systemIsSpeaking = false;
      this.sysSpeechStartTime = 0;
      this.sysLastSpeechTime = 0;

      this.startNewSysLoopbackSegment();
      this.startSysLoopbackVadLoop();

      this.onStatusDetail?.('Windows System Audio Loopback');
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
        if (this.isListening) {
          this.onStatusChange?.('listening');
        }
      }
    };

    this.sysMediaRecorder.start(120);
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

      this.onVolumeChange?.(level);

      const now = Date.now();
      if (level >= this.speechVolumeThreshold) {
        if (!this.systemIsSpeaking) {
          this.systemIsSpeaking = true;
          this.isSpeaking = true;
          this.sysSpeechStartTime = now;
          this.lastSysPartialEmitAt = now;
          this.sysPartialSeq = 0;
          this.currentSysUtteranceId = `sys-${now}-${++this.sysLoopbackUtteranceCounter}`;
          this.onStatusChange?.('speaking');
        }
        this.sysLastSpeechTime = now;
        this.lastSystemVoiceAt = now;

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
        const targetSilenceMs = speechDuration >= 4500 ? this.longSilenceMs : this.shortSilenceMs;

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
        } else {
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
      } else if (now - this.sysRecorderStartTime >= this.idleRecycleMs) {
        this.recycleSilentSysLoopbackSegment();
      }
    }, 45);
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
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.4;
      source.connect(this.analyser);

      this.mimeType = this.getSupportedMimeType();
      this.isListening = true;
      if (!secondaryTrack) {
        this.isSpeaking = false;
      }
      this.micIsSpeaking = false;
      this.speechStartTime = 0;
      this.lastSpeechTime = 0;

      this.startNewRecorderSegment(secondaryTrack);
      this.startMicVadLoop(secondaryTrack);

      if (!secondaryTrack) {
        this.onStatusDetail?.('Microphone Only');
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
        this.micIsSpeaking = false;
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
        if (!secondaryTrack && this.isListening) {
          this.onStatusChange?.('listening');
        }
      }
    };

    this.mediaRecorder.start(120);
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
        this.onVolumeChange?.(level);
      }

      const now = Date.now();
      // Echo suppression in Dual mode: avoid starting a [You] segment while remote speaker audio is active
      const systemJustSpoke = secondaryTrack && (this.systemIsSpeaking || now - this.lastSystemVoiceAt < 450);
      const threshold = secondaryTrack ? (systemJustSpoke ? 18 : 8) : this.speechVolumeThreshold;

      if (level >= threshold && (!systemJustSpoke || level >= 18)) {
        if (!this.micIsSpeaking) {
          this.micIsSpeaking = true;
          this.speechStartTime = now;
          this.lastMicPartialEmitAt = now;
          this.micPartialSeq = 0;
          this.currentMicUtteranceId = `mic-${now}-${++this.micUtteranceCounter}`;
          if (!secondaryTrack) {
            this.isSpeaking = true;
            this.onStatusChange?.('speaking');
          }
        }
        this.lastSpeechTime = now;
        const firstDue = this.micPartialSeq === 0 && now - this.speechStartTime >= 320;
        const repeatDue = this.micPartialSeq > 0 && now - this.lastMicPartialEmitAt >= MIC_PARTIAL_INTERVAL_MS;
        if (
          !secondaryTrack &&
          this.onPartialAudioCaptured &&
          !this.micPartialInFlight &&
          this.chunks.length >= 2 &&
          (firstDue || repeatDue)
        ) {
          this.lastMicPartialEmitAt = now;
          this.emitMicPartialSnapshot();
        }
      } else if (this.micIsSpeaking) {
        const silenceDuration = now - this.lastSpeechTime;
        const speechDuration = this.lastSpeechTime - this.speechStartTime;
        const targetSilenceMs = speechDuration >= 4500 ? this.longSilenceMs : this.shortSilenceMs;

        if (silenceDuration >= targetSilenceMs) {
          if (speechDuration >= this.minSpeechDurationMs) {
            this.flushMicSegment(false);
          } else {
            this.micIsSpeaking = false;
            this.speechStartTime = 0;
            this.currentMicUtteranceId = null;
            this.micPartialSeq = 0;
            if (!secondaryTrack) {
              this.isSpeaking = false;
              this.onStatusChange?.('listening');
            }
          }
        } else {
          const firstDue = this.micPartialSeq === 0 && now - this.speechStartTime >= 320;
          const repeatDue = this.micPartialSeq > 0 && now - this.lastMicPartialEmitAt >= MIC_PARTIAL_INTERVAL_MS;
          if (
            !secondaryTrack &&
            this.onPartialAudioCaptured &&
            !this.micPartialInFlight &&
            this.chunks.length >= 2 &&
            (firstDue || repeatDue)
          ) {
            this.lastMicPartialEmitAt = now;
            this.emitMicPartialSnapshot();
          }
        }
      } else if (now - this.recorderStartTime >= this.idleRecycleMs) {
        this.recycleSilentMicSegment();
      }
    }, 45);
  }

  async emitMicPartialSnapshot() {
    if (!this.onPartialAudioCaptured || this.chunks.length === 0 || !this.currentMicUtteranceId) return;
    this.micPartialInFlight = true;
    const utteranceId = this.currentMicUtteranceId;
    const seq = ++this.micPartialSeq;
    try {
      const snapshotBlob = new Blob([...this.chunks], { type: this.mimeType });
      if (snapshotBlob.size < 1200) return;
      const base64 = await this.blobToBase64(snapshotBlob);
      if (!this.isListening || !this.micIsSpeaking || this.currentMicUtteranceId !== utteranceId) return;
      const cleanMime = this.mimeType.split(';')[0] || 'audio/webm';
      this.onPartialAudioCaptured({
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

  blobToBase64(blob) {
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
    this.onVolumeChange?.(0);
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
