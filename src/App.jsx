import AVATAR_DATA_URL from "./assets/avatar";
import { useState, useEffect, useCallback, useRef } from 'react';
import './App.css';
import ChatView from './components/ChatView';
import SettingsView from './components/SettingsView';
import FollowUpSidebar from './components/FollowUpSidebar';
import StealthTooltip from './components/StealthTooltip';
import { modShortcut } from './utils/platform';
import {
  DEFAULT_ANSWER_BOX_WIDTH,
  DEFAULT_ANSWER_BOX_MAX_HEIGHT,
  clampAnswerBoxWidth,
  clampAnswerBoxMaxHeight,
  computeAnswerBoxStyleVars,
} from './utils/answerBoxLayout';
import meetingEar from './services/meetingEar';
import {
  PROVIDER_MODELS,
  initAI,
  getActiveModelInfo,
  setInterviewMode,
  setLatencyMode,
  setResponseTuning,
  setUserContext,
} from './ai';

const EMPTY_HAS_KEYS = { gemini: false, openai: false, claude: false };
const EMPTY_KEY_HINTS = { gemini: '', openai: '', claude: '' };
const DEFAULT_MODELS_BY_PROVIDER = {
  gemini: PROVIDER_MODELS.gemini,
  openai: PROVIDER_MODELS.openai,
  claude: PROVIDER_MODELS.claude,
};
const DEFAULT_UNAVAILABLE_BY_PROVIDER = {
  gemini: [],
  openai: [],
  claude: [],
};

function App() {
  const [view, setView] = useState('chat'); // 'chat' | 'settings'
  const [activeProvider, setActiveProvider] = useState('gemini');
  const [hasKeysByProvider, setHasKeysByProvider] = useState(EMPTY_HAS_KEYS);
  const [keyHintsByProvider, setKeyHintsByProvider] = useState(EMPTY_KEY_HINTS);
  const [hasDeepgramKey, setHasDeepgramKey] = useState(false);
  const [deepgramKeyHint, setDeepgramKeyHint] = useState('');
  const [selectedModel, setSelectedModel] = useState('gemini-flash-lite-latest');
  const [vertexai, setVertexai] = useState(false);
  const [availableModelsByProvider, setAvailableModelsByProvider] = useState(DEFAULT_MODELS_BY_PROVIDER);
  const [unavailableModelsByProvider, setUnavailableModelsByProvider] = useState(DEFAULT_UNAVAILABLE_BY_PROVIDER);
  const [opacity, setOpacity] = useState(82); // 15 to 98 (outer window percentage)
  const [savedOpacity, setSavedOpacity] = useState(82);
  const [responseOpacity, setResponseOpacity] = useState(82); // 15 to 98 (answer box percentage)
  const [savedResponseOpacity, setSavedResponseOpacity] = useState(82);
  const [answerBoxWidth, setAnswerBoxWidth] = useState(DEFAULT_ANSWER_BOX_WIDTH);
  const [savedAnswerBoxWidth, setSavedAnswerBoxWidth] = useState(DEFAULT_ANSWER_BOX_WIDTH);
  const [answerBoxMaxHeight, setAnswerBoxMaxHeight] = useState(DEFAULT_ANSWER_BOX_MAX_HEIGHT);
  const [savedAnswerBoxMaxHeight, setSavedAnswerBoxMaxHeight] = useState(DEFAULT_ANSWER_BOX_MAX_HEIGHT);
  const [resume, setResume] = useState('');
  const [resumeFileName, setResumeFileName] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [interviewMode, setInterviewModeState] = useState('quick');
  const [latencyMode, setLatencyModeState] = useState('instant');
  const [responseLength, setResponseLength] = useState('concise');
  const [responseTone, setResponseTone] = useState('natural');
  const [earTriggerMode, setEarTriggerModeState] = useState('smart');
  const [customInstructions, setCustomInstructions] = useState('');

  const [status, setStatus] = useState({
    text: 'P',
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.16)',
    title: 'Screen Protection Active (Hidden from Meet, Teams, Zoom, Screenshots)',
  });
  const [isReady, setIsReady] = useState(false);
  const [isLogoMode, setIsLogoMode] = useState(false);
  const [isGazeMode, setIsGazeMode] = useState(false);
  const [isSuggestOpen, setIsSuggestOpen] = useState(true);
  const [isSuggestMinimized, setIsSuggestMinimized] = useState(false);
  const [isMainLoading, setIsMainLoading] = useState(false);
  const [followUpState, setFollowUpState] = useState({
    baseQuestion: '',
    suggestions: [],
    isLoading: false,
    error: '',
    latencyMs: null,
    cached: false,
  });
  const userDismissedSuggestRef = useRef(false);
  const chatFollowUpActionsRef = useRef(null);

  // Load Zero-Key Vault metadata (hasKeys + masked hints) and preferences on startup
  useEffect(() => {
    if (window.ghostly) {
      window.ghostly.loadApiKeys().then((vaultData) => {
        const savedHasKeys = {
          gemini: Boolean(vaultData?.hasKeys?.gemini),
          openai: Boolean(vaultData?.hasKeys?.openai),
          claude: Boolean(vaultData?.hasKeys?.claude),
        };
        const savedHints = {
          gemini: vaultData?.keyHints?.gemini || '',
          openai: vaultData?.keyHints?.openai || '',
          claude: vaultData?.keyHints?.claude || '',
        };
        setHasDeepgramKey(Boolean(vaultData?.hasDeepgramKey));
        setDeepgramKeyHint(vaultData?.deepgramKeyHint || '');
        const savedProvider =
          vaultData?.activeProvider && savedHasKeys[vaultData.activeProvider]
            ? vaultData.activeProvider
            : savedHasKeys.gemini
            ? 'gemini'
            : savedHasKeys.openai
            ? 'openai'
            : savedHasKeys.claude
            ? 'claude'
            : 'gemini';

        const savedOpacity = vaultData?.opacity ?? 82;
        const savedResponseOpacity = vaultData?.responseOpacity ?? savedOpacity;
        const savedBoxW = clampAnswerBoxWidth(vaultData?.answerBoxWidth, DEFAULT_ANSWER_BOX_WIDTH);
        const savedBoxH = clampAnswerBoxMaxHeight(vaultData?.answerBoxMaxHeight, DEFAULT_ANSWER_BOX_MAX_HEIGHT);
        const savedResume = vaultData?.resume || '';
        const savedResumeFile = vaultData?.resumeFileName || '';
        const savedJD = vaultData?.jobDescription || '';
        const savedMode = vaultData?.interviewMode || 'quick';
        const savedLatency = vaultData?.latencyMode || 'instant';
        const savedLength = vaultData?.responseLength || 'concise';
        const savedTone = vaultData?.responseTone || 'natural';
        const savedTrigger = vaultData?.earTriggerMode || 'smart';
        const savedCustom = vaultData?.customInstructions || '';
        const savedVertexai = Boolean(vaultData?.vertexai);

        const savedUnavailableMap = {
          gemini: Array.isArray(vaultData?.unavailableModelsByProvider?.gemini)
            ? vaultData.unavailableModelsByProvider.gemini
            : [],
          openai: Array.isArray(vaultData?.unavailableModelsByProvider?.openai)
            ? vaultData.unavailableModelsByProvider.openai
            : [],
          claude: Array.isArray(vaultData?.unavailableModelsByProvider?.claude)
            ? vaultData.unavailableModelsByProvider.claude
            : [],
        };

        const resolveSavedModels = (p) => {
          const savedList = vaultData?.availableModelsByProvider?.[p];
          if (Array.isArray(savedList) && (savedList.length > 0 || savedUnavailableMap[p].length > 0)) {
            return savedList;
          }
          if (p === 'gemini' && Array.isArray(vaultData?.availableModels) && vaultData.availableModels.length > 0 && savedProvider === 'gemini') {
            return vaultData.availableModels;
          }
          return PROVIDER_MODELS[p];
        };

        const savedModelsMap = {
          gemini: resolveSavedModels('gemini'),
          openai: resolveSavedModels('openai'),
          claude: resolveSavedModels('claude'),
        };

        setActiveProvider(savedProvider);
        setHasKeysByProvider(savedHasKeys);
        setKeyHintsByProvider(savedHints);
        setOpacity(savedOpacity);
        setSavedOpacity(savedOpacity);
        setResponseOpacity(savedResponseOpacity);
        setSavedResponseOpacity(savedResponseOpacity);
        setAnswerBoxWidth(savedBoxW);
        setSavedAnswerBoxWidth(savedBoxW);
        setAnswerBoxMaxHeight(savedBoxH);
        setSavedAnswerBoxMaxHeight(savedBoxH);
        setResume(savedResume);
        setResumeFileName(savedResumeFile);
        setJobDescription(savedJD);
        setInterviewModeState(savedMode);
        setLatencyModeState(savedLatency);
        setResponseLength(savedLength);
        setResponseTone(savedTone);
        setEarTriggerModeState(savedTrigger);
        setCustomInstructions(savedCustom);
        setVertexai(savedVertexai);
        setAvailableModelsByProvider(savedModelsMap);
        setUnavailableModelsByProvider(savedUnavailableMap);
        meetingEar.setSpeedProfile(savedLatency);

        if (savedHasKeys[savedProvider]) {
          const activeProviderModels = savedModelsMap[savedProvider] || PROVIDER_MODELS[savedProvider];
          const modelToUse = vaultData?.model || activeProviderModels[0]?.id || 'gemini-flash-lite-latest';
          setSelectedModel(modelToUse);
          initAI({
            provider: savedProvider,
            hasKey: true,
            modelId: modelToUse,
            vertexai: savedVertexai,
            availableModels: activeProviderModels,
            mode: savedMode,
            latencyMode: savedLatency,
            responseLength: savedLength,
            responseTone: savedTone,
            customInstructions: savedCustom,
            resume: savedResume,
            jobDescription: savedJD,
          });
          setIsReady(true);
          setView('chat');
        } else {
          setView('settings');
        }
      }).catch((err) => {
        console.error("Failed to load vault state:", err);
        setView('settings');
      });

      window.ghostly.getGazeMode?.().then((gaze) => {
        if (typeof gaze === 'boolean') setIsGazeMode(gaze);
      }).catch(() => {});

      const unsubClick = window.ghostly.onClickThroughChanged((enabled) => {
        if (enabled) {
          setStatus({
            text: 'T',
            color: '#fbbf24',
            bg: 'rgba(245, 158, 11, 0.16)',
            title: `Click-Through Active (Clicks pass through to windows behind · ${modShortcut('T')})`,
          });
        } else {
          setStatus({
            text: 'P',
            color: '#34d399',
            bg: 'rgba(16, 185, 129, 0.16)',
            title: 'Screen Protection Active (Hidden from Meet, Teams, Zoom, Screenshots)',
          });
        }
      });

      const unsubLogo = window.ghostly.onLogoModeChanged((logoMode) => {
        setIsLogoMode(logoMode);
      });

      const unsubGaze = window.ghostly.onGazeModeChanged?.((gazeEnabled) => {
        setIsGazeMode(gazeEnabled);
        if (gazeEnabled) {
          setView('chat');
        }
      });

      return () => {
        if (typeof unsubClick === 'function') unsubClick();
        if (typeof unsubLogo === 'function') unsubLogo();
        if (typeof unsubGaze === 'function') unsubGaze();
      };
    }
  }, []);

  const persistPrefs = async (overrides = {}) => {
    if (!window.ghostly) return null;
    const payload = {};
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) {
        payload[key] = value;
      }
    }
    if (Array.isArray(overrides.clearedProviders) && overrides.clearedProviders.length > 0) {
      payload.clearedProviders = overrides.clearedProviders;
    }
    if (typeof overrides.deepgramKey === 'string' && overrides.deepgramKey.trim()) {
      payload.deepgramKey = overrides.deepgramKey.trim();
    }
    if (overrides.clearDeepgramKey) {
      payload.clearDeepgramKey = true;
    }
    if (Object.keys(payload).length === 0) {
      return null;
    }

    const res = await window.ghostly.saveApiKeys(payload);
    if (res && typeof res === 'object') {
      if (res.hasKeys) {
        setHasKeysByProvider(res.hasKeys);
        setKeyHintsByProvider(res.keyHints || EMPTY_KEY_HINTS);
      }
      if (typeof res.hasDeepgramKey === 'boolean') {
        setHasDeepgramKey(res.hasDeepgramKey);
        setDeepgramKeyHint(res.deepgramKeyHint || '');
      }
    }
    return res;
  };

  const handleSaveDeepgramKey = async (rawKey) => {
    const clean = String(rawKey || '').trim();
    if (!clean) return { ok: false, error: 'Enter a Deepgram API key first.' };
    const res = await persistPrefs({ deepgramKey: clean });
    return res || { ok: true };
  };

  const handleClearDeepgramKey = async () => {
    const res = await persistPrefs({ clearDeepgramKey: true });
    return res || { ok: true };
  };

  const handleClearProviderKey = async (targetProvider) => {
    if (window.ghostly?.clearApiKey) {
      const res = await window.ghostly.clearApiKey(targetProvider);
      if (res?.ok && res.hasKeys) {
        const nextModelsMap = {
          ...availableModelsByProvider,
          [targetProvider]: PROVIDER_MODELS[targetProvider],
        };
        const nextUnavailableMap = {
          ...unavailableModelsByProvider,
          [targetProvider]: [],
        };
        setHasKeysByProvider(res.hasKeys);
        setKeyHintsByProvider(res.keyHints || EMPTY_KEY_HINTS);
        setAvailableModelsByProvider(nextModelsMap);
        setUnavailableModelsByProvider(nextUnavailableMap);
        await persistPrefs({
          availableModelsByProvider: nextModelsMap,
          unavailableModelsByProvider: nextUnavailableMap,
        });
        if (targetProvider === activeProvider && !res.hasKeys[activeProvider]) {
          initAI({ provider: activeProvider, hasKey: false });
          setIsReady(false);
        }
        return res;
      }
    }
    return null;
  };

  const handleOpacityLiveChange = (newOpacity) => {
    setOpacity(newOpacity);
  };

  const handleResponseOpacityLiveChange = (newResponseOpacity) => {
    setResponseOpacity(newResponseOpacity);
  };

  const handleAnswerBoxDimensionsLiveChange = ({ widthPct, maxHeightPx } = {}) => {
    if (typeof widthPct === 'number') setAnswerBoxWidth(clampAnswerBoxWidth(widthPct));
    if (typeof maxHeightPx === 'number') setAnswerBoxMaxHeight(clampAnswerBoxMaxHeight(maxHeightPx));
  };

  const handleAnswerBoxDimensionsCommit = useCallback(async ({ widthPct, maxHeightPx, persist = true } = {}) => {
    const nextW = typeof widthPct === 'number' ? clampAnswerBoxWidth(widthPct) : answerBoxWidth;
    const nextH = typeof maxHeightPx === 'number' ? clampAnswerBoxMaxHeight(maxHeightPx) : answerBoxMaxHeight;
    setAnswerBoxWidth(nextW);
    setAnswerBoxMaxHeight(nextH);
    if (persist) {
      setSavedAnswerBoxWidth(nextW);
      setSavedAnswerBoxMaxHeight(nextH);
      await persistPrefs({
        answerBoxWidth: nextW,
        answerBoxMaxHeight: nextH,
      });
    }
  }, [answerBoxWidth, answerBoxMaxHeight]);

  const handleModeChange = async (newMode) => {
    setInterviewModeState(newMode);
    await setInterviewMode(newMode);
    await persistPrefs({ interviewMode: newMode });
  };

  const handleLatencyModeChange = async (newLatency) => {
    setLatencyModeState(newLatency);
    setLatencyMode(newLatency);
    await meetingEar.setSpeedProfile(newLatency);
    await persistPrefs({ latencyMode: newLatency });
  };

  const handleEarTriggerModeChange = async (newTriggerMode) => {
    setEarTriggerModeState(newTriggerMode);
    await persistPrefs({ earTriggerMode: newTriggerMode });
  };


  const handleToggleGazeMode = useCallback(async () => {
    if (window.ghostly?.toggleGazeMode) {
      await window.ghostly.toggleGazeMode();
    } else {
      setIsGazeMode((prev) => !prev);
    }
  }, []);

  const handleOpenSettings = useCallback(async () => {
    if (isGazeMode && window.ghostly?.setGazeMode) {
      await window.ghostly.setGazeMode(false);
    }
    setView('settings');
  }, [isGazeMode]);

  const handleMinimizeToLogo = () => {
    if (window.ghostly) {
      window.ghostly.minimizeToLogo();
    } else {
      setIsLogoMode(true);
    }
  };

  const handleRestoreFromLogo = () => {
    if (window.ghostly) {
      window.ghostly.restoreFromLogo();
    } else {
      setIsLogoMode(false);
    }
  };

  const handleCloseApp = () => {
    if (window.ghostly?.quitApp) {
      window.ghostly.quitApp();
    } else {
      window.close();
    }
  };

  const handleBackToChat = useCallback(() => {
    setOpacity(savedOpacity);
    setResponseOpacity(savedResponseOpacity);
    setAnswerBoxWidth(savedAnswerBoxWidth);
    setAnswerBoxMaxHeight(savedAnswerBoxMaxHeight);
    setView('chat');
  }, [savedOpacity, savedResponseOpacity, savedAnswerBoxWidth, savedAnswerBoxMaxHeight]);

  const handleSaveSection = async (sectionId, payload = {}) => {
    if (sectionId === 'pdf') {
      const nextResume = typeof payload?.resume === 'string' ? payload.resume : '';
      const nextResumeFileName = typeof payload?.resumeFileName === 'string' ? payload.resumeFileName : '';
      setResume(nextResume);
      setResumeFileName(nextResumeFileName);
      await setUserContext({ resume: nextResume });
      const persistRes = await persistPrefs({
        resume: nextResume,
        resumeFileName: nextResumeFileName,
      });
      return { ok: persistRes ? persistRes.ok !== false : true };
    }

    if (sectionId === 'role') {
      const nextResume = typeof payload?.resume === 'string' ? payload.resume : '';
      const nextResumeFileName = typeof payload?.resumeFileName === 'string' ? payload.resumeFileName : '';
      const nextJD = typeof payload?.jobDescription === 'string' ? payload.jobDescription : '';
      setResume(nextResume);
      setResumeFileName(nextResumeFileName);
      setJobDescription(nextJD);
      await setUserContext({ resume: nextResume, jobDescription: nextJD });
      const persistRes = await persistPrefs({
        resume: nextResume,
        resumeFileName: nextResumeFileName,
        jobDescription: nextJD,
      });
      return { ok: persistRes ? persistRes.ok !== false : true };
    }

    if (sectionId === 'api') {
      const chosenProvider = payload?.provider || activeProvider;
      const chosenModel = payload?.model || selectedModel;
      const chosenVertexai = payload?.vertexai !== undefined ? Boolean(payload.vertexai) : vertexai;
      const updatedModelsMap = {
        ...availableModelsByProvider,
        ...(payload?.availableModelsByProvider || {}),
      };
      if (Array.isArray(payload?.availableModels) && payload.availableModels.length > 0) {
        updatedModelsMap[chosenProvider] = payload.availableModels;
      }
      const updatedUnavailableMap = {
        ...unavailableModelsByProvider,
        ...(payload?.unavailableModelsByProvider || {}),
      };

      setActiveProvider(chosenProvider);
      setSelectedModel(chosenModel);
      setVertexai(chosenVertexai);
      setAvailableModelsByProvider(updatedModelsMap);
      setUnavailableModelsByProvider(updatedUnavailableMap);

      const newKeysForMain = { ...(payload?.newProviderKeys || {}) };
      if (payload?.newApiKey) {
        newKeysForMain[chosenProvider] = payload.newApiKey;
      }

      const persistRes = await persistPrefs({
        activeProvider: chosenProvider,
        providerKeys: Object.keys(newKeysForMain).length > 0 ? newKeysForMain : undefined,
        clearedProviders: payload?.clearedProviders,
        model: chosenModel,
        vertexai: chosenVertexai,
        availableModelsByProvider: updatedModelsMap,
        unavailableModelsByProvider: updatedUnavailableMap,
      });

      const providerReadyInVault = persistRes?.hasKeys
        ? Boolean(persistRes.hasKeys[chosenProvider])
        : Boolean(payload?.newApiKey || hasKeysByProvider[chosenProvider]);

      if (providerReadyInVault) {
        initAI({
          provider: chosenProvider,
          hasKey: true,
          apiKey: window.ghostly ? '' : payload?.newApiKey || '',
          modelId: chosenModel,
          providerKeys: window.ghostly ? undefined : newKeysForMain,
          vertexai: chosenVertexai,
          availableModels: updatedModelsMap[chosenProvider],
          mode: interviewMode,
          latencyMode,
          responseLength,
          responseTone,
          customInstructions,
          resume,
          jobDescription,
        });
        setIsReady(true);
      } else {
        setIsReady(false);
      }

      return {
        ok: persistRes ? persistRes.ok !== false : true,
        isReady: providerReadyInVault,
        hasKeys: persistRes?.hasKeys,
        keyHints: persistRes?.keyHints,
      };
    }

    if (sectionId === 'tuning') {
      const chosenMode = payload?.interviewMode || interviewMode;
      const chosenLatency = payload?.latencyMode || latencyMode;
      const chosenLength = payload?.responseLength || responseLength;
      const chosenTone = payload?.responseTone || responseTone;
      const chosenCustom = typeof payload?.customInstructions === 'string' ? payload.customInstructions : '';

      setInterviewModeState(chosenMode);
      setLatencyModeState(chosenLatency);
      setResponseLength(chosenLength);
      setResponseTone(chosenTone);
      setCustomInstructions(chosenCustom);

      await setInterviewMode(chosenMode);
      setLatencyMode(chosenLatency);
      setResponseTuning({
        length: chosenLength,
        tone: chosenTone,
        customInstructions: chosenCustom,
      });
      await meetingEar.setSpeedProfile(chosenLatency);

      const persistRes = await persistPrefs({
        mode: chosenMode,
        interviewMode: chosenMode,
        latencyMode: chosenLatency,
        responseLength: chosenLength,
        responseTone: chosenTone,
        customInstructions: chosenCustom,
      });
      return { ok: persistRes ? persistRes.ok !== false : true };
    }

    if (sectionId === 'display') {
      const chosenOpacity = typeof payload?.opacity === 'number' ? payload.opacity : opacity;
      const chosenResponseOpacity =
        typeof payload?.responseOpacity === 'number' ? payload.responseOpacity : responseOpacity;
      const chosenBoxWidth = clampAnswerBoxWidth(payload?.answerBoxWidth, answerBoxWidth);
      const chosenBoxMaxHeight = clampAnswerBoxMaxHeight(payload?.answerBoxMaxHeight, answerBoxMaxHeight);
      setOpacity(chosenOpacity);
      setSavedOpacity(chosenOpacity);
      setResponseOpacity(chosenResponseOpacity);
      setSavedResponseOpacity(chosenResponseOpacity);
      setAnswerBoxWidth(chosenBoxWidth);
      setSavedAnswerBoxWidth(chosenBoxWidth);
      setAnswerBoxMaxHeight(chosenBoxMaxHeight);
      setSavedAnswerBoxMaxHeight(chosenBoxMaxHeight);
      const persistRes = await persistPrefs({
        opacity: chosenOpacity,
        responseOpacity: chosenResponseOpacity,
        answerBoxWidth: chosenBoxWidth,
        answerBoxMaxHeight: chosenBoxMaxHeight,
      });
      return { ok: persistRes ? persistRes.ok !== false : true };
    }

    return { ok: false, error: 'Unknown settings section' };
  };

  const handleToggleSuggestPanel = useCallback(() => {
    if (!isSuggestOpen) {
      userDismissedSuggestRef.current = false;
      setIsSuggestMinimized(false);
      setIsSuggestOpen(true);
      return;
    }
    if (isSuggestMinimized) {
      setIsSuggestMinimized(false);
      return;
    }
    userDismissedSuggestRef.current = true;
    setIsSuggestOpen(false);
  }, [isSuggestOpen, isSuggestMinimized]);

  const handleAutoOpenSuggestPanel = useCallback(() => {
    if (!userDismissedSuggestRef.current) {
      setIsSuggestOpen(true);
    }
  }, []);

  const handleToggleSuggestMinimize = useCallback(() => {
    setIsSuggestMinimized((prev) => !prev);
  }, []);

  const handleCloseSuggestPanel = useCallback(() => {
    userDismissedSuggestRef.current = true;
    setIsSuggestOpen(false);
  }, []);

  const modelInfo = getActiveModelInfo();
  const bgAlpha = (opacity / 100).toFixed(2);
  const blurPx = Math.max(2, Math.round((opacity / 100) * 16));
  const outerRatio = Math.max(0.15, Math.min(1, opacity / 100));
  const respRatio = Math.max(0.15, Math.min(1, responseOpacity / 100));
  const workspaceThemeVars = {
    '--hud-bg-alpha': bgAlpha,
    '--hud-blur': `${blurPx}px`,
    '--hud-border-alpha': Math.max(0.08, outerRatio * 0.18).toFixed(2),
    '--hud-shadow-alpha': Math.max(0.1, outerRatio * 0.62).toFixed(2),
    '--response-bg-alpha': (responseOpacity / 100).toFixed(2),
    '--response-blur': `${Math.max(2, Math.round(respRatio * 14))}px`,
    '--response-border-alpha': Math.max(0.08, respRatio * 0.2).toFixed(2),
    '--response-code-alpha': Math.max(0.18, Math.min(0.92, respRatio * 0.96)).toFixed(2),
    '--response-inline-code-alpha': Math.max(0.14, Math.min(0.5, respRatio * 0.54)).toFixed(2),
    '--response-shadow-alpha': Math.max(0.08, respRatio * 0.36).toFixed(2),
    ...computeAnswerBoxStyleVars({
      widthPct: answerBoxWidth,
      maxHeightPx: answerBoxMaxHeight,
    }),
  };
  const hasResumeContext = !!(resume.trim() || jobDescription.trim());
  const activeGazeUI = isGazeMode && view === 'chat';
  const showLeftDock = isSuggestOpen && view === 'chat' && !activeGazeUI && !isLogoMode;
  const targetSideWidth = !showLeftDock ? 0 : isSuggestMinimized ? 46 : 272;

  useEffect(() => {
    if (window.ghostly?.setSidePanelWidth) {
      window.ghostly.setSidePanelWidth(targetSideWidth).catch(() => {});
    }
  }, [targetSideWidth]);

  // ─── COMPACT FLOATING LOGO VIEW ─────────────────────────────────
  if (isLogoMode) {
    return (
      <div
        className="logo-bubble-container"
        onClick={handleRestoreFromLogo}
        data-tip={`Vivek AI (Click to expand · ${modShortcut('M')})`}
      >
        <div
          className="logo-bubble"
          style={{
            backgroundColor: `rgba(17, 17, 20, ${bgAlpha})`,
            backdropFilter: `blur(${blurPx}px)`,
            WebkitBackdropFilter: `blur(${blurPx}px)`,
          }}
        >
          <img src={AVATAR_DATA_URL} alt="Vivek AI" className="logo-bubble-img" />
          <span className="logo-expand-hint">⤢</span>
        </div>
        <StealthTooltip />
      </div>
    );
  }

  // ─── FULL HUD OR CAMERA-GAZE TELEPROMPTER VIEW ──────────────────
  return (
    <div
      className={`hud-workspace ${showLeftDock ? 'hud-workspace-split' : ''}`}
      style={workspaceThemeVars}
    >
      {showLeftDock && (
        <FollowUpSidebar
          state={followUpState}
          bgAlpha={bgAlpha}
          blurPx={blurPx}
          isMainLoading={isMainLoading}
          isMinimized={isSuggestMinimized}
          onToggleMinimize={handleToggleSuggestMinimize}
          onSelectQuestion={(q) => chatFollowUpActionsRef.current?.askSuggestedQuestion?.(q)}
          onPrefetchQuestion={(q) => chatFollowUpActionsRef.current?.prefetchSuggestedQuestion?.(q)}
          onRefresh={() => chatFollowUpActionsRef.current?.refreshSuggestions?.()}
          onClose={handleCloseSuggestPanel}
        />
      )}
      <div
        className={`hud ${activeGazeUI ? 'hud-gaze' : ''}`}
        style={{
          backgroundColor: `rgba(17, 17, 20, ${bgAlpha})`,
          backdropFilter: `blur(${blurPx}px)`,
          WebkitBackdropFilter: `blur(${blurPx}px)`,
          borderColor: activeGazeUI
            ? 'rgba(192, 132, 252, 0.48)'
            : `rgba(255, 255, 255, ${Math.max(0.08, (opacity / 100) * 0.18)})`,
        }}
      >
      {/* ─── Clean Minimal Title Bar ───────────────────────────────── */}
      <div className={`header ${activeGazeUI ? 'header-gaze' : ''}`}>
        <div className="header-left">
          <button
            className="icon-btn mini-logo-btn"
            onClick={handleMinimizeToLogo}
            data-tip={`Minimize to floating logo (${modShortcut('M')})`}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="4 14 10 14 10 20"></polyline>
              <polyline points="20 10 14 10 14 4"></polyline>
              <line x1="14" y1="10" x2="21" y2="3"></line>
              <line x1="3" y1="21" x2="10" y2="14"></line>
            </svg>
          </button>
          <div className="title-wrapper">
            <img src={AVATAR_DATA_URL} alt="Vivek AI" className="title-avatar-img" />
            <span className="title">Vivek AI</span>
            <span
              className="badge badge-compact"
              style={{ color: status.color, background: status.bg, borderColor: status.color + '59' }}
              data-tip={`${status.title}${isReady ? ` · Model: ${modelInfo.fullName}` : ''}`}
            >
              {status.text}
            </span>
          </div>
        </div>

        <div className="header-right">
          {activeGazeUI ? (
            <button
              className="gaze-exit-btn"
              onClick={handleToggleGazeMode}
              data-tip={`Restore Full HUD Window (${modShortcut('L')})`}
            >
              ⤢ Full HUD
            </button>
          ) : isReady ? (
            <button
              className="icon-btn header-gaze-btn"
              onClick={handleToggleGazeMode}
              data-tip={`Camera-Gaze Teleprompter (${modShortcut('L')})`}
            >
              👁️
            </button>
          ) : null}

          <button
            className={`icon-btn ${view === 'settings' ? 'active-icon-btn' : ''}`}
            onClick={() => (view === 'settings' ? handleBackToChat() : handleOpenSettings())}
            data-tip={view === 'settings' ? 'Back to Chat' : `Settings (${modelInfo.shortName})`}
          >
            ⚙
          </button>

          <button
            className="icon-btn close-app-btn"
            onClick={handleCloseApp}
            data-tip={`Close Vivek AI (${modShortcut('Q')})`}
          >
            ✕
          </button>
        </div>
      </div>

      {/* ─── Main Content ──────────────────────────────────────────── */}
      {view === 'settings' ? (
        <SettingsView
          isReady={isReady}
          currentProvider={activeProvider}
          savedHasKeys={hasKeysByProvider}
          savedKeyHints={keyHintsByProvider}
          savedHasDeepgramKey={hasDeepgramKey}
          savedDeepgramKeyHint={deepgramKeyHint}
          onSaveDeepgramKey={handleSaveDeepgramKey}
          onClearDeepgramKey={handleClearDeepgramKey}
          currentModel={selectedModel}
          currentVertexai={vertexai}
          savedModelsByProvider={availableModelsByProvider}
          savedUnavailableByProvider={unavailableModelsByProvider}
          currentOpacity={savedOpacity}
          currentResponseOpacity={savedResponseOpacity}
          currentAnswerBoxWidth={savedAnswerBoxWidth}
          currentAnswerBoxMaxHeight={savedAnswerBoxMaxHeight}
          currentResume={resume}
          currentResumeFileName={resumeFileName}
          currentJobDescription={jobDescription}
          currentInterviewMode={interviewMode}
          currentLatencyMode={latencyMode}
          currentResponseLength={responseLength}
          currentResponseTone={responseTone}
          currentCustomInstructions={customInstructions}
          onOpacityChange={handleOpacityLiveChange}
          onResponseOpacityChange={handleResponseOpacityLiveChange}
          onAnswerBoxDimensionsChange={handleAnswerBoxDimensionsLiveChange}
          onClearProviderKey={handleClearProviderKey}
          onSaveSection={handleSaveSection}
          onBackToChat={handleBackToChat}
        />
      ) : (
        <ChatView
          isReady={isReady}
          interviewMode={interviewMode}
          onModeChange={handleModeChange}
          latencyMode={latencyMode}
          onLatencyModeChange={handleLatencyModeChange}
          earTriggerMode={earTriggerMode}
          onEarTriggerModeChange={handleEarTriggerModeChange}
          hasResumeContext={hasResumeContext}
          onOpenSettings={handleOpenSettings}
          answerBoxWidth={answerBoxWidth}
          answerBoxMaxHeight={answerBoxMaxHeight}
          onChangeAnswerBoxDimensions={handleAnswerBoxDimensionsCommit}
          isGazeMode={isGazeMode}
          onToggleGazeMode={handleToggleGazeMode}
          isSuggestOpen={isSuggestOpen}
          isSuggestMinimized={isSuggestMinimized}
          followUpCount={followUpState.suggestions.length}
          onToggleSuggestPanel={handleToggleSuggestPanel}
          onAutoOpenSuggestPanel={handleAutoOpenSuggestPanel}
          onFollowUpStateChange={setFollowUpState}
          onMainLoadingChange={setIsMainLoading}
          followUpActionsRef={chatFollowUpActionsRef}
        />
      )}

      </div>
      <StealthTooltip />
    </div>
  );
}

export default App;
