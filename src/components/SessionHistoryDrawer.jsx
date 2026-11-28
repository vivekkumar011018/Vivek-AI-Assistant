import { useState, useEffect } from 'react';

function SessionHistoryDrawerPanel({
  sessions,
  activeSessionId,
  hasMessages,
  exportStatus,
  onExportMarkdown,
  onNewSession,
  onRestoreSession,
  onDeleteSession,
  onDeleteAllSessions,
}) {
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  useEffect(() => {
    if (!confirmClearAll) return;
    const timer = setTimeout(() => setConfirmClearAll(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmClearAll]);

  return (
    <div className="history-drawer">
      <div className="history-drawer-header">
        <span className="history-drawer-title">🗂️ Saved Sessions</span>
        <div className="history-drawer-btns">
          {confirmClearAll && sessions.length > 0 ? (
            <>
              <button
                type="button"
                className="history-action-btn history-clear-confirm-btn"
                onClick={() => {
                  setConfirmClearAll(false);
                  onDeleteAllSessions?.();
                }}
                data-tip="Permanently delete all saved sessions"
              >
                ✓ Delete All ({sessions.length})
              </button>
              <button
                type="button"
                className="history-action-btn"
                onClick={() => setConfirmClearAll(false)}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              {hasMessages && (
                <button type="button" className="history-action-btn" onClick={onExportMarkdown}>
                  {exportStatus || '📥 Export .md'}
                </button>
              )}
              {sessions.length > 0 && onDeleteAllSessions && (
                <button
                  type="button"
                  className="history-action-btn history-clear-btn"
                  onClick={() => setConfirmClearAll(true)}
                  data-tip="Delete all saved sessions"
                >
                  🗑 Clear All
                </button>
              )}
              <button
                type="button"
                className="history-action-btn history-new-btn"
                onClick={onNewSession}
              >
                + New Chat
              </button>
            </>
          )}
        </div>
      </div>

      {sessions.length === 0 ? (
        <div className="history-empty">No saved sessions yet. Ask a question to auto-save!</div>
      ) : (
        <div className="history-list">
          {sessions.map((s) => (
            <div
              key={s.id}
              className={`history-item ${s.id === activeSessionId ? 'history-item-active' : ''}`}
              onClick={() => onRestoreSession(s)}
            >
              <div className="history-item-main">
                <span className="history-item-title">{s.title}</span>
                <span className="history-item-meta">
                  {s.dateLabel} · {s.updatedAt} · {s.messages?.length || 0} msgs
                </span>
              </div>
              <button
                type="button"
                className="history-del-btn"
                onClick={(e) => onDeleteSession(e, s.id)}
                data-tip="Delete session"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function SessionHistoryDrawer({
  isOpen,
  sessions,
  activeSessionId,
  hasMessages,
  exportStatus,
  onExportMarkdown,
  onNewSession,
  onRestoreSession,
  onDeleteSession,
  onDeleteAllSessions,
}) {
  if (!isOpen) return null;

  return (
    <SessionHistoryDrawerPanel
      sessions={sessions}
      activeSessionId={activeSessionId}
      hasMessages={hasMessages}
      exportStatus={exportStatus}
      onExportMarkdown={onExportMarkdown}
      onNewSession={onNewSession}
      onRestoreSession={onRestoreSession}
      onDeleteSession={onDeleteSession}
      onDeleteAllSessions={onDeleteAllSessions}
    />
  );
}
