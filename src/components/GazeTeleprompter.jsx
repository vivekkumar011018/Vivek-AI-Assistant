import { useEffect, useRef, useState } from 'react';
import AVATAR_DATA_URL from '../assets/avatar';
import { EAR_TRIGGER_MODES } from '../ai';
import MarkdownMessage from './MarkdownMessage';
import { modShortcut, ctrlShortcut } from '../utils/platform';
import LightboxModal from './LightboxModal';

export default function GazeTeleprompter({
  qaTurns,
  activeTurnIndex,
  activeTurn,
  isLoading,
  isEarListening,
  earStatus,
  earTriggerMode = 'smart',
  targetApp,
  activeModeObj,
  activeLatencyObj,
  autoSnapSolve,
  gazeFontSize,
  gazeAutoScroll,
  gazeManualPaused,
  gazeHoverPaused,
  speedLabel,
  earError,
  captureError,
  waveBars,
  copiedMsgIdx,
  screenshots,
  partialCaption = null,
  latestTranscriptEntry = null,
  input,
  inputRef,
  gazeViewportRef,
  activeImageModal,
  copyStatus,
  onStepTurn,
  onToggleEar,
  onManualSendEar,
  onAnswerLatestTranscript,
  onCycleMode,
  onCycleLatency,
  onCycleEarTriggerMode,
  onToggleGazeScroll,
  onCycleGazeSpeed,
  onStepGazeFont,
  onHoverPauseChange,
  onWheelPause,
  onDismissErrors,
  onCaptureScreen,
  onOpenLightbox,
  onCloseLightbox,
  onPrevLightbox,
  onNextLightbox,
  onToggleStitched,
  onOpenExternally,
  onCopyImage,
  onFollowUp,
  onCopyMessage,
  onSolveQueuedSnaps,
  onClearSnaps,
  onInputChange,
  onKeyDown,
  onInputPaste,
  onSend,
}) {
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef(null);

  useEffect(() => {
    if (!showMoreMenu) return;
    const handleOutside = (e) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target)) {
        setShowMoreMenu(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [showMoreMenu]);

  const isScrollActivelyMoving = gazeAutoScroll && !gazeManualPaused && !gazeHoverPaused;
  const canGoOlder = activeTurnIndex > 0;
  const canGoNewer = activeTurnIndex < qaTurns.length - 1;
  const activeTriggerObj = EAR_TRIGGER_MODES.find((m) => m.id === earTriggerMode) || EAR_TRIGGER_MODES[0];

  const liveCaptionText = partialCaption?.text || latestTranscriptEntry?.text || '';
  const liveCaptionSpeaker = partialCaption?.text
    ? 'LIVE'
    : latestTranscriptEntry?.speaker === 'you'
    ? 'YOU'
    : 'INTERVIEWER';

  return (
    <div className="chat-container chat-container-gaze">
      {/* ─── Minimal Teleprompter Controls Strip ──────────────── */}
      <div className="gaze-controls-bar">
        <div className="gaze-controls-left">
          {qaTurns.length > 1 && (
            <div className="gaze-turn-nav" data-tip={`Switch Q&A turns (${ctrlShortcut('←')} / ${ctrlShortcut('→')})`}>
              <button
                type="button"
                className="gaze-ctrl-btn"
                onClick={() => onStepTurn(1)}
                disabled={!canGoOlder}
                data-tip={`Previous Q&A (${ctrlShortcut('←')})`}
              >
                ‹
              </button>
              <span className="gaze-turn-counter">
                {activeTurnIndex + 1}/{qaTurns.length}
              </span>
              <button
                type="button"
                className="gaze-ctrl-btn"
                onClick={() => onStepTurn(-1)}
                disabled={!canGoNewer}
                data-tip={`Next Q&A (${ctrlShortcut('→')})`}
              >
                ›
              </button>
            </div>
          )}

          <button
            type="button"
            className={`gaze-pill-btn ${isEarListening ? 'gaze-pill-ear-on' : ''} ${earStatus === 'speaking' ? 'gaze-pill-ear-speaking' : ''}`}
            onClick={onToggleEar}
            data-tip={isEarListening ? `Stop Meeting Ear (${modShortcut('E')})` : `Start Meeting Ear (${modShortcut('E')})`}
          >
            <span className={`gaze-ear-dot ${isEarListening ? 'gaze-ear-dot-on' : ''} ${earStatus === 'speaking' ? 'gaze-ear-dot-speaking' : ''}`} />
            {earStatus === 'generating'
              ? 'Answering...'
              : earStatus === 'speaking'
              ? 'Hearing'
              : isEarListening
              ? 'Ear ON'
              : 'Ear'}
          </button>

          {isEarListening && (earStatus === 'speaking' || latestTranscriptEntry) && (
            <button
              type="button"
              className="gaze-pill-btn gaze-pill-instant"
              onClick={earStatus === 'speaking' ? onManualSendEar : onAnswerLatestTranscript}
              data-tip={`Answer active speech now (${modShortcut('↵')})`}
            >
              ⚡ Now
            </button>
          )}
        </div>

        <div className="gaze-controls-right" ref={moreMenuRef}>
          {activeTurn?.answerMsg?.ttftMs !== undefined && (
            <span className="ttft-badge" data-tip="Time to first token">
              {activeTurn.answerMsg.ttftMs}ms
            </span>
          )}

          <button
            type="button"
            className={`gaze-pill-btn ${isScrollActivelyMoving ? 'gaze-pill-active' : ''}`}
            onClick={onToggleGazeScroll}
            data-tip={`Toggle auto-scroll (Remote: ${ctrlShortcut('↑/↓')})`}
          >
            {gazeManualPaused ? '▶ Resume' : gazeAutoScroll ? (gazeHoverPaused ? '⏸ Hover' : '⏬ Scroll') : '⏸ Static'}
          </button>

          <div className="gaze-font-group">
            <button
              type="button"
              className="gaze-ctrl-btn"
              onClick={() => onStepGazeFont(-1)}
              disabled={gazeFontSize === 'sm'}
              data-tip="Smaller text"
            >
              A-
            </button>
            <button
              type="button"
              className="gaze-ctrl-btn"
              onClick={() => onStepGazeFont(1)}
              disabled={gazeFontSize === 'lg'}
              data-tip="Larger text"
            >
              A+
            </button>
          </div>

          <button
            type="button"
            className={`gaze-pill-btn ${showMoreMenu ? 'gaze-pill-active' : ''}`}
            onClick={() => setShowMoreMenu((p) => !p)}
            data-tip="Mode, Speed & Scroll options"
          >
            ⋯
          </button>

          {showMoreMenu && (
            <div className="gaze-more-popover">
              <button type="button" className="gaze-more-row" onClick={onCycleMode}>
                <span>Mode</span>
                <strong>{activeModeObj.label}</strong>
              </button>
              <button type="button" className="gaze-more-row" onClick={onCycleLatency}>
                <span>AI Speed</span>
                <strong>{activeLatencyObj.shortLabel}</strong>
              </button>
              <button type="button" className="gaze-more-row" onClick={onCycleEarTriggerMode}>
                <span>Reply Mode</span>
                <strong>{activeTriggerObj.label}</strong>
              </button>
              <button type="button" className="gaze-more-row" onClick={onCycleGazeSpeed}>
                <span>Scroll Speed</span>
                <strong>{speedLabel}</strong>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ─── Live Rolling Caption Strip ─────────────────────────── */}
      {isEarListening && liveCaptionText && (
        <div className="gaze-live-caption-strip">
          <span className={`gaze-caption-tag ${liveCaptionSpeaker === 'YOU' ? 'caption-tag-you' : ''}`}>
            {liveCaptionSpeaker}
          </span>
          <span className="gaze-caption-text">{liveCaptionText}</span>
          <button
            type="button"
            className="gaze-caption-answer-btn"
            onClick={earStatus === 'speaking' ? onManualSendEar : onAnswerLatestTranscript}
            disabled={isLoading}
            data-tip={`Answer this live question now (${modShortcut('↵')})`}
          >
            ⚡ Answer
          </button>
        </div>
      )}

      {/* ─── Compact Permission / Capture Warnings ───────────── */}
      {(earError || captureError) && (
        <div className="gaze-error-strip">
          <span>⚠️ {earError || captureError}</span>
          <button type="button" className="gaze-ctrl-btn" onClick={onDismissErrors}>
            ✕
          </button>
        </div>
      )}

      {/* ─── Teleprompter Reading Viewport ────────────────────── */}
      <div
        ref={gazeViewportRef}
        className={`gaze-viewport gaze-font-${gazeFontSize}`}
        onMouseEnter={() => onHoverPauseChange(true)}
        onMouseLeave={() => onHoverPauseChange(false)}
        onWheel={onWheelPause}
      >
        {!activeTurn ? (
          <div className="gaze-empty-state">
            {isEarListening ? (
              <div className="gaze-ear-listening-row">
                <div className="ear-waveform">{waveBars}</div>
                <span className="gaze-empty-text">
                  {earStatus === 'speaking'
                    ? 'Hearing speaker...'
                    : `Listening (${targetApp === 'all' ? 'Meeting Audio' : targetApp} · ${activeTriggerObj.label.replace(/^[^\s]+\s/, '')})`}
                </span>
              </div>
            ) : (
              <p className="gaze-empty-text">
                <strong>Camera-Gaze Teleprompter</strong> — Top-center cue card aligned under your webcam
              </p>
            )}
            <div className="gaze-empty-actions">
              <button type="button" className="starter-chip starter-chip-ear" onClick={onToggleEar}>
                {isEarListening ? '🛑 Stop Ear' : '🔊 Start Ear'}
              </button>
              <button type="button" className="starter-chip" onClick={onCaptureScreen}>
                📸 Capture Screen
              </button>
            </div>
          </div>
        ) : (
          <div className="gaze-cue-card">
            {activeTurn.questionMsg && (
              <div className="gaze-question-row" data-tip={activeTurn.questionMsg.text}>
                <span className="gaze-question-text">{activeTurn.questionMsg.text}</span>
                {(activeTurn.questionMsg.screenshots?.length > 0 || activeTurn.questionMsg.screenshot) && (
                  <button
                    type="button"
                    className="gaze-snap-badge"
                    onClick={() =>
                      onOpenLightbox(
                        activeTurn.questionMsg.screenshots?.length
                          ? activeTurn.questionMsg.screenshots
                          : [activeTurn.questionMsg.screenshot],
                        0
                      )
                    }
                    data-tip="Inspect captured screen"
                  >
                    📸 View
                  </button>
                )}
              </div>
            )}

            <div className={`gaze-answer-body ${activeTurn.answerMsg?.isError ? 'gaze-answer-error' : ''}`}>
              {activeTurn.answerMsg?.text ? (
                <>
                  <MarkdownMessage content={activeTurn.answerMsg.text} />
                  {isLoading && activeTurnIndex === qaTurns.length - 1 && (
                    <span className="streaming-cursor" />
                  )}
                </>
              ) : isLoading ? (
                <div className="thinking-loader">
                  <img src={AVATAR_DATA_URL} alt="Vivek AI" className="thinking-avatar-img" />
                  <span className="thinking-dot" />
                  <span className="thinking-dot" />
                  <span className="thinking-dot" />
                  <span className="thinking-label">Streaming...</span>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* ─── Slim Teleprompter Action & Quick-Ask Dock ─────────── */}
      <div className="gaze-dock">
        {activeTurn?.answerMsg?.text && !isLoading && (
          <div className="gaze-quick-chips">
            <button
              type="button"
              className="gaze-chip-btn"
              onClick={() => onFollowUp('Make that answer shorter—give me just 2 ultra-crisp spoken sentences.')}
              data-tip={`Shorter (${ctrlShortcut('1')})`}
            >
              ✂️ Shorter
            </button>
            <button
              type="button"
              className="gaze-chip-btn"
              onClick={() => onFollowUp('Go deeper on internals, edge cases, and senior-level trade-offs.')}
              data-tip={`Deeper (${ctrlShortcut('2')})`}
            >
              🔍 Deeper
            </button>
            <button
              type="button"
              className="gaze-chip-btn"
              onClick={() => onFollowUp('Give a clean, minimal code example illustrating this.')}
              data-tip={`Code (${ctrlShortcut('3')})`}
            >
              💻 Code
            </button>
            <button
              type="button"
              className="gaze-chip-btn"
              onClick={() => onCopyMessage(activeTurn.answerMsg.text, 'gaze')}
              data-tip="Copy answer"
            >
              {copiedMsgIdx === 'gaze' ? '✓' : '📋'}
            </button>
          </div>
        )}

        <div className="gaze-mini-ask">
          <button
            type="button"
            className="gaze-ctrl-btn"
            onClick={onCaptureScreen}
            data-tip={autoSnapSolve ? `Snap & Auto-Solve (${modShortcut('S')})` : `Capture Screen (${modShortcut('S')})`}
          >
            📸
          </button>
          {screenshots.length > 0 && (
            <div className="gaze-multi-snap-pill">
              <span
                className="gaze-multi-count"
                onClick={() => onOpenLightbox(screenshots.map((s) => s.dataUrl), screenshots.length - 1)}
              >
                {screenshots.length} snap{screenshots.length > 1 ? 's' : ''}
              </span>
              <button
                type="button"
                className="gaze-multi-solve"
                onClick={onSolveQueuedSnaps}
                disabled={isLoading}
              >
                ⚡Solve
              </button>
              <button
                type="button"
                className="gaze-multi-clear"
                onClick={onClearSnaps}
              >
                ✕
              </button>
            </div>
          )}
          <input
            ref={inputRef}
            type="text"
            className="gaze-mini-input"
            value={input}
            onChange={onInputChange}
            onKeyDown={onKeyDown}
            onPaste={onInputPaste}
            placeholder="Follow-up..."
            disabled={isLoading}
          />
          <button
            type="button"
            className="gaze-mini-send"
            onClick={onSend}
            disabled={!isLoading && !input.trim() && screenshots.length === 0}
            data-tip={isLoading ? 'Stop' : 'Send (Enter)'}
          >
            {isLoading ? '⏹' : '↑'}
          </button>
        </div>
      </div>

      <LightboxModal
        modalState={activeImageModal}
        copyStatus={copyStatus}
        onClose={onCloseLightbox}
        onPrevFrame={onPrevLightbox}
        onNextFrame={onNextLightbox}
        onToggleStitched={onToggleStitched}
        onOpenExternally={onOpenExternally}
        onCopyImage={onCopyImage}
      />
    </div>
  );
}
