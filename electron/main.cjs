const { app, BrowserWindow, session, globalShortcut, screen, ipcMain, desktopCapturer, safeStorage, systemPreferences, shell, clipboard, nativeImage, dialog } = require('electron');
// Maintain exact macOS Keychain bundle identifier for safeStorage
app.setName("ghostly-overlay");
const path = require('path');
const fs = require('fs');
const systemAudioManager = require('./systemAudioManager.cjs');
const deepgramClient = require('./deepgramClient.cjs');
const logger = require('./logger.cjs');
const crypto = require('crypto');
const { extractResumeFromFile } = require('./resumeExtractor.cjs');

logger.init(path.join(app.getPath('userData'), 'logs'));
logger.info('app', 'main_boot', { platform: process.platform, electron: process.versions.electron });

process.on('uncaughtException', (err) => {
  logger.error('system', 'main_uncaught_exception', { message: err?.message || String(err) });
});
process.on('unhandledRejection', (reason) => {
  logger.error('system', 'main_unhandled_rejection', { message: reason?.message || String(reason) });
});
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
let appliedSidePanelWidth = 0;
let preGazeSidePanelWidth = 0;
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
  deepgram: '',
};

const activeAiControllers = new Map();
const mainAudioBuffers = new Map();
const MAX_MAIN_AUDIO_BUFFERS = 24;
let vaultOpQueue = Promise.resolve();

function storeMainAudioBuffer(refId, base64, mimeType = 'audio/wav') {
  if (!refId || !base64) return;
  if (mainAudioBuffers.has(refId)) mainAudioBuffers.delete(refId);
  mainAudioBuffers.set(refId, { base64, mimeType });
  if (mainAudioBuffers.size > MAX_MAIN_AUDIO_BUFFERS) {
    const oldest = mainAudioBuffers.keys().next().value;
    if (oldest) mainAudioBuffers.delete(oldest);
  }
}

function getMainAudioBuffer(refId) {
  if (!refId) return null;
  return mainAudioBuffers.get(refId) || null;
}

function runVaultLocked(fn) {
  const next = vaultOpQueue.then(fn, fn);
  vaultOpQueue = next.catch(() => {});
  return next;
}

function getStoredKey(provider = 'gemini') {
  return vaultKeys[provider] || '';
}

async function readRawVaultFromDisk() {
  try {
    if (!fs.existsSync(KEY_FILE)) return {};
    const raw = await fs.promises.readFile(KEY_FILE);
    if (!raw || raw.length === 0) return {};
    await app.whenReady();
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      try {
        const decrypted = await safeStorage.decryptStringAsync(raw);
        const plainText = typeof decrypted === 'string' ? decrypted : decrypted?.result || '';
        const parsed = JSON.parse(plainText);
        if (decrypted && typeof decrypted === 'object' && decrypted.shouldReEncrypt && plainText) {
          try {
            const reEncrypted = await safeStorage.encryptStringAsync(plainText);
            await fs.promises.writeFile(KEY_FILE, reEncrypted, { mode: 0o600 });
          } catch {
            // Non-fatal: next write will also re-encrypt with the latest key
          }
        }
        return parsed;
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

async function hydrateVaultKeysFromDisk() {
  const raw = await readRawVaultFromDisk();
  for (const p of PROVIDER_IDS) {
    const k = normalizeSecretInput(raw?.[p] || '');
    if (k && !isMaskedApiKeyHint(k)) {
      vaultKeys[p] = k;
    }
  }
  const dg = normalizeSecretInput(raw?.deepgramKey || raw?.deepgram || '');
  if (dg && !isMaskedApiKeyHint(dg)) {
    vaultKeys.deepgram = dg;
  }
  return raw;
}

async function writeVaultToDisk(mergedState) {
  await app.whenReady();
  const encryptionAvailable = await safeStorage.isAsyncEncryptionAvailable();
  if (encryptionAvailable) {
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(mergedState));
    await fs.promises.writeFile(KEY_FILE, encrypted, { mode: 0o600 });
    return { persistedSecrets: true, encryptionAvailable: true };
  }

  // Defense-in-depth: NEVER write raw API keys in plaintext if OS Keychain/DPAPI is unavailable.
  // Persist non-secret preferences to disk while keeping API keys in Main process memory only.
  const prefsOnly = Object.create(null);
  for (const [k, v] of Object.entries(mergedState)) {
    if (PROVIDER_IDS.includes(k) || k === 'deepgramKey' || k === 'deepgram') continue;
    prefsOnly[k] = v;
  }
  await fs.promises.writeFile(KEY_FILE, JSON.stringify(prefsOnly), { encoding: 'utf-8', mode: 0o600 });
  return { persistedSecrets: false, encryptionAvailable: false };
}

async function loadVaultPublic() {
  return runVaultLocked(async () => {
    const raw = await hydrateVaultKeysFromDisk();
    await app.whenReady();
    const encryptionAvailable = await safeStorage.isAsyncEncryptionAvailable();
    return sanitizeVaultPublicView(
      { ...raw, ...vaultKeys, deepgramKey: vaultKeys.deepgram },
      { encryptionAvailable }
    );
  });
}

async function saveVaultSettings(incomingPayload) {
  const cleanPayload = sanitizeSettingsPayload(incomingPayload);
  if (!cleanPayload) return { ok: false, error: 'Invalid settings payload.' };

  return runVaultLocked(async () => {
    const existing = await hydrateVaultKeysFromDisk();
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

    if (cleanPayload.clearDeepgramKey) {
      vaultKeys.deepgram = '';
    } else if (typeof cleanPayload.deepgramKey === 'string') {
      const normalizedDg = normalizeSecretInput(cleanPayload.deepgramKey);
      if (normalizedDg && !isMaskedApiKeyHint(normalizedDg)) {
        vaultKeys.deepgram = normalizedDg;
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
        k === 'deepgramKey' ||
        k === 'clearDeepgramKey' ||
        k === 'hasDeepgramKey' ||
        k === 'deepgramKeyHint' ||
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
    merged.deepgramKey = vaultKeys.deepgram || '';

    const writeRes = await writeVaultToDisk(merged);
    const warmupTarget =
      (merged.activeProvider && vaultKeys[merged.activeProvider] && merged.activeProvider) ||
      PROVIDER_IDS.find((p) => Boolean(vaultKeys[p]));
    if (warmupTarget && vaultKeys[warmupTarget]) {
      warmupProvider(warmupTarget).catch(() => {});
    }
    const publicView = sanitizeVaultPublicView(merged, {
      encryptionAvailable: writeRes.encryptionAvailable,
    });
    return {
      ok: true,
      persistedSecrets: writeRes.persistedSecrets,
      ...publicView,
    };
  });
}

async function clearVaultProviderKey(providerId) {
  if (!PROVIDER_IDS.includes(providerId)) {
    return { ok: false, error: 'Unknown provider.' };
  }
  return runVaultLocked(async () => {
    const existing = await hydrateVaultKeysFromDisk();
    vaultKeys[providerId] = '';
    const merged = Object.create(null);
    for (const [k, v] of Object.entries(existing)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      merged[k] = v;
    }
    for (const p of PROVIDER_IDS) {
      merged[p] = vaultKeys[p] || '';
    }
    const writeRes = await writeVaultToDisk(merged);
    return {
      ok: true,
      ...sanitizeVaultPublicView(merged, {
        encryptionAvailable: writeRes.encryptionAvailable,
      }),
    };
  });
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

// ─── FULL SCREEN CAPTURE (Exact Native Resolution or Fast AI JPEG) ──
async function captureFullScreen(options = {}) {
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

  const fastJpeg = Boolean(options?.fastJpeg);
  const primary = screen.getPrimaryDisplay();
  const scale = primary.scaleFactor || 2;
  let targetW = Math.round(primary.size.width * scale);
  let targetH = Math.round(primary.size.height * scale);

  if (fastJpeg) {
    const maxDim = Math.max(800, Math.min(2000, Number(options?.maxDim) || 1600));
    const ratio = Math.min(1, maxDim / Math.max(targetW, targetH));
    targetW = Math.max(1, Math.round(targetW * ratio));
    targetH = Math.max(1, Math.round(targetH * ratio));
  }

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
  const dataUrl = fastJpeg
    ? `data:image/jpeg;base64,${screenSource.thumbnail.toJPEG(85).toString('base64')}`
    : screenSource.thumbnail.toDataURL();

  return {
    success: true,
    dataUrl,
    width: targetW,
    height: targetH,
    preCompressed: fastJpeg,
  };
}

// ─── TELEPROMPTER / CAMERA-GAZE MODE ────────────────────────────────
function getGazeBounds() {
  const currentBounds = win ? win.getBounds() : null;
  const display = currentBounds ? screen.getDisplayMatching(currentBounds) : screen.getPrimaryDisplay();
  const workArea = display?.workArea || screen.getPrimaryDisplay().workArea;

  const gazeW = Math.min(680, Math.max(480, Math.round(workArea.width * 0.44)));
  const gazeH = 248;
  const gazeX = Math.round(workArea.x + (workArea.width - gazeW) / 2);
  const gazeY = Math.round(workArea.y + 4);

  return { x: gazeX, y: gazeY, width: gazeW, height: gazeH };
}

function applySidePanelWidth(requestedWidth) {
  const targetW = Math.max(0, Math.min(360, Math.round(Number(requestedWidth) || 0)));
  if (!win || win.isDestroyed() || isGazeMode || isMinimizedToLogo) {
    return { ok: true, appliedWidth: appliedSidePanelWidth, deferred: true };
  }

  const delta = targetW - appliedSidePanelWidth;
  if (delta === 0) {
    return { ok: true, appliedWidth: appliedSidePanelWidth };
  }

  const bounds = win.getBounds();
  const display = screen.getDisplayMatching(bounds);
  const workArea = display?.workArea || screen.getPrimaryDisplay().workArea;
  const minX = workArea.x + 6;
  const maxRight = workArea.x + workArea.width - 6;

  if (delta > 0) {
    let nextX = bounds.x - delta;
    let nextWidth = bounds.width + delta;
    if (nextX < minX) {
      nextX = minX;
    }
    if (nextX + nextWidth > maxRight) {
      nextWidth = Math.max(320, maxRight - nextX);
    }
    const actualAdded = Math.max(0, nextWidth - bounds.width);
    appliedSidePanelWidth += actualAdded;
    win.setBounds({ x: Math.round(nextX), y: bounds.y, width: Math.round(nextWidth), height: bounds.height }, false);
    return { ok: true, appliedWidth: appliedSidePanelWidth };
  }

  const shrink = Math.min(appliedSidePanelWidth, Math.abs(delta));
  const nextWidth = Math.max(320, bounds.width - shrink);
  const actualRemoved = Math.max(0, bounds.width - nextWidth);
  const nextX = Math.min(maxRight - nextWidth, bounds.x + actualRemoved);
  appliedSidePanelWidth = Math.max(0, appliedSidePanelWidth - actualRemoved);
  win.setBounds({ x: Math.round(nextX), y: bounds.y, width: Math.round(nextWidth), height: bounds.height }, false);
  return { ok: true, appliedWidth: appliedSidePanelWidth };
}

function enterGazeMode() {
  if (!win) return;
  if (isMinimizedToLogo) {
    restoreFromLogo();
  }
  if (isGazeMode) return;

  preGazeBounds = win.getBounds();
  preGazeSidePanelWidth = appliedSidePanelWidth;
  appliedSidePanelWidth = 0;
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

  appliedSidePanelWidth = preGazeBounds ? preGazeSidePanelWidth : 0;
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
  const display = screen.getDisplayMatching(currentBounds);
  const workArea = display?.workArea || screen.getPrimaryDisplay().workArea;
  const restoredX = Math.max(workArea.x + 6, currentBounds.x - (targetBounds.width - 52));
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
  const { width: workWidth, x: workX, y: workY } = screen.getPrimaryDisplay().workArea;
  const defaultHudWidth = 400;
  const initialWidth = Math.min(workWidth - 16, defaultHudWidth);
  const initialX = Math.max(workX + 6, workX + workWidth - initialWidth - 20);

  appliedSidePanelWidth = 0;

  win = new BrowserWindow({
    width: initialWidth,
    height: 520,
    title: "Vivek AI",
    x: initialX,
    y: Math.max(workY + 12, 40),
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

app.whenReady().then(async () => {
  if (process.platform === 'darwin') {
    app.dock.hide();
  }

  // Hydrate encrypted keys in Main memory once at startup & pre-warm active AI HTTP/2 socket
  const startupVault = await runVaultLocked(() => hydrateVaultKeysFromDisk());
  const startupProvider =
    (startupVault?.activeProvider && vaultKeys[startupVault.activeProvider] && startupVault.activeProvider) ||
    PROVIDER_IDS.find((p) => Boolean(vaultKeys[p])) ||
    'gemini';
  if (vaultKeys[startupProvider]) {
    warmupProvider(startupProvider).catch(() => {});
  }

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

secureHandle('set-side-panel-width', (_event, widthPx) => {
  return applySidePanelWidth(widthPx);
});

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
secureHandle('save-api-keys', async (_event, payload) => {
  return await saveVaultSettings(payload);
});

secureHandle('load-api-keys', async () => {
  return await loadVaultPublic();
});

secureHandle('clear-api-key', async (_event, providerId) => {
  return await clearVaultProviderKey(providerId);
});

// ─── Main-Process AI Proxy (Zero Decrypted Secrets in Renderer) ─────
secureHandle('ai-discover-models', async (_event, payload = {}) => {
  const requestId = typeof payload?.requestId === 'string' && payload.requestId
    ? payload.requestId
    : `disc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  activeAiControllers.set(requestId, controller);

  try {
    const discRes = await discoverAndTestModelsProxy(payload, {
      getStoredKey,
      signal: controller.signal,
      onProgress: (prog) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-discover-progress', { requestId, ...prog });
        }
      },
    });
    logger.info('ai', 'model_scan_complete', {
      provider: discRes?.provider || payload?.provider || 'gemini',
      ok: Boolean(discRes?.ok),
      available: discRes?.availableModels?.length || 0,
      unavailable: discRes?.unavailableModels?.length || 0,
    });
    return discRes;
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError') {
      return { ok: false, aborted: true, availableModels: [], unavailableModels: [] };
    }
    logger.error('ai', 'model_scan_error', { provider: payload?.provider || 'gemini', error: err?.message });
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
  const hasMedia = Array.isArray(payload?.parts) && payload.parts.some((p) => Boolean(p?.inlineData || p?.inlineAudioRef));
  let loggedFirstToken = false;
  let finalMeta = null;

  logger.info('ai', 'stream_start', {
    provider: payload?.provider || 'gemini',
    modelId: payload?.modelId || '',
    hasMedia,
    historyTurns: Array.isArray(payload?.history) ? payload.history.length : 0,
    thinkingBudget: payload?.thinkingBudget ?? null,
  });

  try {
    const fullText = await streamAIRequestProxy(payload, {
      getStoredKey,
      getAudioBuffer: getMainAudioBuffer,
      signal: controller.signal,
      onMeta: (meta) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-stream-event', { requestId, type: 'meta', meta });
        }
        if (!loggedFirstToken && meta?.ttftMs !== undefined && !meta?.done) {
          loggedFirstToken = true;
          logger.info('ai', 'stream_first_token', { modelId: meta.modelId, ttftMs: meta.ttftMs });
        }
        if (meta?.done) finalMeta = meta;
      },
      onChunk: (chunk) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-stream-event', { requestId, type: 'chunk', chunk });
        }
      },
    });
    logger.info('ai', 'stream_complete', {
      modelId: finalMeta?.modelId || payload?.modelId || '',
      ttftMs: finalMeta?.ttftMs ?? null,
      totalMs: finalMeta?.totalMs ?? null,
      chars: fullText ? fullText.length : 0,
    });
    return { ok: true, fullText };
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError') {
      logger.info('ai', 'stream_aborted', { modelId: payload?.modelId || '' });
      return { ok: false, aborted: true, error: 'Request aborted' };
    }
    logger.error('ai', 'stream_error', {
      provider: payload?.provider || 'gemini',
      modelId: payload?.modelId || '',
      error: err?.message || 'AI stream failed',
    });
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
  const sttStart = Date.now();

  try {
    const res = await transcribeLiveSnippetProxy(payload, {
      getStoredKey,
      getAudioBuffer: getMainAudioBuffer,
      signal: controller.signal,
      onPartial: (text) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('ai-transcribe-partial', { requestId, text });
        }
      },
    });
    if (!payload?.isPartial) {
      logger.info('ear', 'stt_complete', {
        durationMs: Date.now() - sttStart,
        isSilence: Boolean(res?.isSilence),
        chars: res?.text?.length || 0,
        error: res?.error || undefined,
      });
    }
    return res;
  } finally {
    activeAiControllers.delete(requestId);
  }
});

secureHandle('ai-suggest-questions', async (_event, payload = {}) => {
  const requestId = typeof payload?.requestId === 'string' && payload.requestId
    ? payload.requestId
    : `sugg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  activeAiControllers.set(requestId, controller);

  try {
    const fullText = await streamAIRequestProxy(payload, {
      getStoredKey,
      signal: controller.signal,
    });
    return { ok: true, fullText };
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError') {
      return { ok: false, aborted: true, fullText: '' };
    }
    return { ok: false, aborted: false, error: err?.message || 'Suggestion request failed', fullText: '' };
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
secureHandle('capture-screen', async (_event, options = {}) => {
  const t0 = Date.now();
  const res = await captureFullScreen(options);
  logger.info('screen', 'capture_screen', {
    success: Boolean(res?.success),
    durationMs: Date.now() - t0,
    error: res?.success ? undefined : res?.message,
  });
  return res;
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

// Copy image to macOS clipboard (validated size & MIME)
secureHandle('copy-image-to-clipboard', (_event, dataUrl) => {
  try {
    const parsed = sanitizeImageDataUrl(dataUrl);
    if (!parsed) return false;
    const img = nativeImage.createFromBuffer(parsed.buffer);
    if (img.isEmpty()) return false;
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
    const refId = `partial:${payload.utteranceId}:${payload.seq}`;
    storeMainAudioBuffer(refId, payload.base64, payload.mimeType || 'audio/wav');
    win.webContents.send('system-audio-partial', {
      ...payload,
      base64: '',
      audioRefId: refId,
    });
  }
};

systemAudioManager.onUtterance = (payload) => {
  logger.info('ear', 'utterance_captured', {
    durationMs: payload?.durationMs || 0,
    targetApp: payload?.targetApp || 'all',
  });
  if (win && !win.isDestroyed()) {
    const refId = `utt:${payload.utteranceId}`;
    storeMainAudioBuffer(refId, payload.base64, payload.mimeType || 'audio/wav');
    win.webContents.send('system-audio-captured', {
      ...payload,
      base64: '',
      audioRefId: refId,
    });
  }
};

systemAudioManager.onError = (message) => {
  logger.error('ear', 'system_audio_error', { message });
  if (win && !win.isDestroyed()) {
    win.webContents.send('system-audio-error', message);
  }
};

// ─── Tier 2: Deepgram Live Streaming STT Bridge ──────────────────
systemAudioManager.onPcmFrame = (chunk) => {
  if (deepgramClient.isActive) {
    deepgramClient.sendPcmChunk(chunk);
  }
};

deepgramClient.onStatus = (payload) => {
  if (!payload?.connected) {
    systemAudioManager.streamingSttActive = false;
  }
  if (win && !win.isDestroyed()) {
    win.webContents.send('live-stt-status', payload);
  }
};

deepgramClient.onSpeechStarted = (payload) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('system-audio-status', { status: 'speaking', utteranceId: payload?.utteranceId });
  }
};

deepgramClient.onInterim = (payload) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('live-stt-interim', payload);
  }
};

deepgramClient.onFinal = (payload) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('live-stt-final', payload);
  }
};

deepgramClient.onError = (message) => {
  systemAudioManager.streamingSttActive = false;
  if (win && !win.isDestroyed()) {
    win.webContents.send('live-stt-error', message);
  }
};

secureHandle('live-stt-start', (_event, { speedProfile = 'instant' } = {}) => {
  if (!vaultKeys.deepgram) {
    return { ok: false, configured: false };
  }
  const res = deepgramClient.start({ apiKey: vaultKeys.deepgram, speedProfile });
  return { ...res, configured: true };
});

secureHandle('live-stt-pcm', (_event, pcmBytes) => {
  if (!deepgramClient.isActive || !pcmBytes) return false;
  const buf = Buffer.isBuffer(pcmBytes) ? pcmBytes : Buffer.from(pcmBytes);
  deepgramClient.sendPcmChunk(buf);
  return true;
});

secureHandle('live-stt-stop', () => {
  deepgramClient.stop();
  systemAudioManager.streamingSttActive = false;
  return { ok: true };
});

secureHandle('live-stt-force-finalize', () => {
  return { triggered: deepgramClient.forceFinalize() };
});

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
    if (vaultKeys.deepgram) {
      const dgRes = deepgramClient.start({
        apiKey: vaultKeys.deepgram,
        speedProfile: systemAudioManager.speedProfile,
      });
      systemAudioManager.streamingSttActive = Boolean(dgRes.ok);
    } else {
      systemAudioManager.streamingSttActive = false;
    }
    const startRes = systemAudioManager.start(targetApp);
    if (!startRes?.success) {
      deepgramClient.stop();
      systemAudioManager.streamingSttActive = false;
    }
    logger.info('ear', 'system_audio_start', {
      targetApp,
      success: Boolean(startRes?.success),
      streamingSttActive: systemAudioManager.streamingSttActive,
    });
    return { ...startRes, streamingSttActive: systemAudioManager.streamingSttActive };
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
  deepgramClient.stop();
  systemAudioManager.streamingSttActive = false;
  systemAudioManager.stop();
  return { success: true };
});

secureHandle('force-system-audio-trigger', () => {
  if (deepgramClient.isActive) {
    return { triggered: deepgramClient.forceFinalize() };
  }
  return { triggered: systemAudioManager.forceTriggerNow() };
});

secureHandle('set-audio-vad-config', (_event, config) => {
  if (config?.speedProfile) {
    deepgramClient.configureSpeedProfile(config.speedProfile);
  }
  return systemAudioManager.setVadConfig(config || {});
});

secureHandle('set-audio-endpoint-hint', (_event, payload = {}) => {
  return { updated: systemAudioManager.setQuickEndpointHint(payload.utteranceId, Boolean(payload.isCompleteQuestion)) };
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

// ─── Zero-Overhead Activity Logging IPC ─────────────────────────
ipcMain.on('log-event', (event, entry) => {
  const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
  if (!isTrustedSenderUrl(senderUrl, { distDir: DIST_DIR, allowLocalhostDev: IS_DEV_MODE })) {
    return;
  }
  if (!entry || typeof entry !== 'object') return;
  logger.log(entry.level || 'info', entry.category || 'ui', entry.event || 'activity', entry.data || null, 'renderer');
});

secureHandle('get-recent-logs', (_event, options = {}) => {
  return {
    ok: true,
    logFilePath: logger.getLogFilePath(),
    entries: logger.getRecentLogs(options),
  };
});

secureHandle('open-logs-folder', async () => {
  const dir = logger.getLogDir();
  if (!dir) return { ok: false };
  await shell.openPath(dir);
  return { ok: true, dir };
});

secureHandle('clear-logs', async () => {
  return await logger.clearLogs();
});

app.on('will-quit', () => {
  logger.info('app', 'will_quit');
  logger.flushSync();
  globalShortcut.unregisterAll();
  abortAllActiveAiRequests();
  deepgramClient.stop();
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
