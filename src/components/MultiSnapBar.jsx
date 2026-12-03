export default function MultiSnapBar({
  screenshots,
  maxSnaps,
  isLoading,
  onSnapNext,
  onSolveAll,
  onClearAll,
  onOpenLightbox,
  onMoveSnap,
  onRemoveSnap,
}) {
  if (!screenshots || screenshots.length === 0) return null;

  return (
    <div className="multi-snap-bar">
      <div className="multi-snap-header">
        <span className="multi-snap-title">
          📸 {screenshots.length} {screenshots.length > 1 ? 'Scrolled Screens Stacked' : 'Screen Captured'}
        </span>
        <div className="multi-snap-actions">
          {screenshots.length < maxSnaps && (
            <button
              type="button"
              className="snap-bar-btn"
              onClick={onSnapNext}
              disabled={isLoading}
              data-tip="Scroll down & capture next section (adds Part #2, #3...)"
            >
              + Snap Next
            </button>
          )}
          <button
            type="button"
            className="snap-bar-btn snap-bar-solve"
            onClick={onSolveAll}
            disabled={isLoading}
            data-tip={
              screenshots.length > 1
                ? `Stitch & solve all ${screenshots.length} parts together`
                : 'Analyze & solve capture'
            }
          >
            ⚡ Solve{screenshots.length > 1 ? ` All (${screenshots.length})` : ''}
          </button>
          <button
            type="button"
            className="snap-bar-btn snap-bar-clear"
            onClick={onClearAll}
            disabled={isLoading}
            data-tip="Discard all attached captures"
          >
            Clear
          </button>
        </div>
      </div>

      <div className="multi-snap-hint">
        Optional: add a query in the box below, then press <strong>Enter</strong>, <strong>↑ Send</strong>, or <strong>⚡ Solve</strong>.
      </div>

      <div className="multi-snap-strip">
        {screenshots.map((snap, idx) => (
          <div key={snap.id} className="snap-thumb-card">
            <div
              className="snap-thumb-img-wrap"
              onClick={() => onOpenLightbox(screenshots.map((s) => s.dataUrl), idx)}
              data-tip={`Click to inspect Part #${idx + 1}`}
            >
              <img src={snap.dataUrl} alt={`Capture part ${idx + 1}`} />
              <span className="snap-num-badge">#{idx + 1}</span>
            </div>
            {screenshots.length > 1 && (
              <div className="snap-reorder-row">
                <button
                  type="button"
                  className="snap-order-btn"
                  onClick={() => onMoveSnap(idx, -1)}
                  disabled={idx === 0}
                  data-tip="Move earlier"
                >
                  ‹
                </button>
                <button
                  type="button"
                  className="snap-order-btn"
                  onClick={() => onMoveSnap(idx, 1)}
                  disabled={idx === screenshots.length - 1}
                  data-tip="Move later"
                >
                  ›
                </button>
              </div>
            )}
            <button
              type="button"
              className="snap-card-remove"
              onClick={() => onRemoveSnap(snap.id)}
              data-tip={`Remove Part #${idx + 1}`}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
