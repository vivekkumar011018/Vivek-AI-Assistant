import { useEffect, useRef } from 'react';
import { formatResponseSeconds } from '../utils/timeFormat';

function getTagClassName(tag = '') {
  const clean = tag.toLowerCase();
  if (clean.includes('deep')) return 'suggest-tag-deep';
  if (clean.includes('example')) return 'suggest-tag-example';
  if (clean.includes('edge')) return 'suggest-tag-edge';
  if (clean.includes('trade')) return 'suggest-tag-tradeoff';
  if (clean.includes('code') || clean.includes('coding')) return 'suggest-tag-coding';
  if (clean.includes('system')) return 'suggest-tag-system';
  return 'suggest-tag-default';
}

export default function FollowUpSidebar({
  state = {},
  bgAlpha = '0.82',
  blurPx = 13,
  isMainLoading = false,
  isMinimized = false,
  onToggleMinimize,
  onSelectQuestion,
  onPrefetchQuestion,
  onRefresh,
  onClose,
}) {
  const hoverPrefetchTimerRef = useRef(null);
  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current) clearTimeout(hoverPrefetchTimerRef.current);
    };
  }, []);
  const {
    baseQuestion = '',
    suggestions = [],
    isLoading = false,
    error = '',
    latencyMs = null,
    cached = false,
  } = state;

  const surfaceStyle = {
    backgroundColor: `rgba(17, 17, 20, ${bgAlpha})`,
    backdropFilter: `blur(${blurPx}px)`,
    WebkitBackdropFilter: `blur(${blurPx}px)`,
  };

  if (isMinimized) {
    return (
      <aside
        className="suggest-dock-panel suggest-dock-minimized"
        aria-label="Minimized Next Questions Sidebar"
        style={surfaceStyle}
      >
        <div className="suggest-min-drag-bar" data-tip="Drag window" />

        <button
          type="button"
          className="suggest-min-expand-btn"
          onClick={onToggleMinimize}
          data-tip="Expand Next Questions sidebar"
          aria-label="Expand Next Questions sidebar"
        >
          ›
        </button>

        <button
          type="button"
          className="suggest-min-rail"
          onClick={onToggleMinimize}
          data-tip={
            isLoading
              ? 'Predicting next questions... Click to expand'
              : suggestions.length > 0
              ? `${suggestions.length} next question suggestions ready · Click to expand`
              : 'Next Questions sidebar minimized · Click to expand'
          }
          aria-label="Restore Next Questions sidebar"
        >
          <span className="suggest-min-icon" aria-hidden="true">🧭</span>
          {isLoading ? (
            <span className="suggest-min-live-dot" />
          ) : suggestions.length > 0 ? (
            <span className="suggest-min-count">{suggestions.length}</span>
          ) : null}
          <span className="suggest-min-label">Next Q</span>
        </button>

        <button
          type="button"
          className="suggest-icon-btn suggest-close-btn suggest-min-close"
          onClick={onClose}
          data-tip="Hide Next Questions sidebar"
          aria-label="Hide Next Questions sidebar"
        >
          ✕
        </button>
      </aside>
    );
  }

  return (
    <aside
      className="suggest-dock-panel"
      aria-label="Suggested Next Interview Questions"
      style={surfaceStyle}
    >
      {/* ─── Header (Draggable) ─────────────────────────────────── */}
      <div className="suggest-dock-header">
        <div className="suggest-dock-title-group">
          <span className="suggest-dock-icon" aria-hidden="true">🧭</span>
          <span className="suggest-dock-title">Next Questions</span>
          {isLoading ? (
            <span className="suggest-status-pill suggest-status-live" data-tip="Predicting follow-up questions...">
              <span className="suggest-live-dot" />
              Live
            </span>
          ) : typeof latencyMs === 'number' && latencyMs > 0 && suggestions.length > 0 ? (
            <span
              className="suggest-status-pill"
              data-tip={cached ? 'Instant cached follow-ups' : 'Prediction latency'}
            >
              ⚡ {cached ? 'Instant' : formatResponseSeconds(latencyMs)}
            </span>
          ) : null}
        </div>

        <div className="suggest-dock-actions">
          <button
            type="button"
            className={`suggest-icon-btn ${isLoading ? 'suggest-icon-spin' : ''}`}
            onClick={onRefresh}
            disabled={!baseQuestion || isLoading}
            data-tip="Regenerate follow-up suggestions"
            aria-label="Regenerate follow-up suggestions"
          >
            ↻
          </button>
          <button
            type="button"
            className="suggest-icon-btn"
            onClick={onToggleMinimize}
            data-tip="Minimize Next Questions sidebar"
            aria-label="Minimize Next Questions sidebar"
          >
            —
          </button>
          <button
            type="button"
            className="suggest-icon-btn suggest-close-btn"
            onClick={onClose}
            data-tip="Hide Next Questions sidebar"
            aria-label="Hide Next Questions sidebar"
          >
            ✕
          </button>
        </div>
      </div>

      {/* ─── Based-On Question Context (shown once a question arrives) ─ */}
      {baseQuestion && (
        <div className="suggest-context-box" data-tip={baseQuestion}>
          <span className="suggest-context-label">Based on current Q</span>
          <p className="suggest-context-question">{baseQuestion}</p>
        </div>
      )}

      {/* ─── Scrollable Suggestions List ────────────────────────── */}
      <div className="suggest-dock-body">
        {isLoading && suggestions.length === 0 ? (
          <div className="suggest-skeleton-list" aria-busy="true" aria-label="Predicting follow-up questions">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="suggest-skeleton-card">
                <div className="suggest-skeleton-tag" />
                <div className="suggest-skeleton-line" />
                <div className="suggest-skeleton-line short" />
              </div>
            ))}
          </div>
        ) : error && suggestions.length === 0 ? (
          <div className="suggest-empty-card suggest-error-card">
            <p className="suggest-empty-text">{error}</p>
            {baseQuestion && (
              <button type="button" className="suggest-retry-btn" onClick={onRefresh}>
                ↻ Try Again
              </button>
            )}
          </div>
        ) : suggestions.length === 0 ? (
          <div className="suggest-empty-screen">
            <div className="suggest-empty-dot" aria-hidden="true" />
            <p className="suggest-empty-heading">Waiting for question</p>
            <p className="suggest-empty-sub">
              Next follow-up suggestions will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="suggest-list">
            {suggestions.map((item) => (
              <button
                key={item.id}
                type="button"
                className="suggest-q-card"
                onClick={() => onSelectQuestion?.(item.question)}
                onMouseEnter={() => {
                  if (!onPrefetchQuestion) return;
                  if (hoverPrefetchTimerRef.current) clearTimeout(hoverPrefetchTimerRef.current);
                  hoverPrefetchTimerRef.current = setTimeout(() => {
                    onPrefetchQuestion(item.question);
                  }, 160);
                }}
                onMouseLeave={() => {
                  if (hoverPrefetchTimerRef.current) {
                    clearTimeout(hoverPrefetchTimerRef.current);
                    hoverPrefetchTimerRef.current = null;
                  }
                }}
                data-tip={
                  isMainLoading
                    ? 'Click to switch & answer this question next'
                    : 'Click to answer this question next'
                }
              >
                <div className="suggest-q-top">
                  <span className={`suggest-tag-badge ${getTagClassName(item.tag)}`}>
                    {item.tag}
                  </span>
                  <span className="suggest-ask-cue">Answer →</span>
                </div>
                <span className="suggest-q-text">{item.question}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ─── Footer Tip (shown when suggestions are visible) ──── */}
      {suggestions.length > 0 && (
        <div className="suggest-dock-footer">
          <span>Click any question to answer it next</span>
        </div>
      )}
    </aside>
  );
}
