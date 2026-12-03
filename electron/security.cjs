const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

const MAX_RESUME_FILE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_DATA_URL_BYTES = 20 * 1024 * 1024;
const MAX_SETTINGS_JSON_BYTES = 512 * 1024;
const KEY_MASK_MARKER = '••••';
const PROVIDER_IDS = ['gemini', 'openai', 'claude'];

const ALLOWED_RESUME_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.doc',
  '.rtf',
  '.odt',
  '.txt',
  '.md',
]);

const SENSITIVE_BASENAME_PATTERNS = [
  /^ghostly-keys\.enc$/i,
  /^\.env(\..+)?$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /^known_hosts$/i,
  /^authorized_keys$/i,
  /^credentials(\.json)?$/i,
];

const SENSITIVE_PATH_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.kube', '.docker']);

function normalizeSecretInput(rawKey = '') {
  let key = String(rawKey || '').trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  if (/^Bearer\s+/i.test(key)) {
    key = key.replace(/^Bearer\s+/i, '').trim();
  }
  return key;
}

function maskApiKey(rawKey = '') {
  const clean = normalizeSecretInput(rawKey);
  if (!clean) return '';
  if (clean.includes(KEY_MASK_MARKER)) return clean;
  if (clean.length <= 8) return KEY_MASK_MARKER;
  return `${clean.slice(0, 4)}${KEY_MASK_MARKER}${clean.slice(-4)}`;
}

function isMaskedApiKeyHint(value) {
  return typeof value === 'string' && value.includes(KEY_MASK_MARKER);
}

function redactApiSecrets(text = '', extraSecret = '') {
  let out = String(text || '');
  const cleanExtra = normalizeSecretInput(extraSecret);
  if (cleanExtra && cleanExtra.length >= 8) {
    out = out.split(cleanExtra).join('[REDACTED_KEY]');
  }
  out = out
    .replace(/\bsk-ant-[A-Za-z0-9._-]{10,}\b/g, 'sk-ant-[REDACTED]')
    .replace(/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9._-]{12,}\b/g, 'sk-[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9._-]{12,}\b/g, 'AIza[REDACTED]')
    .replace(/\bAQ\.[A-Za-z0-9._-]{12,}\b/g, 'AQ.[REDACTED]')
    .replace(/\bya29\.[A-Za-z0-9._-]{12,}\b/g, 'ya29.[REDACTED]');
  return out;
}

function sanitizeVaultPublicView(vaultData = {}, { encryptionAvailable = true } = {}) {
  const safe = Object.create(null);
  const hasKeys = { gemini: false, openai: false, claude: false };
  const keyHints = { gemini: '', openai: '', claude: '' };
  let hasDeepgramKey = false;
  let deepgramKeyHint = '';

  if (vaultData && typeof vaultData === 'object') {
    for (const [k, v] of Object.entries(vaultData)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (PROVIDER_IDS.includes(k)) {
        const clean = normalizeSecretInput(v);
        hasKeys[k] = Boolean(clean);
        keyHints[k] = maskApiKey(clean);
        continue;
      }
      if (k === 'deepgramKey' || k === 'deepgram') {
        const cleanDg = normalizeSecretInput(v);
        if (cleanDg) {
          hasDeepgramKey = true;
          deepgramKeyHint = maskApiKey(cleanDg);
        }
        continue;
      }
      safe[k] = v;
    }
  }

  safe.hasKeys = hasKeys;
  safe.keyHints = keyHints;
  safe.hasDeepgramKey = hasDeepgramKey;
  safe.deepgramKeyHint = deepgramKeyHint;
  safe.encryptionAvailable = Boolean(encryptionAvailable);
  return safe;
}

function validateResumePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    return { ok: false, error: 'Invalid file path.' };
  }

  const resolved = path.resolve(rawPath);
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: 'File not found.' };
  }

  let realPath;
  try {
    realPath = fs.realpathSync(resolved);
  } catch {
    return { ok: false, error: 'Cannot resolve file path.' };
  }

  const ext = path.extname(realPath).toLowerCase();
  if (!ALLOWED_RESUME_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `Unsupported file type (${ext || 'unknown'}). Allowed: .pdf, .docx, .doc, .rtf, .odt, .txt, .md`,
    };
  }

  const baseName = path.basename(realPath);
  if (SENSITIVE_BASENAME_PATTERNS.some((re) => re.test(baseName))) {
    return { ok: false, error: 'Access to sensitive configuration files is blocked.' };
  }

  const segments = realPath.split(path.sep).map((s) => s.toLowerCase());
  if (segments.some((seg) => SENSITIVE_PATH_SEGMENTS.has(seg))) {
    return { ok: false, error: 'Access to protected credential directories is blocked.' };
  }

  try {
    const stat = fs.statSync(realPath);
    if (!stat.isFile()) {
      return { ok: false, error: 'Selected path is not a file.' };
    }
    if (stat.size > MAX_RESUME_FILE_BYTES) {
      return { ok: false, error: 'Resume file exceeds 25 MB size limit.' };
    }
  } catch (err) {
    return { ok: false, error: err.message || 'Cannot read file metadata.' };
  }

  return { ok: true, filePath: realPath, fileName: baseName, ext };
}

function isTrustedSenderUrl(rawUrl, { distDir, allowLocalhostDev = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol === 'file:' && distDir) {
    try {
      const targetPath = path.resolve(fileURLToPath(parsed));
      const allowedRoot = path.resolve(distDir);
      const rel = path.relative(allowedRoot, targetPath);
      return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    } catch {
      return false;
    }
  }

  if (allowLocalhostDev && parsed.protocol === 'http:') {
    return (
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      parsed.port === '5173'
    );
  }

  return false;
}

function isSafeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    return false;
  } catch {
    return false;
  }
}

function buildContentSecurityPolicy({
  isDev = false,
  forMeta = false,
  allowDirectAiHosts = false,
} = {}) {
  const connectSources = ["'self'"];
  if (allowDirectAiHosts) {
    connectSources.push(
      'https://generativelanguage.googleapis.com',
      'https://aiplatform.googleapis.com',
      'https://*.aiplatform.googleapis.com',
      'https://api.openai.com',
      'https://api.anthropic.com'
    );
  }
  if (isDev) {
    connectSources.push(
      'http://localhost:5173',
      'ws://localhost:5173',
      'http://127.0.0.1:5173',
      'ws://127.0.0.1:5173'
    );
  }

  const scriptSrc = isDev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'";

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    `connect-src ${connectSources.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    ...(forMeta ? [] : ["frame-ancestors 'none'"]),
    "form-action 'none'",
  ].join('; ');
}

function sanitizeImageDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const base64Data = match[2];
  const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
  if (estimatedBytes === 0 || estimatedBytes > MAX_IMAGE_DATA_URL_BYTES) {
    return null;
  }
  return {
    ext,
    buffer: Buffer.from(base64Data, 'base64'),
  };
}

function sanitizeSettingsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const clean = Object.create(null);
  const blockedKeys = new Set(['__proto__', 'constructor', 'prototype']);
  for (const [k, v] of Object.entries(payload)) {
    if (blockedKeys.has(k)) continue;
    clean[k] = v;
  }
  const serialized = JSON.stringify(clean);
  if (Buffer.byteLength(serialized, 'utf-8') > MAX_SETTINGS_JSON_BYTES) {
    return null;
  }
  return clean;
}

module.exports = {
  ALLOWED_RESUME_EXTENSIONS,
  MAX_RESUME_FILE_BYTES,
  MAX_IMAGE_DATA_URL_BYTES,
  KEY_MASK_MARKER,
  PROVIDER_IDS,
  normalizeSecretInput,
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
  pathToFileURL,
};
