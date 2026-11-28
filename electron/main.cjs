const { app, BrowserWindow, session, globalShortcut, screen, ipcMain, desktopCapturer, safeStorage, systemPreferences, shell, clipboard, nativeImage, dialog } = require('electron');
// Maintain exact macOS Keychain bundle identifier for safeStorage
app.setName("ghostly-overlay");
const path = require('path');
const fs = require('fs');
const systemAudioManager = require('./systemAudioManager.cjs');
const crypto = require('crypto');
const { extractResumeFromFile } = require('./resumeExtractor.cjs');
const {
  PROVIDER_IDS,
  normalizeSecretInput,
  isMaskedApiKeyHint,
  sanitizeVaultPublicView,
  isTrustedSenderUrl,
  isSafeExternalUrl,
  buildContentSecurityPolicy,
  sanitizeImageDataUrl,
  sanitizeSettingsPayload,
} = require('./security.cjs');
const {
  discoverAndTestModelsProxy,
  streamAIRequestProxy,
  transcribeLiveSnippetProxy,
  warmupProvider,
} = require('./aiProxy.cjs');

const DIST_DIR = path.join(__dirname, '..', 'dist');
const DIST_INDEX = path.join(DIST_DIR, 'index.html');
const IS_DEV_MODE = !fs.existsSync(DIST_INDEX);

let win;
let isClickThrough = false;
let isMinimizedToLogo = false;
let isGazeMode = false;
let normalBounds = null;
let preGazeBounds = null;
const tempFilesToCleanup = new Set();

// ─── ZERO-KEY VAULT & ENCRYPTED SETTINGS (Keys never leave Main) ────
const KEY_DIR = path.join(app.getPath("appData"), "ghostly-overlay");
if (!fs.existsSync(KEY_DIR)) {
  fs.mkdirSync(KEY_DIR, { recursive: true });
}
const KEY_FILE = path.join(KEY_DIR, "ghostly-keys.enc");

const vaultKeys = {
  gemini: '',
  openai: '',
  claude: '',
};

const activeAiControllers = new Map();

function getStoredKey(provider = 'gemini') {
  return vaultKeys[provider] || '';
}

function readRawVaultFromDisk() {
  try {
    if (!fs.existsSync(KEY_FILE)) return {};
    const raw = fs.readFileSync(KEY_FILE);
    if (safeStorage.isEncryptionAvailable()) {
      try {
        const decrypted = safeStorage.decryptString(raw);
        return JSON.parse(decrypted);
      } catch {
        // Fallback only if upgrading from an older unencrypted settings file
        return JSON.parse(raw.toString('utf-8'));
      }
    }
    return JSON.parse(raw.toString('utf-8'));
  } catch {
    return {};
  }
}

function hydrateVaultKeysFromDisk() {
  const raw = readRawVaultFromDisk();
  for (const p of PROVIDER_IDS) {
    const k = normalizeSecretInput(raw?.[p] || '');
    if (k && !isMaskedApiKeyHint(k)) {
      vaultKeys[p] = k;
    }
  }
  return raw;
}

function writeVaultToDisk(mergedState) {
  const encryptionAvailable = safeStorage.isEncryptionAvailable();
  if (encryptionAvailable) {
    const encrypted = safeStorage.encryptString(JSON.stringify(mergedState));
    fs.writeFileSync(KEY_FILE, encrypted, { mode: 0o600 });
    return { persistedSecrets: true, encryptionAvailable: true };
  }

  // Defense-in-depth: NEVER write raw API keys in plaintext if OS Keychain/DPAPI is unavailable.
  // Persist non-secret preferences to disk while keeping API keys in Main process memory only.
  const prefsOnly = Object.create(null);
  for (const [k, v] of Object.entries(mergedState)) {
    if (PROVIDER_IDS.includes(k)) continue;
    prefsOnly[k] = v;
  }
  fs.writeFileSync(KEY_FILE, JSON.stringify(prefsOnly), { encoding: 'utf-8', mode: 0o600 });
  return { persistedSecrets: false, encryptionAvailable: false };
}

function loadVaultPublic() {
  const raw = hydrateVaultKeysFromDisk();
  return sanitizeVaultPublicView(
    { ...raw, ...vaultKeys },
    { encryptionAvailable: safeStorage.isEncryptionAvailable() }
  );
}

function saveVaultSettings(incomingPayload) {
  const cleanPayload = sanitizeSettingsPayload(incomingPayload);
  if (!cleanPayload) return { ok: false, error: 'Invalid settings payload.' };

  const existing = hydrateVaultKeysFromDisk();
  const clearedSet = new Set(
    Array.isArray(cleanPayload.clearedProviders)
      ? cleanPayload.clearedProviders.filter((p) => PROVIDER_IDS.includes(p))
      : []
  );

  for (const p of PROVIDER_IDS) {
    if (clearedSet.has(p)) {
      vaultKeys[p] = '';
      continue;
    }
    const candidateRaw =
      cleanPayload.providerKeys && typeof cleanPayload.providerKeys === 'object'
        ? cleanPayload.providerKeys[p]
        : cleanPayload[p];
    const normalized = normalizeSecretInput(candidateRaw || '');
    if (normalized && !isMaskedApiKeyHint(normalized)) {
      vaultKeys[p] = normalized;
    }
  }

  const merged = Object.create(null);
  for (const [k, v] of Object.entries(existing)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    merged[k] = v;
  }
  for (const [k, v] of Object.entries(cleanPayload)) {
    if (
      k === 'providerKeys' ||
      k === 'clearedProviders' ||
      k === 'hasKeys' ||
      k === 'keyHints' ||
      k === 'encryptionAvailable' ||
      PROVIDER_IDS.includes(k)
    ) {
      continue;
    }
    merged[k] = v;
  }
  for (const p of PROVIDER_IDS) {
    merged[p] = vaultKeys[p] || '';
  }

  const writeRes = writeVaultToDisk(merged);
  const publicView = sanitizeVaultPublicView(merged, {
    encryptionAvailable: writeRes.encryptionAvailable,
  });
  return {
    ok: true,
    persistedSecrets: writeRes.persistedSecrets,
    ...publicView,
  };
}

function clearVaultProviderKey(providerId) {
  if (!PROVIDER_IDS.includes(providerId)) {
    return { ok: false, error: 'Unknown provider.' };
  }
  const existing = hydrateVaultKeysFromDisk();
  vaultKeys[providerId] = '';
  const merged = Object.create(null);
  for (const [k, v] of Object.entries(existing)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    merged[k] = v;
  }
  for (const p of PROVIDER_IDS) {
    merged[p] = vaultKeys[p] || '';
  }
  const writeRes = writeVaultToDisk(merged);
  return {
    ok: true,
    ...sanitizeVaultPublicView(merged, {
      encryptionAvailable: writeRes.encryptionAvailable,
    }),
  };
}

function abortAllActiveAiRequests() {
  for (const controller of activeAiControllers.values()) {
    try {
      controller.abort();
    } catch {
      // ignore abort errors
    }
  }
  activeAiControllers.clear();
}

// ─── FULL SCREEN CAPTURE (Exact Native Resolution) ──────────────────
async function captureFullScreen() {
  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('screen');
    if (status === 'denied') {
      return {
        success: false,
        error: 'permission_denied',
        message: 'macOS Screen Recording permission is denied. Please allow Electron in System Settings.',
      };
    }
  }

  // Get primary display resolution with Retina scale factor
  const primary = screen.getPrimaryDisplay();
  const scale = primary.scaleFactor || 2;
  const targetW = Math.round(primary.size.width * scale);
  const targetH = Math.round(primary.size.height * scale);

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: targetW, height: targetH },
    fetchWindowIcons: false,
  });

  if (!sources || sources.length === 0) {
    return {
      success: false,
      error: 'no_sources',
      message: 'No display sources found. Please check Screen Recording permissions in System Settings.',
    };
  }

  // Match the primary screen or default to first
  const screenSource = sources.find((s) => s.id.includes('screen:0') || s.name.toLowerCase().includes('entire')) || sources[0];
  const dataUrl = screenSource.thumbnail.toDataURL();

  return {
    success: true,
    dataUrl,
    width: targetW,
    height: targetH,
  };
}

// ─── TELEPROMPTER / CAMERA-GAZE MODE ────────────────────────────────
function getGazeBounds() {
  const currentBounds = win ? win.getBounds() : null;
  const display = currentBounds ? screen.getDisplayMatching(currentBounds) : screen.getPrimaryDisplay();
  const workArea = display?.workArea || screen.getPrimaryDisplay().workArea;

  const gazeW = Math.min(680, Math.max(460, Math.round(workArea.width * 0.44)));
  const gazeH = 220;
  const gazeX = Math.round(workArea.x + (workArea.width - gazeW) / 2);
  const gazeY = Math.round(workArea.y + 4);

  return { x: gazeX, y: gazeY, width: gazeW, height: gazeH };
}

function enterGazeMode() {
  if (!win) return;
  if (isMinimizedToLogo) {
    restoreFromLogo();
  }
  if (isGazeMode) return;

  preGazeBounds = win.getBounds();
  isGazeMode = true;

  win.setMinimumSize(360, 120);
  win.setBounds(getGazeBounds(), true);
  win.webContents.send('gaze-mode-changed', true);
}

function exitGazeMode() {
  if (!win || !isGazeMode) return;
  isGazeMode = false;

  const { workArea } = screen.getPrimaryDisplay();
  const targetBounds = preGazeBounds || {
    width: 400,
    height: 520,
    x: Math.round(workArea.x + workArea.width - 420),
    y: Math.round(workArea.y + 16),
  };

  win.setMinimumSize(320, 300);
  win.setBounds(targetBounds, true);
  win.webContents.send('gaze-mode-changed', false);
}

function toggleGazeMode() {
  if (isGazeMode) {
    exitGazeMode();
  } else {
    enterGazeMode();
  }
}

// ─── LOGO MINIMIZE / RESTORE ────────────────────────────────────────
function minimizeToLogo() {
  if (!win || isMinimizedToLogo) return;
  normalBounds = win.getBounds();
  isMinimizedToLogo = true;

  win.setMinimumSize(48, 48);

  const logoSize = 52;
  const logoX = normalBounds.x + normalBounds.width - logoSize;
  const logoY = normalBounds.y;

  win.setBounds({
    x: Math.round(logoX),
    y: Math.round(logoY),
    width: logoSize,
    height: logoSize,
  });

  win.webContents.send('logo-mode-changed', true);
}

function restoreFromLogo() {
  if (!win || !isMinimizedToLogo) return;
  isMinimizedToLogo = false;

  const targetBounds = normalBounds || {
    width: 400,
    height: 520,
    x: screen.getPrimaryDisplay().workAreaSize.width - 420,
    y: 40,
  };

  const currentBounds = win.getBounds();
  const restoredX = Math.max(10, currentBounds.x - (targetBounds.width - 52));
  const restoredY = Math.max(10, currentBounds.y);

  if (isGazeMode) {
    win.setMinimumSize(360, 120);
  } else {
    win.setMinimumSize(320, 300);
  }

  win.setBounds({
    x: Math.round(restoredX),
    y: Math.round(restoredY),
    width: targetBounds.width,
    height: targetBounds.height,
  });

  win.webContents.send('logo-mode-changed', false);
}

function toggleMinimizeToLogo() {
  if (isMinimizedToLogo) {
    restoreFromLogo();
  } else {
    minimizeToLogo();
  }
}

function registerSafeShortcut(accelerator, handler) {
  try {
    const ok = globalShortcut.register(accelerator, handler);
    if (!ok) {
      console.warn(`Global shortcut already claimed by OS/app: ${accelerator}`);
    }
    return ok;
  } catch (err) {
    console.warn(`Failed to register global shortcut ${accelerator}:`, err.message);
    return false;
  }
}

function isTrustedAppOrigin(webContents, rawUrl) {
  if (!win || win.isDestroyed() || webContents !== win.webContents) return false;
  return isTrustedSenderUrl(rawUrl, { distDir: DIST_DIR, allowLocalhostDev: IS_DEV_MODE });
}

function secureHandle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const senderUrl = event.senderFrame?.url || event.sender?.getURL?.() || '';
    if (!isTrustedAppOrigin(event.sender, senderUrl)) {
      throw new Error(`Blocked untrusted IPC caller for channel "${channel}"`);
    }
    return handler(event, ...args);
  });
}

// ─── WINDOW CREATION ────────────────────────────────────────────────
function createWindow() {
  const { width: screenWidth } = screen.getPrimaryDisplay().workAreaSize;

  win = new BrowserWindow({
    width: 400,
    height: 520,
    title: "Vivek AI",
    x: screenWidth - 420,
    y: 40,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: true,
    minWidth: 48,
    minHeight: 48,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  // ─── STEALTH FLAGS ──────────────────────────────────────────────
  try {
    win.setContentProtection(true);
  } catch (err) {
    console.warn('Content protection not supported:', err.message);
  }
  win.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (typeof win.setHiddenInMissionControl === 'function') {
      win.setHiddenInMissionControl(true);
    }
  } else {
    try {
      win.setVisibleOnAllWorkspaces(true);
    } catch {
      // Optional on Windows/Linux
    }
  }

  // Prevent unprotected native context menus & block any <webview> injection
  win.webContents.on('context-menu', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.on('closed', () => {
    abortAllActiveAiRequests();
  });

  // Security: never allow external links to spawn unprotected child Electron windows; open safe https URLs externally
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const currentUrl = win.webContents.getURL();
    if (url === currentUrl) return;
    if (isTrustedSenderUrl(url, { distDir: DIST_DIR, allowLocalhostDev: IS_DEV_MODE })) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    }
  });

  // ─── LOAD THE APP ───────────────────────────────────────────────
  if (fs.existsSync(DIST_INDEX)) {
    win.loadFile(DIST_INDEX);
  } else {
    win.loadURL('http://localhost:5173').catch(() => {
      win.loadURL(`data:text/html,
        <html><body style="background:rgba(18,18,22,0.78);color:#f4f4f5;font-family:system-ui;padding:20px;">
          <h3>Vivek AI</h3>
          <p>Run <code>npm run electron:dev</code></p>
        </body></html>`);
    });
  }
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    app.dock.hide();
  }

  // Hydrate encrypted keys in Main memory once at startup
  hydrateVaultKeysFromDisk();

  // Enforce strict Content-Security-Policy on app document responses (connect-src 'self' in Electron)
  const cspHeader = buildContentSecurityPolicy({ isDev: IS_DEV_MODE, allowDirectAiHosts: false });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [cspHeader],
        },
      });
    } else {
      callback({ responseHeaders: details.responseHeaders });
    }
  });

  const allowedMediaPermissions = new Set(['media', 'audioCapture', 'microphone', 'display-capture']);

  // Allow microphone / media / loopback permissions only for our trusted app frame
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (!allowedMediaPermissions.has(permission)) return false;
    const pageUrl = webContents?.getURL?.() || '';
    const candidateUrl =
      requestingOrigin && requestingOrigin !== 'file://' ? requestingOrigin : pageUrl;
    return isTrustedAppOrigin(webContents, candidateUrl) && isTrustedAppOrigin(webContents, pageUrl);
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (!allowedMediaPermissions.has(permission)) return callback(false);
    const pageUrl = webContents?.getURL?.() || '';
    const reqUrl =
      details?.requestingUrl && details.requestingUrl !== 'file://' ? details.requestingUrl : pageUrl;
    return callback(isTrustedAppOrigin(webContents, reqUrl) && isTrustedAppOrigin(webContents, pageUrl));
  });

  // Cross-platform Windows WASAPI system audio loopback via getDisplayMedia (origin-verified)
  if (typeof session.defaultSession.setDisplayMediaRequestHandler === 'function') {
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      const frameUrl = request?.frame?.url || win?.webContents?.getURL?.() || '';
      if (!isTrustedSenderUrl(frameUrl, { distDir: DIST_DIR, allowLocalhostDev: IS_DEV_MODE })) {
        return callback({});
      }
      desktopCapturer
        .getSources({ types: ['screen'] })
        .then((sources) => {
          if (sources && sources.length > 0) {
            callback({ video: sources[0], audio: 'loopback' });
          } else {
            callback({});
          }
        })
        .catch(() => callback({}));
    });
  }

  createWindow();

  // ─── GLOBAL HOTKEYS ─────────────────────────────────────────────

  // Cmd+Shift+G → Toggle Show / Hide
  registerSafeShortcut('CommandOrControl+Shift+G', () => {
    if (!win) return;
    if (win.isVisible()) {
      win.hide();
    } else {
      win.showInactive();
    }
  });

  // Cmd+Shift+M → Minimize to Logo / Restore
  registerSafeShortcut('CommandOrControl+Shift+M', () => {
    toggleMinimizeToLogo();
  });

  // Cmd+Shift+L → Toggle Teleprompter / Camera-Gaze Mode (Top-center under webcam)
  registerSafeShortcut('CommandOrControl+Shift+L', () => {
    if (!win) return;
    toggleGazeMode();
    if (!win.isVisible()) {
      win.showInactive();
    }
  });

  // Cmd+Shift+T → Toggle Click-Through
  registerSafeShortcut('CommandOrControl+Shift+T', () => {
    if (!win) return;
    isClickThrough = !isClickThrough;
    win.setIgnoreMouseEvents(isClickThrough, { forward: true });
    win.webContents.send('click-through-changed', isClickThrough);
  });

  // Cmd+Shift+S → Capture Full Screen & send to renderer
  registerSafeShortcut('CommandOrControl+Shift+S', async () => {
    if (!win) return;
    try {
      if (isMinimizedToLogo) {
        restoreFromLogo();
      }

      const res = await captureFullScreen();
      if (res.success && res.dataUrl) {
        win.webContents.send('screenshot-captured', res.dataUrl);
        if (!win.isVisible()) {
          win.showInactive();
        }
      } else {
        win.webContents.send('screenshot-error', res.message || 'Capture failed');
        if (!win.isVisible()) {
          win.showInactive();
        }
      }
    } catch (err) {
      console.error('Screenshot capture failed:', err);
      win.webContents.send('screenshot-error', err.message);
    }
  });

  // Cmd+Shift+E → Toggle Meeting Ear (Live Audio Transcription)
  registerSafeShortcut('CommandOrControl+Shift+E', () => {
    if (!win) return;
    if (isMinimizedToLogo) {
      restoreFromLogo();
    }
    win.webContents.send('toggle-meeting-ear');
    if (!win.isVisible()) {
      win.showInactive();
    }
  });

  // Cmd+Shift+Enter → Zero-Focus Smart Trigger (Solve Queued Snaps / Answer Ear / Snap & Solve)
  registerSafeShortcut('CommandOrControl+Shift+Return', () => {
    if (!win || win.isDestroyed()) return;
    if (isMinimizedToLogo) {
      restoreFromLogo();
    }
    if (!win.isVisible()) {
      win.showInactive();
    }
    win.webContents.send('smart-trigger');
  });

  // Ctrl+Shift+Up/Down → Zero-Focus Remote Scroll (Never steals focus from HackerRank/Teams/Chrome)
  registerSafeShortcut('Control+Shift+Up', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('remote-scroll', { delta: -180 });
  });

  registerSafeShortcut('Control+Shift+Down', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('remote-scroll', { delta: 180 });
  });

  // Ctrl+Shift+Left/Right → Step Previous / Next Q&A Turn in Teleprompter without focus loss
  registerSafeShortcut('Control+Shift+Left', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('remote-turn-step', { delta: 1 });
  });

  registerSafeShortcut('Control+Shift+Right', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('remote-turn-step', { delta: -1 });
  });

  // Ctrl+Shift+1 / 2 / 3 → Zero-Focus Instant Follow-Ups (Shorter / Deeper / Code)
  registerSafeShortcut('Control+Shift+1', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('remote-followup', 'shorter');
  });

  registerSafeShortcut('Control+Shift+2', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('remote-followup', 'deeper');
  });

  registerSafeShortcut('Control+Shift+3', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('remote-followup', 'code');
  });

  // Cmd+Shift+Q → Quit
  registerSafeShortcut('CommandOrControl+Shift+Q', () => {
    app.quit();
  });
});

// ─── IPC HANDLERS ───────────────────────────────────────────────────

secureHandle('get-click-through', () => isClickThrough);

// App quit handler
secureHandle('quit-app', () => {
  app.quit();
  return true;
});

// Gaze / Teleprompter mode handlers
secureHandle('set-gaze-mode', (_event, enabled) => {
  if (enabled) {
    enterGazeMode();
  } else {
    exitGazeMode();
  }
  return isGazeMode;
});

secureHandle('toggle-gaze-mode', () => {
  toggleGazeMode();
  return isGazeMode;
});

secureHandle('get-gaze-mode', () => isGazeMode);

// Logo mode handlers
secureHandle('minimize-to-logo', () => {
  minimizeToLogo();
  return true;
});

secureHandle('restore-from-logo', () => {
  restoreFromLogo();
  return true;
});

secureHandle('toggle-minimize-to-logo', () => {
  toggleMinimizeToLogo();
  return isMinimizedToLogo;
});

secureHandle('get-logo-mode', () => isMinimizedToLogo);

// ─── Zero-Key Vault Management ──────────────────────────────────────
secureHandle('save-api-keys', (_event, payload) => {
  return saveVaultSettings(payload);
});

secureHandle('load-api-keys', () => {
  return loadVaultPublic();
});

secureHandle('clear-api-key', (_event, providerId) => {
  return clearVaultProviderKey(providerId);
});

// ─── Main-Process AI Proxy (Zero Decrypted Secrets in Renderer) ─────
secureHandle('ai-discover-models', async (_event, payload = {}) => {
  const requestId = typeof payload?.requestId === 'string' && payload.requestId
    ? payload.requestId
    : `disc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  activeAiControllers.set(requestId, controller);

  try {
    return await discoverAndTestModelsProxy(payload, {
      getStoredKey,
      signal: controller.signal,
      onProgress: (prog) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-discover-progress', { requestId, ...prog });
        }
      },
    });
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError') {
      return { ok: false, aborted: true, availableModels: [], unavailableModels: [] };
    }
    return {
      ok: false,
      provider: payload?.provider || 'gemini',
      error: err?.message || 'Failed to discover models.',
      availableModels: [],
      unavailableModels: [],
    };
  } finally {
    activeAiControllers.delete(requestId);
  }
});

secureHandle('ai-stream-start', async (_event, payload = {}) => {
  const requestId = typeof payload?.requestId === 'string' && payload.requestId
    ? payload.requestId
    : `stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  activeAiControllers.set(requestId, controller);

  try {
    const fullText = await streamAIRequestProxy(payload, {
      getStoredKey,
      signal: controller.signal,
      onMeta: (meta) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-stream-event', { requestId, type: 'meta', meta });
        }
      },
      onChunk: (chunk) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-stream-event', { requestId, type: 'chunk', chunk });
        }
      },
    });
    return { ok: true, fullText };
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError') {
      return { ok: false, aborted: true, error: 'Request aborted' };
    }
    return { ok: false, aborted: false, error: err?.message || 'AI stream failed' };
  } finally {
    activeAiControllers.delete(requestId);
  }
});

secureHandle('ai-transcribe-snippet', async (_event, payload = {}) => {
  const requestId = typeof payload?.requestId === 'string' && payload.requestId
    ? payload.requestId
    : `stt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  activeAiControllers.set(requestId, controller);

  try {
    return await transcribeLiveSnippetProxy(payload, {
      getStoredKey,
      signal: controller.signal,
      onPartial: (text) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-transcribe-partial', { requestId, text });
        }
      },
    });
  } finally {
    activeAiControllers.delete(requestId);
  }
});

secureHandle('ai-request-abort', (_event, requestId) => {
  if (!requestId) return false;
  if (requestId === '__streams__') {
    for (const [id, ctrl] of activeAiControllers.entries()) {
      if (id.startsWith('stream-')) {
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
        activeAiControllers.delete(id);
      }
    }
    return true;
  }
  const ctrl = activeAiControllers.get(requestId);
  if (ctrl) {
    try {
      ctrl.abort();
    } catch {
      // ignore
    }
    activeAiControllers.delete(requestId);
    return true;
  }
  return false;
});

secureHandle('ai-warmup', async (_event, provider = 'gemini') => {
  return await warmupProvider(provider);
});

// Screen capture (triggered from renderer button or hotkey)
secureHandle('capture-screen', async () => {
  return await captureFullScreen();
});

// Open image in macOS Preview / default viewer
secureHandle('open-image-externally', async (_event, dataUrl) => {
  try {
    const parsed = sanitizeImageDataUrl(dataUrl);
    if (!parsed) return false;
    const tempDir = app.getPath('temp');
    const suffix = crypto.randomBytes(6).toString('hex');
    const tempFilePath = path.join(tempDir, `vivek-ai-screenshot-${Date.now()}-${suffix}.${parsed.ext}`);
    fs.writeFileSync(tempFilePath, parsed.buffer, { mode: 0o600 });
    tempFilesToCleanup.add(tempFilePath);
    await shell.openPath(tempFilePath);
    return true;
  } catch (err) {
    console.error('Failed to open image externally:', err);
    return false;
  }
});

// Copy image to macOS clipboard
secureHandle('copy-image-to-clipboard', (_event, dataUrl) => {
  try {
    if (!dataUrl) return false;
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
    return true;
  } catch (err) {
    console.error('Failed to copy image to clipboard:', err);
    return false;
  }
});

// Open macOS Screen Recording preferences
secureHandle('open-screen-permission-settings', () => {
  if (process.platform === 'darwin') {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  }
  return true;
});

// ─── Microphone & Audio Permissions ───────────────────────────────
secureHandle("get-mic-permission", async () => {
  if (process.platform === "darwin") {
    const status = systemPreferences.getMediaAccessStatus("microphone");
    return { status, granted: status === "granted" };
  }
  return { status: "granted", granted: true };
});

secureHandle("request-mic-permission", async () => {
  if (process.platform === "darwin") {
    try {
      const granted = await systemPreferences.askForMediaAccess("microphone");
      return { granted, status: granted ? "granted" : "denied" };
    } catch (err) {
      console.error("Mic permission request error:", err);
      return { granted: false, error: err.message };
    }
  }
  return { granted: true, status: "granted" };
});

secureHandle("open-mic-permission-settings", () => {
  if (process.platform === "darwin") {
    shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
  } else if (process.platform === "win32") {
    shell.openExternal("ms-settings:privacy-microphone");
  }
  return true;
});


// ─── System / Meeting Audio Loopback (ScreenCaptureKit) ──────────
systemAudioManager.onLevel = (payload) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('system-audio-level', payload);
  }
};

systemAudioManager.onStatus = (payload) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('system-audio-status', payload);
  }
};

systemAudioManager.onPartialAudio = (payload) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('system-audio-partial', payload);
  }
};

systemAudioManager.onUtterance = (payload) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('system-audio-captured', payload);
  }
};

systemAudioManager.onError = (message) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('system-audio-error', message);
  }
};

secureHandle('list-audio-apps', async () => {
  return await systemAudioManager.listRunningApps();
});

secureHandle('start-system-audio', async (_event, targetApp = 'all') => {
  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('screen');
    if (status !== 'granted') {
      return {
        success: false,
        permissionDenied: true,
        message: 'Screen & System Audio permission required. Enable Vivek AI / Electron under System Settings -> Screen & System Audio Recording.',
      };
    }
    return systemAudioManager.start(targetApp);
  }
  // Windows & Linux use Chromium/Electron getDisplayMedia WASAPI loopback in renderer
  return {
    success: false,
    useDisplayMediaLoopback: process.platform === 'win32',
    platform: process.platform,
    message:
      process.platform === 'win32'
        ? 'Using Windows system audio loopback.'
        : 'Native system audio loopback is only available on macOS and Windows.',
  };
});

secureHandle('stop-system-audio', () => {
  systemAudioManager.stop();
  return { success: true };
});

secureHandle('force-system-audio-trigger', () => {
  return { triggered: systemAudioManager.forceTriggerNow() };
});

secureHandle('set-audio-vad-config', (_event, config) => {
  return systemAudioManager.setVadConfig(config || {});
});

// ─── Resume PDF / DOCX / TXT Extraction ───────────────────────────
secureHandle('pick-and-extract-resume', async () => {
  try {
    const result = await dialog.showOpenDialog(win, {
      title: 'Upload Candidate Resume (PDF, DOCX, TXT, MD)',
      properties: ['openFile'],
      filters: [
        { name: 'Resume Documents', extensions: ['pdf', 'docx', 'doc', 'rtf', 'txt', 'md'] },
      ],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }
    return await extractResumeFromFile(result.filePaths[0]);
  } catch (err) {
    return { success: false, error: err.message };
  }
});

secureHandle('extract-resume-file', async (_event, filePath) => {
  return await extractResumeFromFile(filePath);
});

// Window opacity handler
secureHandle('set-window-opacity', (_event, opacity) => {
  if (win && typeof opacity === 'number') {
    const safeOpacity = Math.max(0.15, Math.min(1.0, opacity));
    win.setOpacity(safeOpacity);
  }
  return true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  abortAllActiveAiRequests();
  systemAudioManager.stop();
  for (const tmpFile of tempFilesToCleanup) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // Ignore temp cleanup errors
    }
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
