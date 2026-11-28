export default function LightboxModal({
  modalState,
  copyStatus,
  onClose,
  onPrevFrame,
  onNextFrame,
  onToggleStitched,
  onOpenExternally,
  onCopyImage,
}) {
  if (!modalState) return null;

  const imgs = modalState.images || [];
  const currentImg =
    modalState.showStitched && modalState.stitchedUrl
      ? modalState.stitchedUrl
      : imgs[modalState.index] || imgs[0];
  const isMulti = imgs.length > 1;

  return (
    <div className="lightbox-backdrop" onClick={onClose}>
      <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-toolbar">
          <div className="lightbox-title-row">
            <span className="lightbox-title">
              {modalState.showStitched
                ? `🧩 Stitched View (${imgs.length} parts)`
                : isMulti
                ? `📸 Part ${modalState.index + 1} / ${imgs.length}`
                : '📸 Full Screen Capture'}
            </span>
            {isMulti && !modalState.showStitched && (
              <div className="lightbox-nav-pills">
                <button
                  type="button"
                  className="lightbox-nav-btn"
                  onClick={onPrevFrame}
                  data-tip="Previous frame (←)"
                >
                  ‹
                </button>
                <button
                  type="button"
                  className="lightbox-nav-btn"
                  onClick={onNextFrame}
                  data-tip="Next frame (→)"
                >
                  ›
                </button>
              </div>
            )}
          </div>
          <div className="lightbox-actions">
            {isMulti && (
              <button
                type="button"
                className={`lightbox-action-btn ${modalState.showStitched ? 'lightbox-action-active' : ''}`}
                onClick={onToggleStitched}
                data-tip="Combine all scrolled frames into one vertical view"
              >
                {modalState.showStitched ? '🖼️ Frames' : '🧩 Stitch All'}
              </button>
            )}
            <button
              type="button"
              className="lightbox-action-btn"
              onClick={() => onOpenExternally(currentImg)}
              data-tip="Open in system image viewer"
            >
              🖥️ Preview
            </button>
            <button
              type="button"
              className="lightbox-action-btn"
              onClick={() => onCopyImage(currentImg)}
              data-tip="Copy image to clipboard"
            >
              {copyStatus || '📋 Copy'}
            </button>
            <button
              type="button"
              className="lightbox-close-btn"
              onClick={onClose}
              data-tip="Close (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="lightbox-image-scroll">
          <img
            src={currentImg}
            alt="Full screen capture"
            className={`lightbox-img ${modalState.showStitched ? 'lightbox-img-stitched' : ''}`}
          />
        </div>
      </div>
    </div>
  );
}
