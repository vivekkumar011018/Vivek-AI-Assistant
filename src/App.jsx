import AVATAR_DATA_URL from "./assets/avatar";
import { useState, useEffect, useCallback } from 'react';
import './App.css';
import ChatView from './components/ChatView';
import SettingsView from './components/SettingsView';
import StealthTooltip from './components/StealthTooltip';
import { modShortcut } from './utils/platform';
import meetingEar from './services/meetingEar';
import {
  PROVIDER_MODELS,
  initAI,
  getActiveModelInfo,
  setInterviewMode,
  setLatencyMode,
} from './ai';

const EMPTY_HAS_KEYS = { gemini: false, openai: false, claude: false };
const EMPTY_KEY_HINTS = { gemini: '', openai: '', claude: '' };
const DEFAULT_MODELS_BY_PROVIDER = {
  gemini: PROVIDER_MODELS.gemini,
  openai: PROVIDER_MODELS.openai,
  claude: PROVIDER_MODELS.claude,
};

function App() {
  const [view, setView] = useState('chat'); // 'chat' | 'settings'
  const [activeProvider, setActiveProvider] = useState('gemini');
  const [hasKeysByProvider, setHasKeysByProvider] = useState(EMPTY_HAS_KEYS);
  const [keyHintsByProvider, setKeyHintsByProvider] = useState(EMPTY_KEY_HINTS);
  const [selectedModel, setSelectedModel] = useState('gemini-flash-lite-latest');
  const [vertexai, setVertexai] = useState(false);
  const [availableModelsByProvider, setAvailableModelsByProvider] = useState(DEFAULT_MODELS_BY_PROVIDER);
  const [opacity, setOpacity] = useState(82); // 15 to 100 (percentage)
  const [resume, setResume] = useState('');
  const [resumeFileName, setResumeFileName] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [interviewMode, setInterviewModeState] = useState('quick');
  const [latencyMode, setLatencyModeState] = useState('instant');
  const [responseLength, setResponseLength] = useState('concise');
  const [responseTone, setResponseTone] = useState('natural');
  const [earTriggerMode, setEarTriggerModeState] = useState('smart');
  const [customInstructions, setCustomInstructions] = useState('');
  const [autoSnapSolve, setAutoSnapSolve] = useState(false);

  const [status, setStatus] = useState({
    text: 'P',
    color: '#4ade80',
    bg: 'rgba(34, 197, 94, 0.2)',
    title: 'Screen Protection Active (Hidden from Meet, Teams, Zoom, Screenshots)',
  });
  const [isReady, setIsReady] = useState(false);
  const [isLogoMode, setIsLogoMode] = useState(false);
  const [isGazeMode, setIsGazeMode] = useState(false);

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
        const savedResume = vaultData?.resume || '';
        const savedResumeFile = vaultData?.resumeFileName || '';
        const savedJD = vaultData?.jobDescription || '';
        const savedMode = vaultData?.interviewMode || 'quick';
        const savedLatency = vaultData?.latencyMode || 'instant';
        const savedLength = vaultData?.responseLength || 'concise';
        const savedTone = vaultData?.responseTone || 'natural';
        const savedTrigger = vaultData?.earTriggerMode || 'smart';
        const savedCustom = vaultData?.customInstructions || '';
        const savedAutoSnap = !!vaultData?.autoSnapSolve;
        const savedVertexai = Boolean(vaultData?.vertexai);

        const savedModelsMap = {
          gemini:
            Array.isArray(vaultData?.availableModelsByProvider?.gemini) && vaultData.availableModelsByProvider.gemini.length > 0
              ? vaultData.availableModelsByProvider.gemini
              : Array.isArray(vaultData?.availableModels) && vaultData.availableModels.length > 0 && savedProvider === 'gemini'
              ? vaultData.availableModels
              : PROVIDER_MODELS.gemini,
          openai:
            Array.isArray(vaultData?.availableModelsByProvider?.openai) && vaultData.availableModelsByProvider.openai.length > 0
              ? vaultData.availableModelsByProvider.openai
              : PROVIDER_MODELS.openai,
          claude:
            Array.isArray(vaultData?.availableModelsByProvider?.claude) && vaultData.availableModelsByProvider.claude.length > 0
              ? vaultData.availableModelsByProvider.claude
              : PROVIDER_MODELS.claude,
        };

        setActiveProvider(savedProvider);
        setHasKeysByProvider(savedHasKeys);
        setKeyHintsByProvider(savedHints);
        setOpacity(savedOpacity);
        setResume(savedResume);
        setResumeFileName(savedResumeFile);
        setJobDescription(savedJD);
        setInterviewModeState(savedMode);
        setLatencyModeState(savedLatency);
        setResponseLength(savedLength);
        setResponseTone(savedTone);
        setEarTriggerModeState(savedTrigger);
        setCustomInstructions(savedCustom);
        setAutoSnapSolve(savedAutoSnap);
        setVertexai(savedVertexai);
        setAvailableModelsByProvider(savedModelsMap);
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
            color: '#facc15',
            bg: 'rgba(250, 204, 21, 0.18)',
            title: `Click-Through Active (Clicks pass through to windows behind · ${modShortcut('T')})`,
          });
        } else {
          setStatus({
            text: 'P',
            color: '#4ade80',
            bg: 'rgba(34, 197, 94, 0.2)',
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
    const payload = {
      activeProvider: overrides.activeProvider ?? activeProvider,
      model: overrides.model ?? selectedModel,
      vertexai: overrides.vertexai ?? vertexai,
      availableModelsByProvider: overrides.availableModelsByProvider ?? availableModelsByProvider,
      opacity: overrides.opacity ?? opacity,
      resume: overrides.resume ?? resume,
      resumeFileName: overrides.resumeFileName ?? resumeFileName,
      jobDescription: overrides.jobDescription ?? jobDescription,
      interviewMode: overrides.interviewMode ?? interviewMode,
      latencyMode: overrides.latencyMode ?? latencyMode,
      responseLength: overrides.responseLength ?? responseLength,
      responseTone: overrides.responseTone ?? responseTone,
      earTriggerMode: overrides.earTriggerMode ?? earTriggerMode,
      customInstructions: overrides.customInstructions ?? customInstructions,
      autoSnapSolve: overrides.autoSnapSolve ?? autoSnapSolve,
    };
    if (overrides.providerKeys) {
      payload.providerKeys = overrides.providerKeys;
    }
    if (Array.isArray(overrides.clearedProviders) && overrides.clearedProviders.length > 0) {
      payload.clearedProviders = overrides.clearedProviders;
    }

    const res = await window.ghostly.saveApiKeys(payload);
    if (res && typeof res === 'object' && res.hasKeys) {
      setHasKeysByProvider(res.hasKeys);
      setKeyHintsByProvider(res.keyHints || EMPTY_KEY_HINTS);
    }
    return res;
  };

  const handleClearProviderKey = async (targetProvider) => {
    if (window.ghostly?.clearApiKey) {
      const res = await window.ghostly.clearApiKey(targetProvider);
      if (res?.ok && res.hasKeys) {
        setHasKeysByProvider(res.hasKeys);
        setKeyHintsByProvider(res.keyHints || EMPTY_KEY_HINTS);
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

  const handleAutoSnapChange = async (enabled) => {
    setAutoSnapSolve(enabled);
    await persistPrefs({ autoSnapSolve: enabled });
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

  const handleSaveSettings = async (payload) => {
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

    const chosenOpacity = payload?.opacity ?? opacity;
    const newResume = payload?.resume ?? resume;
    const newResumeFileName = payload?.resumeFileName ?? resumeFileName;
    const newJD = payload?.jobDescription ?? jobDescription;
    const chosenMode = payload?.interviewMode || interviewMode;
    const chosenLatency = payload?.latencyMode || latencyMode;
    const chosenLength = payload?.responseLength || responseLength;
    const chosenTone = payload?.responseTone || responseTone;
    const chosenCustom = payload?.customInstructions ?? customInstructions;

    setActiveProvider(chosenProvider);
    setSelectedModel(chosenModel);
    setVertexai(chosenVertexai);
    setAvailableModelsByProvider(updatedModelsMap);
    setOpacity(chosenOpacity);
    setResume(newResume);
    setResumeFileName(newResumeFileName);
    setJobDescription(newJD);
    setInterviewModeState(chosenMode);
    setLatencyModeState(chosenLatency);
    setResponseLength(chosenLength);
    setResponseTone(chosenTone);
    setCustomInstructions(chosenCustom);

    await meetingEar.setSpeedProfile(chosenLatency);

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
      opacity: chosenOpacity,
      resume: newResume,
      resumeFileName: newResumeFileName,
      jobDescription: newJD,
      interviewMode: chosenMode,
      latencyMode: chosenLatency,
      responseLength: chosenLength,
      responseTone: chosenTone,
      customInstructions: chosenCustom,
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
        mode: chosenMode,
        latencyMode: chosenLatency,
        responseLength: chosenLength,
        responseTone: chosenTone,
        customInstructions: chosenCustom,
        resume: newResume,
        jobDescription: newJD,
      });
      setIsReady(true);
      setView('chat');
    } else {
      setIsReady(false);
    }
  };

  const modelInfo = getActiveModelInfo();
  const bgAlpha = (opacity / 100).toFixed(2);
  const blurPx = Math.max(2, Math.round((opacity / 100) * 16));
  const hasResumeContext = !!(resume.trim() || jobDescription.trim());
  const activeGazeUI = isGazeMode && view === 'chat';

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
            backgroundColor: `rgba(18, 18, 22, ${Math.max(0.65, Number(bgAlpha))})`,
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
      className={`hud ${activeGazeUI ? 'hud-gaze' : ''}`}
      style={{
        backgroundColor: `rgba(18, 18, 22, ${bgAlpha})`,
        backdropFilter: `blur(${blurPx}px)`,
        WebkitBackdropFilter: `blur(${blurPx}px)`,
        borderColor: activeGazeUI
          ? 'rgba(129, 140, 248, 0.35)'
          : `rgba(255, 255, 255, ${Math.max(0.04, (opacity / 100) * 0.14)})`,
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
            onClick={() => (view === 'settings' ? setView('chat') : handleOpenSettings())}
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
          currentProvider={activeProvider}
          savedHasKeys={hasKeysByProvider}
          savedKeyHints={keyHintsByProvider}
          currentModel={selectedModel}
          currentVertexai={vertexai}
          savedModelsByProvider={availableModelsByProvider}
          currentOpacity={opacity}
          currentResume={resume}
          currentResumeFileName={resumeFileName}
          currentJobDescription={jobDescription}
          currentInterviewMode={interviewMode}
          currentLatencyMode={latencyMode}
          currentResponseLength={responseLength}
          currentResponseTone={responseTone}
          currentCustomInstructions={customInstructions}
          onOpacityChange={handleOpacityLiveChange}
          onClearProviderKey={handleClearProviderKey}
          onSave={handleSaveSettings}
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
          autoSnapSolve={autoSnapSolve}
          onAutoSnapChange={handleAutoSnapChange}
          hasResumeContext={hasResumeContext}
          onOpenSettings={handleOpenSettings}
          isGazeMode={isGazeMode}
          onToggleGazeMode={handleToggleGazeMode}
        />
      )}

      <StealthTooltip />
    </div>
  );
}

export default App;
