/**
 * Zero-overhead renderer activity logger.
 * Uses queueMicrotask + fire-and-forget IPC (ipcRenderer.send) so it never
 * blocks React renders, keystrokes, or AI token streaming.
 */

let globalErrorHooksInstalled = false;

function compactData(data) {
  if (!data || typeof data !== 'object') return undefined;
  const out = {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined) continue;
    if (/(apiKey|secret|token|password|base64|dataUrl)/i.test(key)) {
      out[key] = '[REDACTED]';
    } else if (typeof val === 'string') {
      out[key] = val.length > 220 ? `${val.slice(0, 220)}…` : val;
    } else if (typeof val === 'number' || typeof val === 'boolean' || val === null) {
      out[key] = val;
    } else {
      out[key] = String(val).slice(0, 120);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function logActivity(category, event, data = null, level = 'info') {
  const sendFn = typeof window !== 'undefined' ? window.ghostly?.logEvent : null;
  if (typeof sendFn !== 'function') return;

  const payload = {
    level,
    category: String(category || 'ui'),
    event: String(event || 'activity'),
    data: compactData(data),
  };

  queueMicrotask(() => {
    try {
      sendFn(payload);
    } catch {
      // Never impact UI flow
    }
  });
}

export function logError(category, event, err, extraData = null) {
  const msg = err instanceof Error ? err.message : String(err || 'Unknown error');
  logActivity(category, event, { ...(extraData || {}), error: msg }, 'error');
}

export function installGlobalErrorLogging() {
  if (globalErrorHooksInstalled || typeof window === 'undefined') return;
  globalErrorHooksInstalled = true;

  window.addEventListener('error', (evt) => {
    logActivity(
      'system',
      'renderer_uncaught_error',
      {
        message: evt?.message || 'Uncaught error',
        source: evt?.filename || '',
        line: evt?.lineno || 0,
      },
      'error'
    );
  });

  window.addEventListener('unhandledrejection', (evt) => {
    const reason = evt?.reason;
    const message = reason instanceof Error ? reason.message : String(reason || 'Unhandled rejection');
    logActivity('system', 'renderer_unhandled_rejection', { message }, 'error');
  });
}
