/**
 * Format a millisecond duration cleanly in seconds (e.g. 1060 -> "1.06s").
 */
export function formatResponseSeconds(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    return '';
  }
  if (ms > 0 && ms < 10) {
    return '0.01s';
  }
  return `${(ms / 1000).toFixed(2)}s`;
}
