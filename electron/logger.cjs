const fs = require('node:fs');
const path = require('node:path');
const { redactApiSecrets } = require('./security.cjs');

const MAX_RING_ENTRIES = 500;
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB per log file
const MAX_ROTATED_FILES = 2; // vivek-ai.log + .1.log + .2.log
const FLUSH_INTERVAL_MS = 250;
const FLUSH_BATCH_THRESHOLD = 32;
const MAX_STRING_LEN = 260;

const VALID_LEVELS = new Set(['debug', 'info', 'warn', 'error']);

function sanitizeValue(val, depth = 0) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    if (val.startsWith('data:') && val.includes(';base64,')) {
      return `[base64:${val.length}chars]`;
    }
    const clean = redactApiSecrets(val);
    return clean.length > MAX_STRING_LEN ? `${clean.slice(0, MAX_STRING_LEN)}…` : clean;
  }
  if (depth >= 3) return '[Object]';
  if (Array.isArray(val)) {
    return val.slice(0, 12).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    const entries = Object.entries(val).slice(0, 20);
    for (const [k, v] of entries) {
      if (/(apiKey|secret|token|password|base64|dataUrl|authorization)/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

class AsyncActivityLogger {
  constructor() {
    this.logDir = null;
    this.logFilePath = null;
    this.ring = [];
    this.pendingLines = [];
    this.flushTimer = null;
    this.isFlushing = false;
    this.rotationCheckCounter = 0;
  }

  init(logDir) {
    if (!logDir || typeof logDir !== 'string') return;
    this.logDir = logDir;
    this.logFilePath = path.join(logDir, 'vivek-ai.log');
    try {
      fs.mkdirSync(logDir, { recursive: true });
    } catch {
      // Ignore directory creation errors; keep in-memory ring active
    }
  }

  getLogDir() {
    return this.logDir;
  }

  getLogFilePath() {
    return this.logFilePath;
  }

  log(level = 'info', category = 'app', event = 'activity', data = null, source = 'main') {
    const safeLevel = VALID_LEVELS.has(level) ? level : 'info';
    const safeCategory = String(category || 'app').slice(0, 32);
    const safeEvent = String(event || 'activity').slice(0, 64);
    const entry = {
      ts: new Date().toISOString(),
      level: safeLevel,
      source: source === 'renderer' ? 'renderer' : 'main',
      category: safeCategory,
      event: safeEvent,
    };
    if (data && typeof data === 'object' && Object.keys(data).length > 0) {
      entry.data = sanitizeValue(data, 0);
    }

    this.ring.push(entry);
    if (this.ring.length > MAX_RING_ENTRIES) {
      this.ring.splice(0, this.ring.length - MAX_RING_ENTRIES);
    }

    if (this.logFilePath) {
      try {
        this.pendingLines.push(JSON.stringify(entry));
      } catch {
        // Ignore serialization errors
      }
      if (this.pendingLines.length >= FLUSH_BATCH_THRESHOLD) {
        this.scheduleFlush(0);
      } else if (!this.flushTimer) {
        this.scheduleFlush(FLUSH_INTERVAL_MS);
      }
    }

    return entry;
  }

  debug(category, event, data, source = 'main') {
    return this.log('debug', category, event, data, source);
  }

  info(category, event, data, source = 'main') {
    return this.log('info', category, event, data, source);
  }

  warn(category, event, data, source = 'main') {
    return this.log('warn', category, event, data, source);
  }

  error(category, event, data, source = 'main') {
    return this.log('error', category, event, data, source);
  }

  scheduleFlush(delayMs = FLUSH_INTERVAL_MS) {
    if (this.flushTimer) {
      if (delayMs === 0) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      } else {
        return;
      }
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushAsync();
    }, delayMs);
    if (typeof this.flushTimer.unref === 'function') {
      this.flushTimer.unref();
    }
  }

  async rotateIfNeededAsync() {
    if (!this.logFilePath) return;
    try {
      const stat = await fs.promises.stat(this.logFilePath);
      if (stat.size < MAX_FILE_BYTES) return;
      for (let i = MAX_ROTATED_FILES; i >= 1; i--) {
        const src = i === 1 ? this.logFilePath : path.join(this.logDir, `vivek-ai.${i - 1}.log`);
        const dst = path.join(this.logDir, `vivek-ai.${i}.log`);
        try {
          await fs.promises.rename(src, dst);
        } catch {
          // Source may not exist yet
        }
      }
    } catch {
      // File may not exist yet
    }
  }

  async flushAsync() {
    if (this.isFlushing || !this.logFilePath || this.pendingLines.length === 0) return;
    this.isFlushing = true;
    const batch = this.pendingLines.splice(0, this.pendingLines.length);
    const payload = `${batch.join('\n')}\n`;
    try {
      this.rotationCheckCounter++;
      if (this.rotationCheckCounter >= 20) {
        this.rotationCheckCounter = 0;
        await this.rotateIfNeededAsync();
      }
      await fs.promises.appendFile(this.logFilePath, payload, 'utf8');
    } catch {
      // Never throw or stall app on disk write failures
    } finally {
      this.isFlushing = false;
      if (this.pendingLines.length > 0) {
        this.scheduleFlush(FLUSH_INTERVAL_MS);
      }
    }
  }

  flushSync() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.logFilePath || this.pendingLines.length === 0) return;
    const batch = this.pendingLines.splice(0, this.pendingLines.length);
    try {
      fs.appendFileSync(this.logFilePath, `${batch.join('\n')}\n`, 'utf8');
    } catch {
      // Ignore shutdown write errors
    }
  }

  getRecentLogs({ limit = 150, category = 'all', level = 'all' } = {}) {
    const maxItems = Math.max(1, Math.min(MAX_RING_ENTRIES, Number(limit) || 150));
    let filtered = this.ring;
    if (category && category !== 'all') {
      filtered = filtered.filter((e) => e.category === category);
    }
    if (level && level !== 'all') {
      filtered = filtered.filter((e) => e.level === level);
    }
    return filtered.slice(-maxItems);
  }

  async clearLogs() {
    this.ring = [];
    this.pendingLines = [];
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.logDir) return { ok: true };
    try {
      const files = ['vivek-ai.log', 'vivek-ai.1.log', 'vivek-ai.2.log'];
      for (const f of files) {
        const target = path.join(this.logDir, f);
        try {
          await fs.promises.unlink(target);
        } catch {
          // Ignore missing files
        }
      }
    } catch {
      // Ignore cleanup errors
    }
    return { ok: true };
  }
}

const logger = new AsyncActivityLogger();

module.exports = logger;
module.exports.AsyncActivityLogger = AsyncActivityLogger;
