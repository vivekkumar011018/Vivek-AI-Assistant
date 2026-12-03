import { useEffect, useRef, useState } from 'react';
import AVATAR_DATA_URL from '../assets/avatar';
import { EAR_TRIGGER_MODES } from '../ai';
import MarkdownMessage from './MarkdownMessage';
import AudioWaveform from './AudioWaveform';
import SpokenProgressBar from './SpokenProgressBar';
import { isWindowsPlatform, modShortcut, ctrlShortcut } from '../utils/platform';
import { EAR_SOURCE_MODES, getEarSourceMeta, getNextEarSourceMode } from '../utils/earControls';
import LightboxModal from './LightboxModal';
import { getRetryCapability } from '../utils/chatRetry';
import { formatResponseSeconds } from '../utils/timeFormat';

export default function GazeTeleprompter({
  qaTurns,
  activeTurnIndex,
  activeTurn,
  isLoading,
  activeAssistantId = null,
  isEarListening,
  earStatus,
  earSourceMode = 'system',
  earTriggerMode = 'smart',
  targetApp = 'all',
  runningApps = [],
  activeModeObj,
  activeLatencyObj,
  gazeFontSize,
  gazeAutoScroll,
  gazeManualPaused,
  gazeHoverPaused,
  speedLabel,
  earError,
  captureError,
  copiedMsgIdx,
  screenshots,
  partialCaption = null,
  latestTranscriptEntry = null,
  ignoredSpeechNotice = null,
  spokenProgress = null,
  rescueCue = null,
  isCandidateSpeaking = false,
  onToggleCheckpoint,
  onDismissRescue,
  input,
  inputRef,
  gazeViewportRef,
  activeImageModal,
  copyStatus,
  onStepTurn,
  onToggleEar,
  onEarSourceChange,
  onTargetAppChange,
  onRefreshApps,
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
  onRetryTurn,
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
  const activeSourceObj = getEarSourceMeta(earSourceMode);
  const isSystemBased = earSourceMode === 'system' || earSourceMode === 'dual';
  const appOptions = [
    { value: 'all', label: 'All System Audio' },
    { value: 'Microsoft Teams', label: 'Microsoft Teams' },
    { value: 'Google Chrome', label: 'Google Chrome (Meet)' },
    { value: 'zoom.us', label: 'Zoom' },
    ...(runningApps || [])
      .filter((a) => !['all', 'Microsoft Teams', 'Google Chrome', 'zoom.us'].includes(a.name))
      .slice(0, 6)
      .map((a) => ({ value: a.name, label: a.name })),
  ];

  const liveCaptionText = partialCaption?.text || latestTranscriptEntry?.text || '';
  const liveCaptionSpeaker = partialCaption?.text
    ? 'LIVE'
    : latestTranscriptEntry?.speaker === 'you'
    ? 'YOU'
    : 'INTERVIEWER';

  const isTurnGenerating =
    isLoading &&
    Boolean(
      activeTurn?.answerMsg?.id && activeAssistantId
        ? activeTurn.answerMsg.id === activeAssistantId
        : activeTurnIndex === qaTurns.length - 1
    );
  const gazeRetryCap = activeTurn?.questionMsg
    ? getRetryCapability(activeTurn.questionMsg, false)
    : { allowed: false, reason: 'No question to retry' };
  const gazeNeedsRetry =
    Boolean(activeTurn?.questionMsg) &&
    !isLoading &&
    (!activeTurn?.answerMsg?.text?.trim() || Boolean(activeTurn?.answerMsg?.isError));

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
            className={`gaze-pill-btn gaze-pill-voice-status ${isEarListening ? 'gaze-pill-ear-on' : ''} ${earStatus === 'speaking' ? 'gaze-pill-ear-speaking' : ''}`}
            onClick={onToggleEar}
            data-tip={isEarListening ? `Stop Voice / Meeting Ear (${modShortcut('E')})` : `Start Voice / Meeting Ear (${modShortcut('E')})`}
          >
            <span className={`gaze-ear-dot ${isEarListening ? 'gaze-ear-dot-on' : ''} ${earStatus === 'speaking' ? 'gaze-ear-dot-speaking' : ''}`} />
            <span>
              {earStatus === 'generating'
                ? (isLoading ? 'Answering' : earTriggerMode === 'smart' ? 'Scanning' : 'Answering')
                : earStatus === 'speaking'
                ? `${activeSourceObj.icon} Hearing`
                : isEarListening
                ? `${activeSourceObj.icon} Listening`
                : `${activeSourceObj.icon} Voice`}
            </span>
          </button>

          {onEarSourceChange && (
            <button
              type="button"
              className="gaze-pill-btn gaze-track-cycle-btn"
              onClick={() => onEarSourceChange(getNextEarSourceMode(earSourceMode))}
              data-tip={`Audio Track: ${activeSourceObj.label} — click to switch (Meeting / Dual / Mic)`}
            >
              {activeSourceObj.shortLabel}
            </button>
          )}
        </div>

        <div className="gaze-controls-right" ref={moreMenuRef}>
          {typeof activeTurn?.answerMsg?.ttftMs === 'number' && Number.isFinite(activeTurn.answerMsg.ttftMs) && (
            <span className="ttft-badge" data-tip="Time to first token">
              {formatResponseSeconds(activeTurn.answerMsg.ttftMs)}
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
            onClick={() => {
              if (!showMoreMenu) onRefreshApps?.();
              setShowMoreMenu((p) => !p);
            }}
            data-tip="Voice Track, Mode, Speed & Scroll options"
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
              {onEarSourceChange && (
                <div className="gaze-more-section">
                  <span className="gaze-more-label">Voice Track</span>
                  <div className="gaze-more-pills">
                    {EAR_SOURCE_MODES.map((src) => (
                      <button
                        key={src.id}
                        type="button"
                        className={`gaze-more-chip ${earSourceMode === src.id ? 'gaze-more-chip-active' : ''}`}
                        onClick={() => onEarSourceChange(src.id)}
                        data-tip={src.desc}
                      >
                        {src.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {isSystemBased && !isWindowsPlatform() && onTargetAppChange && (
                <div className="gaze-more-section">
                  <span className="gaze-more-label">App Filter</span>
                  <select
                    className="gaze-more-select"
                    value={targetApp}
                    onChange={(e) => onTargetAppChange(e.target.value)}
                  >
                    {appOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <button type="button" className="gaze-more-row" onClick={onCycleGazeSpeed}>
                <span>Scroll Speed</span>
                <strong>{speedLabel}</strong>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ─── Live Voice Status + Rolling Caption Strip ────────────── */}
      {isEarListening && (activeTurn || liveCaptionText || ignoredSpeechNotice) && (
        <div className={`gaze-live-caption-strip ${earStatus === 'speaking' ? 'gaze-live-speaking' : ''}`}>
          <AudioWaveform earStatus={earStatus} />
          {ignoredSpeechNotice && earStatus !== 'speaking' && !isLoading ? (
            <span className="gaze-caption-text gaze-caption-ignored">
              🔇 Ignored non-question: &ldquo;{ignoredSpeechNotice}&rdquo;
            </span>
          ) : liveCaptionText ? (
            <>
              <span className={`gaze-caption-tag ${liveCaptionSpeaker === 'YOU' ? 'caption-tag-you' : ''}`}>
                {liveCaptionSpeaker}
              </span>
              <span className="gaze-caption-text">{liveCaptionText}</span>
            </>
          ) : (
            <span className="gaze-caption-text gaze-caption-idle">
              {earStatus === 'generating'
                ? (isLoading ? 'Answering spoken question...' : 'Checking if question...')
                : earStatus === 'speaking'
                ? `Hearing voice (${activeSourceObj.shortLabel})...`
                : `Listening (${activeSourceObj.label} · ${activeTriggerObj.label.replace(/^[^\s]+\s/, '')})`}
            </span>
          )}
          {(earStatus === 'speaking' || latestTranscriptEntry) && (
            <button
              type="button"
              className="gaze-caption-answer-btn"
              onClick={earStatus === 'speaking' ? onManualSendEar : onAnswerLatestTranscript}
              disabled={isLoading}
              data-tip={`Answer active speech now (${modShortcut('↵')})`}
            >
              ⚡ Answer
            </button>
          )}
        </div>
      )}

      {/* ─── Compact Permission / Capture Warnings ───────────── */}
      {(earError || captureError) && (
        <div className="gaze-error-strip">
          <span>⚠️ {earError || captureError}</span>
          <div className="gaze-error-actions">
            <button
              type="button"
              className="btn-fix-permission"
              onClick={() =>
                earError && earSourceMode === 'mic'
                  ? window.ghostly?.openMicPermissionSettings?.()
                  : window.ghostly?.openScreenPermissionSettings?.()
              }
            >
              Open Settings
            </button>
            <button type="button" className="gaze-ctrl-btn" onClick={onDismissErrors}>
              ✕
            </button>
          </div>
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
                <AudioWaveform earStatus={earStatus} />
                <span className="gaze-empty-text">
                  {earStatus === 'generating'
                    ? (isLoading ? 'Answering spoken question...' : 'Checking if question...')
                    : earStatus === 'speaking'
                    ? `Hearing (${activeSourceObj.shortLabel})...`
                    : `Listening (${targetApp === 'all' ? activeSourceObj.shortLabel : targetApp} · ${activeTriggerObj.label.replace(/^[^\s]+\s/, '')})`}
                </span>
                {(earStatus === 'speaking' || latestTranscriptEntry) && (
                  <button
                    type="button"
                    className="gaze-caption-answer-btn"
                    onClick={earStatus === 'speaking' ? onManualSendEar : onAnswerLatestTranscript}
                    disabled={isLoading}
                    data-tip={`Answer active speech now (${modShortcut('↵')})`}
                  >
                    ⚡ Answer
                  </button>
                )}
              </div>
            ) : (
              <p className="gaze-empty-text">
                <strong>Camera-Gaze Teleprompter</strong> — Aligned under your webcam
              </p>
            )}
            <div className="gaze-empty-actions">
              <button type="button" className="starter-chip starter-chip-ear" onClick={onToggleEar}>
                {isEarListening ? '🛑 Stop Voice' : `${activeSourceObj.icon} Listen (${activeSourceObj.shortLabel})`}
              </button>
              <button type="button" className="starter-chip" onClick={onCaptureScreen}>
                📸 Capture Screen
              </button>
            </div>
            {onEarSourceChange && (
              <div className="gaze-empty-voice-tracks" role="group" aria-label="Voice audio track">
                {EAR_SOURCE_MODES.map((src) => (
                  <button
                    key={src.id}
                    type="button"
                    className={`gaze-more-chip ${earSourceMode === src.id ? 'gaze-more-chip-active' : ''}`}
                    onClick={() => onEarSourceChange(src.id)}
                    data-tip={src.desc}
                  >
                    {src.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="gaze-cue-card">
            {activeTurn.questionMsg && (
              <div className="gaze-question-row" data-tip={activeTurn.questionMsg.text}>
                {onRetryTurn && (
                  <button
                    type="button"
                    className={`gaze-retry-btn ${isTurnGenerating ? 'question-retry-spinning' : ''} ${
                      gazeNeedsRetry && gazeRetryCap.allowed ? 'question-retry-needed' : ''
                    }`}
                    onClick={() => onRetryTurn(activeTurn.questionMsg)}
                    disabled={isLoading || !gazeRetryCap.allowed}
                    data-tip={
                      isTurnGenerating
                        ? 'Retrying question...'
                        : gazeRetryCap.allowed
                        ? 'Retry this question (call AI again)'
                        : gazeRetryCap.reason
                    }
                    aria-label="Retry this question"
                  >
                    <svg
                      className="question-retry-icon"
                      viewBox="0 0 16 16"
                      width="11"
                      height="11"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M13.5 8a5.5 5.5 0 1 1-1.38-3.65" />
                      <polyline points="13.5 2.5 13.5 5.5 10.5 5.5" />
                    </svg>
                  </button>
                )}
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
                  {!isTurnGenerating && !activeTurn.answerMsg?.isError && activeTurnIndex === qaTurns.length - 1 && (
                    <SpokenProgressBar
                      compact
                      progress={spokenProgress}
                      rescueCue={rescueCue}
                      isCandidateSpeaking={isCandidateSpeaking}
                      onToggleCheckpoint={onToggleCheckpoint}
                      onDismissRescue={onDismissRescue}
                    />
                  )}
                  <MarkdownMessage
                    content={activeTurn.answerMsg.text}
                    spokenProgress={
                      !isTurnGenerating && activeTurnIndex === qaTurns.length - 1 ? spokenProgress : null
                    }
                    rescueTargetId={
                      !isTurnGenerating && activeTurnIndex === qaTurns.length - 1
                        ? rescueCue?.targetCheckpointId || null
                        : null
                    }
                  />
                  {isTurnGenerating && (
                    <span className="streaming-cursor" />
                  )}
                </>
              ) : isTurnGenerating ? (
                <div className="thinking-loader">
                  <img src={AVATAR_DATA_URL} alt="Vivek AI" className="thinking-avatar-img" />
                  <span className="thinking-dot" />
                  <span className="thinking-dot" />
                  <span className="thinking-dot" />
                  <span className="thinking-label">Streaming...</span>
                </div>
              ) : (
                <div className="missing-answer-placeholder">
                  No answer returned. Click the Retry icon on the left of your question to call AI again.
                </div>
              )}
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
            className={`gaze-ctrl-btn gaze-mini-voice-btn ${isEarListening ? 'gaze-mini-voice-active' : ''} ${earStatus === 'speaking' ? 'gaze-mini-voice-speaking' : ''}`}
            onClick={onToggleEar}
            data-tip={isEarListening ? `Stop Voice / Meeting Ear (${modShortcut('E')})` : `Start Voice (${activeSourceObj.shortLabel} · ${modShortcut('E')})`}
            aria-label={isEarListening ? 'Stop voice listening' : 'Start voice listening'}
          >
            {isEarListening ? '🛑' : earSourceMode === 'mic' ? '🎙️' : '🔊'}
          </button>
          <button
            type="button"
            className="gaze-ctrl-btn"
            onClick={onCaptureScreen}
            data-tip={`Capture screen & attach so you can add a query (${modShortcut('S')})`}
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
            placeholder={screenshots.length > 0 ? 'Add query for capture (or Enter / ⚡Solve)...' : 'Follow-up...'}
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
