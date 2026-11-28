import { useEffect, useRef, useState } from 'react';

export default function LiveTranscriptPanel({
  entries = [],
  partialCaption = null,
  isLoading = false,
  onAnswerEntry,
  onClear,
}) {
  const [selectedId, setSelectedId] = useState(null);
  const stripRef = useRef(null);
  const dragStateRef = useRef({ active: false, startX: 0, scrollLeft: 0, moved: false });

  // Auto-scroll horizontally to the latest spoken card / live stream
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' });
  }, [entries.length, partialCaption?.text]);

  if (entries.length === 0 && !partialCaption?.text) {
    return null;
  }

  const isContinuingExisting =
    Boolean(partialCaption?.text) &&
    Boolean(partialCaption?.continueEntryId) &&
    entries.some((e) => e.id === partialCaption.continueEntryId);

  const handleStepScroll = (dir) => {
    const el = stripRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 260, behavior: 'smooth' });
  };

  const handleMouseDown = (e) => {
    const el = stripRef.current;
    if (!el || e.button !== 0) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      scrollLeft: el.scrollLeft,
      moved: false,
    };
  };

  const handleMouseMove = (e) => {
    const st = dragStateRef.current;
    const el = stripRef.current;
    if (!st.active || !el) return;
    const dx = e.clientX - st.startX;
    if (Math.abs(dx) > 6) {
      st.moved = true;
      el.scrollLeft = st.scrollLeft - dx;
    }
  };

  const handleMouseUpOrLeave = () => {
    dragStateRef.current.active = false;
  };

  const handleCardClick = (entry, combinedText) => {
    if (dragStateRef.current.moved) {
      dragStateRef.current.moved = false;
      return;
    }
    if (entry.speaker === 'you' || isLoading) return;
    setSelectedId(entry.id);
    onAnswerEntry?.({ ...entry, text: combinedText });
  };

  return (
    <div className="live-transcript-panel">
      <div className="live-transcript-bar">
        <div className="live-transcript-title-row">
          <span className="live-transcript-heading">Interviewer</span>
          {entries.length > 0 && (
            <span className="live-transcript-count">{entries.length}</span>
          )}
          {(entries.length > 1 || (entries.length >= 1 && partialCaption?.text && !isContinuingExisting)) && (
            <span className="live-transcript-swipe-hint">swipe ↔</span>
          )}
        </div>

        <div className="live-transcript-bar-actions">
          {(entries.length > 1 || (entries.length >= 1 && partialCaption?.text && !isContinuingExisting)) && (
            <div className="transcript-nav-arrows">
              <button
                type="button"
                className="transcript-arrow-btn"
                onClick={() => handleStepScroll(-1)}
                data-tip="Previous question (swipe left)"
              >
                ‹
              </button>
              <button
                type="button"
                className="transcript-arrow-btn"
                onClick={() => handleStepScroll(1)}
                data-tip="Next question (swipe right)"
              >
                ›
              </button>
            </div>
          )}

          {entries.length > 0 && (
            <button
              type="button"
              className="live-transcript-clear"
              onClick={() => {
                setSelectedId(null);
                onClear?.();
              }}
              data-tip="Clear questions"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div
        className="live-transcript-hstrip"
        ref={stripRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUpOrLeave}
        onMouseLeave={handleMouseUpOrLeave}
      >
        {entries.map((entry) => {
          const isYou = entry.speaker === 'you';
          const isSelected = selectedId === entry.id;
          const isStreamingHere = isContinuingExisting && partialCaption.continueEntryId === entry.id;
          const displayText = isStreamingHere
            ? `${entry.text} ${partialCaption.text}`
            : entry.text;

          return (
            <button
              key={entry.id}
              type="button"
              className={`transcript-hcard ${
                isYou ? 'transcript-hcard-you' : 'transcript-hcard-interviewer'
              } ${isStreamingHere ? 'transcript-hcard-live' : ''} ${
                isSelected ? 'transcript-hcard-selected' : ''
              }`}
              onClick={() => handleCardClick(entry, displayText)}
              disabled={isYou}
              data-tip={isYou ? entry.text : `Click to answer: "${displayText}"`}
            >
              <div className="transcript-hcard-top">
                <span
                  className={`transcript-speaker-badge ${
                    isYou ? 'speaker-you' : isStreamingHere ? 'speaker-live' : 'speaker-interviewer'
                  }`}
                >
                  {isYou ? 'You' : isStreamingHere ? 'Interviewer · Live' : 'Interviewer'}
                </span>
                {entry.isSmallTalk && !isStreamingHere ? (
                  <span className="transcript-tag-muted">chat</span>
                ) : !isYou ? (
                  <span className="transcript-click-cue">
                    {isStreamingHere ? 'Writing...' : isSelected && isLoading ? 'Answering...' : '⚡ Answer'}
                  </span>
                ) : null}
              </div>
              <span className={`transcript-hcard-text ${isStreamingHere ? 'transcript-live-text' : ''}`}>
                {displayText}
                {isStreamingHere && <span className="streaming-cursor" />}
              </span>
            </button>
          );
        })}

        {partialCaption?.text && !isContinuingExisting && (
          <button
            type="button"
            className="transcript-hcard transcript-hcard-interviewer transcript-hcard-live"
            onClick={() => {
              if (!isLoading) {
                onAnswerEntry?.({ id: partialCaption.utteranceId, speaker: 'interviewer', text: partialCaption.text });
              }
            }}
            data-tip={`Live: "${partialCaption.text}" — Click to answer now`}
          >
            <div className="transcript-hcard-top">
              <span className="transcript-speaker-badge speaker-live">Interviewer · Live</span>
              <span className="transcript-click-cue">Writing...</span>
            </div>
            <span className="transcript-hcard-text transcript-live-text">
              {partialCaption.text}
              <span className="streaming-cursor" />
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
