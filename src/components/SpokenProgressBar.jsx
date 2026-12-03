import { memo } from 'react';

function SpokenProgressBar({
  progress = null,
  rescueCue = null,
  isCandidateSpeaking = false,
  compact = false,
  onToggleCheckpoint,
  onDismissRescue,
}) {
  if (!progress || progress.totalCount === 0) return null;

  const { checkpoints = [], coveredCount = 0, totalCount = 0, progressPct = 0 } = progress;

  return (
    <div className={`spoken-progress-wrap ${compact ? 'spoken-progress-compact' : ''}`}>
      <div className="spoken-progress-header">
        <div className="spoken-progress-meta">
          <span className={`spoken-live-dot ${isCandidateSpeaking ? 'spoken-live-dot-active' : ''}`} />
          <span className="spoken-progress-title">
            {isCandidateSpeaking
              ? 'Tracking your answer...'
              : coveredCount === totalCount
              ? 'All points covered'
              : `Spoken ${coveredCount}/${totalCount}`}
          </span>
          <span className="spoken-progress-pct">{progressPct}%</span>
        </div>

        <div className="spoken-progress-track" aria-label={`Spoken coverage ${progressPct}%`}>
          <div
            className={`spoken-progress-fill ${coveredCount === totalCount ? 'spoken-progress-fill-done' : ''}`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Glanceable clickable checkpoints */}
      <div className="spoken-checkpoints-row">
        {checkpoints.map((cp) => (
          <button
            key={cp.id}
            type="button"
            className={`spoken-cp-chip spoken-cp-${cp.status} ${
              rescueCue?.targetCheckpointId === cp.id ? 'spoken-cp-rescue-target' : ''
            }`}
            onClick={() => onToggleCheckpoint?.(cp.id)}
            data-tip={`${cp.status === 'covered' ? 'Covered' : cp.status === 'partial' ? 'In progress' : 'Not yet mentioned'} · Click to toggle: ${cp.cleanText}`}
          >
            <span className="spoken-cp-icon" aria-hidden="true">
              {cp.status === 'covered' ? '✓' : cp.status === 'partial' ? '◐' : '○'}
            </span>
            <span className="spoken-cp-label">{cp.label}</span>
          </button>
        ))}
      </div>

      {/* Pause-triggered Whisper Rescue Cue */}
      {rescueCue && (
        <div className={`rescue-cue-pill rescue-cue-${rescueCue.type}`} role="status" aria-live="polite">
          <span className="rescue-cue-badge" aria-hidden="true">
            {rescueCue.type === 'complete' ? '✅' : rescueCue.type === 'critical' ? '⚡' : '💡'}
          </span>
          <div className="rescue-cue-copy">
            <span className="rescue-cue-headline">{rescueCue.headline}</span>
            {rescueCue.detail && <span className="rescue-cue-detail">{rescueCue.detail}</span>}
          </div>
          {rescueCue.targetCheckpointId && (
            <button
              type="button"
              className="rescue-cue-action"
              onClick={() => onToggleCheckpoint?.(rescueCue.targetCheckpointId)}
              data-tip="Mark this point as covered"
            >
              ✓ Done
            </button>
          )}
          {onDismissRescue && (
            <button
              type="button"
              className="rescue-cue-dismiss"
              onClick={onDismissRescue}
              aria-label="Dismiss cue"
            >
              ✕
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(SpokenProgressBar);
