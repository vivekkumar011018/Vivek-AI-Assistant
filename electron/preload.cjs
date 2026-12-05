const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('ghostly', {
  platform: process.platform,
  // ─── Window State & App Lifecycle ─────────────────────────────────
  onClickThroughChanged: (callback) => {
    const handler = (_event, enabled) => callback(enabled);
    ipcRenderer.on('click-through-changed', handler);
    return () => ipcRenderer.removeListener('click-through-changed', handler);
  },
  getClickThrough: () => ipcRenderer.invoke('get-click-through'),
  quitApp: () => ipcRenderer.invoke('quit-app'),

  // ─── Zero-Focus Global Remote Controls ────────────────────────────
  onSmartTrigger: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('smart-trigger', handler);
    return () => ipcRenderer.removeListener('smart-trigger', handler);
  },
  onRemoteScroll: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('remote-scroll', handler);
    return () => ipcRenderer.removeListener('remote-scroll', handler);
  },
  onRemoteTurnStep: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('remote-turn-step', handler);
    return () => ipcRenderer.removeListener('remote-turn-step', handler);
  },
  onRemoteFollowUp: (callback) => {
    const handler = (_event, actionType) => callback(actionType);
    ipcRenderer.on('remote-followup', handler);
    return () => ipcRenderer.removeListener('remote-followup', handler);
  },

  // ─── Teleprompter / Camera-Gaze Mode ──────────────────────────────
  setGazeMode: (enabled) => ipcRenderer.invoke('set-gaze-mode', enabled),
  toggleGazeMode: () => ipcRenderer.invoke('toggle-gaze-mode'),
  getGazeMode: () => ipcRenderer.invoke('get-gaze-mode'),
  onGazeModeChanged: (callback) => {
    const handler = (_event, enabled) => callback(enabled);
    ipcRenderer.on('gaze-mode-changed', handler);
    return () => ipcRenderer.removeListener('gaze-mode-changed', handler);
  },

  // ─── Minimize to Logo ─────────────────────────────────────────────
  minimizeToLogo: () => ipcRenderer.invoke('minimize-to-logo'),
  restoreFromLogo: () => ipcRenderer.invoke('restore-from-logo'),
  toggleMinimizeToLogo: () => ipcRenderer.invoke('toggle-minimize-to-logo'),
  getLogoMode: () => ipcRenderer.invoke('get-logo-mode'),
  onLogoModeChanged: (callback) => {
    const handler = (_event, isLogo) => callback(isLogo);
    ipcRenderer.on('logo-mode-changed', handler);
    return () => ipcRenderer.removeListener('logo-mode-changed', handler);
  },

  // ─── Opacity / Transparency ──────────────────────────────────────
  setWindowOpacity: (opacity) => ipcRenderer.invoke('set-window-opacity', opacity),
  setSidePanelWidth: (widthPx) => ipcRenderer.invoke('set-side-panel-width', widthPx),

  // ─── Zero-Key API Vault & Settings Management ──────────────────────
  saveApiKeys: (payload) => ipcRenderer.invoke('save-api-keys', payload),
  loadApiKeys: () => ipcRenderer.invoke('load-api-keys'),
  clearApiKey: (provider) => ipcRenderer.invoke('clear-api-key', provider),

  // ─── Main-Process AI Proxy (Zero Decrypted Secrets in Renderer) ───
  aiDiscoverModels: (payload) => ipcRenderer.invoke('ai-discover-models', payload),
  onAiDiscoverProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('ai-discover-progress', handler);
    return () => ipcRenderer.removeListener('ai-discover-progress', handler);
  },
  aiStreamStart: (payload) => ipcRenderer.invoke('ai-stream-start', payload),
  onAiStreamEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('ai-stream-event', handler);
    return () => ipcRenderer.removeListener('ai-stream-event', handler);
  },
  aiTranscribeSnippet: (payload) => ipcRenderer.invoke('ai-transcribe-snippet', payload),
  onAiTranscribePartial: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('ai-transcribe-partial', handler);
    return () => ipcRenderer.removeListener('ai-transcribe-partial', handler);
  },
  aiSuggestQuestions: (payload) => ipcRenderer.invoke('ai-suggest-questions', payload),
  aiRequestAbort: (requestId) => ipcRenderer.invoke('ai-request-abort', requestId),
  aiWarmup: (provider) => ipcRenderer.invoke('ai-warmup', provider),

  // ─── Resume PDF / DOCX / TXT Extraction ───────────────────────────
  pickAndExtractResume: () => ipcRenderer.invoke('pick-and-extract-resume'),
  extractResumeFile: (file) => {
    let targetPath = '';
    if (file && typeof file === 'object' && webUtils && typeof webUtils.getPathForFile === 'function') {
      targetPath = webUtils.getPathForFile(file);
    } else if (file && typeof file === 'object' && typeof file.path === 'string') {
      targetPath = file.path;
    }
    if (!targetPath) {
      return Promise.resolve({ success: false, error: 'Invalid file object.' });
    }
    return ipcRenderer.invoke('extract-resume-file', targetPath);
  },

  // ─── Screen Capture ──────────────────────────────────────────────
  captureScreen: (options) => ipcRenderer.invoke('capture-screen', options),
  openScreenPermissionSettings: () => ipcRenderer.invoke('open-screen-permission-settings'),
  openImageExternally: (dataUrl) => ipcRenderer.invoke('open-image-externally', dataUrl),
  copyImageToClipboard: (dataUrl) => ipcRenderer.invoke('copy-image-to-clipboard', dataUrl),

  onScreenshotCaptured: (callback) => {
    const handler = (_event, dataUrl) => callback(dataUrl);
    ipcRenderer.on('screenshot-captured', handler);
    return () => ipcRenderer.removeListener('screenshot-captured', handler);
  },

  // ─── Live Meeting Ear & Microphone ──────────────────────────────
  getMicPermission: () => ipcRenderer.invoke('get-mic-permission'),
  requestMicPermission: () => ipcRenderer.invoke('request-mic-permission'),
  openMicPermissionSettings: () => ipcRenderer.invoke('open-mic-permission-settings'),
  onToggleMeetingEar: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('toggle-meeting-ear', handler);
    return () => ipcRenderer.removeListener('toggle-meeting-ear', handler);
  },

  // ─── System / Meeting Audio Loopback (Interviewer Only) ─────────
  listAudioApps: () => ipcRenderer.invoke('list-audio-apps'),
  startSystemAudio: (targetApp) => ipcRenderer.invoke('start-system-audio', targetApp),
  stopSystemAudio: () => ipcRenderer.invoke('stop-system-audio'),
  forceSystemAudioTrigger: () => ipcRenderer.invoke('force-system-audio-trigger'),
  setAudioVadConfig: (config) => ipcRenderer.invoke('set-audio-vad-config', config),
  setAudioEndpointHint: (payload) => ipcRenderer.invoke('set-audio-endpoint-hint', payload),
  onSystemAudioLevel: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('system-audio-level', handler);
    return () => ipcRenderer.removeListener('system-audio-level', handler);
  },
  onSystemAudioStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('system-audio-status', handler);
    return () => ipcRenderer.removeListener('system-audio-status', handler);
  },
  onSystemAudioPartial: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('system-audio-partial', handler);
    return () => ipcRenderer.removeListener('system-audio-partial', handler);
  },
  onSystemAudioCaptured: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('system-audio-captured', handler);
    return () => ipcRenderer.removeListener('system-audio-captured', handler);
  },
  onSystemAudioError: (callback) => {
    const handler = (_event, msg) => callback(msg);
    ipcRenderer.on('system-audio-error', handler);
    return () => ipcRenderer.removeListener('system-audio-error', handler);
  },

  // ─── Tier 2: Real-Time Deepgram Streaming STT ───────────────────
  liveSttStart: (options) => ipcRenderer.invoke('live-stt-start', options),
  liveSttSendPcm: (pcmBytes) => ipcRenderer.invoke('live-stt-pcm', pcmBytes),
  liveSttStop: () => ipcRenderer.invoke('live-stt-stop'),
  liveSttForceFinalize: () => ipcRenderer.invoke('live-stt-force-finalize'),
  onLiveSttStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('live-stt-status', handler);
    return () => ipcRenderer.removeListener('live-stt-status', handler);
  },
  onLiveSttInterim: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('live-stt-interim', handler);
    return () => ipcRenderer.removeListener('live-stt-interim', handler);
  },
  onLiveSttFinal: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('live-stt-final', handler);
    return () => ipcRenderer.removeListener('live-stt-final', handler);
  },
  onLiveSttError: (callback) => {
    const handler = (_event, msg) => callback(msg);
    ipcRenderer.on('live-stt-error', handler);
    return () => ipcRenderer.removeListener('live-stt-error', handler);
  },

  onScreenshotError: (callback) => {
    const handler = (_event, errorMsg) => callback(errorMsg);
    ipcRenderer.on('screenshot-error', handler);
    return () => ipcRenderer.removeListener('screenshot-error', handler);
  },

  // ─── Zero-Overhead Activity Logging ─────────────────────────────
  logEvent: (entry) => {
    ipcRenderer.send('log-event', entry);
  },
  getRecentLogs: (options) => ipcRenderer.invoke('get-recent-logs', options),
  openLogsFolder: () => ipcRenderer.invoke('open-logs-folder'),
  clearLogs: () => ipcRenderer.invoke('clear-logs'),
});
