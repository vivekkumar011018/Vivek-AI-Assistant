import meetingEar from '../services/meetingEar';
import AVATAR_DATA_URL from '../assets/avatar';
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  sendMessage,
  sendWithScreenshot,
  sendAudioTurn,
  transcribeLiveSnippet,
  answerFromTranscript,
  recordSpokenCandidateContext,
  parseSmartAudioOutput,
  resetChat,
  getActiveModelInfo,
  abortActiveGeneration,
  warmupProviderConnection,
  INTERVIEW_MODES,
  LATENCY_PROFILES,
  EAR_TRIGGER_MODES,
} from '../ai';
import MarkdownMessage from './MarkdownMessage';
import LightboxModal from './LightboxModal';
import MultiSnapBar from './MultiSnapBar';
import MeetingEarBanner from './MeetingEarBanner';
import SessionHistoryDrawer from './SessionHistoryDrawer';
import GazeTeleprompter from './GazeTeleprompter';
import { copyTextSafely } from '../utils/clipboard';
import { modShortcut, ctrlShortcut } from '../utils/platform';
import {
  compressScreenshotForAI,
  areScreenshotsIdentical,
  stitchScreenshotsVertically,
} from '../utils/screenStitcher';

const SESSIONS_STORAGE_KEY = 'vivek_ai_sessions_v1';
const GAZE_FONT_STORAGE_KEY = 'vivek_ai_gaze_font_v1';
const GAZE_SCROLL_STORAGE_KEY = 'vivek_ai_gaze_autoscroll_v1';
const GAZE_SPEED_STORAGE_KEY = 'vivek_ai_gaze_speed_v1';
const MAX_SAVED_SESSIONS = 20;
const MAX_MULTI_SNAPS = 6;
const MAX_TRANSCRIPT_ENTRIES = 30;

const GAZE_SPEED_MAP = {
  slow: { label: '0.7x', pxPerSec: 16, next: 'normal' },
  normal: { label: '1x', pxPerSec: 26, next: 'fast' },
  fast: { label: '1.4x', pxPerSec: 40, next: 'slow' },
};

const GAZE_FONT_ORDER = ['sm', 'md', 'lg'];

const FOLLOWUP_PROMPTS = {
  shorter: 'Make that answer shorter—give me just 2 ultra-crisp spoken sentences.',
  deeper: 'Go deeper on internals, edge cases, and senior-level trade-offs.',
  code: 'Give a clean, minimal code example illustrating this.',
};

function loadSavedSessions() {
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveSessionsList(sessions) {
  try {
    localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(sessions.slice(0, MAX_SAVED_SESSIONS)));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function readLocalPref(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    return val !== null ? JSON.parse(val) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalPref(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage errors
  }
}

function formatTranscriptWindow(entries, limit = 6) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  return entries
    .slice(-limit)
    .map((e) => `${e.speaker === 'you' ? '[You]' : '[Interviewer]'}: ${e.text}`)
    .join('\n');
}

export default function ChatView({
  isReady,
  interviewMode = 'quick',
  onModeChange,
  latencyMode = 'instant',
  onLatencyModeChange,
  earTriggerMode = 'smart',
  onEarTriggerModeChange,
  autoSnapSolve = false,
  onAutoSnapChange,
  hasResumeContext = false,
  onOpenSettings,
  isGazeMode = false,
  onToggleGazeMode,
}) {
  const [sessionId, setSessionId] = useState(() => `sess-${Date.now()}`);
  const [sessions, setSessions] = useState(() => loadSavedSessions());
  const [showHistory, setShowHistory] = useState(false);
  const [showQuickMenu, setShowQuickMenu] = useState(false);

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [screenshots, setScreenshots] = useState([]);
  const [snapNotice, setSnapNotice] = useState(null);
  const [captureError, setCaptureError] = useState(null);
  const [activeImageModal, setActiveImageModal] = useState(null);
  const [copyStatus, setCopyStatus] = useState(null);
  const [exportStatus, setExportStatus] = useState(null);
  const [copiedMsgIdx, setCopiedMsgIdx] = useState(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [isEarListening, setIsEarListening] = useState(false);
  const [earStatus, setEarStatus] = useState('idle');
  const [earSourceMode, setEarSourceMode] = useState('system');
  const [targetApp, setTargetApp] = useState('all');
  const [runningApps, setRunningApps] = useState([]);
  const [earDetail, setEarDetail] = useState('');
  const [audioVolume, setAudioVolume] = useState(0);
  const [earError, setEarError] = useState(null);

  // ─── Live Rolling Transcript State ────────────────────────────────
  const [transcriptEntries, setTranscriptEntries] = useState([]);
  const [partialCaption, setPartialCaption] = useState(null); // { utteranceId, seq, text }

  // ─── Teleprompter / Camera-Gaze State ─────────────────────────────
  const [gazeFontSize, setGazeFontSize] = useState(() => readLocalPref(GAZE_FONT_STORAGE_KEY, 'md'));
  const [gazeAutoScroll, setGazeAutoScroll] = useState(() => readLocalPref(GAZE_SCROLL_STORAGE_KEY, true));
  const [gazeSpeed, setGazeSpeed] = useState(() => readLocalPref(GAZE_SPEED_STORAGE_KEY, 'normal'));
  const [gazeTurnBackOffset, setGazeTurnBackOffset] = useState(0);
  const [gazeHoverPaused, setGazeHoverPaused] = useState(false);
  const [gazeManualPaused, setGazeManualPaused] = useState(false);

  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const gazeViewportRef = useRef(null);
  const gazeScrollAccRef = useRef(0);
  const gazeGraceUntilRef = useRef(0);
  const inputRef = useRef(null);
  const isAutoScrollRef = useRef(true);
  const isReadyRef = useRef(isReady);
  const isLoadingRef = useRef(isLoading);
  const isGazeModeRef = useRef(isGazeMode);
  const isEarListeningRef = useRef(isEarListening);
  const autoSnapRef = useRef(autoSnapSolve);
  const screenshotsRef = useRef(screenshots);
  const snapNoticeTimerRef = useRef(null);
  const interviewModeRef = useRef(interviewMode);
  const earTriggerModeRef = useRef(earTriggerMode);
  const transcriptEntriesRef = useRef(transcriptEntries);
  const partialSeqLockRef = useRef({ utteranceId: null, seq: 0 });
  const partialAbortRef = useRef(null);
  const utteranceContinueRef = useRef(new Map());
  const finalizedUtterancesRef = useRef(new Set());
  const onOpenSettingsRef = useRef(onOpenSettings);
  const quickMenuRef = useRef(null);

  useEffect(() => {
    isReadyRef.current = isReady;
  }, [isReady]);

  useEffect(() => {
    isLoadingRef.current = isLoading;
  }, [isLoading]);

  useEffect(() => {
    isGazeModeRef.current = isGazeMode;
  }, [isGazeMode]);

  useEffect(() => {
    isEarListeningRef.current = isEarListening;
  }, [isEarListening]);

  useEffect(() => {
    autoSnapRef.current = autoSnapSolve;
  }, [autoSnapSolve]);

  useEffect(() => {
    screenshotsRef.current = screenshots;
  }, [screenshots]);

  useEffect(() => {
    interviewModeRef.current = interviewMode;
  }, [interviewMode]);

  useEffect(() => {
    earTriggerModeRef.current = earTriggerMode;
  }, [earTriggerMode]);

  useEffect(() => {
    transcriptEntriesRef.current = transcriptEntries;
  }, [transcriptEntries]);

  useEffect(() => {
    onOpenSettingsRef.current = onOpenSettings;
  }, [onOpenSettings]);

  const resolveContinuationTarget = useCallback((utteranceId) => {
    if (utteranceId && utteranceContinueRef.current.has(utteranceId)) {
      return utteranceContinueRef.current.get(utteranceId);
    }
    const latestInterviewer = [...(transcriptEntriesRef.current || [])]
      .reverse()
      .find((item) => item.speaker === 'interviewer');
    if (
      latestInterviewer &&
      !latestInterviewer.answered &&
      latestInterviewer.id !== utteranceId &&
      Date.now() - (latestInterviewer.updatedAtMs || 0) < 25000
    ) {
      const target = { targetId: latestInterviewer.id, baseText: latestInterviewer.text };
      if (utteranceId) {
        utteranceContinueRef.current.set(utteranceId, target);
      }
      return target;
    }
    if (utteranceId) {
      utteranceContinueRef.current.set(utteranceId, null);
    }
    return null;
  }, []);

  const markTranscriptAnswered = useCallback((entryId) => {
    if (!entryId) return;
    setTranscriptEntries((prev) => {
      const next = prev.map((item) => (item.id === entryId ? { ...item, answered: true } : item));
      transcriptEntriesRef.current = next;
      return next;
    });
  }, []);

  const appendTranscriptEntry = useCallback(
    (speaker, text, { id = null, isSmallTalk = false, answered = false } = {}) => {
      const clean = (text || '').trim();
      if (!clean) return null;

      const cont = speaker === 'interviewer' && id ? resolveContinuationTarget(id) : null;
      const targetId = cont?.targetId || id || `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const combinedText = cont?.baseText ? `${cont.baseText} ${clean}`.trim() : clean;
      const nowMs = Date.now();

      const entry = {
        id: targetId,
        speaker, // 'interviewer' | 'you'
        text: combinedText,
        isSmallTalk,
        answered,
        updatedAtMs: nowMs,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      };

      setTranscriptEntries((prev) => {
        const existingIdx = prev.findIndex((item) => item.id === targetId);
        const next =
          existingIdx >= 0
            ? prev.map((item, idx) =>
                idx === existingIdx
                  ? {
                      ...item,
                      text: combinedText,
                      isSmallTalk,
                      answered: item.answered || answered,
                      updatedAtMs: nowMs,
                    }
                  : item
              )
            : [...prev, entry].slice(-MAX_TRANSCRIPT_ENTRIES);
        transcriptEntriesRef.current = next;
        return next;
      });
      return targetId;
    },
    [resolveContinuationTarget]
  );

  // Group conversation into Q&A turns for Teleprompter navigation
  const qaTurns = useMemo(() => {
    const turns = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role === 'user') {
        const nextMsg = messages[i + 1];
        if (nextMsg && nextMsg.role === 'assistant') {
          turns.push({ id: m.id || `turn-${i}`, questionMsg: m, answerMsg: nextMsg });
          i++;
        } else {
          turns.push({ id: m.id || `turn-${i}`, questionMsg: m, answerMsg: null });
        }
      } else {
        turns.push({ id: m.id || `turn-${i}`, questionMsg: null, answerMsg: m });
      }
    }
    return turns;
  }, [messages]);

  const qaTurnCountRef = useRef(0);
  useEffect(() => {
    qaTurnCountRef.current = qaTurns.length;
  }, [qaTurns.length]);

  const activeTurnIndex = Math.max(0, qaTurns.length - 1 - gazeTurnBackOffset);
  const activeTurn = qaTurns[activeTurnIndex] || null;
  const activeTurnId = activeTurn?.id || null;

  // Reset turn pointer & teleprompter scroll position whenever a brand new Q&A arrives
  const prevTurnCountRef = useRef(0);
  useEffect(() => {
    if (qaTurns.length !== prevTurnCountRef.current) {
      prevTurnCountRef.current = qaTurns.length;
      setGazeTurnBackOffset(0);
      setGazeManualPaused(false);
      gazeGraceUntilRef.current = performance.now() + 950;
      gazeScrollAccRef.current = 0;
      if (gazeViewportRef.current) {
        gazeViewportRef.current.scrollTop = 0;
      }
    }
  }, [qaTurns.length]);

  useEffect(() => {
    if (!isGazeMode) return;
    gazeScrollAccRef.current = 0;
    gazeGraceUntilRef.current = performance.now() + 850;
    setGazeManualPaused(false);
    if (gazeViewportRef.current) {
      gazeViewportRef.current.scrollTop = 0;
    }
  }, [isGazeMode, activeTurnId]);

  // Smooth requestAnimationFrame teleprompter auto-scroll
  useEffect(() => {
    if (!isGazeMode || !gazeAutoScroll || gazeHoverPaused || gazeManualPaused) return;
    if (!activeTurn?.answerMsg?.text) return;

    let rafId = null;
    let lastTs = performance.now();

    const step = (now) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;

      const el = gazeViewportRef.current;
      if (el && now >= gazeGraceUntilRef.current) {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll > 4 && el.scrollTop < maxScroll - 1) {
          const speedCfg = GAZE_SPEED_MAP[gazeSpeed] || GAZE_SPEED_MAP.normal;
          gazeScrollAccRef.current += speedCfg.pxPerSec * dt;
          if (gazeScrollAccRef.current >= 1) {
            const wholePx = Math.floor(gazeScrollAccRef.current);
            gazeScrollAccRef.current -= wholePx;
            el.scrollTop = Math.min(maxScroll, el.scrollTop + wholePx);
          }
        }
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isGazeMode, gazeAutoScroll, gazeHoverPaused, gazeManualPaused, gazeSpeed, activeTurn?.answerMsg?.text]);

  // Auto-save current session to localStorage whenever messages settle
  useEffect(() => {
    if (messages.length === 0 || isLoading) return;
    const validMsgs = messages.filter((m) => m.text && m.text.trim());
    if (validMsgs.length === 0) return;

    const firstUserMsg = validMsgs.find((m) => m.role === 'user')?.text || 'Interview Session';
    const title = firstUserMsg
      .replace(/^🎙️\s*/, '')
      .replace(/^🔊\s*/, '')
      .replace(/^["“]|["”]$/g, '')
      .slice(0, 48);

    const compactMsgs = validMsgs.map((m) => {
      const shotCount = m.screenshots?.length || (m.screenshot ? 1 : 0);
      return {
        id: m.id,
        role: m.role,
        text: m.text,
        hadScreenshot: shotCount > 0 || !!m.hadScreenshot,
        screenshotCount: shotCount || m.screenshotCount || 0,
        model: m.model,
        ttftMs: m.ttftMs,
        timestamp: m.timestamp,
        isAudio: m.isAudio,
        isError: m.isError,
      };
    });

    setSessions((prev) => {
      const existingIdx = prev.findIndex((s) => s.id === sessionId);
      const entry = {
        id: sessionId,
        title: title || 'Interview Session',
        mode: interviewModeRef.current,
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        dateLabel: new Date().toLocaleDateString([], { month: 'short', day: 'numeric' }),
        messages: compactMsgs,
      };
      const updated =
        existingIdx >= 0
          ? [entry, ...prev.filter((s) => s.id !== sessionId)]
          : [entry, ...prev];
      saveSessionsList(updated);
      return updated.slice(0, MAX_SAVED_SESSIONS);
    });
  }, [messages, isLoading, sessionId]);

  useEffect(() => {
    if (!isGazeMode && isAutoScrollRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isLoading, isGazeMode]);

  const handleScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    isAutoScrollRef.current = isAtBottom;
    setShowScrollBottom(!isAtBottom);
  };

  const scrollToBottom = () => {
    isAutoScrollRef.current = true;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setShowScrollBottom(false);
  };

  const executeSend = useCallback(async (userText, capturedInput) => {
    const rawList = Array.isArray(capturedInput) ? capturedInput : capturedInput ? [capturedInput] : [];
    const screenshotUrls = rawList
      .map((item) => (typeof item === 'string' ? item : item?.dataUrl))
      .filter(Boolean);
    const hasShots = screenshotUrls.length > 0;

    const textToSend =
      userText ||
      (screenshotUrls.length > 1
        ? `Analyze & solve all ${screenshotUrls.length} scrolled screen captures in sequence.`
        : hasShots
        ? 'Analyze & solve what is shown on my screen.'
        : '');
    if (!textToSend && !hasShots) return;

    const userMsg = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      text: textToSend,
      screenshot: screenshotUrls[0] || null,
      screenshots: screenshotUrls,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const assistantId = `ast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    setMessages((prev) => [
      ...prev,
      userMsg,
      {
        id: assistantId,
        role: 'assistant',
        text: '',
        model: getActiveModelInfo().shortName,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);

    setInput('');
    if (inputRef.current) {
      inputRef.current.style.height = 'auto';
    }
    setScreenshots([]);
    setSnapNotice(null);
    setIsLoading(true);
    setShowHistory(false);
    isAutoScrollRef.current = true;

    const handleMeta = (meta) => {
      if (meta?.ttftMs !== undefined) {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, ttftMs: meta.ttftMs } : m))
        );
      }
    };

    try {
      if (hasShots) {
        const fastPayloadUrls = await Promise.all(
          screenshotUrls.map((url) => compressScreenshotForAI(url))
        );
        let fullText = '';
        await sendWithScreenshot(
          userText || '',
          fastPayloadUrls,
          (chunk) => {
            fullText += chunk;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, text: fullText } : m))
            );
          },
          handleMeta
        );
      } else {
        let fullText = '';
        await sendMessage(
          textToSend,
          (chunk) => {
            fullText += chunk;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, text: fullText } : m))
            );
          },
          handleMeta
        );
      }
    } catch (err) {
      if (err?.name === 'AbortError' || (err?.message || '').toLowerCase().includes('aborted')) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId && !m.text
              ? { ...m, text: '⏹ Stopped.' }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, text: `❌ Error: ${err.message}`, isError: true }
              : m
          )
        );
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  const executeTranscriptAnswer = useCallback(async (questionText) => {
    const cleanQuestion = (questionText || '').trim();
    if (!cleanQuestion || !isReadyRef.current || isLoadingRef.current) return;

    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const msgId = `tr-ans-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const userId = `${msgId}-user`;
    const assistantId = `${msgId}-assistant`;

    setMessages((prev) => [
      ...prev,
      {
        id: userId,
        role: 'user',
        text: `🔊 "${cleanQuestion}"`,
        isAudio: true,
        timestamp,
      },
      {
        id: assistantId,
        role: 'assistant',
        text: '',
        model: getActiveModelInfo().shortName,
        timestamp,
      },
    ]);

    setIsLoading(true);
    setShowHistory(false);
    isAutoScrollRef.current = true;

    const handleMeta = (meta) => {
      if (meta?.ttftMs !== undefined) {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, ttftMs: meta.ttftMs } : m))
        );
      }
    };

    try {
      const ctx = formatTranscriptWindow(transcriptEntriesRef.current, 6);
      let fullText = '';
      await answerFromTranscript(
        cleanQuestion,
        ctx,
        (chunk) => {
          fullText += chunk;
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, text: fullText } : m))
          );
        },
        handleMeta
      );
    } catch (err) {
      if (err?.name === 'AbortError' || (err?.message || '').toLowerCase().includes('aborted')) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId && !m.text
              ? { ...m, text: '⏹ Stopped.' }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, text: `❌ Error: ${err.message}`, isError: true }
              : m
          )
        );
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  const executeAudioSend = useCallback(async ({ utteranceId, base64, mimeType, sourceMode = 'system', targetApp: srcApp = 'all' }) => {
    const entryId = utteranceId || `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (utteranceId) {
      finalizedUtterancesRef.current.add(utteranceId);
    }

    const clearMatchingPartial = () => {
      if (!utteranceId) return;
      setPartialCaption((prev) => (prev?.utteranceId === utteranceId ? null : prev));
    };

    if (!isReadyRef.current) {
      clearMatchingPartial();
      onOpenSettingsRef.current?.();
      return;
    }

    const activeTriggerMode = earTriggerModeRef.current || 'smart';

    // Manual Mode: transcribe full utterance into Interviewer strip without auto-answering
    if (activeTriggerMode === 'manual') {
      const caption = await transcribeLiveSnippet(base64, mimeType);
      if (!caption.isSilence && caption.text) {
        appendTranscriptEntry('interviewer', caption.text, { id: entryId, isSmallTalk: false });
      }
      clearMatchingPartial();
      return;
    }

    const srcIcon = sourceMode === 'system' ? '🔊' : '🎙️';
    const srcTag = sourceMode === 'system' ? (srcApp && srcApp !== 'all' ? `[${srcApp}]` : '[Meeting]') : '';
    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const msgId = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const userId = `${msgId}-user`;
    const assistantId = `${msgId}-assistant`;

    setMessages((prev) => [
      ...prev,
      {
        id: userId,
        role: 'user',
        text: `${srcIcon} ${srcTag ? srcTag + ' ' : ''}Hearing question...`,
        isAudio: true,
        timestamp,
      },
      {
        id: assistantId,
        role: 'assistant',
        text: '',
        model: getActiveModelInfo().shortName,
        timestamp,
      },
    ]);

    setIsLoading(true);
    setShowHistory(false);
    isAutoScrollRef.current = true;

    const handleMeta = (meta) => {
      if (meta?.ttftMs !== undefined) {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, ttftMs: meta.ttftMs } : m))
        );
      }
    };

    try {
      let fullText = '';
      const transcriptContext = formatTranscriptWindow(transcriptEntriesRef.current, 6);

      await sendAudioTurn(
        base64,
        mimeType,
        (chunk) => {
          fullText += chunk;
          const parsed = parseSmartAudioOutput(fullText);
          if (parsed.isSilence) return;

          if (parsed.heard) {
            appendTranscriptEntry('interviewer', parsed.heard, {
              id: entryId,
              isSmallTalk: parsed.isSmallTalk,
            });
            clearMatchingPartial();
          }

          setMessages((prev) =>
            prev.map((m) => {
              if (m.id === userId && parsed.heard) {
                return { ...m, text: `${srcIcon} ${srcTag ? srcTag + ' ' : ''}"${parsed.heard}"` };
              }
              if (m.id === assistantId && !parsed.isSmallTalk && parsed.answer) {
                return { ...m, text: parsed.answer };
              }
              return m;
            })
          );
        },
        handleMeta,
        { triggerMode: activeTriggerMode, transcriptContext }
      );

      const finalParsed = parseSmartAudioOutput(fullText);
      if (finalParsed.isSilence || !fullText.trim()) {
        setMessages((prev) => prev.filter((m) => m.id !== userId && m.id !== assistantId));
      } else if (finalParsed.isSmallTalk) {
        // Keep small talk neatly inside Interviewer strip while keeping the AI answer pane clean
        if (finalParsed.heard) {
          appendTranscriptEntry('interviewer', finalParsed.heard, { id: entryId, isSmallTalk: true });
        }
        setMessages((prev) => prev.filter((m) => m.id !== userId && m.id !== assistantId));
      } else {
        if (finalParsed.heard) {
          appendTranscriptEntry('interviewer', finalParsed.heard, { id: entryId, isSmallTalk: false, answered: true });
        }
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id === userId) {
              return {
                ...m,
                text: `${srcIcon} ${srcTag ? srcTag + ' ' : ''}${finalParsed.heard ? `"${finalParsed.heard}"` : 'Live Audio Question'}`,
              };
            }
            if (m.id === assistantId) {
              return { ...m, text: finalParsed.answer || fullText.trim() };
            }
            return m;
          })
        );
      }
    } catch (err) {
      if (err?.name === 'AbortError' || (err?.message || '').toLowerCase().includes('aborted')) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId && !m.text
              ? { ...m, text: '⏹ Stopped.' }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, text: `❌ Error: ${err.message}`, isError: true }
              : m
          )
        );
      }
    } finally {
      clearMatchingPartial();
      setIsLoading(false);
    }
  }, [appendTranscriptEntry]);

  const refreshRunningApps = useCallback(async () => {
    const apps = await meetingEar.listAudioApps();
    if (Array.isArray(apps)) {
      setRunningApps(apps);
    }
  }, []);

  const handleToggleEar = useCallback(async () => {
    if (!isReadyRef.current) {
      onOpenSettingsRef.current?.();
      return;
    }
    setEarError(null);
    warmupProviderConnection();
    const active = await meetingEar.toggle();
    if (!active) {
      setPartialCaption(null);
    }
  }, []);

  const handleEarSourceChange = async (mode) => {
    setEarSourceMode(mode);
    setEarError(null);
    await meetingEar.setSourceMode(mode);
  };

  const handleTargetAppChange = async (appName) => {
    setTargetApp(appName);
    setEarError(null);
    await meetingEar.setTargetApp(appName);
  };

  const handleAnswerNow = useCallback(async () => {
    const triggered = await meetingEar.forceTriggerNow();
    if (!triggered) {
      const latestInterviewer = [...(transcriptEntriesRef.current || [])]
        .reverse()
        .find((e) => e.speaker !== 'you');
      if (latestInterviewer) {
        markTranscriptAnswered(latestInterviewer.id);
        await executeTranscriptAnswer(latestInterviewer.text);
      }
    }
  }, [executeTranscriptAnswer, markTranscriptAnswered]);

  // Live Meeting Ear lifecycle (includes Rolling Partial Captions + Dual-Track Candidate Mic)
  useEffect(() => {
    const appsTimer = setTimeout(() => {
      refreshRunningApps();
    }, 300);

    meetingEar.onStatusChange = (status) => {
      setEarStatus(status);
      setIsEarListening(status === 'listening' || status === 'speaking' || status === 'generating');
      if (status === 'idle') {
        setPartialCaption(null);
      }
    };

    meetingEar.onStatusDetail = (detail) => {
      setEarDetail(detail || '');
    };

    meetingEar.onVolumeChange = (level) => {
      setAudioVolume(level);
    };

    meetingEar.onPartialAudioCaptured = async ({ utteranceId, seq, base64, mimeType }) => {
      if (!isReadyRef.current || finalizedUtterancesRef.current.has(utteranceId)) return;
      partialSeqLockRef.current = { utteranceId, seq };
      if (partialAbortRef.current) {
        try {
          partialAbortRef.current.abort();
        } catch {
          // ignore abort errors
        }
      }
      const controller = new AbortController();
      partialAbortRef.current = controller;
      const cont = resolveContinuationTarget(utteranceId);
      const continueEntryId = cont?.targetId || null;

      const handleStreamUpdate = (liveText) => {
        if (
          !liveText ||
          controller.signal.aborted ||
          finalizedUtterancesRef.current.has(utteranceId) ||
          partialSeqLockRef.current.utteranceId !== utteranceId ||
          partialSeqLockRef.current.seq > seq
        ) {
          return;
        }
        setPartialCaption({ utteranceId, seq, text: liveText, continueEntryId });
      };

      const res = await transcribeLiveSnippet(base64, mimeType, handleStreamUpdate, controller.signal);
      if (
        res.isSilence ||
        !res.text ||
        controller.signal.aborted ||
        finalizedUtterancesRef.current.has(utteranceId) ||
        partialSeqLockRef.current.utteranceId !== utteranceId ||
        partialSeqLockRef.current.seq > seq
      ) {
        return;
      }
      setPartialCaption({ utteranceId, seq, text: res.text, continueEntryId });
    };

    meetingEar.onAudioCaptured = async (audioPayload) => {
      await executeAudioSend(audioPayload);
    };

    meetingEar.onCandidateAudioCaptured = async ({ base64, mimeType }) => {
      if (!isReadyRef.current || !base64) return;
      const res = await transcribeLiveSnippet(base64, mimeType);
      if (!res.isSilence && res.text) {
        appendTranscriptEntry('you', res.text, { isSmallTalk: false });
        recordSpokenCandidateContext(res.text);
      }
    };

    meetingEar.onError = (err) => {
      setEarError(err);
      setTimeout(() => setEarError(null), 7000);
    };

    const unsubEar = window.ghostly?.onToggleMeetingEar?.(() => {
      handleToggleEar();
    });

    return () => {
      partialAbortRef.current?.abort();
      clearTimeout(appsTimer);
      if (typeof unsubEar === 'function') unsubEar();
      meetingEar.onPartialAudioCaptured = null;
      meetingEar.onCandidateAudioCaptured = null;
      meetingEar.stopListening();
    };
  }, [appendTranscriptEntry, executeAudioSend, handleToggleEar, refreshRunningApps, resolveContinuationTarget]);

  const showTemporarySnapNotice = useCallback((msg) => {
    setSnapNotice(msg);
    if (snapNoticeTimerRef.current) clearTimeout(snapNoticeTimerRef.current);
    snapNoticeTimerRef.current = setTimeout(() => setSnapNotice(null), 2600);
  }, []);

  const appendScreenshot = useCallback(async (dataUrl, { allowAutoSolve = true } = {}) => {
    if (!dataUrl) return;
    setCaptureError(null);

    const existing = screenshotsRef.current || [];

    if (allowAutoSolve && autoSnapRef.current && isReadyRef.current && existing.length === 0) {
      executeSend('', [dataUrl]);
      return;
    }

    if (existing.length >= MAX_MULTI_SNAPS) {
      showTemporarySnapNotice(`Max ${MAX_MULTI_SNAPS} screens reached — click Solve All or remove one.`);
      return;
    }

    if (existing.length > 0) {
      const lastUrl = existing[existing.length - 1]?.dataUrl;
      const identical = await areScreenshotsIdentical(lastUrl, dataUrl);
      if (identical) {
        showTemporarySnapNotice(`⚠️ Unchanged screen — scroll down first, then snap Part #${existing.length + 1}`);
        return;
      }
    }

    const nextList = [
      ...existing,
      { id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, dataUrl },
    ];
    screenshotsRef.current = nextList;
    setScreenshots(nextList);
    showTemporarySnapNotice(
      nextList.length === 1
        ? `📸 Part #1 added — scroll & press ${modShortcut('S')} to stack more, or ${modShortcut('↵')} to solve`
        : `✅ Part #${nextList.length} stacked — click ⚡ Solve All (${nextList.length}) or press ${modShortcut('↵')}`
    );
    inputRef.current?.focus();
  }, [executeSend, showTemporarySnapNotice]);

  const handleCaptureScreen = useCallback(async (forceAppend = false) => {
    setCaptureError(null);
    if (window.ghostly) {
      const res = await window.ghostly.captureScreen();
      let dataUrl = null;
      if (res?.success && res.dataUrl) {
        dataUrl = res.dataUrl;
      } else if (typeof res === 'string' && res.startsWith('data:')) {
        dataUrl = res;
      }

      if (dataUrl) {
        await appendScreenshot(dataUrl, { allowAutoSolve: !forceAppend });
      } else {
        setCaptureError(res?.message || 'Screen capture failed. Check Screen Recording permissions.');
      }
    }
  }, [appendScreenshot]);

  const handleSolveQueuedSnaps = useCallback(() => {
    if (isLoadingRef.current || screenshotsRef.current.length === 0) return;
    if (!isReadyRef.current) {
      onOpenSettingsRef.current?.();
      return;
    }
    executeSend(input.trim(), screenshotsRef.current);
  }, [executeSend, input]);

  const handleFollowUp = useCallback((promptText) => {
    if (isLoadingRef.current || !isReadyRef.current) return;
    executeSend(promptText, null);
  }, [executeSend]);

  // Screenshot events + Zero-Focus Global Remote Controls (scroll/solve/turn-step/followup)
  useEffect(() => {
    const unsubSnap = window.ghostly?.onScreenshotCaptured?.((dataUrl) => {
      appendScreenshot(dataUrl, { allowAutoSolve: true });
    });

    const unsubErr = window.ghostly?.onScreenshotError?.((errorMsg) => {
      setCaptureError(errorMsg);
    });

    const unsubSmartTrigger = window.ghostly?.onSmartTrigger?.(async () => {
      if (!isReadyRef.current) {
        onOpenSettingsRef.current?.();
        return;
      }
      if (screenshotsRef.current.length > 0 && !isLoadingRef.current) {
        executeSend('', screenshotsRef.current);
        return;
      }
      if (isEarListeningRef.current) {
        await handleAnswerNow();
        return;
      }
      const res = await window.ghostly?.captureScreen?.();
      if (res?.success && res.dataUrl) {
        executeSend('', [res.dataUrl]);
      } else if (res?.message) {
        setCaptureError(res.message);
      }
    });

    const unsubRemoteScroll = window.ghostly?.onRemoteScroll?.(({ delta }) => {
      const scrollStep = typeof delta === 'number' ? delta : 180;
      if (isGazeModeRef.current && gazeViewportRef.current) {
        setGazeManualPaused(true);
        gazeViewportRef.current.scrollBy({ top: scrollStep, behavior: 'smooth' });
      } else if (messagesContainerRef.current) {
        isAutoScrollRef.current = false;
        messagesContainerRef.current.scrollBy({ top: scrollStep, behavior: 'smooth' });
      }
    });

    const unsubRemoteTurn = window.ghostly?.onRemoteTurnStep?.(({ delta }) => {
      const total = qaTurnCountRef.current;
      if (total <= 1) return;
      setGazeTurnBackOffset((o) => Math.max(0, Math.min(total - 1, o + (delta || 0))));
    });

    const unsubRemoteFollowUp = window.ghostly?.onRemoteFollowUp?.((actionType) => {
      const prompt = FOLLOWUP_PROMPTS[actionType];
      if (prompt) {
        handleFollowUp(prompt);
      }
    });

    return () => {
      if (snapNoticeTimerRef.current) clearTimeout(snapNoticeTimerRef.current);
      if (typeof unsubSnap === 'function') unsubSnap();
      if (typeof unsubErr === 'function') unsubErr();
      if (typeof unsubSmartTrigger === 'function') unsubSmartTrigger();
      if (typeof unsubRemoteScroll === 'function') unsubRemoteScroll();
      if (typeof unsubRemoteTurn === 'function') unsubRemoteTurn();
      if (typeof unsubRemoteFollowUp === 'function') unsubRemoteFollowUp();
    };
  }, [appendScreenshot, executeSend, handleAnswerNow, handleFollowUp]);

  const openLightbox = useCallback((imagesInput, startIndex = 0) => {
    const imgs = (Array.isArray(imagesInput) ? imagesInput : [imagesInput]).filter(Boolean);
    if (imgs.length === 0) return;
    setActiveImageModal({
      images: imgs,
      index: Math.max(0, Math.min(imgs.length - 1, startIndex)),
      stitchedUrl: null,
      showStitched: false,
    });
  }, []);

  const handleToggleStitchedInModal = async () => {
    if (!activeImageModal || activeImageModal.images.length < 2) return;
    if (activeImageModal.showStitched) {
      setActiveImageModal((prev) => (prev ? { ...prev, showStitched: false } : null));
      return;
    }
    if (activeImageModal.stitchedUrl) {
      setActiveImageModal((prev) => (prev ? { ...prev, showStitched: true } : null));
      return;
    }
    const stitched = await stitchScreenshotsVertically(activeImageModal.images);
    if (stitched) {
      setActiveImageModal((prev) =>
        prev ? { ...prev, stitchedUrl: stitched, showStitched: true } : null
      );
    }
  };

  useEffect(() => {
    const handleKeyDownGlobal = (e) => {
      if (e.key === 'Escape') {
        if (activeImageModal) setActiveImageModal(null);
        else if (showQuickMenu) setShowQuickMenu(false);
        else if (showHistory) setShowHistory(false);
      } else if (activeImageModal && !activeImageModal.showStitched && activeImageModal.images.length > 1) {
        if (e.key === 'ArrowLeft') {
          setActiveImageModal((prev) =>
            prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null
          );
        } else if (e.key === 'ArrowRight') {
          setActiveImageModal((prev) =>
            prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null
          );
        }
      }
    };
    window.addEventListener('keydown', handleKeyDownGlobal);
    return () => window.removeEventListener('keydown', handleKeyDownGlobal);
  }, [activeImageModal, showHistory, showQuickMenu]);

  useEffect(() => {
    if (!showQuickMenu) return;
    const handleOutside = (e) => {
      if (quickMenuRef.current && !quickMenuRef.current.contains(e.target)) {
        setShowQuickMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showQuickMenu]);

  const handleInputChange = (e) => {
    setInput(e.target.value);
    if (inputRef.current && !isGazeMode) {
      inputRef.current.style.height = 'auto';
      inputRef.current.style.height = `${Math.min(inputRef.current.scrollHeight, 120)}px`;
    }
  };

  const handleInputPaste = (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          e.preventDefault();
          const reader = new FileReader();
          reader.onload = (ev) => {
            if (typeof ev.target?.result === 'string') {
              appendScreenshot(ev.target.result, { allowAutoSolve: false });
            }
          };
          reader.readAsDataURL(blob);
          return;
        }
      }
    }
  };

  const handleSend = () => {
    if (isLoading) {
      abortActiveGeneration();
      return;
    }
    const text = input.trim();
    if (!text && screenshots.length === 0) return;
    if (!isReady) {
      onOpenSettings();
      return;
    }
    executeSend(text, screenshots);
  };

  const handleRemoveSnap = (snapId) => {
    setScreenshots((prev) => prev.filter((s) => s.id !== snapId));
  };

  const handleMoveSnap = (idx, dir) => {
    setScreenshots((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isLoading) handleSend();
    }
  };

  const handleNewSession = () => {
    abortActiveGeneration();
    setMessages([]);
    setTranscriptEntries([]);
    setPartialCaption(null);
    setSessionId(`sess-${Date.now()}`);
    resetChat([]);
    setShowHistory(false);
  };

  const handleRestoreSession = (sess) => {
    abortActiveGeneration();
    setSessionId(sess.id);
    setMessages(sess.messages || []);
    setTranscriptEntries([]);
    setPartialCaption(null);
    resetChat(sess.messages || []);
    if (sess.mode && onModeChange) {
      onModeChange(sess.mode);
    }
    setShowHistory(false);
  };

  const handleDeleteSession = (e, targetId) => {
    e.stopPropagation();
    const filtered = sessions.filter((s) => s.id !== targetId);
    setSessions(filtered);
    saveSessionsList(filtered);
    if (targetId === sessionId) {
      handleNewSession();
    }
  };

  const handleDeleteAllSessions = () => {
    abortActiveGeneration();
    setSessions([]);
    saveSessionsList([]);
    setMessages([]);
    setTranscriptEntries([]);
    setPartialCaption(null);
    setSessionId(`sess-${Date.now()}`);
    resetChat([]);
  };

  const handleExportMarkdown = async () => {
    if (messages.length === 0) return;
    const md = messages
      .map((m) => `### ${m.role === 'user' ? '👤 Question' : '🤖 Vivek AI'} (${m.timestamp || ''})\n\n${m.text}`)
      .join('\n\n---\n\n');
    const transcriptAppendix =
      transcriptEntries.length > 0
        ? `\n\n---\n\n### 🎙️ Live Call Transcript\n\n` +
          transcriptEntries
            .map((t) => `- **[${t.speaker === 'you' ? 'You' : 'Interviewer'} · ${t.timestamp}]** ${t.text}`)
            .join('\n')
        : '';
    const ok = await copyTextSafely(`# Vivek AI Interview Notes\n\n${md}${transcriptAppendix}`);
    if (ok) {
      setExportStatus('✓ Copied Notes');
      setTimeout(() => setExportStatus(null), 2000);
    }
  };

  const handleCopyMessageText = async (text, idx) => {
    const ok = await copyTextSafely(text);
    if (ok) {
      setCopiedMsgIdx(idx);
      setTimeout(() => setCopiedMsgIdx(null), 1800);
    }
  };

  const handleRegenerateLast = () => {
    if (isLoading || messages.length === 0) return;
    const userMsgs = messages.filter((m) => m.role === 'user');
    if (userMsgs.length === 0) return;
    const lastUser = userMsgs[userMsgs.length - 1];

    setMessages((prev) => {
      const copy = [...prev];
      if (copy[copy.length - 1]?.role === 'assistant') {
        copy.pop();
      }
      return copy;
    });

    executeSend(lastUser.text, lastUser.screenshots?.length ? lastUser.screenshots : lastUser.screenshot);
  };

  const handleOpenExternally = async (imgData) => {
    if (window.ghostly?.openImageExternally) {
      await window.ghostly.openImageExternally(imgData);
    }
  };

  const handleCopyImage = async (imgData) => {
    if (window.ghostly?.copyImageToClipboard) {
      const ok = await window.ghostly.copyImageToClipboard(imgData);
      if (ok) {
        setCopyStatus('Copied!');
        setTimeout(() => setCopyStatus(null), 1800);
      }
    }
  };

  const handleCycleModeInGaze = () => {
    if (!onModeChange) return;
    const idx = INTERVIEW_MODES.findIndex((m) => m.id === interviewMode);
    const next = INTERVIEW_MODES[(idx + 1) % INTERVIEW_MODES.length];
    onModeChange(next.id);
  };

  const handleCycleLatencyMode = () => {
    if (!onLatencyModeChange) return;
    const idx = LATENCY_PROFILES.findIndex((p) => p.id === latencyMode);
    const next = LATENCY_PROFILES[(idx + 1) % LATENCY_PROFILES.length];
    onLatencyModeChange(next.id);
  };

  const handleCycleEarTriggerMode = () => {
    if (!onEarTriggerModeChange) return;
    const idx = EAR_TRIGGER_MODES.findIndex((m) => m.id === earTriggerMode);
    const next = EAR_TRIGGER_MODES[(idx + 1) % EAR_TRIGGER_MODES.length];
    onEarTriggerModeChange(next.id);
  };

  const handleStepGazeFont = (dir) => {
    const idx = GAZE_FONT_ORDER.indexOf(gazeFontSize);
    const nextIdx = Math.max(0, Math.min(GAZE_FONT_ORDER.length - 1, idx + dir));
    const nextSize = GAZE_FONT_ORDER[nextIdx];
    setGazeFontSize(nextSize);
    writeLocalPref(GAZE_FONT_STORAGE_KEY, nextSize);
  };

  const handleToggleGazeScroll = () => {
    if (gazeManualPaused && gazeAutoScroll) {
      setGazeManualPaused(false);
      gazeGraceUntilRef.current = performance.now() + 250;
      return;
    }
    const next = !gazeAutoScroll;
    setGazeAutoScroll(next);
    setGazeManualPaused(false);
    gazeGraceUntilRef.current = performance.now() + 250;
    writeLocalPref(GAZE_SCROLL_STORAGE_KEY, next);
  };

  const handleCycleGazeSpeed = () => {
    const next = (GAZE_SPEED_MAP[gazeSpeed] || GAZE_SPEED_MAP.normal).next;
    setGazeSpeed(next);
    writeLocalPref(GAZE_SPEED_STORAGE_KEY, next);
  };

  const activeModel = getActiveModelInfo();
  const activeModeObj = INTERVIEW_MODES.find((m) => m.id === interviewMode) || INTERVIEW_MODES[0];
  const activeLatencyObj = LATENCY_PROFILES.find((p) => p.id === latencyMode) || LATENCY_PROFILES[0];
  const latestInterviewerEntry = [...transcriptEntries].reverse().find((e) => e.speaker !== 'you') || transcriptEntries[transcriptEntries.length - 1] || null;

  if (!isReady) {
    return (
      <div className="chat-empty">
        <div className="chat-empty-icon">🔑</div>
        <p className="chat-empty-title">Connect your AI API Key</p>
        <p className="chat-empty-subtitle">Supports Gemini, ChatGPT &amp; Claude · BYOK</p>
        <button type="button" className="btn-primary" onClick={onOpenSettings}>
          Open Settings
        </button>
      </div>
    );
  }

  const waveBars = [0.45, 0.75, 1.0, 0.85, 0.95, 0.65, 0.4].map((weight, idx) => {
    const h = Math.max(4, Math.min(20, Math.round(4 + (audioVolume / 100) * 16 * weight)));
    return (
      <span
        key={idx}
        className={`ear-wave-bar ${earStatus === 'speaking' ? 'ear-wave-bar-speaking' : ''}`}
        style={{ height: `${h}px` }}
      />
    );
  });

  if (isGazeMode) {
    return (
      <GazeTeleprompter
        qaTurns={qaTurns}
        activeTurnIndex={activeTurnIndex}
        activeTurn={activeTurn}
        isLoading={isLoading}
        isEarListening={isEarListening}
        earStatus={earStatus}
        earTriggerMode={earTriggerMode}
        targetApp={targetApp}
        activeModeObj={activeModeObj}
        activeLatencyObj={activeLatencyObj}
        latencyMode={latencyMode}
        autoSnapSolve={autoSnapSolve}
        gazeFontSize={gazeFontSize}
        gazeAutoScroll={gazeAutoScroll}
        gazeManualPaused={gazeManualPaused}
        gazeHoverPaused={gazeHoverPaused}
        speedLabel={(GAZE_SPEED_MAP[gazeSpeed] || GAZE_SPEED_MAP.normal).label}
        earError={earError}
        captureError={captureError}
        waveBars={waveBars}
        copiedMsgIdx={copiedMsgIdx}
        screenshots={screenshots}
        partialCaption={partialCaption}
        latestTranscriptEntry={latestInterviewerEntry}
        input={input}
        inputRef={inputRef}
        gazeViewportRef={gazeViewportRef}
        activeImageModal={activeImageModal}
        copyStatus={copyStatus}
        onStepTurn={(delta) =>
          setGazeTurnBackOffset((o) => Math.max(0, Math.min(qaTurns.length - 1, o + delta)))
        }
        onToggleEar={handleToggleEar}
        onManualSendEar={handleAnswerNow}
        onAnswerLatestTranscript={() =>
          latestInterviewerEntry && executeTranscriptAnswer(latestInterviewerEntry.text)
        }
        onCycleMode={handleCycleModeInGaze}
        onCycleLatency={handleCycleLatencyMode}
        onCycleEarTriggerMode={handleCycleEarTriggerMode}
        onToggleGazeScroll={handleToggleGazeScroll}
        onCycleGazeSpeed={handleCycleGazeSpeed}
        onStepGazeFont={handleStepGazeFont}
        onHoverPauseChange={setGazeHoverPaused}
        onWheelPause={() => {
          if (gazeAutoScroll && !gazeManualPaused) setGazeManualPaused(true);
        }}
        onDismissErrors={() => {
          setEarError(null);
          setCaptureError(null);
        }}
        onCaptureScreen={() => handleCaptureScreen(false)}
        onOpenLightbox={openLightbox}
        onCloseLightbox={() => setActiveImageModal(null)}
        onPrevLightbox={() =>
          setActiveImageModal((prev) =>
            prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null
          )
        }
        onNextLightbox={() =>
          setActiveImageModal((prev) =>
            prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null
          )
        }
        onToggleStitched={handleToggleStitchedInModal}
        onOpenExternally={handleOpenExternally}
        onCopyImage={handleCopyImage}
        onFollowUp={handleFollowUp}
        onCopyMessage={handleCopyMessageText}
        onSolveQueuedSnaps={handleSolveQueuedSnaps}
        onClearSnaps={() => setScreenshots([])}
        onInputChange={handleInputChange}
        onKeyDown={handleKeyDown}
        onInputPaste={handleInputPaste}
        onSend={handleSend}
      />
    );
  }

  return (
    <div className="chat-container">
      {/* ─── Clean Mode Bar + Quick Options Popover ────────────── */}
      <div className="copilot-mode-bar">
        <div className="mode-pills-scroll">
          {INTERVIEW_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`mode-pill ${interviewMode === m.id ? 'mode-pill-active' : ''}`}
              onClick={() => onModeChange && onModeChange(m.id)}
              data-tip={m.desc}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="mode-bar-actions" ref={quickMenuRef}>
          <button
            type="button"
            className={`mini-tool-pill ${showHistory ? 'mini-tool-pill-active' : ''}`}
            onClick={() => {
              setShowQuickMenu(false);
              setShowHistory(!showHistory);
            }}
            data-tip="Session History & Notes"
          >
            🕘{sessions.length > 0 ? ` ${sessions.length}` : ''}
          </button>

          <button
            type="button"
            className={`mini-tool-pill ${showQuickMenu ? 'mini-tool-pill-active' : ''}`}
            onClick={() => setShowQuickMenu((p) => !p)}
            data-tip="Speed, Auto-Snap & Session options"
          >
            ⋯
          </button>

          {showQuickMenu && (
            <div className="quick-menu-popover">
              <div className="quick-menu-section">
                <span className="quick-menu-label">Response Speed</span>
                <div className="quick-menu-seg">
                  {LATENCY_PROFILES.map((prof) => (
                    <button
                      key={prof.id}
                      type="button"
                      className={`quick-seg-btn ${latencyMode === prof.id ? 'quick-seg-active' : ''}`}
                      onClick={() => onLatencyModeChange?.(prof.id)}
                      data-tip={prof.desc}
                    >
                      {prof.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className="quick-menu-item"
                onClick={() => onAutoSnapChange?.(!autoSnapSolve)}
              >
                <span>Auto-Solve Snap ({modShortcut('S')})</span>
                <span className={`quick-toggle-pill ${autoSnapSolve ? 'quick-toggle-on' : ''}`}>
                  {autoSnapSolve ? 'ON' : 'Stack'}
                </span>
              </button>

              <button
                type="button"
                className="quick-menu-item"
                onClick={() => {
                  setShowQuickMenu(false);
                  onOpenSettings?.();
                }}
              >
                <span>Resume &amp; Role Profile</span>
                <span className={`quick-toggle-pill ${hasResumeContext ? 'quick-toggle-on' : ''}`}>
                  {hasResumeContext ? 'Active' : 'Setup'}
                </span>
              </button>

              {messages.length > 0 && (
                <div className="quick-menu-divider" />
              )}

              {messages.length > 0 && (
                <>
                  <button
                    type="button"
                    className="quick-menu-item"
                    onClick={() => {
                      handleExportMarkdown();
                      setShowQuickMenu(false);
                    }}
                  >
                    <span>{exportStatus || '📋 Export Notes (.md)'}</span>
                  </button>
                  <button
                    type="button"
                    className="quick-menu-item quick-menu-danger"
                    onClick={() => {
                      handleNewSession();
                      setShowQuickMenu(false);
                    }}
                  >
                    <span>🗑 Clear Current Chat</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <SessionHistoryDrawer
        isOpen={showHistory}
        sessions={sessions}
        activeSessionId={sessionId}
        hasMessages={messages.length > 0}
        exportStatus={exportStatus}
        onExportMarkdown={handleExportMarkdown}
        onNewSession={handleNewSession}
        onRestoreSession={handleRestoreSession}
        onDeleteSession={handleDeleteSession}
        onDeleteAllSessions={handleDeleteAllSessions}
      />

      {/* ─── Messages Scroll Area ─────────────────────────────────── */}
      <div
        className="messages"
        ref={messagesContainerRef}
        onScroll={handleScroll}
      >
        {messages.length === 0 && (
          <div className="chat-empty">
            <div className="chat-empty-avatar-wrap">
              <img src={AVATAR_DATA_URL} alt="Vivek AI" className="chat-empty-avatar" />
              <span className="chat-empty-status-dot" />
            </div>
            <p className="chat-empty-title">Vivek AI</p>
            <p className="chat-empty-subtitle">
              {activeModeObj.label.replace(/^[^\s]+\s/, '')} · {activeLatencyObj.label.replace(/^[^\s]+\s/, '')}
              {hasResumeContext ? ' · Resume Loaded' : ''}
            </p>
            <div className="quick-starters">
              <button
                type="button"
                className="starter-chip starter-chip-ear"
                onClick={handleToggleEar}
              >
                🔊 Listen to Call
              </button>
              <button
                type="button"
                className="starter-chip"
                onClick={() => handleCaptureScreen(false)}
              >
                📸 Capture Screen
              </button>
              <button
                type="button"
                className="starter-chip"
                onClick={onToggleGazeMode}
              >
                👁️ Teleprompter
              </button>
            </div>
          </div>
        )}

        {messages.map((msg, i) => {
          const isUser = msg.role === 'user';
          const isLastAssistant = !isUser && i === messages.length - 1;

          return (
            <div
              key={msg.id || i}
              className={`message-row ${isUser ? 'message-row-user' : 'message-row-assistant'}`}
            >
              <div className="message-header-line">
                <div className="message-avatar-tag">
                  {isUser ? (
                    <>
                      <span className="avatar-icon user-avatar">👤</span>
                      <span className="avatar-label">You</span>
                    </>
                  ) : (
                    <>
                      <img src={AVATAR_DATA_URL} alt="Vivek AI" className="avatar-icon-img" />
                      <span className="avatar-label">Vivek AI</span>
                      <span className="avatar-model-tag">{msg.model || activeModel.shortName}</span>
                      {msg.ttftMs !== undefined && (
                        <span className="ttft-badge" data-tip="Time to first token">
                          ⚡ {msg.ttftMs}ms
                        </span>
                      )}
                    </>
                  )}
                </div>
                {msg.timestamp && <span className="message-time">{msg.timestamp}</span>}
              </div>

              <div className={`message-bubble ${isUser ? 'bubble-user' : 'bubble-assistant'} ${msg.isError ? 'bubble-error' : ''}`}>
                {msg.screenshots?.length > 1 ? (
                  <div className="msg-multi-snap-box">
                    <div className="msg-multi-snap-header">
                      <span>📸 {msg.screenshots.length} Scrolled Screen Parts</span>
                      <button
                        type="button"
                        className="msg-stitch-open-btn"
                        onClick={() => openLightbox(msg.screenshots, 0)}
                      >
                        🧩 Inspect / Stitch
                      </button>
                    </div>
                    <div className="msg-multi-snap-strip">
                      {msg.screenshots.map((url, idx) => (
                        <div
                          key={idx}
                          className="msg-multi-thumb"
                          onClick={() => openLightbox(msg.screenshots, idx)}
                          data-tip={`Click to inspect Part #${idx + 1}`}
                        >
                          <img src={url} alt={`Part ${idx + 1}`} />
                          <span className="snap-num-badge">#{idx + 1}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (msg.screenshots?.[0] || msg.screenshot) ? (
                  <div
                    className="message-screenshot-wrapper"
                    onClick={() => openLightbox([msg.screenshots?.[0] || msg.screenshot], 0)}
                    data-tip="Click to view full screenshot"
                  >
                    <img src={msg.screenshots?.[0] || msg.screenshot} alt="Captured Screen" className="message-screenshot-img" />
                    <div className="screenshot-overlay-hint">
                      <span>🔍 Full Screen Capture (Click to enlarge)</span>
                    </div>
                  </div>
                ) : null}

                {!(msg.screenshots?.length > 0 || msg.screenshot) && msg.hadScreenshot && (
                  <div className="restored-snap-tag">
                    📸 {msg.screenshotCount > 1 ? `${msg.screenshotCount} scrolled screens analyzed` : 'Screen capture analyzed'}
                  </div>
                )}

                <div className="message-body">
                  {isUser ? (
                    <div className="user-text-content">{msg.text}</div>
                  ) : msg.text ? (
                    <>
                      <MarkdownMessage content={msg.text} />
                      {isLoading && isLastAssistant && (
                        <span className="streaming-cursor" data-tip="Streaming response..." />
                      )}
                    </>
                  ) : isLoading && isLastAssistant ? (
                    <div className="thinking-loader">
                      <img src={AVATAR_DATA_URL} alt="Vivek AI" className="thinking-avatar-img" />
                      <span className="thinking-dot" />
                      <span className="thinking-dot" />
                      <span className="thinking-dot" />
                      <span className="thinking-label">Vivek AI ({activeLatencyObj.shortLabel})...</span>
                    </div>
                  ) : null}
                </div>

                {!isUser && msg.text && !(isLoading && isLastAssistant) && (
                  <div className="message-actions-bar">
                    <button
                      type="button"
                      className="msg-action-btn"
                      onClick={() => handleCopyMessageText(msg.text, i)}
                      data-tip="Copy full response"
                    >
                      {copiedMsgIdx === i ? '✓ Copied' : '📋 Copy'}
                    </button>
                    {isLastAssistant && (
                      <>
                        <button
                          type="button"
                          className="msg-action-btn"
                          onClick={() => handleFollowUp(FOLLOWUP_PROMPTS.shorter)}
                          data-tip={`Condense to 2 spoken sentences (${ctrlShortcut('1')})`}
                        >
                          ✂️ Shorter
                        </button>
                        <button
                          type="button"
                          className="msg-action-btn"
                          onClick={() => handleFollowUp(FOLLOWUP_PROMPTS.deeper)}
                          data-tip={`Explain deeper & trade-offs (${ctrlShortcut('2')})`}
                        >
                          🔍 Deeper
                        </button>
                        <button
                          type="button"
                          className="msg-action-btn"
                          onClick={() => handleFollowUp(FOLLOWUP_PROMPTS.code)}
                          data-tip={`Show code example (${ctrlShortcut('3')})`}
                        >
                          💻 Code
                        </button>
                        <button
                          type="button"
                          className="msg-action-btn"
                          onClick={handleRegenerateLast}
                          data-tip="Regenerate this response"
                        >
                          🔄 Retry
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {showScrollBottom && (
        <button
          type="button"
          className="scroll-bottom-pill"
          onClick={scrollToBottom}
          data-tip="Scroll to latest messages"
        >
          ↓ Latest
        </button>
      )}

      {captureError && (
        <div className="capture-error-banner">
          <div className="capture-error-text">
            <span>⚠️ {captureError}</span>
          </div>
          <div className="capture-error-actions">
            <button
              type="button"
              className="btn-fix-permission"
              onClick={() => window.ghostly?.openScreenPermissionSettings()}
            >
              Open Settings
            </button>
            <button
              type="button"
              className="btn-dismiss-err"
              onClick={() => setCaptureError(null)}
              data-tip="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {earError && (
        <div className="capture-error-banner ear-error-banner">
          <div className="capture-error-text">
            <span>⚠️ {earError}</span>
          </div>
          <div className="capture-error-actions">
            <button
              type="button"
              className="btn-fix-permission"
              onClick={() =>
                earSourceMode === 'mic'
                  ? window.ghostly?.openMicPermissionSettings?.()
                  : window.ghostly?.openScreenPermissionSettings?.()
              }
            >
              Open Settings
            </button>
            <button
              type="button"
              className="btn-dismiss-err"
              onClick={() => setEarError(null)}
              data-tip="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <MeetingEarBanner
        isListening={isEarListening}
        earStatus={earStatus}
        earSourceMode={earSourceMode}
        earTriggerMode={earTriggerMode}
        targetApp={targetApp}
        runningApps={runningApps}
        earDetail={earDetail}
        latencyMode={latencyMode}
        waveBars={waveBars}
        transcriptEntries={transcriptEntries}
        partialCaption={partialCaption}
        isLoading={isLoading}
        onAnswerNow={handleAnswerNow}
        onStopEar={handleToggleEar}
        onSourceChange={handleEarSourceChange}
        onTriggerModeChange={onEarTriggerModeChange}
        onTargetAppChange={handleTargetAppChange}
        onRefreshApps={refreshRunningApps}
        onAnswerTranscriptEntry={(entry) => {
          markTranscriptAnswered(entry.id);
          executeTranscriptAnswer(entry.text);
        }}
        onClearTranscript={() => {
          setTranscriptEntries([]);
          transcriptEntriesRef.current = [];
          utteranceContinueRef.current.clear();
          setPartialCaption(null);
        }}
      />

      {snapNotice && (
        <div className="snap-notice-bar">
          <span>{snapNotice}</span>
        </div>
      )}

      <MultiSnapBar
        screenshots={screenshots}
        maxSnaps={MAX_MULTI_SNAPS}
        isLoading={isLoading}
        onSnapNext={() => handleCaptureScreen(true)}
        onSolveAll={handleSolveQueuedSnaps}
        onClearAll={() => setScreenshots([])}
        onOpenLightbox={openLightbox}
        onMoveSnap={handleMoveSnap}
        onRemoveSnap={handleRemoveSnap}
      />

      {/* ─── Input Area ─────────────────────────────────────────── */}
      <div className="input-area">
        <button
          type="button"
          className={`icon-btn ear-toggle-btn ${isEarListening ? 'ear-btn-active' : ''}`}
          onClick={handleToggleEar}
          data-tip={isEarListening ? `Stop Meeting Ear (${modShortcut('E')})` : `Start Live Meeting Ear — Dual Track & Smart Q (${modShortcut('E')})`}
        >
          {isEarListening ? '🛑' : earSourceMode === 'mic' ? '🎙️' : '🔊'}
        </button>
        <button
          type="button"
          className="icon-btn capture-btn"
          onClick={() => handleCaptureScreen(false)}
          data-tip={
            screenshots.length > 0
              ? `Add scrolled Part #${screenshots.length + 1} to stack (${modShortcut('S')})`
              : autoSnapSolve
              ? `Snap & Auto-Solve screen (${modShortcut('S')})`
              : `Capture full screen — click again after scrolling to stack parts (${modShortcut('S')})`
          }
        >
          📸
        </button>
        <div className="input-wrapper">
          <textarea
            ref={inputRef}
            className="chat-input"
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handleInputPaste}
            placeholder={
              screenshots.length > 1
                ? `Ask about ${screenshots.length} stacked screens (or press ${modShortcut('↵')})...`
                : screenshots.length === 1
                ? `Type prompt, or scroll & snap Part #2 (${modShortcut('S')})...`
                : `Ask anything (${activeModeObj.label.replace(/^[^\s]+\s/, '')})...`
            }
            rows={1}
            disabled={isLoading}
          />
        </div>
        <button
          type="button"
          className={`icon-btn send-btn ${isLoading ? 'send-btn-stop' : ''}`}
          onClick={handleSend}
          disabled={!isLoading && !input.trim() && screenshots.length === 0}
          data-tip={isLoading ? 'Stop streaming' : 'Send (Enter)'}
        >
          {isLoading ? '⏹' : '↑'}
        </button>

      </div>

      <LightboxModal
        modalState={activeImageModal}
        copyStatus={copyStatus}
        onClose={() => setActiveImageModal(null)}
        onPrevFrame={() =>
          setActiveImageModal((prev) =>
            prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null
          )
        }
        onNextFrame={() =>
          setActiveImageModal((prev) =>
            prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null
          )
        }
        onToggleStitched={handleToggleStitchedInModal}
        onOpenExternally={handleOpenExternally}
        onCopyImage={handleCopyImage}
      />
    </div>
  );
}
