import { useState, useRef, useEffect, useCallback } from 'react';
import {
  discoverAndTestModels,
  detectProviderFromKey,
  normalizeApiKey,
  PROVIDERS,
  PROVIDER_MODELS,
  INTERVIEW_MODES,
  LATENCY_PROFILES,
  RESPONSE_LENGTH_OPTIONS,
  RESPONSE_TONE_OPTIONS,
} from '../ai';
import { isMacPlatform } from '../utils/platform';
import { formatResponseSeconds } from '../utils/timeFormat';
import { copyTextSafely } from '../utils/clipboard';
import { buildSectionSavePayload, getSectionDirtyState } from '../utils/settingsSections';
import {
  DEFAULT_ANSWER_BOX_WIDTH,
  DEFAULT_ANSWER_BOX_MAX_HEIGHT,
  MIN_ANSWER_BOX_WIDTH,
  MAX_ANSWER_BOX_WIDTH,
  MIN_ANSWER_BOX_MAX_HEIGHT,
  MAX_ANSWER_BOX_MAX_HEIGHT,
  computeAnswerBoxStyleVars,
} from '../utils/answerBoxLayout';

const OPACITY_PRESETS = [
  { label: '🌟 25%', value: 25, desc: 'Barely visible' },
  { label: '🌫️ 55%', value: 55, desc: 'Balanced' },
  { label: '🔮 82%', value: 82, desc: 'Frosted glass' },
  { label: '⬛ 96%', value: 96, desc: 'Max contrast' },
];

const QUICK_NAV = [
  { id: 'sec-pdf', label: '📎 PDF Upload' },
  { id: 'sec-role', label: '🎯 Role & Bio' },
  { id: 'sec-api', label: '🔑 AI & Key' },
  { id: 'sec-tuning', label: '🎛️ AI Tuning' },
  { id: 'sec-display', label: '✨ Display' },
  { id: 'sec-logs', label: '📜 Logs' },
];

const PREFERRED_DEFAULT_MODELS = {
  gemini: ['gemini-flash-lite-latest', 'gemini-flash-latest'],
  openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
  claude: ['claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001', 'claude-3-7-sonnet-latest'],
};

function pickPreferredModel(models = [], providerId = 'gemini') {
  const prefs = PREFERRED_DEFAULT_MODELS[providerId] || [];
  for (const id of prefs) {
    if (models.some((m) => m.id === id)) return id;
  }
  return models[0]?.id || prefs[0] || 'gemini-flash-lite-latest';
}

function shouldAutoScanKey(cleanKey, targetProvider) {
  if (!cleanKey) return false;
  if (targetProvider === 'claude') {
    return /^sk-ant-[0-9A-Za-z._-]{25,}$/.test(cleanKey);
  }
  if (targetProvider === 'openai') {
    return /^sk-(?!ant-)[0-9A-Za-z._-]{25,}$/.test(cleanKey);
  }
  return /^(AIza|AQ\.)[0-9A-Za-z._-]{25,}$/.test(cleanKey);
}

function compactModelEntry(m, available = true) {
  if (!m || !m.id) return null;
  const base = {
    id: m.id,
    provider: m.provider || 'gemini',
    shortName: m.shortName || m.id,
    fullName: m.fullName || m.id,
    desc: m.desc || '',
  };
  if (available) {
    if (typeof m.latencyMs === 'number') base.latencyMs = m.latencyMs;
    return base;
  }
  return {
    ...base,
    error: m.error || 'Connection failed',
    statusCode: typeof m.statusCode === 'number' ? m.statusCode : null,
    ...(typeof m.latencyMs === 'number' ? { latencyMs: m.latencyMs } : {}),
  };
}

export default function SettingsView({
  isReady = false,
  cursorStealth = true,
  onToggleCursorStealth,
  currentProvider = 'gemini',
  savedHasKeys = { gemini: false, openai: false, claude: false },
  savedKeyHints = { gemini: '', openai: '', claude: '' },
  savedHasDeepgramKey = false,
  savedDeepgramKeyHint = '',
  onSaveDeepgramKey,
  onClearDeepgramKey,
  currentModel = '',
  currentVertexai = false,
  savedModelsByProvider = PROVIDER_MODELS,
  savedUnavailableByProvider = { gemini: [], openai: [], claude: [] },
  currentOpacity = 82,
  currentResponseOpacity = 82,
  currentAnswerBoxWidth = DEFAULT_ANSWER_BOX_WIDTH,
  currentAnswerBoxMaxHeight = DEFAULT_ANSWER_BOX_MAX_HEIGHT,
  currentResume = '',
  currentResumeFileName = '',
  currentJobDescription = '',
  currentInterviewMode = 'quick',
  currentLatencyMode = 'instant',
  currentResponseLength = 'concise',
  currentResponseTone = 'natural',
  currentCustomInstructions = '',
  onOpacityChange,
  onResponseOpacityChange,
  onAnswerBoxDimensionsChange,
  onClearProviderKey,
  onSaveSection,
  onBackToChat,
}) {
  const initialProvider = PROVIDERS.some((p) => p.id === currentProvider) ? currentProvider : 'gemini';
  const initialUnavailableByProvider = {
    gemini: Array.isArray(savedUnavailableByProvider?.gemini) ? savedUnavailableByProvider.gemini : [],
    openai: Array.isArray(savedUnavailableByProvider?.openai) ? savedUnavailableByProvider.openai : [],
    claude: Array.isArray(savedUnavailableByProvider?.claude) ? savedUnavailableByProvider.claude : [],
  };
  const resolveInitialModels = (p) => {
    const savedList = savedModelsByProvider?.[p];
    if (Array.isArray(savedList) && (savedList.length > 0 || initialUnavailableByProvider[p].length > 0)) {
      return savedList;
    }
    return PROVIDER_MODELS[p];
  };
  const initialModelsByProvider = {
    gemini: resolveInitialModels('gemini'),
    openai: resolveInitialModels('openai'),
    claude: resolveInitialModels('claude'),
  };
  const initialScannedByProvider = {
    gemini: Boolean(
      savedHasKeys?.gemini &&
        (initialModelsByProvider.gemini.some((m) => typeof m.latencyMs === 'number') ||
          initialUnavailableByProvider.gemini.length > 0)
    ),
    openai: Boolean(
      savedHasKeys?.openai &&
        (initialModelsByProvider.openai.some((m) => typeof m.latencyMs === 'number') ||
          initialUnavailableByProvider.openai.length > 0)
    ),
    claude: Boolean(
      savedHasKeys?.claude &&
        (initialModelsByProvider.claude.some((m) => typeof m.latencyMs === 'number') ||
          initialUnavailableByProvider.claude.length > 0)
    ),
  };

  const [provider, setProvider] = useState(initialProvider);
  // Holds ONLY newly typed/pasted replacement keys — never populated with existing secrets from Vault
  const [draftKeysByProvider, setDraftKeysByProvider] = useState({
    gemini: '',
    openai: '',
    claude: '',
  });
  const [deepgramDraftKey, setDeepgramDraftKey] = useState('');
  const [savingDeepgram, setSavingDeepgram] = useState(false);
  const [deepgramFeedback, setDeepgramFeedback] = useState(null);
  const [modelsByProvider, setModelsByProvider] = useState(initialModelsByProvider);
  const initialSelectedModels = {
    gemini:
      initialProvider === 'gemini' && currentModel
        ? currentModel
        : pickPreferredModel(initialModelsByProvider.gemini, 'gemini'),
    openai:
      initialProvider === 'openai' && currentModel
        ? currentModel
        : pickPreferredModel(initialModelsByProvider.openai, 'openai'),
    claude:
      initialProvider === 'claude' && currentModel
        ? currentModel
        : pickPreferredModel(initialModelsByProvider.claude, 'claude'),
  };
  const [selectedModelByProvider, setSelectedModelByProvider] = useState(initialSelectedModels);
  const [vertexaiByProvider, setVertexaiByProvider] = useState({
    gemini: Boolean(currentVertexai),
    openai: false,
    claude: false,
  });
  const [unavailableByProvider, setUnavailableByProvider] = useState(initialUnavailableByProvider);
  const [scannedByProvider, setScannedByProvider] = useState(initialScannedByProvider);
  const [scanProgress, setScanProgress] = useState(null);
  const [modelFilterTab, setModelFilterTab] = useState('selected'); // 'selected' | 'available' | 'unavailable'

  const [opacity, setOpacity] = useState(currentOpacity);
  const [responseOpacity, setResponseOpacity] = useState(currentResponseOpacity);
  const [answerBoxWidth, setAnswerBoxWidth] = useState(currentAnswerBoxWidth);
  const [answerBoxMaxHeight, setAnswerBoxMaxHeight] = useState(currentAnswerBoxMaxHeight);
  const [resume, setResume] = useState(currentResume || '');
  const [resumeFileName, setResumeFileName] = useState(currentResumeFileName || '');
  const [resumePages, setResumePages] = useState(null);
  const [jobDescription, setJobDescription] = useState(currentJobDescription || '');
  const [interviewMode, setInterviewMode] = useState(currentInterviewMode || 'quick');
  const [latencyMode, setLatencyMode] = useState(currentLatencyMode || 'instant');
  const [responseLength, setResponseLength] = useState(currentResponseLength || 'concise');
  const [responseTone, setResponseTone] = useState(currentResponseTone || 'natural');
  const [customInstructions, setCustomInstructions] = useState(currentCustomInstructions || '');

  const [showKey, setShowKey] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [isExtractingPdf, setIsExtractingPdf] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [activeNav, setActiveNav] = useState('sec-pdf');
  const [pdfFeedback, setPdfFeedback] = useState(null);
  const [apiFeedback, setApiFeedback] = useState(null);
  const [sectionFeedback, setSectionFeedback] = useState({
    pdf: null,
    role: null,
    api: null,
    tuning: null,
    display: null,
  });
  const [savingSection, setSavingSection] = useState(null);
  const [hasPendingScanChanges, setHasPendingScanChanges] = useState(false);
  const [showLogViewer, setShowLogViewer] = useState(false);
  const [logEntries, setLogEntries] = useState([]);
  const [logFilePath, setLogFilePath] = useState('');
  const [logCategoryFilter, setLogCategoryFilter] = useState('all');
  const [logStatusMsg, setLogStatusMsg] = useState('');

  const refreshLogs = useCallback(async (category = logCategoryFilter) => {
    if (!window.ghostly?.getRecentLogs) return;
    const res = await window.ghostly.getRecentLogs({ limit: 150, category });
    if (res?.ok) {
      setLogEntries(Array.isArray(res.entries) ? [...res.entries].reverse() : []);
      setLogFilePath(res.logFilePath || '');
    }
  }, [logCategoryFilter]);
  const [savedSnapshot, setSavedSnapshot] = useState(() => ({
    resume: currentResume || '',
    resumeFileName: currentResumeFileName || '',
    jobDescription: currentJobDescription || '',
    provider: initialProvider,
    model: initialSelectedModels[initialProvider] || '',
    vertexai: Boolean(currentVertexai),
    interviewMode: currentInterviewMode || 'quick',
    latencyMode: currentLatencyMode || 'instant',
    responseLength: currentResponseLength || 'concise',
    responseTone: currentResponseTone || 'natural',
    customInstructions: currentCustomInstructions || '',
    opacity: currentOpacity,
    responseOpacity: currentResponseOpacity,
    answerBoxWidth: currentAnswerBoxWidth,
    answerBoxMaxHeight: currentAnswerBoxMaxHeight,
  }));

  const fileInputRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const scanAbortRef = useRef(null);
  const autoScanTimerRef = useRef(null);
  const lastScannedKeysRef = useRef({ gemini: '', openai: '', claude: '' });

  useEffect(() => {
    return () => {
      if (autoScanTimerRef.current) clearTimeout(autoScanTimerRef.current);
      if (scanAbortRef.current) scanAbortRef.current.abort();
    };
  }, []);

  const activeProviderMeta = PROVIDERS.find((p) => p.id === provider) || PROVIDERS[0];
  const draftKey = draftKeysByProvider[provider] || '';
  const cleanDraftKey = normalizeApiKey(draftKey);
  const hasStoredKey = Boolean(savedHasKeys?.[provider]);
  const storedKeyHint = savedKeyHints?.[provider] || '';
  const hasConfiguredActiveKey = Boolean(cleanDraftKey || hasStoredKey);

  const availableModels = modelsByProvider[provider] ?? PROVIDER_MODELS[provider] ?? [];
  const unavailableModels = unavailableByProvider[provider] || [];
  const model = selectedModelByProvider[provider] || availableModels[0]?.id || '';
  const selectedModelObj = availableModels.find((m) => m.id === model) || null;
  const savedModelIdForProvider =
    provider === savedSnapshot.provider && savedHasKeys?.[provider] ? savedSnapshot.model : '';
  const savedModelObj = savedModelIdForProvider
    ? availableModels.find((m) => m.id === savedModelIdForProvider) || {
        id: savedModelIdForProvider,
        fullName: savedModelIdForProvider,
        shortName: savedModelIdForProvider,
      }
    : null;
  const isSelectedSaved = Boolean(
    selectedModelObj &&
      savedModelIdForProvider &&
      selectedModelObj.id === savedModelIdForProvider
  );
  const hasScanned = Boolean(scannedByProvider[provider]);
  const dirty = getSectionDirtyState(
    {
      resume,
      resumeFileName,
      jobDescription,
      cleanDraftKey,
      provider,
      model,
      vertexai: Boolean(vertexaiByProvider[provider]),
      hasPendingScanChanges,
      interviewMode,
      latencyMode,
      responseLength,
      responseTone,
      customInstructions,
      opacity,
      responseOpacity,
      answerBoxWidth,
      answerBoxMaxHeight,
    },
    savedSnapshot
  );
  const unsavedSectionNames = [
    dirty.pdf ? 'Resume PDF' : null,
    dirty.role && !dirty.pdf
      ? 'Role & Bio'
      : dirty.role && dirty.pdf && jobDescription !== savedSnapshot.jobDescription
      ? 'Target Role'
      : null,
    dirty.api ? `${activeProviderMeta.shortLabel} & Model` : null,
    dirty.tuning ? 'AI Tuning' : null,
    dirty.display ? 'Display' : null,
  ].filter(Boolean);

  const setFeedbackForSection = (sectionId, feedback) => {
    setSectionFeedback((prev) => ({ ...prev, [sectionId]: feedback }));
  };

  const scrollToSection = (sectionId) => {
    setActiveNav(sectionId);
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleSliderChange = (e) => {
    const val = Number(e.target.value);
    setOpacity(val);
    setFeedbackForSection('display', null);
    if (onOpacityChange) onOpacityChange(val);
  };

  const handlePresetClick = (val) => {
    setOpacity(val);
    setFeedbackForSection('display', null);
    if (onOpacityChange) onOpacityChange(val);
  };

  const handleResponseSliderChange = (e) => {
    const val = Number(e.target.value);
    setResponseOpacity(val);
    setFeedbackForSection('display', null);
    if (onResponseOpacityChange) onResponseOpacityChange(val);
  };

  const handleResponsePresetClick = (val) => {
    setResponseOpacity(val);
    setFeedbackForSection('display', null);
    if (onResponseOpacityChange) onResponseOpacityChange(val);
  };

  const handleBoxWidthChange = (val) => {
    const next = Number(val);
    setAnswerBoxWidth(next);
    setFeedbackForSection('display', null);
    onAnswerBoxDimensionsChange?.({ widthPct: next, maxHeightPx: answerBoxMaxHeight });
  };

  const handleBoxHeightChange = (val) => {
    const next = Number(val);
    setAnswerBoxMaxHeight(next);
    setFeedbackForSection('display', null);
    onAnswerBoxDimensionsChange?.({ widthPct: answerBoxWidth, maxHeightPx: next });
  };

  const handleResetBoxDimensions = () => {
    setAnswerBoxWidth(DEFAULT_ANSWER_BOX_WIDTH);
    setAnswerBoxMaxHeight(DEFAULT_ANSWER_BOX_MAX_HEIGHT);
    setFeedbackForSection('display', null);
    onAnswerBoxDimensionsChange?.({
      widthPct: DEFAULT_ANSWER_BOX_WIDTH,
      maxHeightPx: DEFAULT_ANSWER_BOX_MAX_HEIGHT,
    });
  };

  const applyExtractedResume = (res) => {
    if (!res) return;
    if (res.canceled) return;
    if (res.success && res.text) {
      setResume(res.text);
      setResumeFileName(res.fileName || 'resume.pdf');
      setResumePages(res.pages || null);
      setFeedbackForSection('pdf', null);
      setPdfFeedback({
        type: 'success',
        message: `Loaded "${res.fileName}"${res.pages ? ` (${res.pages} page${res.pages > 1 ? 's' : ''})` : ''} · ${res.text.length.toLocaleString()} chars ready for AI`,
      });
    } else {
      setPdfFeedback({
        type: 'error',
        message: res.error || 'Could not extract text from this file.',
      });
    }
  };

  const handlePickResumeClick = async () => {
    setPdfFeedback(null);
    if (window.ghostly?.pickAndExtractResume) {
      setIsExtractingPdf(true);
      try {
        const res = await window.ghostly.pickAndExtractResume();
        applyExtractedResume(res);
      } catch (err) {
        setPdfFeedback({ type: 'error', message: err.message || 'File picker failed' });
      } finally {
        setIsExtractingPdf(false);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleFallbackFileInput = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processDroppedOrPickedFile(file);
  };

  const processDroppedOrPickedFile = async (file) => {
    if (!file) return;
    setPdfFeedback(null);
    setIsExtractingPdf(true);
    try {
      if (window.ghostly?.extractResumeFile) {
        const res = await window.ghostly.extractResumeFile(file);
        applyExtractedResume(res);
      } else {
        const content = await file.text();
        if (content.trim()) {
          applyExtractedResume({
            success: true,
            fileName: file.name,
            text: content.slice(0, 12000),
          });
        } else {
          setPdfFeedback({ type: 'error', message: 'Selected file is empty.' });
        }
      }
    } catch (err) {
      setPdfFeedback({ type: 'error', message: err.message || 'Failed to read resume file.' });
    } finally {
      setIsExtractingPdf(false);
    }
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await processDroppedOrPickedFile(file);
    }
  };

  const handleClearResume = () => {
    setResume('');
    setResumeFileName('');
    setResumePages(null);
    setPdfFeedback(null);
    setFeedbackForSection('pdf', null);
  };

  const runModelScan = useCallback(
    async (targetKey, explicitProvider = provider, { useStoredKey = false } = {}) => {
      const clean = normalizeApiKey(targetKey);
      const targetProvider = detectProviderFromKey(clean) || explicitProvider || provider;
      const targetMeta = PROVIDERS.find((p) => p.id === targetProvider) || PROVIDERS[0];

      if (!clean && !useStoredKey) {
        setApiFeedback({ type: 'error', message: `Enter a ${targetMeta.shortLabel} API key first.` });
        return { ok: false, error: `Enter a ${targetMeta.shortLabel} API key first.` };
      }

      if (targetProvider !== provider) {
        setProvider(targetProvider);
        if (targetKey) {
          setDraftKeysByProvider((prev) => ({ ...prev, [targetProvider]: targetKey }));
        }
      }

      if (autoScanTimerRef.current) {
        clearTimeout(autoScanTimerRef.current);
        autoScanTimerRef.current = null;
      }
      if (scanAbortRef.current) {
        scanAbortRef.current.abort();
      }

      const controller = new AbortController();
      scanAbortRef.current = controller;

      setIsValidating(true);
      setApiFeedback(null);
      setScanProgress({
        completed: 0,
        total: 0,
        availableCount: 0,
        unavailableCount: 0,
        currentModelId: '',
      });

      try {
        const check = await discoverAndTestModels(clean, {
          provider: targetProvider,
          useStoredKey: Boolean(useStoredKey && !clean),
          signal: controller.signal,
          onProgress: (prog) => {
            if (!controller.signal.aborted) {
              setScanProgress(prog);
            }
          },
        });

        if (controller.signal.aborted) {
          return { ok: false, aborted: true };
        }

        setIsValidating(false);
        setScanProgress(null);

        if (check.ok && check.availableModels.length > 0) {
          const foundAvailable = check.availableModels
            .map((m) => compactModelEntry(m, true))
            .filter(Boolean);
          const foundUnavailable = (check.unavailableModels || [])
            .map((u) => compactModelEntry(u, false))
            .filter(Boolean);
          const isVertex = Boolean(check.vertexai);

          setModelsByProvider((prev) => ({ ...prev, [targetProvider]: foundAvailable }));
          setUnavailableByProvider((prev) => ({ ...prev, [targetProvider]: foundUnavailable }));
          setVertexaiByProvider((prev) => ({ ...prev, [targetProvider]: isVertex }));
          setScannedByProvider((prev) => ({ ...prev, [targetProvider]: true }));
          setModelFilterTab('selected');
          if (clean) {
            lastScannedKeysRef.current[targetProvider] = clean;
          }
          setHasPendingScanChanges(true);

          let resolvedModel = selectedModelByProvider[targetProvider];
          if (!foundAvailable.some((m) => m.id === resolvedModel)) {
            resolvedModel = pickPreferredModel(foundAvailable, targetProvider);
            setSelectedModelByProvider((prev) => ({ ...prev, [targetProvider]: resolvedModel }));
          }

          setApiFeedback({
            type: 'success',
            message: `Connected to ${targetMeta.shortLabel}${isVertex ? ' (Vertex AI)' : ''}: ${
              foundAvailable.length
            } available · ${foundUnavailable.length} unavailable${
              foundUnavailable.length === 0 ? ' (all tested models ready)' : ''
            }.`,
          });

          return {
            ok: true,
            provider: targetProvider,
            modelId: resolvedModel,
            vertexai: isVertex,
            availableModels: foundAvailable,
            unavailableModels: foundUnavailable,
          };
        }

        const foundUnavailable = (check.unavailableModels || [])
          .map((u) => compactModelEntry(u, false))
          .filter(Boolean);
        const testedAnyModel =
          (Array.isArray(check.allTested) && check.allTested.length > 0) || foundUnavailable.length > 0;

        if (testedAnyModel) {
          setModelsByProvider((prev) => ({ ...prev, [targetProvider]: [] }));
          setUnavailableByProvider((prev) => ({ ...prev, [targetProvider]: foundUnavailable }));
          setScannedByProvider((prev) => ({ ...prev, [targetProvider]: true }));
        } else {
          setModelsByProvider((prev) => ({ ...prev, [targetProvider]: PROVIDER_MODELS[targetProvider] }));
          setUnavailableByProvider((prev) => ({ ...prev, [targetProvider]: [] }));
          setScannedByProvider((prev) => ({ ...prev, [targetProvider]: false }));
        }
        setModelFilterTab(testedAnyModel ? 'unavailable' : 'selected');
        setApiFeedback({
          type: 'error',
          message: testedAnyModel
            ? `0 models available · ${foundUnavailable.length} failed to connect (${
                check.error || 'see details below'
              }).`
            : check.error || `No usable ${targetMeta.shortLabel} models connected with this API key.`,
        });
        return {
          ok: false,
          error: check.error,
          unavailableModels: foundUnavailable,
        };
      } catch (err) {
        if (controller.signal.aborted || err?.name === 'AbortError') {
          return { ok: false, aborted: true };
        }
        setIsValidating(false);
        setScanProgress(null);
        const msg = err?.message || 'Failed to test models with this API key.';
        setApiFeedback({ type: 'error', message: msg });
        return { ok: false, error: msg };
      }
    },
    [provider, selectedModelByProvider]
  );

  const handleSelectProvider = (nextProvider) => {
    if (nextProvider === provider) return;
    if (autoScanTimerRef.current) {
      clearTimeout(autoScanTimerRef.current);
      autoScanTimerRef.current = null;
    }
    if (scanAbortRef.current) {
      scanAbortRef.current.abort();
      scanAbortRef.current = null;
    }
    setIsValidating(false);
    setScanProgress(null);
    setApiFeedback(null);
    setFeedbackForSection('api', null);
    setModelFilterTab('selected');
    setProvider(nextProvider);
  };

  const handleKeyChange = (e) => {
    const nextVal = e.target.value;
    const clean = normalizeApiKey(nextVal);
    const detected = detectProviderFromKey(clean);
    const targetProvider = detected || provider;

    if (detected && detected !== provider) {
      setProvider(detected);
      setDraftKeysByProvider((prev) => ({ ...prev, [detected]: nextVal }));
      setModelFilterTab('selected');
    } else {
      setDraftKeysByProvider((prev) => ({ ...prev, [provider]: nextVal }));
    }

    setApiFeedback(null);
    setFeedbackForSection('api', null);

    if (autoScanTimerRef.current) {
      clearTimeout(autoScanTimerRef.current);
      autoScanTimerRef.current = null;
    }

    if (clean !== lastScannedKeysRef.current[targetProvider] && shouldAutoScanKey(clean, targetProvider)) {
      autoScanTimerRef.current = setTimeout(() => {
        runModelScan(clean, targetProvider);
      }, 450);
    }
  };

  const handleTestApiKey = async () => {
    if (cleanDraftKey) {
      await runModelScan(cleanDraftKey, provider);
    } else if (hasStoredKey) {
      await runModelScan('', provider, { useStoredKey: true });
    }
  };

  const handleRemoveStoredKey = async () => {
    setDraftKeysByProvider((prev) => ({ ...prev, [provider]: '' }));
    lastScannedKeysRef.current[provider] = '';
    setModelsByProvider((prev) => ({ ...prev, [provider]: PROVIDER_MODELS[provider] }));
    setScannedByProvider((prev) => ({ ...prev, [provider]: false }));
    setUnavailableByProvider((prev) => ({ ...prev, [provider]: [] }));
    setModelFilterTab('selected');
    setHasPendingScanChanges(false);
    setFeedbackForSection('api', null);
    if (onClearProviderKey) {
      await onClearProviderKey(provider);
    }
    setApiFeedback({
      type: 'success',
      message: `${activeProviderMeta.shortLabel} key removed from OS Vault.`,
    });
  };

  const handleSavePdfSection = async () => {
    if (!onSaveSection) return;
    setSavingSection('pdf');
    setFeedbackForSection('pdf', null);
    try {
      const payload = buildSectionSavePayload('pdf', { resume, resumeFileName });
      const res = await onSaveSection('pdf', payload);
      if (res?.ok !== false) {
        setSavedSnapshot((prev) => ({
          ...prev,
          resume: payload.resume,
          resumeFileName: payload.resumeFileName,
        }));
        setFeedbackForSection('pdf', {
          type: 'success',
          message: payload.resume.trim()
            ? `Saved resume${payload.resumeFileName ? ` (${payload.resumeFileName})` : ''} only!`
            : 'Cleared saved resume.',
        });
      } else {
        setFeedbackForSection('pdf', { type: 'error', message: res?.error || 'Failed to save resume.' });
      }
    } catch (err) {
      setFeedbackForSection('pdf', { type: 'error', message: err?.message || 'Failed to save resume.' });
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveRoleSection = async () => {
    if (!onSaveSection) return;
    setSavingSection('role');
    setFeedbackForSection('role', null);
    try {
      const payload = buildSectionSavePayload('role', { resume, resumeFileName, jobDescription });
      const res = await onSaveSection('role', payload);
      if (res?.ok !== false) {
        setSavedSnapshot((prev) => ({
          ...prev,
          resume: payload.resume,
          resumeFileName: payload.resumeFileName,
          jobDescription: payload.jobDescription,
        }));
        setFeedbackForSection('role', {
          type: 'success',
          message: 'Saved resume text & target role!',
        });
      } else {
        setFeedbackForSection('role', { type: 'error', message: res?.error || 'Failed to save role & summary.' });
      }
    } catch (err) {
      setFeedbackForSection('role', { type: 'error', message: err?.message || 'Failed to save role & summary.' });
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveApiSection = async () => {
    if (!onSaveSection) return;
    const clean = cleanDraftKey;
    const targetProvider = (clean && detectProviderFromKey(clean)) || provider;
    const targetHasStored = Boolean(savedHasKeys?.[targetProvider]);
    const targetMeta = PROVIDERS.find((p) => p.id === targetProvider) || PROVIDERS[0];

    if (!clean && !targetHasStored) {
      setFeedbackForSection('api', {
        type: 'error',
        message: `Please enter a ${targetMeta.shortLabel} API key before saving.`,
      });
      return;
    }

    setSavingSection('api');
    setFeedbackForSection('api', null);

    const newProviderKeys = {};
    for (const p of ['gemini', 'openai', 'claude']) {
      const val = normalizeApiKey(draftKeysByProvider[p] || '');
      if (val) newProviderKeys[p] = val;
    }
    if (clean) {
      newProviderKeys[targetProvider] = clean;
    }

    const currentProviderModels = modelsByProvider[targetProvider] || PROVIDER_MODELS[targetProvider] || [];
    const currentProviderModel =
      selectedModelByProvider[targetProvider] || pickPreferredModel(currentProviderModels, targetProvider);

    let resolvedProvider = targetProvider;
    let resolvedModel = currentProviderModel;
    let resolvedVertexai = Boolean(vertexaiByProvider[targetProvider]);
    let resolvedModels = currentProviderModels;
    let resolvedAvailableByProvider = modelsByProvider;
    let resolvedUnavailableByProvider = unavailableByProvider;

    if (clean && clean !== lastScannedKeysRef.current[targetProvider]) {
      const check = await runModelScan(clean, targetProvider);
      if (check.aborted) {
        setSavingSection(null);
        return;
      }
      if (!check.ok) {
        setSavingSection(null);
        setFeedbackForSection('api', {
          type: 'error',
          message: check.error || 'API key verification failed — check the errors above.',
        });
        return;
      }
      resolvedProvider = check.provider || targetProvider;
      resolvedModel = check.modelId || currentProviderModel;
      resolvedVertexai = Boolean(check.vertexai);
      resolvedModels = check.availableModels || currentProviderModels;
      resolvedAvailableByProvider = {
        ...modelsByProvider,
        [resolvedProvider]: resolvedModels,
      };
      resolvedUnavailableByProvider = {
        ...unavailableByProvider,
        [resolvedProvider]: check.unavailableModels || [],
      };
    }

    try {
      const savePayload = buildSectionSavePayload('api', {
        provider: resolvedProvider,
        newApiKey: clean || '',
        newProviderKeys,
        useStoredKey: !clean && targetHasStored,
        model: resolvedModel,
        vertexai: resolvedVertexai,
        availableModels: resolvedModels,
        availableModelsByProvider: resolvedAvailableByProvider,
        unavailableModelsByProvider: resolvedUnavailableByProvider,
      });

      const res = await onSaveSection('api', savePayload);
      if (res?.ok !== false) {
        const resolvedMeta = PROVIDERS.find((p) => p.id === resolvedProvider) || targetMeta;
        const modelLabel = resolvedModels.find((m) => m.id === resolvedModel)?.shortName || resolvedModel;
        setDraftKeysByProvider((prev) => ({ ...prev, [resolvedProvider]: '' }));
        lastScannedKeysRef.current[resolvedProvider] = '';
        setHasPendingScanChanges(false);
        setSavedSnapshot((prev) => ({
          ...prev,
          provider: resolvedProvider,
          model: resolvedModel,
          vertexai: resolvedVertexai,
        }));
        setFeedbackForSection('api', {
          type: 'success',
          message: `Saved ${resolvedMeta.shortLabel} (${modelLabel}) to OS Vault!`,
        });
      } else {
        setFeedbackForSection('api', { type: 'error', message: res?.error || 'Failed to save API settings.' });
      }
    } catch (err) {
      setFeedbackForSection('api', { type: 'error', message: err?.message || 'Failed to save API settings.' });
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveTuningSection = async () => {
    if (!onSaveSection) return;
    setSavingSection('tuning');
    setFeedbackForSection('tuning', null);
    try {
      const payload = buildSectionSavePayload('tuning', {
        interviewMode,
        latencyMode,
        responseLength,
        responseTone,
        customInstructions,
      });
      const res = await onSaveSection('tuning', payload);
      if (res?.ok !== false) {
        setSavedSnapshot((prev) => ({
          ...prev,
          interviewMode: payload.interviewMode,
          latencyMode: payload.latencyMode,
          responseLength: payload.responseLength,
          responseTone: payload.responseTone,
          customInstructions: payload.customInstructions,
        }));
        setFeedbackForSection('tuning', {
          type: 'success',
          message: 'Saved AI response tuning!',
        });
      } else {
        setFeedbackForSection('tuning', { type: 'error', message: res?.error || 'Failed to save AI tuning.' });
      }
    } catch (err) {
      setFeedbackForSection('tuning', { type: 'error', message: err?.message || 'Failed to save AI tuning.' });
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveDisplaySection = async () => {
    if (!onSaveSection) return;
    setSavingSection('display');
    setFeedbackForSection('display', null);
    try {
      const payload = buildSectionSavePayload('display', {
        opacity,
        responseOpacity,
        answerBoxWidth,
        answerBoxMaxHeight,
      });
      const res = await onSaveSection('display', payload);
      if (res?.ok !== false) {
        setSavedSnapshot((prev) => ({
          ...prev,
          opacity: payload.opacity,
          responseOpacity: payload.responseOpacity,
          answerBoxWidth: payload.answerBoxWidth,
          answerBoxMaxHeight: payload.answerBoxMaxHeight,
        }));
        setFeedbackForSection('display', {
          type: 'success',
          message: `Saved display (Outer ${payload.opacity}% · Ans ${payload.responseOpacity}% · Box ${payload.answerBoxWidth}% ${payload.answerBoxMaxHeight > 0 ? `× ${payload.answerBoxMaxHeight}px` : 'Auto'})!`,
        });
      } else {
        setFeedbackForSection('display', { type: 'error', message: res?.error || 'Failed to save display settings.' });
      }
    } catch (err) {
      setFeedbackForSection('display', { type: 'error', message: err?.message || 'Failed to save display settings.' });
    } finally {
      setSavingSection(null);
    }
  };

  const hasResumeLoaded = !!resume.trim();
  const hasRoleLoaded = !!jobDescription.trim();
  const hasAnyFallbackAudioProvider = Boolean(
    normalizeApiKey(draftKeysByProvider.gemini || '') ||
      normalizeApiKey(draftKeysByProvider.openai || '') ||
      savedHasKeys?.gemini ||
      savedHasKeys?.openai
  );

  return (
    <div className="settings-shell">
      {/* ─── Sticky Section Jump Tabs ──────────────────────────────── */}
      <div className="settings-nav-bar" role="tablist" aria-label="Settings sections">
        {QUICK_NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`settings-nav-pill ${activeNav === item.id ? 'settings-nav-pill-active' : ''}`}
            onClick={() => scrollToSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* ─── Scrollable Modular Sections ───────────────────────────── */}
      <div className="settings-container" ref={scrollContainerRef}>
        {/* ═══════════════════════════════════════════════════════════
            SECTION 1: RESUME PDF / DOCUMENT UPLOAD
           ═══════════════════════════════════════════════════════════ */}
        <section id="sec-pdf" className="settings-card">
          <div className="section-header-row">
            <div className="section-title-group">
              <span className="section-num-badge">1</span>
              <h3 className="settings-title">📄 Resume PDF Upload</h3>
            </div>
            <span className={`context-status-badge ${hasResumeLoaded ? 'context-active' : ''}`}>
              {hasResumeLoaded ? '✓ AI Knows Candidate' : 'Pre-Load'}
            </span>
          </div>
          <p className="settings-desc">
            Upload your <strong>PDF</strong>, DOCX, or TXT resume once so Vivek AI knows your projects, stack &amp; metrics before any chat or interview Q&amp;A starts.
          </p>

          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.doc,.rtf,.txt,.md"
            style={{ display: 'none' }}
            onChange={handleFallbackFileInput}
          />

          <div
            className={`resume-dropzone ${isDragOver ? 'resume-dropzone-active' : ''} ${hasResumeLoaded ? 'resume-dropzone-loaded' : ''}`}
            onClick={handlePickResumeClick}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleDrop}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && handlePickResumeClick()}
          >
            {isExtractingPdf ? (
              <div className="dropzone-inner">
                <span className="dropzone-icon">⏳</span>
                <span className="dropzone-title">Extracting text from document...</span>
              </div>
            ) : resumeFileName ? (
              <div className="dropzone-inner">
                <span className="dropzone-icon">📑</span>
                <div className="dropzone-meta">
                  <span className="dropzone-filename">{resumeFileName}</span>
                  <span className="dropzone-sub">
                    {resumePages ? `${resumePages} page${resumePages > 1 ? 's' : ''} · ` : ''}
                    {resume.length.toLocaleString()} chars extracted · Click or drop to replace
                  </span>
                </div>
              </div>
            ) : (
              <div className="dropzone-inner">
                <span className="dropzone-icon">📤</span>
                <div className="dropzone-meta">
                  <span className="dropzone-title">Drop Resume PDF here or Click to Browse</span>
                  <span className="dropzone-sub">Supports .pdf, .docx, .rtf, .txt, .md (local parsing on Mac & Windows)</span>
                </div>
              </div>
            )}
          </div>

          {hasResumeLoaded && (
            <div className="resume-toolbar">
              <button type="button" className="btn-secondary-sm" onClick={handlePickResumeClick}>
                🔄 Replace PDF
              </button>
              <button type="button" className="btn-secondary-sm btn-danger-sm" onClick={handleClearResume}>
                🗑 Clear Resume
              </button>
            </div>
          )}

          {pdfFeedback && (
            <div className={`settings-inline-alert ${pdfFeedback.type === 'success' ? 'alert-success' : 'alert-error'}`}>
              {pdfFeedback.message}
            </div>
          )}

          <div className="section-save-bar">
            <span className={`section-save-status ${dirty.pdf ? 'status-dirty' : ''}`}>
              {dirty.pdf ? '● Unsaved resume changes' : hasResumeLoaded ? '✓ Resume saved' : 'Ready to upload'}
            </span>
            <button
              type="button"
              className={`btn-section-save ${dirty.pdf ? 'btn-section-save-dirty' : ''}`}
              onClick={handleSavePdfSection}
              disabled={savingSection === 'pdf' || isExtractingPdf}
            >
              {savingSection === 'pdf' ? 'Saving...' : '💾 Save Resume'}
            </button>
          </div>
          {sectionFeedback.pdf && (
            <div
              className={`settings-inline-alert ${
                sectionFeedback.pdf.type === 'success' ? 'alert-success' : 'alert-error'
              }`}
            >
              {sectionFeedback.pdf.message}
            </div>
          )}
        </section>

        {/* ═══════════════════════════════════════════════════════════
            SECTION 2: RESUME CONTEXT & TARGET ROLE
           ═══════════════════════════════════════════════════════════ */}
        <section id="sec-role" className="settings-card">
          <div className="section-header-row">
            <div className="section-title-group">
              <span className="section-num-badge">2</span>
              <h3 className="settings-title">🎯 Resume Summary &amp; Target Role</h3>
            </div>
            <span className={`context-status-badge ${hasResumeLoaded || hasRoleLoaded ? 'context-active' : ''}`}>
              {hasResumeLoaded || hasRoleLoaded ? '✓ Tailored' : 'Optional'}
            </span>
          </div>
          <p className="settings-desc">
            Review or fine-tune extracted resume text and specify the target role / job description to align every answer.
          </p>

          <label className="field-label">
            <span>Candidate Resume Text</span>
            <span className="field-hint">{resume.length.toLocaleString()} / 9,000 prompt chars</span>
          </label>
          <textarea
            className="context-textarea"
            rows={4}
            value={resume}
            onChange={(e) => {
              setResume(e.target.value);
              setFeedbackForSection('role', null);
            }}
            placeholder="Your uploaded PDF text appears here automatically — or paste your skills, projects & impact metrics..."
          />

          <label className="field-label" style={{ marginTop: '4px' }}>
            <span>Target Role / Job Description</span>
            <span className="field-hint">{jobDescription.length.toLocaleString()} chars</span>
          </label>
          <textarea
            className="context-textarea"
            rows={3}
            value={jobDescription}
            onChange={(e) => {
              setJobDescription(e.target.value);
              setFeedbackForSection('role', null);
            }}
            placeholder="e.g. Senior Full-Stack Engineer (React, Node.js, Distributed Systems) — paste JD requirements..."
          />

          <div className="section-save-bar">
            <span className={`section-save-status ${dirty.role ? 'status-dirty' : ''}`}>
              {dirty.role ? '● Unsaved summary / role changes' : '✓ Role & bio saved'}
            </span>
            <button
              type="button"
              className={`btn-section-save ${dirty.role ? 'btn-section-save-dirty' : ''}`}
              onClick={handleSaveRoleSection}
              disabled={savingSection === 'role'}
            >
              {savingSection === 'role' ? 'Saving...' : '💾 Save Role & Summary'}
            </button>
          </div>
          {sectionFeedback.role && (
            <div
              className={`settings-inline-alert ${
                sectionFeedback.role.type === 'success' ? 'alert-success' : 'alert-error'
              }`}
            >
              {sectionFeedback.role.message}
            </div>
          )}
        </section>

        {/* ═══════════════════════════════════════════════════════════
            SECTION 3: AI PROVIDER, API KEY & MODEL DISCOVERY
           ═══════════════════════════════════════════════════════════ */}
        <section id="sec-api" className="settings-card">
          <div className="section-header-row">
            <div className="section-title-group">
              <span className="section-num-badge">3</span>
              <h3 className="settings-title">🔑 AI Provider &amp; API Key</h3>
            </div>
            <span className={`context-status-badge ${hasConfiguredActiveKey ? 'context-active' : ''}`}>
              {hasConfiguredActiveKey ? `✓ ${activeProviderMeta.shortLabel} Ready` : 'Required'}
            </span>
          </div>

          <div className="provider-tabs" role="tablist" aria-label="AI Provider">
            {PROVIDERS.map((p) => {
              const hasProviderKey = Boolean(
                normalizeApiKey(draftKeysByProvider[p.id] || '') || savedHasKeys?.[p.id]
              );
              const isActive = provider === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`provider-tab ${isActive ? 'provider-tab-active' : ''}`}
                  onClick={() => handleSelectProvider(p.id)}
                >
                  <span>{p.label}</span>
                  {hasProviderKey && (
                    <span className="provider-tab-dot" title={`${p.shortLabel} key configured`}>
                      ✓
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <p className="settings-desc">
            Zero-Key Vault ({isMacPlatform() ? 'Mac Keychain' : 'Windows DPAPI'}): keys stay isolated in the main process &amp; never enter the renderer. Get a{' '}
            {activeProviderMeta.shortLabel} key at{' '}
            <a
              href={activeProviderMeta.keyHintUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="settings-link"
            >
              {activeProviderMeta.keyHintLabel}
            </a>
          </p>

          {hasStoredKey && !cleanDraftKey && (
            <div className="vault-key-banner">
              <div className="vault-key-info">
                <span className="vault-lock-icon">🔒</span>
                <span className="vault-key-label">
                  Stored securely in {isMacPlatform() ? 'Mac Keychain' : 'Windows Vault'}
                </span>
                {storedKeyHint && <code className="vault-key-hint">{storedKeyHint}</code>}
              </div>
              <button
                type="button"
                className="btn-secondary-sm btn-danger-sm"
                onClick={handleRemoveStoredKey}
                disabled={isValidating}
                data-tip={`Remove stored ${activeProviderMeta.shortLabel} key from OS Vault`}
              >
                🗑 Remove
              </button>
            </div>
          )}

          <div className="key-input-row">
            <input
              type={showKey ? 'text' : 'password'}
              className="key-input"
              value={draftKey}
              onChange={handleKeyChange}
              placeholder={
                hasStoredKey
                  ? `Paste new ${activeProviderMeta.shortLabel} key only to replace (${storedKeyHint || 'saved'})`
                  : activeProviderMeta.keyPlaceholder
              }
              onKeyDown={(e) =>
                e.key === 'Enter' &&
                !isValidating &&
                savingSection !== 'api' &&
                handleSaveApiSection()
              }
              disabled={isValidating || savingSection === 'api'}
            />
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowKey(!showKey)}
              data-tip={showKey ? 'Hide typed key' : 'Show typed key'}
            >
              {showKey ? '🙈' : '👁'}
            </button>
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={handleTestApiKey}
              disabled={!hasConfiguredActiveKey || isValidating}
              data-tip={
                cleanDraftKey
                  ? `Test ${activeProviderMeta.shortLabel} key & discover available models`
                  : `Re-scan models using your encrypted ${activeProviderMeta.shortLabel} Vault key`
              }
            >
              {isValidating
                ? scanProgress?.total
                  ? `⏳ ${scanProgress.completed}/${scanProgress.total}`
                  : '⏳ Scanning...'
                : cleanDraftKey || !hasStoredKey
                ? '⚡ Scan Models'
                : '⚡ Re-Scan Saved'}
            </button>
          </div>

          {provider === 'claude' && !hasAnyFallbackAudioProvider && (
            <div className="provider-audio-hint">
              💡 Claude supports chat &amp; screen capture natively. For live Meeting Ear audio transcription, also add a Gemini or OpenAI key in its tab (Meeting Ear will auto-use it for speech-to-text, then answer with Claude).
            </div>
          )}

          {isValidating && (
            <div className="model-scan-progress-card">
              <div className="model-scan-progress-top">
                <span className="model-scan-live-title">
                  {scanProgress?.total
                    ? `Scanning models (${scanProgress.completed}/${scanProgress.total})...`
                    : `Fetching model catalog from ${activeProviderMeta.company}...`}
                </span>
                <div className="model-scan-live-counts">
                  <span className="model-count-pill pill-available">
                    ✓ {scanProgress?.availableCount ?? 0}
                  </span>
                  <span className="model-count-pill pill-unavailable">
                    ✕ {scanProgress?.unavailableCount ?? 0}
                  </span>
                </div>
              </div>
              {scanProgress?.total > 0 && (
                <>
                  <div className="model-progress-track">
                    <div
                      className="model-progress-fill"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((scanProgress.completed / scanProgress.total) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                  {scanProgress.currentModelId && (
                    <div className="model-scan-current">
                      Probing <code>{scanProgress.currentModelId}</code>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {apiFeedback && (
            <div className={`settings-inline-alert ${apiFeedback.type === 'success' ? 'alert-success' : 'alert-error'}`}>
              {apiFeedback.message}
            </div>
          )}

          <div className="model-report-header">
            <div className="model-report-title-row">
              <label className="field-label" style={{ margin: 0 }}>
                <span>{activeProviderMeta.shortLabel} Model Availability</span>
              </label>
              <span className={`model-scan-badge ${hasScanned ? 'badge-scanned' : 'badge-untested'}`}>
                {hasScanned ? '✓ Verified Scan' : 'Default Presets'}
              </span>
            </div>

            <div className="model-filter-tabs" role="tablist" aria-label="Filter models by connection status">
              <button
                type="button"
                role="tab"
                aria-selected={modelFilterTab === 'selected'}
                className={`model-filter-tab ${modelFilterTab === 'selected' ? 'model-filter-tab-active' : ''}`}
                onClick={() => setModelFilterTab('selected')}
              >
                ★ Selected
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={modelFilterTab === 'available'}
                className={`model-filter-tab filter-tab-ok ${modelFilterTab === 'available' ? 'model-filter-tab-active' : ''}`}
                onClick={() => setModelFilterTab('available')}
              >
                ✓ Available ({availableModels.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={modelFilterTab === 'unavailable'}
                className={`model-filter-tab filter-tab-fail ${modelFilterTab === 'unavailable' ? 'model-filter-tab-active' : ''}`}
                onClick={() => setModelFilterTab('unavailable')}
              >
                ✕ Unavailable ({unavailableModels.length})
              </button>
            </div>
          </div>

          {modelFilterTab === 'selected' && (
            <div className="model-group-section">
              <div className="model-group-header model-group-selected">
                <span>★ {isSelectedSaved ? 'Selected & Saved Model' : 'Selected Model'}</span>
                {availableModels.length > 0 && (
                  <button
                    type="button"
                    className="model-switch-link"
                    onClick={() => setModelFilterTab('available')}
                  >
                    Change in Available ({availableModels.length}) →
                  </button>
                )}
              </div>
              {selectedModelObj ? (
                <div className="model-option model-option-active model-selected-card">
                  <div className="model-option-text">
                    <div className="model-option-title">
                      <span>{selectedModelObj.fullName}</span>
                      <div className="model-option-badges">
                        {isSelectedSaved ? (
                          <span className="model-latency-pill">✓ Saved</span>
                        ) : (
                          <span className="model-pending-pill">Unsaved</span>
                        )}
                        {typeof selectedModelObj.latencyMs === 'number' ? (
                          <span className="model-latency-pill">
                            ⚡ {formatResponseSeconds(selectedModelObj.latencyMs)}
                          </span>
                        ) : (
                          <span className="model-preset-pill">Preset</span>
                        )}
                        <span className="model-option-tag">{selectedModelObj.shortName}</span>
                      </div>
                    </div>
                    <div className="model-option-desc">
                      {selectedModelObj.desc}
                      <span className="model-id-sub"> · {selectedModelObj.id}</span>
                    </div>
                    {savedModelObj && savedModelObj.id !== selectedModelObj.id && (
                      <div className="model-saved-diff-note">
                        Currently saved: <strong>{savedModelObj.fullName}</strong> ({savedModelObj.id}) · click Save below to switch.
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="model-empty-box model-empty-error">
                  ✕ No model available for {activeProviderMeta.shortLabel}. Check Available or Unavailable tab.
                </div>
              )}
            </div>
          )}

          {modelFilterTab === 'available' && (
            <div className="model-group-section">
              <div className="model-group-header model-group-ok">
                <span>✓ Available to Connect ({availableModels.length})</span>
                <span className="model-group-hint">
                  {hasScanned ? 'Ready · click to select' : 'Scan key to verify connection'}
                </span>
              </div>
              {availableModels.length > 0 ? (
                <div className="model-select-group">
                  {availableModels.map((m) => (
                    <label
                      key={m.id}
                      className={`model-option ${model === m.id ? 'model-option-active' : ''}`}
                    >
                      <input
                        type="radio"
                        name="ai-model"
                        value={m.id}
                        checked={model === m.id}
                        onChange={() => {
                          setSelectedModelByProvider((prev) => ({
                            ...prev,
                            [provider]: m.id,
                          }));
                          setFeedbackForSection('api', null);
                        }}
                      />
                      <div className="model-option-text">
                        <div className="model-option-title">
                          <span>{m.fullName}</span>
                          <div className="model-option-badges">
                            {typeof m.latencyMs === 'number' ? (
                              <span className="model-latency-pill">
                                ✓ {formatResponseSeconds(m.latencyMs)}
                              </span>
                            ) : (
                              <span className="model-preset-pill">Preset</span>
                            )}
                            <span className="model-option-tag">{m.shortName}</span>
                          </div>
                        </div>
                        <div className="model-option-desc">
                          {m.desc}
                          <span className="model-id-sub"> · {m.id}</span>
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="model-empty-box model-empty-error">
                  ✕ No models connected with this API key. Review the unavailable reasons below or paste another key.
                </div>
              )}
            </div>
          )}

          {modelFilterTab === 'unavailable' && (
            <div className="model-group-section">
              {unavailableModels.length > 0 ? (
                <>
                  <div className="model-group-header model-group-fail">
                    <span>✕ Cannot Connect / Unavailable ({unavailableModels.length})</span>
                    <span className="model-group-hint">Rejected or quota-limited</span>
                  </div>
                  <div className="model-unavailable-list">
                    {unavailableModels.map((u) => (
                      <div key={u.id} className="model-option-unavailable">
                        <div className="model-unavailable-top">
                          <span className="model-unavailable-name">{u.fullName}</span>
                          <div className="model-option-badges">
                            {typeof u.statusCode === 'number' && (
                              <span className="model-http-pill">HTTP {u.statusCode}</span>
                            )}
                            <span className="model-status-fail-pill">✕ Unavailable</span>
                          </div>
                        </div>
                        <div className="model-unavailable-id">{u.id}</div>
                        <div className="model-unavailable-reason">✕ {u.error || 'Connection failed'}</div>
                      </div>
                    ))}
                  </div>
                </>
              ) : hasScanned ? (
                <div className="model-all-ok-note">
                  ✓ All {availableModels.length} tested models connected with 0 failures.
                </div>
              ) : modelFilterTab === 'unavailable' ? (
                <div className="model-empty-box">
                  Click <strong>⚡ Scan Models</strong> above to see which models can and cannot connect with this key.
                </div>
              ) : null}
            </div>
          )}

          <div className="section-save-bar">
            <span className={`section-save-status ${dirty.api ? 'status-dirty' : ''}`}>
              {dirty.api
                ? `● Unsaved ${activeProviderMeta.shortLabel} changes`
                : hasConfiguredActiveKey
                ? `✓ ${activeProviderMeta.shortLabel} & model saved`
                : 'API key required'}
            </span>
            <button
              type="button"
              className={`btn-section-save btn-section-save-primary ${dirty.api ? 'btn-section-save-dirty' : ''}`}
              onClick={handleSaveApiSection}
              disabled={!hasConfiguredActiveKey || isValidating || savingSection === 'api'}
            >
              {savingSection === 'api' ? 'Saving...' : `✓ Save ${activeProviderMeta.shortLabel} & Model`}
            </button>
          </div>
          {sectionFeedback.api && (
            <div
              className={`settings-inline-alert ${
                sectionFeedback.api.type === 'success' ? 'alert-success' : 'alert-error'
              }`}
            >
              {sectionFeedback.api.message}
            </div>
          )}

          {/* Optional Tier 2: Real-Time Deepgram Streaming STT */}
          <div className="tuning-group" style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
            <div className="section-header-row" style={{ marginBottom: 4 }}>
              <label className="field-label" style={{ marginBottom: 0 }}>
                <span>🎙️ Live Streaming STT (Deepgram Nova-3 · Optional)</span>
              </label>
              <span className={`context-status-badge ${savedHasDeepgramKey ? 'context-active' : ''}`}>
                {savedHasDeepgramKey ? '✓ Ultra-Fast Live STT' : 'Built-in VAD Active'}
              </span>
            </div>
            <p className="settings-desc" style={{ marginBottom: 8 }}>
              Optional: add a{' '}
              <a href="https://console.deepgram.com/" target="_blank" rel="noopener noreferrer" className="settings-link">
                Deepgram
              </a>{' '}
              key for sub-200ms streaming captions, neural VAD &amp; automatic utterance endpointing. Without it, built-in adaptive voice-band VAD + stateless STT runs automatically.
            </p>
            {savedHasDeepgramKey && !deepgramDraftKey.trim() && (
              <div className="vault-key-banner" style={{ marginBottom: 8 }}>
                <div className="vault-key-info">
                  <span className="vault-lock-icon">🔒</span>
                  <span className="vault-key-label">Deepgram key stored in OS Vault</span>
                  {savedDeepgramKeyHint && <code className="vault-key-hint">{savedDeepgramKeyHint}</code>}
                </div>
                <button
                  type="button"
                  className="btn-secondary-sm btn-danger-sm"
                  disabled={savingDeepgram}
                  onClick={async () => {
                    if (!onClearDeepgramKey) return;
                    setSavingDeepgram(true);
                    setDeepgramFeedback(null);
                    try {
                      await onClearDeepgramKey();
                      setDeepgramFeedback({ type: 'success', message: 'Deepgram key removed. Using built-in adaptive VAD.' });
                    } finally {
                      setSavingDeepgram(false);
                    }
                  }}
                >
                  🗑 Remove
                </button>
              </div>
            )}
            <div className="key-input-row">
              <input
                type="password"
                className="key-input"
                value={deepgramDraftKey}
                onChange={(e) => {
                  setDeepgramDraftKey(e.target.value);
                  setDeepgramFeedback(null);
                }}
                placeholder={savedHasDeepgramKey ? 'Paste new Deepgram key to replace...' : 'Paste optional Deepgram API key...'}
                disabled={savingDeepgram}
              />
              <button
                type="button"
                className="btn-secondary-sm"
                disabled={savingDeepgram || !deepgramDraftKey.trim()}
                onClick={async () => {
                  if (!onSaveDeepgramKey || !deepgramDraftKey.trim()) return;
                  setSavingDeepgram(true);
                  setDeepgramFeedback(null);
                  try {
                    const res = await onSaveDeepgramKey(deepgramDraftKey.trim());
                    if (res?.ok !== false) {
                      setDeepgramDraftKey('');
                      setDeepgramFeedback({ type: 'success', message: 'Deepgram Live STT saved! Restart Meeting Ear to stream.' });
                    } else {
                      setDeepgramFeedback({ type: 'error', message: res?.error || 'Could not save Deepgram key.' });
                    }
                  } finally {
                    setSavingDeepgram(false);
                  }
                }}
              >
                {savingDeepgram ? 'Saving...' : 'Save STT Key'}
              </button>
            </div>
            {deepgramFeedback && (
              <div className={`settings-inline-alert ${deepgramFeedback.type === 'success' ? 'alert-success' : 'alert-error'}`}>
                {deepgramFeedback.message}
              </div>
            )}
          </div>
        </section>

        {/* ═══════════════════════════════════════════════════════════
            SECTION 4: AI RESPONSE TUNING
           ═══════════════════════════════════════════════════════════ */}
        <section id="sec-tuning" className="settings-card">
          <div className="section-header-row">
            <div className="section-title-group">
              <span className="section-num-badge">4</span>
              <h3 className="settings-title">🎛️ AI Response Tuning</h3>
            </div>
            <span className="context-status-badge context-active">Personalized</span>
          </div>
          <p className="settings-desc">
            Control how fast, how detailed, and in what speaking style Vivek AI answers.
          </p>

          {/* Default Answer Format / Mode */}
          <div className="tuning-group">
            <label className="field-label">
              <span>Answer Structure Mode</span>
            </label>
            <div className="tuning-chip-grid tuning-grid-2">
              {INTERVIEW_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`tuning-chip ${interviewMode === m.id ? 'tuning-chip-active' : ''}`}
                  onClick={() => {
                    setInterviewMode(m.id);
                    setFeedbackForSection('tuning', null);
                  }}
                  data-tip={m.desc}
                >
                  <span className="tuning-chip-title">{m.label}</span>
                  <span className="tuning-chip-desc">{m.desc}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Speed & Reasoning Depth */}
          <div className="tuning-group">
            <label className="field-label">
              <span>Speed vs. Reasoning Depth</span>
            </label>
            <div className="tuning-chip-grid tuning-grid-3">
              {LATENCY_PROFILES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`tuning-chip ${latencyMode === p.id ? 'tuning-chip-active' : ''}`}
                  onClick={() => {
                    setLatencyMode(p.id);
                    setFeedbackForSection('tuning', null);
                  }}
                  data-tip={p.desc}
                >
                  <span className="tuning-chip-title">{p.label}</span>
                  <span className="tuning-chip-desc">{p.id === 'instant' ? '<1s stream' : p.id === 'balanced' ? 'Light think' : 'Full depth'}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Response Length */}
          <div className="tuning-group">
            <label className="field-label">
              <span>Response Length</span>
            </label>
            <div className="tuning-chip-grid tuning-grid-3">
              {RESPONSE_LENGTH_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`tuning-chip ${responseLength === opt.id ? 'tuning-chip-active' : ''}`}
                  onClick={() => {
                    setResponseLength(opt.id);
                    setFeedbackForSection('tuning', null);
                  }}
                  data-tip={opt.desc}
                >
                  <span className="tuning-chip-title">{opt.label}</span>
                  <span className="tuning-chip-desc">
                    {opt.id === 'ultra-short' ? '~60 words' : opt.id === 'concise' ? '3-5 bullets' : 'Deep dive'}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Delivery Tone */}
          <div className="tuning-group">
            <label className="field-label">
              <span>Speaking Tone &amp; Focus</span>
            </label>
            <div className="tuning-chip-grid tuning-grid-3">
              {RESPONSE_TONE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`tuning-chip ${responseTone === opt.id ? 'tuning-chip-active' : ''}`}
                  onClick={() => {
                    setResponseTone(opt.id);
                    setFeedbackForSection('tuning', null);
                  }}
                  data-tip={opt.desc}
                >
                  <span className="tuning-chip-title">{opt.label}</span>
                  <span className="tuning-chip-desc">
                    {opt.id === 'natural' ? 'First-person' : opt.id === 'executive' ? 'ROI & impact' : 'Internals'}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Custom Instructions */}
          <div className="tuning-group">
            <label className="field-label">
              <span>Custom AI Instructions (Always Applied)</span>
              <span className="field-hint">{customInstructions.length} / 1,200</span>
            </label>
            <textarea
              className="context-textarea"
              rows={2}
              value={customInstructions}
              onChange={(e) => {
                setCustomInstructions(e.target.value);
                setFeedbackForSection('tuning', null);
              }}
              placeholder='e.g. "Always write code in TypeScript, highlight my distributed caching work first, and end with 1 crisp trade-off."'
            />
          </div>

          <div className="section-save-bar">
            <span className={`section-save-status ${dirty.tuning ? 'status-dirty' : ''}`}>
              {dirty.tuning ? '● Unsaved tuning changes' : '✓ Tuning saved'}
            </span>
            <button
              type="button"
              className={`btn-section-save ${dirty.tuning ? 'btn-section-save-dirty' : ''}`}
              onClick={handleSaveTuningSection}
              disabled={savingSection === 'tuning'}
            >
              {savingSection === 'tuning' ? 'Saving...' : '💾 Save AI Tuning'}
            </button>
          </div>
          {sectionFeedback.tuning && (
            <div
              className={`settings-inline-alert ${
                sectionFeedback.tuning.type === 'success' ? 'alert-success' : 'alert-error'
              }`}
            >
              {sectionFeedback.tuning.message}
            </div>
          )}
        </section>

        {/* ═══════════════════════════════════════════════════════════
            SECTION 5: DISPLAY & TRANSPARENCY
           ═══════════════════════════════════════════════════════════ */}
        <section id="sec-display" className="settings-card">
          <div className="section-header-row">
            <div className="section-title-group">
              <span className="section-num-badge">5</span>
              <h3 className="settings-title">✨ Display &amp; Transparency</h3>
            </div>
            <span className="opacity-val-badge">
              Outer {opacity}% · Ans {responseOpacity}%
            </span>
          </div>
          <p className="settings-desc">
            One transparency setting controls the entire window & all inner boxes (sidebar, headers, inputs, question bubbles, menus), while the second controls only AI answer boxes:
          </p>

          <div className="opacity-control-group">
            <div className="opacity-sub-header">
              <span className="opacity-sub-title">🪟 Window &amp; All Boxes (Except Answers)</span>
              <span className="opacity-val-badge">{opacity}%</span>
            </div>
            <div className="slider-row">
              <span className="slider-label">Glass</span>
              <input
                type="range"
                min="15"
                max="98"
                step="1"
                value={opacity}
                onChange={handleSliderChange}
                className="opacity-slider"
                aria-label="Outer window box opacity"
              />
              <span className="slider-label">Solid</span>
            </div>
            <div className="preset-row">
              {OPACITY_PRESETS.map((p) => (
                <button
                  key={`outer-${p.value}`}
                  type="button"
                  className={`preset-btn ${Math.abs(opacity - p.value) <= 5 ? 'preset-btn-active' : ''}`}
                  onClick={() => handlePresetClick(p.value)}
                  data-tip={`Outer box: ${p.desc}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="opacity-control-group">
            <div className="opacity-sub-header">
              <span className="opacity-sub-title">💬 Answer Response Box Only</span>
              <div className="opacity-sub-actions">
                {responseOpacity !== opacity && (
                  <button
                    type="button"
                    className="opacity-sync-btn"
                    onClick={() => handleResponsePresetClick(opacity)}
                    data-tip="Set answer response opacity equal to outer window opacity"
                  >
                    🔗 Match Outer
                  </button>
                )}
                <span className="opacity-val-badge">{responseOpacity}%</span>
              </div>
            </div>
            <div className="slider-row">
              <span className="slider-label">Glass</span>
              <input
                type="range"
                min="15"
                max="98"
                step="1"
                value={responseOpacity}
                onChange={handleResponseSliderChange}
                className="opacity-slider"
                aria-label="Answer response box opacity"
              />
              <span className="slider-label">Solid</span>
            </div>
            <div className="preset-row">
              {OPACITY_PRESETS.map((p) => (
                <button
                  key={`resp-${p.value}`}
                  type="button"
                  className={`preset-btn ${Math.abs(responseOpacity - p.value) <= 5 ? 'preset-btn-active' : ''}`}
                  onClick={() => handleResponsePresetClick(p.value)}
                  data-tip={`Answer box: ${p.desc}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="opacity-control-group">
            <div className="opacity-sub-header">
              <span className="opacity-sub-title">📐 Answer Box Dimensions (Auto-Adjusts Answer)</span>
              <div className="opacity-sub-actions">
                {(answerBoxWidth !== DEFAULT_ANSWER_BOX_WIDTH || answerBoxMaxHeight !== DEFAULT_ANSWER_BOX_MAX_HEIGHT) && (
                  <button
                    type="button"
                    className="opacity-sync-btn"
                    onClick={handleResetBoxDimensions}
                    data-tip="Reset width & height to default (94% · Auto)"
                  >
                    ↺ Reset
                  </button>
                )}
                <span className="opacity-val-badge">
                  {answerBoxWidth}% · {answerBoxMaxHeight > 0 ? `${answerBoxMaxHeight}px` : 'Auto'}
                </span>
              </div>
            </div>

            <div className="slider-row">
              <span className="slider-label">Width</span>
              <input
                type="range"
                min={MIN_ANSWER_BOX_WIDTH}
                max={MAX_ANSWER_BOX_WIDTH}
                step="1"
                value={answerBoxWidth}
                onChange={(e) => handleBoxWidthChange(e.target.value)}
                className="opacity-slider"
                aria-label="Answer box width percentage"
              />
              <span className="slider-label">{answerBoxWidth}%</span>
            </div>
            <div className="preset-row">
              {[
                { label: 'Compact 66%', value: 66 },
                { label: 'Medium 80%', value: 80 },
                { label: 'Wide 94%', value: 94 },
                { label: 'Full 100%', value: 100 },
              ].map((p) => (
                <button
                  key={`box-w-${p.value}`}
                  type="button"
                  className={`preset-btn ${Math.abs(answerBoxWidth - p.value) <= 3 ? 'preset-btn-active' : ''}`}
                  onClick={() => handleBoxWidthChange(p.value)}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="slider-row">
              <span className="slider-label">Height</span>
              <input
                type="range"
                min="0"
                max={MAX_ANSWER_BOX_MAX_HEIGHT}
                step="10"
                value={answerBoxMaxHeight}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  handleBoxHeightChange(raw > 0 && raw < MIN_ANSWER_BOX_MAX_HEIGHT ? 0 : raw);
                }}
                className="opacity-slider"
                aria-label="Answer box max height"
              />
              <span className="slider-label">
                {answerBoxMaxHeight > 0 ? `${answerBoxMaxHeight}px` : 'Auto'}
              </span>
            </div>
            <div className="preset-row">
              {[
                { label: 'Auto Fit', value: 0 },
                { label: 'Short 180px', value: 180 },
                { label: 'Med 300px', value: 300 },
                { label: 'Tall 460px', value: 460 },
              ].map((p) => (
                <button
                  key={`box-h-${p.value}`}
                  type="button"
                  className={`preset-btn ${
                    p.value === 0
                      ? answerBoxMaxHeight === 0
                        ? 'preset-btn-active'
                        : ''
                      : Math.abs(answerBoxMaxHeight - p.value) <= 25
                      ? 'preset-btn-active'
                      : ''
                  }`}
                  onClick={() => handleBoxHeightChange(p.value)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="opacity-control-group">
            <div className="opacity-sub-header">
              <span className="opacity-sub-title">🖱️ Cursor Stealth (Lock Arrow Pointer)</span>
              <button
                type="button"
                className={`opacity-sync-btn ${cursorStealth ? 'cursor-stealth-on' : ''}`}
                onClick={() => onToggleCursorStealth?.()}
                data-tip="Keep default OS arrow cursor across the entire HUD so it never flips to a hand or I-beam during screen shares"
              >
                {cursorStealth ? '✓ On' : 'Off'}
              </button>
            </div>
            <p className="settings-desc">
              Prevents your mouse cursor from changing to a hand pointer, text I-beam, or resize arrows when hovering over the invisible HUD during screen sharing.
            </p>
          </div>

          <div className="opacity-preview-stage" aria-label="Display & answer box live preview">
            <div
              className="opacity-preview-outer"
              style={{
                backgroundColor: `rgba(17, 17, 20, ${(opacity / 100).toFixed(2)})`,
                backdropFilter: `blur(${Math.max(2, Math.round((opacity / 100) * 16))}px)`,
                WebkitBackdropFilter: `blur(${Math.max(2, Math.round((opacity / 100) * 16))}px)`,
              }}
            >
              <div className="opacity-preview-meta">
                <span>Window ({opacity}%)</span>
                <span>
                  Answer ({responseOpacity}% · {answerBoxWidth}%{' '}
                  {answerBoxMaxHeight > 0 ? `× ${answerBoxMaxHeight}px` : 'Auto'})
                </span>
              </div>
              <div
                className="opacity-preview-answer"
                style={{
                  ...computeAnswerBoxStyleVars({
                    widthPct: answerBoxWidth,
                    maxHeightPx: answerBoxMaxHeight,
                  }),
                  width: `${answerBoxWidth}%`,
                  maxHeight: answerBoxMaxHeight > 0 ? `${Math.min(130, Math.round(answerBoxMaxHeight * 0.42))}px` : 'none',
                  overflowY: answerBoxMaxHeight > 0 ? 'auto' : 'visible',
                  fontSize: 'var(--answer-font-size, 11.5px)',
                  lineHeight: 'var(--answer-line-height, 1.45)',
                  padding: 'var(--answer-padding-y, 8px) var(--answer-padding-x, 10px)',
                  backgroundColor: `rgba(24, 24, 28, ${(responseOpacity / 100).toFixed(2)})`,
                  borderColor: `rgba(255, 255, 255, ${Math.max(0.08, (responseOpacity / 100) * 0.2).toFixed(2)})`,
                }}
              >
                <strong>Answer Preview:</strong> Single Responsibility Principle keeps each class focused on one reason to change — font size, padding, wrapping, and scroll automatically adapt to your box size.
              </div>
            </div>
          </div>

          <div className="section-save-bar">
            <span className={`section-save-status ${dirty.display ? 'status-dirty' : ''}`}>
              {dirty.display ? '● Unsaved display changes' : '✓ Display saved'}
            </span>
            <button
              type="button"
              className={`btn-section-save ${dirty.display ? 'btn-section-save-dirty' : ''}`}
              onClick={handleSaveDisplaySection}
              disabled={savingSection === 'display'}
            >
              {savingSection === 'display' ? 'Saving...' : '💾 Save Display'}
            </button>
          </div>
          {sectionFeedback.display && (
            <div
              className={`settings-inline-alert ${
                sectionFeedback.display.type === 'success' ? 'alert-success' : 'alert-error'
              }`}
            >
              {sectionFeedback.display.message}
            </div>
          )}
        </section>

        {/* ══ SECTION 6: ACTIVITY LOGS ══ */}
        <section id="sec-logs" className="settings-card">
          <div className="section-header-row">
            <div className="section-title-group">
              <span className="section-num-badge">6</span>
              <h3 className="settings-title">📜 Activity Logs (Zero-Overhead)</h3>
            </div>
            <span className="context-status-badge">Async · Auto-Redacted</span>
          </div>
          <p className="settings-desc">
            Tracks app events, AI response timings (TTFT &amp; total ms), Meeting Ear captures, screen snaps, and errors in the background without affecting response speed. API keys &amp; media payloads are automatically redacted.
          </p>

          <div className="resume-toolbar">
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={async () => {
                const next = !showLogViewer;
                setShowLogViewer(next);
                if (next) await refreshLogs(logCategoryFilter);
              }}
            >
              {showLogViewer ? '🙈 Hide Live Log' : '👁️ View Activity Log'}
            </button>
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={async () => {
                await window.ghostly?.openLogsFolder?.();
              }}
            >
              📂 Open Logs Folder
            </button>
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={async () => {
                const res = await window.ghostly?.getRecentLogs?.({ limit: 200, category: logCategoryFilter });
                const lines = (res?.entries || []).map((e) => JSON.stringify(e)).join('\n');
                const ok = await copyTextSafely(lines || 'No logs recorded yet.');
                setLogStatusMsg(ok ? '✓ Copied recent logs to clipboard' : 'Copy failed');
                setTimeout(() => setLogStatusMsg(''), 2200);
              }}
            >
              📋 Copy Logs
            </button>
            <button
              type="button"
              className="btn-secondary-sm btn-danger-sm"
              onClick={async () => {
                await window.ghostly?.clearLogs?.();
                setLogEntries([]);
                setLogStatusMsg('✓ Logs cleared');
                setTimeout(() => setLogStatusMsg(''), 2000);
              }}
            >
              🗑️ Clear
            </button>
          </div>

          {logStatusMsg && <div className="settings-inline-alert alert-success">{logStatusMsg}</div>}

          {showLogViewer && (
            <div className="activity-log-viewer">
              <div className="activity-log-toolbar">
                <div className="activity-log-filters">
                  {['all', 'ai', 'ear', 'chat', 'screen', 'settings', 'app', 'system'].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`activity-log-chip ${logCategoryFilter === cat ? 'activity-log-chip-active' : ''}`}
                      onClick={async () => {
                        setLogCategoryFilter(cat);
                        await refreshLogs(cat);
                      }}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="activity-log-chip"
                  onClick={() => refreshLogs(logCategoryFilter)}
                >
                  ↻ Refresh
                </button>
              </div>

              {logFilePath && <div className="activity-log-path">{logFilePath}</div>}

              <div className="activity-log-list">
                {logEntries.length === 0 ? (
                  <div className="activity-log-empty">No activity logged yet for this filter.</div>
                ) : (
                  logEntries.map((entry, idx) => (
                    <div key={`${entry.ts}-${idx}`} className={`activity-log-row log-level-${entry.level || 'info'}`}>
                      <span className="log-ts">{(entry.ts || '').slice(11, 23)}</span>
                      <span className="log-cat">{entry.category}</span>
                      <span className="log-evt">{entry.event}</span>
                      {entry.data && (
                        <span className="log-data">{JSON.stringify(entry.data)}</span>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* ─── Sticky Navigation Footer ─────────────────────────────── */}
      <div className="settings-sticky-footer">
        <div className="settings-footer-row">
          <span className={`settings-footer-summary ${unsavedSectionNames.length > 0 ? 'summary-unsaved' : ''}`}>
            {unsavedSectionNames.length > 0
              ? `Unsaved: ${unsavedSectionNames.join(', ')}`
              : 'Each section saves independently'}
          </span>
          <button
            type="button"
            className="btn-primary settings-done-btn"
            onClick={onBackToChat}
            disabled={!isReady}
          >
            {isReady ? '← Back to Chat' : 'Save Key in Section 3 First'}
          </button>
        </div>
      </div>
    </div>
  );
}
