const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SEC = SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8); // 32000 bytes/sec
const PRE_ROLL_BYTES = Math.floor(BYTES_PER_SEC * 0.35); // 350ms pre-roll ring buffer
const MAX_UTTERANCE_BYTES = BYTES_PER_SEC * 45; // Cap single utterance at 45s safety limit
const MAX_PARTIAL_SNAPSHOT_BYTES = Math.floor(BYTES_PER_SEC * 24); // Keep up to 24s so full question stays visible live
const PARTIAL_EMIT_INTERVAL_MS = 550;

const VAD_PROFILES = {
  instant: {
    shortSilenceMs: 2200,  // Holds naturally through 1-2s mid-question pauses
    longSilenceMs: 2700,   // Multi-sentence thoughts stay in one utterance
    minSpeechDurationMs: 380,
    pollIntervalMs: 40,
  },
  balanced: {
    shortSilenceMs: 2500,
    longSilenceMs: 3000,
    minSpeechDurationMs: 450,
    pollIntervalMs: 55,
  },
  deep: {
    shortSilenceMs: 3000,
    longSilenceMs: 3600,
    minSpeechDurationMs: 500,
    pollIntervalMs: 70,
  },
};

function createWavBuffer(pcmBuffer) {
  const header = Buffer.alloc(44);
  const dataSize = pcmBuffer.length;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(BYTES_PER_SEC, 28);
  header.writeUInt16LE(CHANNELS * (BITS_PER_SAMPLE / 8), 32);
  header.writeUInt16LE(BITS_PER_SAMPLE, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

class SystemAudioManager {
  constructor() {
    this.binaryPath = path.join(__dirname, 'native', 'system-audio');
    this.proc = null;
    this.isRunning = false;
    this.targetApp = 'all';

    // VAD state
    this.speedProfile = 'instant';
    this.isSpeaking = false;
    this.speechStartTime = 0;
    this.lastSpeechTime = 0;
    this.lastLevelEmitTime = 0;
    this.lastPartialEmitTime = 0;
    this.partialSeq = 0;
    this.utteranceCounter = 0;
    this.currentUtteranceId = null;

    this.preRollBuffers = [];
    this.preRollByteCount = 0;
    this.speechBuffers = [];
    this.speechByteCount = 0;

    this.speechVolumeThreshold = 4; // 0..100 RMS scale (system audio is clean, no mic hiss)
    this.shortSilenceMs = VAD_PROFILES.instant.shortSilenceMs;
    this.longSilenceMs = VAD_PROFILES.instant.longSilenceMs;
    this.minSpeechDurationMs = VAD_PROFILES.instant.minSpeechDurationMs;
    this.pollIntervalMs = VAD_PROFILES.instant.pollIntervalMs;

    this.vadCheckTimer = null;
    this.cachedApps = [];
    this.lastAppsFetch = 0;

    // Callbacks
    this.onLevel = null; // ({ level, isSpeaking })
    this.onStatus = null; // ({ status, message })
    this.onPartialAudio = null; // ({ utteranceId, seq, base64, mimeType, durationMs, targetApp })
    this.onUtterance = null; // ({ utteranceId, base64, mimeType, durationMs, targetApp })
    this.onError = null; // (message)
  }

  setVadConfig({ speedProfile } = {}) {
    const profileKey = VAD_PROFILES[speedProfile] ? speedProfile : 'instant';
    const cfg = VAD_PROFILES[profileKey];
    this.speedProfile = profileKey;
    this.shortSilenceMs = cfg.shortSilenceMs;
    this.longSilenceMs = cfg.longSilenceMs;
    this.minSpeechDurationMs = cfg.minSpeechDurationMs;
    this.pollIntervalMs = cfg.pollIntervalMs;

    if (this.isRunning) {
      this.startVadLoop();
    }
    return { speedProfile: this.speedProfile, ...cfg };
  }

  isAvailable() {
    return process.platform === 'darwin' && fs.existsSync(this.binaryPath);
  }

  listRunningApps() {
    return new Promise((resolve) => {
      if (!this.isAvailable()) {
        return resolve([]);
      }
      // Return recent cache if already streaming or fetched within last 4 seconds
      if (this.isRunning || (Date.now() - this.lastAppsFetch < 4000 && this.cachedApps.length > 0)) {
        return resolve(this.cachedApps);
      }
      const proc = spawn(this.binaryPath, ['--list-apps']);
      let stderrData = '';
      proc.stderr.on('data', (d) => {
        stderrData += d.toString();
      });
      proc.on('close', () => {
        try {
          const lines = stderrData.trim().split('\n');
          for (const line of lines) {
            const parsed = JSON.parse(line);
            if (parsed.type === 'apps' && Array.isArray(parsed.apps)) {
              const priorityKeywords = ['teams', 'chrome', 'meet', 'zoom', 'safari', 'arc', 'brave', 'edge', 'firefox', 'slack', 'webex', 'discord'];
              const unique = new Map();
              for (const appInfo of parsed.apps) {
                if (!appInfo.name || appInfo.name === 'Electron' || appInfo.name === 'Vivek AI') continue;
                if (!unique.has(appInfo.name)) {
                  unique.set(appInfo.name, appInfo);
                }
              }
              const list = Array.from(unique.values()).sort((a, b) => {
                const aScore = priorityKeywords.some((k) => a.name.toLowerCase().includes(k)) ? 0 : 1;
                const bScore = priorityKeywords.some((k) => b.name.toLowerCase().includes(k)) ? 0 : 1;
                if (aScore !== bScore) return aScore - bScore;
                return a.name.localeCompare(b.name);
              });
              this.cachedApps = list;
              this.lastAppsFetch = Date.now();
              return resolve(list);
            }
          }
        } catch (err) {
          console.warn('Failed to parse running apps list:', err.message);
        }
        resolve([]);
      });
      proc.on('error', () => resolve([]));
    });
  }

  startVadLoop() {
    if (this.vadCheckTimer) {
      clearInterval(this.vadCheckTimer);
      this.vadCheckTimer = null;
    }
    this.vadCheckTimer = setInterval(() => {
      if (!this.isRunning || !this.isSpeaking) return;
      const now = Date.now();
      const silenceDuration = now - this.lastSpeechTime;
      const speechDuration = this.lastSpeechTime - this.speechStartTime;
      const targetSilenceMs = speechDuration >= 4500 ? this.longSilenceMs : this.shortSilenceMs;

      if (silenceDuration >= targetSilenceMs) {
        if (speechDuration >= this.minSpeechDurationMs) {
          this.flushUtterance(false);
        } else {
          // Too brief
          this.isSpeaking = false;
          this.speechStartTime = 0;
          this.currentUtteranceId = null;
          this.partialSeq = 0;
          this.speechBuffers = [];
          this.speechByteCount = 0;
          this.onStatus?.({ status: 'listening' });
        }
        return;
      }

      // Emit rolling partial audio snapshot quickly (first at 350ms, then every 550ms)
      const partialReady =
        this.partialSeq === 0
          ? this.speechByteCount >= BYTES_PER_SEC * 0.35
          : now - this.lastPartialEmitTime >= PARTIAL_EMIT_INTERVAL_MS;
      if (this.onPartialAudio && partialReady) {
        this.lastPartialEmitTime = now;
        this.emitPartialSnapshot();
      }
    }, this.pollIntervalMs);
  }

  emitPartialSnapshot() {
    if (!this.onPartialAudio || this.speechBuffers.length === 0) return null;
    const rawPcm = Buffer.concat(this.speechBuffers);
    if (rawPcm.length < BYTES_PER_SEC * 0.35) return null;

    let slice = rawPcm;
    if (rawPcm.length > MAX_PARTIAL_SNAPSHOT_BYTES) {
      const start = rawPcm.length - MAX_PARTIAL_SNAPSHOT_BYTES;
      const alignedStart = start + (start % 2);
      slice = rawPcm.subarray(alignedStart);
    }
    const alignedLen = slice.length - (slice.length % 2);
    if (alignedLen < 3200) return null;

    const pcm = slice.subarray(0, alignedLen);
    const wav = createWavBuffer(pcm);
    const payload = {
      utteranceId: this.currentUtteranceId || `utt-${++this.utteranceCounter}`,
      seq: ++this.partialSeq,
      base64: wav.toString('base64'),
      mimeType: 'audio/wav',
      durationMs: Math.round((pcm.length / BYTES_PER_SEC) * 1000),
      targetApp: this.targetApp,
    };
    this.onPartialAudio(payload);
    return payload;
  }

  start(targetApp = 'all') {
    if (this.isRunning) {
      this.stop();
    }

    if (!this.isAvailable()) {
      const msg = 'macOS System Audio helper binary not found.';
      this.onError?.(msg);
      return { success: false, message: msg };
    }

    this.targetApp = targetApp || 'all';
    this.resetBuffers();
    this.isRunning = true;

    const args = [`--app=${this.targetApp}`];
    this.proc = spawn(this.binaryPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    this.proc.stdout.on('data', (chunk) => {
      if (!this.isRunning) return;
      this.processPcmChunk(chunk);
    });

    let stderrRemainder = '';
    this.proc.stderr.on('data', (data) => {
      stderrRemainder += data.toString();
      const lines = stderrRemainder.split('\n');
      stderrRemainder = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const evt = JSON.parse(line);
          if (evt.type === 'started') {
            this.onStatus?.({ status: 'listening', message: evt.message });
          } else if (evt.type === 'error') {
            this.onError?.(evt.message || 'ScreenCaptureKit system audio error');
          } else if (evt.type === 'warning') {
            this.onStatus?.({ status: 'listening', message: evt.message });
          }
        } catch {
          // ignore non-JSON debug line
        }
      }
    });

    this.proc.on('exit', (code) => {
      if (this.isRunning && code !== 0 && code !== null) {
        this.onError?.('System Audio stream ended unexpectedly. Check Screen Recording permissions.');
      }
      this.cleanup();
    });

    this.proc.on('error', (err) => {
      this.onError?.(`Failed to start System Audio capture: ${err.message}`);
      this.cleanup();
    });

    this.startVadLoop();
    return { success: true };
  }

  processPcmChunk(chunk) {
    // Compute RMS of Int16LE PCM
    const numSamples = Math.floor(chunk.length / 2);
    if (numSamples === 0) return;

    let sumSquares = 0;
    for (let i = 0; i + 1 < chunk.length; i += 2) {
      const sample = chunk.readInt16LE(i) / 32768.0;
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / numSamples);
    const level = Math.min(100, Math.round(rms * 420));

    const now = Date.now();
    if (now - this.lastLevelEmitTime >= 50) {
      this.lastLevelEmitTime = now;
      this.onLevel?.({ level, isSpeaking: this.isSpeaking });
    }

    if (level >= this.speechVolumeThreshold) {
      if (!this.isSpeaking) {
        this.isSpeaking = true;
        this.speechStartTime = now;
        this.lastPartialEmitTime = now;
        this.partialSeq = 0;
        this.currentUtteranceId = `utt-${Date.now()}-${++this.utteranceCounter}`;
        // Prepend pre-roll ring buffer so initial syllables aren't clipped
        this.speechBuffers = [...this.preRollBuffers];
        this.speechByteCount = this.preRollByteCount;
        this.preRollBuffers = [];
        this.preRollByteCount = 0;
        this.onStatus?.({ status: 'speaking', utteranceId: this.currentUtteranceId });
      }
      this.lastSpeechTime = now;
    }

    if (this.isSpeaking) {
      this.speechBuffers.push(chunk);
      this.speechByteCount += chunk.length;
      if (this.speechByteCount >= MAX_UTTERANCE_BYTES) {
        this.flushUtterance(true);
      }
    } else {
      // Maintain rolling 350ms pre-roll buffer while silent
      this.preRollBuffers.push(chunk);
      this.preRollByteCount += chunk.length;
      while (this.preRollByteCount > PRE_ROLL_BYTES && this.preRollBuffers.length > 1) {
        const dropped = this.preRollBuffers.shift();
        this.preRollByteCount -= dropped.length;
      }
    }
  }

  trimTrailingSilence(pcmBuffer) {
    // Keep up to 120ms tail after the last audible frame so upload stays tiny & fast
    const frameBytes = Math.floor(BYTES_PER_SEC * 0.04); // 40ms frames (1280 bytes, even)
    const minKeepBytes = Math.floor(BYTES_PER_SEC * 0.45);
    if (pcmBuffer.length <= minKeepBytes) return pcmBuffer;

    let lastAudibleEnd = pcmBuffer.length;
    for (let offset = pcmBuffer.length - frameBytes; offset >= minKeepBytes; offset -= frameBytes) {
      let sumSquares = 0;
      const samples = Math.floor(frameBytes / 2);
      for (let i = offset; i + 1 < offset + frameBytes; i += 2) {
        const s = pcmBuffer.readInt16LE(i) / 32768.0;
        sumSquares += s * s;
      }
      const level = Math.min(100, Math.round(Math.sqrt(sumSquares / samples) * 420));
      if (level >= this.speechVolumeThreshold) {
        lastAudibleEnd = Math.min(pcmBuffer.length, offset + frameBytes * 4); // +120ms decay tail
        break;
      }
    }

    // Ensure 2-byte PCM alignment
    const alignedEnd = lastAudibleEnd - (lastAudibleEnd % 2);
    return alignedEnd >= minKeepBytes ? pcmBuffer.subarray(0, alignedEnd) : pcmBuffer;
  }

  flushUtterance(forced = true) {
    if (this.speechBuffers.length === 0) return;

    const rawPcm = Buffer.concat(this.speechBuffers);
    const utteranceId = this.currentUtteranceId || `utt-${Date.now()}-${++this.utteranceCounter}`;
    this.isSpeaking = false;
    this.speechStartTime = 0;
    this.currentUtteranceId = null;
    this.partialSeq = 0;
    this.speechBuffers = [];
    this.speechByteCount = 0;

    // Require at least 0.35s of audio unless forced and non-trivial
    if (rawPcm.length < BYTES_PER_SEC * 0.35 && (!forced || rawPcm.length < 3200)) {
      this.onStatus?.({ status: 'listening' });
      return;
    }

    const pcm = forced ? rawPcm : this.trimTrailingSilence(rawPcm);
    const durationMs = Math.round((pcm.length / BYTES_PER_SEC) * 1000);
    const wav = createWavBuffer(pcm);
    const base64 = wav.toString('base64');

    this.onUtterance?.({
      utteranceId,
      base64,
      mimeType: 'audio/wav',
      durationMs,
      targetApp: this.targetApp,
    });

    if (this.isRunning) {
      this.onStatus?.({ status: 'listening' });
    }
  }

  forceTriggerNow() {
    if (!this.isRunning) return false;
    if (this.speechBuffers.length > 0) {
      this.flushUtterance(true);
      return true;
    }
    if (this.preRollBuffers.length > 0) {
      this.speechBuffers = [...this.preRollBuffers];
      this.speechByteCount = this.preRollByteCount;
      this.flushUtterance(true);
      return true;
    }
    return false;
  }

  resetBuffers() {
    this.isSpeaking = false;
    this.speechStartTime = 0;
    this.lastSpeechTime = 0;
    this.lastPartialEmitTime = 0;
    this.partialSeq = 0;
    this.currentUtteranceId = null;
    this.preRollBuffers = [];
    this.preRollByteCount = 0;
    this.speechBuffers = [];
    this.speechByteCount = 0;
  }

  cleanup() {
    this.isRunning = false;
    this.resetBuffers();
    if (this.vadCheckTimer) {
      clearInterval(this.vadCheckTimer);
      this.vadCheckTimer = null;
    }
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.onLevel?.({ level: 0, isSpeaking: false });
    this.onStatus?.({ status: 'idle' });
  }

  stop() {
    this.cleanup();
  }
}

module.exports = new SystemAudioManager();
