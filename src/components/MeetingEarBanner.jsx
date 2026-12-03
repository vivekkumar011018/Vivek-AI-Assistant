import { useEffect, useRef, useState } from 'react';
import { EAR_TRIGGER_MODES } from '../ai';
import LiveTranscriptPanel from './LiveTranscriptPanel';
import AudioWaveform from './AudioWaveform';
import { isWindowsPlatform, modShortcut } from '../utils/platform';

const PINNED_APPS = [
  { value: 'all', label: 'All System Audio' },
  { value: 'Microsoft Teams', label: 'Microsoft Teams' },
  { value: 'Google Chrome', label: 'Google Chrome (Meet)' },
  { value: 'zoom.us', label: 'Zoom' },
  { value: 'Brave Browser', label: 'Brave Browser' },
  { value: 'Safari', label: 'Safari' },
  { value: 'Arc', label: 'Arc' },
];

export default function MeetingEarBanner({
  isListening,
  earStatus,
  earSourceMode,
  earTriggerMode = 'smart',
  targetApp,
  runningApps,
  latencyMode,
  transcriptEntries = [],
  partialCaption = null,
  isLoading = false,
  onAnswerNow,
  onStopEar,
  onSourceChange,
  onTriggerModeChange,
  onTargetAppChange,
  onRefreshApps,
  onAnswerTranscriptEntry,
  onClearTranscript,
}) {
  const [showConfigMenu, setShowConfigMenu] = useState(false);
  const configRef = useRef(null);

  useEffect(() => {
    if (!showConfigMenu) return;
    const handleOutside = (e) => {
      if (configRef.current && !configRef.current.contains(e.target)) {
        setShowConfigMenu(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setShowConfigMenu(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [showConfigMenu]);

  if (!isListening) return null;

  const pinnedNames = PINNED_APPS.map((p) => p.value);
  const appOptions = [
    ...PINNED_APPS,
    ...(runningApps || [])
      .filter((a) => !pinnedNames.includes(a.name))
      .slice(0, 8)
      .map((a) => ({ value: a.name, label: a.name })),
  ];

  const isSystemBased = earSourceMode === 'system' || earSourceMode === 'dual';
  const sourceLabel = earSourceMode === 'dual' ? 'Dual' : earSourceMode === 'system' ? 'Meeting' : 'Mic';
  const triggerObj = EAR_TRIGGER_MODES.find((m) => m.id === earTriggerMode) || EAR_TRIGGER_MODES[0];

  return (
    <div className={`live-ear-banner ${earStatus === 'speaking' ? 'live-ear-speaking' : ''}`}>
      <div className="live-ear-header">
        <div className="live-ear-status">
          <span className={`live-ear-pulse ${earStatus === 'speaking' ? 'pulse-active' : ''}`} />
          <AudioWaveform earStatus={earStatus} />
          <span className="live-ear-badge">
            {earStatus === 'generating'
              ? 'Answering...'
              : earStatus === 'speaking'
              ? `Hearing (${latencyMode === 'instant' ? '0.8s' : latencyMode === 'balanced' ? '1.4s' : '2.2s'} hold)`
              : 'Listening'}
          </span>
        </div>

        <div className="live-ear-controls" ref={configRef}>
          <button
            type="button"
            className={`ear-config-trigger ${showConfigMenu ? 'ear-config-trigger-open' : ''}`}
            onClick={() => {
              if (!showConfigMenu) onRefreshApps();
              setShowConfigMenu((p) => !p);
            }}
            data-tip="Configure Audio Track, App Isolation & Reply Mode"
          >
            <span>{sourceLabel} · {triggerObj.label.replace(/^[^\s]+\s/, '')}</span>
            <span className="ear-caret">{showConfigMenu ? '▴' : '▾'}</span>
          </button>

          <button
            type="button"
            className="live-ear-btn-instant"
            onClick={onAnswerNow}
            data-tip={`Answer active speech or last question immediately (${modShortcut('↵')})`}
          >
            ⚡ Answer
          </button>

          <button
            type="button"
            className="live-ear-close-btn"
            onClick={onStopEar}
            data-tip={`Stop Meeting Ear (${modShortcut('E')})`}
          >
            ✕
          </button>

          {showConfigMenu && (
            <div className="ear-config-popover">
              <div className="ear-popover-section">
                <span className="ear-popover-label">Audio Track</span>
                <div className="ear-source-pills">
                  <button
                    type="button"
                    className={`ear-source-pill ${earSourceMode === 'system' ? 'ear-source-pill-active' : ''}`}
                    onClick={() => onSourceChange('system')}
                    data-tip="Teams / Meet system audio only"
                  >
                    🔊 Meeting
                  </button>
                  <button
                    type="button"
                    className={`ear-source-pill ${earSourceMode === 'dual' ? 'ear-source-pill-active' : ''}`}
                    onClick={() => onSourceChange('dual')}
                    data-tip="Dual Track: System [Interviewer] + Your Mic [You]"
                  >
                    🔊+🎙️ Dual
                  </button>
                  <button
                    type="button"
                    className={`ear-source-pill ${earSourceMode === 'mic' ? 'ear-source-pill-active' : ''}`}
                    onClick={() => onSourceChange('mic')}
                    data-tip="Microphone input only"
                  >
                    🎙️ Mic
                  </button>
                </div>
              </div>

              <div className="ear-popover-section">
                <span className="ear-popover-label">Reply Mode</span>
                <div className="ear-source-pills">
                  {EAR_TRIGGER_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`ear-source-pill ${earTriggerMode === m.id ? 'ear-trigger-pill-active' : ''}`}
                      onClick={() => onTriggerModeChange?.(m.id)}
                      data-tip={m.desc}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {isSystemBased && !isWindowsPlatform() && (
                <div className="ear-popover-section">
                  <span className="ear-popover-label">App Filter</span>
                  <div className="ear-app-chip-list">
                    {appOptions.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`ear-app-option ${targetApp === opt.value ? 'ear-app-option-active' : ''}`}
                        onClick={() => onTargetAppChange(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <LiveTranscriptPanel
        entries={transcriptEntries}
        partialCaption={partialCaption}
        isLoading={isLoading}
        onAnswerEntry={onAnswerTranscriptEntry}
        onClear={onClearTranscript}
      />
    </div>
  );
}
