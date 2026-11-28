export function isMacPlatform() {
  if (typeof window !== 'undefined' && window.ghostly?.platform) {
    return window.ghostly.platform === 'darwin';
  }
  if (typeof navigator !== 'undefined') {
    const p = `${navigator.platform || ''} ${navigator.userAgent || ''}`;
    return /Mac|iPhone|iPad|iPod/i.test(p);
  }
  return true;
}

export function isWindowsPlatform() {
  if (typeof window !== 'undefined' && window.ghostly?.platform) {
    return window.ghostly.platform === 'win32';
  }
  if (typeof navigator !== 'undefined') {
    const p = `${navigator.platform || ''} ${navigator.userAgent || ''}`;
    return /Win/i.test(p);
  }
  return false;
}

export function modShortcut(key) {
  return isMacPlatform() ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
}

export function ctrlShortcut(key) {
  return isMacPlatform() ? `⌃⇧${key}` : `Ctrl+Shift+${key}`;
}
