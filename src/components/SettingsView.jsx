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

export default function SettingsView({
  currentProvider = 'gemini',
  savedHasKeys = { gemini: false, openai: false, claude: false },
  savedKeyHints = { gemini: '', openai: '', claude: '' },
  currentModel = '',
  currentVertexai = false,
  savedModelsByProvider = PROVIDER_MODELS,
  currentOpacity = 82,
  currentResume = '',
  currentResumeFileName = '',
  currentJobDescription = '',
  currentInterviewMode = 'quick',
  currentLatencyMode = 'instant',
  currentResponseLength = 'concise',
  currentResponseTone = 'natural',
  currentCustomInstructions = '',
  onOpacityChange,
  onClearProviderKey,
  onSave,
}) {
  const initialProvider = PROVIDERS.some((p) => p.id === currentProvider) ? currentProvider : 'gemini';
  const initialModelsByProvider = {
    gemini:
      Array.isArray(savedModelsByProvider?.gemini) && savedModelsByProvider.gemini.length > 0
        ? savedModelsByProvider.gemini
        : PROVIDER_MODELS.gemini,
    openai:
      Array.isArray(savedModelsByProvider?.openai) && savedModelsByProvider.openai.length > 0
        ? savedModelsByProvider.openai
        : PROVIDER_MODELS.openai,
    claude:
      Array.isArray(savedModelsByProvider?.claude) && savedModelsByProvider.claude.length > 0
        ? savedModelsByProvider.claude
        : PROVIDER_MODELS.claude,
  };
  const initialScannedByProvider = {
    gemini: Boolean(savedHasKeys?.gemini && initialModelsByProvider.gemini.some((m) => typeof m.latencyMs === 'number')),
    openai: Boolean(savedHasKeys?.openai && initialModelsByProvider.openai.some((m) => typeof m.latencyMs === 'number')),
    claude: Boolean(savedHasKeys?.claude && initialModelsByProvider.claude.some((m) => typeof m.latencyMs === 'number')),
  };

  const [provider, setProvider] = useState(initialProvider);
  // Holds ONLY newly typed/pasted replacement keys — never populated with existing secrets from Vault
  const [draftKeysByProvider, setDraftKeysByProvider] = useState({
    gemini: '',
    openai: '',
    claude: '',
  });
  const [modelsByProvider, setModelsByProvider] = useState(initialModelsByProvider);
  const [selectedModelByProvider, setSelectedModelByProvider] = useState({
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
  });
  const [vertexaiByProvider, setVertexaiByProvider] = useState({
    gemini: Boolean(currentVertexai),
    openai: false,
    claude: false,
  });
  const [unavailableByProvider, setUnavailableByProvider] = useState({
    gemini: [],
    openai: [],
    claude: [],
  });
  const [scannedByProvider, setScannedByProvider] = useState(initialScannedByProvider);
  const [scanProgress, setScanProgress] = useState(null);
  const [showUnavailable, setShowUnavailable] = useState(false);

  const [opacity, setOpacity] = useState(currentOpacity);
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
  const [saveFeedback, setSaveFeedback] = useState(null);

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

  const availableModels = modelsByProvider[provider] || PROVIDER_MODELS[provider] || [];
  const unavailableModels = unavailableByProvider[provider] || [];
  const model = selectedModelByProvider[provider] || availableModels[0]?.id || '';
  const hasScanned = Boolean(scannedByProvider[provider]);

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
    if (onOpacityChange) onOpacityChange(val);
  };

  const handlePresetClick = (val) => {
    setOpacity(val);
    if (onOpacityChange) onOpacityChange(val);
  };

  const applyExtractedResume = (res) => {
    if (!res) return;
    if (res.canceled) return;
    if (res.success && res.text) {
      setResume(res.text);
      setResumeFileName(res.fileName || 'resume.pdf');
      setResumePages(res.pages || null);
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
      setScanProgress({ completed: 0, total: 0, availableCount: 0 });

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
          const foundAvailable = check.availableModels;
          const foundUnavailable = check.unavailableModels || [];
          const isVertex = Boolean(check.vertexai);

          setModelsByProvider((prev) => ({ ...prev, [targetProvider]: foundAvailable }));
          setUnavailableByProvider((prev) => ({ ...prev, [targetProvider]: foundUnavailable }));
          setVertexaiByProvider((prev) => ({ ...prev, [targetProvider]: isVertex }));
          setScannedByProvider((prev) => ({ ...prev, [targetProvider]: true }));
          if (clean) {
            lastScannedKeysRef.current[targetProvider] = clean;
          }

          let resolvedModel = selectedModelByProvider[targetProvider];
          if (!foundAvailable.some((m) => m.id === resolvedModel)) {
            resolvedModel = pickPreferredModel(foundAvailable, targetProvider);
            setSelectedModelByProvider((prev) => ({ ...prev, [targetProvider]: resolvedModel }));
          }

          setApiFeedback({
            type: 'success',
            message: `Connected to ${targetMeta.shortLabel}${isVertex ? ' (Vertex AI)' : ''}! ${
              foundAvailable.length
            } model${foundAvailable.length === 1 ? '' : 's'} available${
              foundUnavailable.length ? ` · ${foundUnavailable.length} unavailable` : ''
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

        setUnavailableByProvider((prev) => ({ ...prev, [targetProvider]: check.unavailableModels || [] }));
        setScannedByProvider((prev) => ({ ...prev, [targetProvider]: true }));
        setApiFeedback({
          type: 'error',
          message: check.error || `No usable ${targetMeta.shortLabel} models connected with this API key.`,
        });
        return { ok: false, error: check.error };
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
    setSaveFeedback(null);
    setShowUnavailable(false);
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
      setShowUnavailable(false);
    } else {
      setDraftKeysByProvider((prev) => ({ ...prev, [provider]: nextVal }));
    }

    setApiFeedback(null);
    setSaveFeedback(null);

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
    setScannedByProvider((prev) => ({ ...prev, [provider]: false }));
    setUnavailableByProvider((prev) => ({ ...prev, [provider]: [] }));
    if (onClearProviderKey) {
      await onClearProviderKey(provider);
    }
    setApiFeedback({
      type: 'success',
      message: `${activeProviderMeta.shortLabel} key removed from OS Vault.`,
    });
  };

  const handleSave = async () => {
    const clean = cleanDraftKey;
    const targetProvider = (clean && detectProviderFromKey(clean)) || provider;
    const targetHasStored = Boolean(savedHasKeys?.[targetProvider]);

    if (!clean && !targetHasStored) {
      setSaveFeedback({
        type: 'error',
        message: `Please configure your ${activeProviderMeta.shortLabel} API key before saving.`,
      });
      scrollToSection('sec-api');
      return;
    }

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

    const savePayload = {
      provider: targetProvider,
      newApiKey: clean || '',
      newProviderKeys,
      useStoredKey: !clean && targetHasStored,
      model: currentProviderModel,
      vertexai: Boolean(vertexaiByProvider[targetProvider]),
      availableModels: currentProviderModels,
      availableModelsByProvider: modelsByProvider,
      opacity,
      resume,
      resumeFileName,
      jobDescription,
      interviewMode,
      latencyMode,
      responseLength,
      responseTone,
      customInstructions,
    };

    // Fast save if keeping existing Vault key OR if new key was already verified by model scan
    if (!clean || clean === lastScannedKeysRef.current[targetProvider]) {
      setSaveFeedback({ type: 'success', message: 'All settings & candidate profile saved!' });
      setTimeout(() => {
        onSave(savePayload);
      }, 280);
      return;
    }

    setSaveFeedback(null);
    const check = await runModelScan(clean, targetProvider);
    if (check.aborted) return;

    if (check.ok) {
      const resolvedProvider = check.provider || targetProvider;
      const resolvedModel = check.modelId || currentProviderModel;
      const resolvedModels = check.availableModels || currentProviderModels;
      savePayload.provider = resolvedProvider;
      savePayload.model = resolvedModel;
      savePayload.vertexai = Boolean(check.vertexai);
      savePayload.availableModels = resolvedModels;
      savePayload.availableModelsByProvider = {
        ...modelsByProvider,
        [resolvedProvider]: resolvedModels,
      };
      const modelLabel =
        resolvedModels.find((m) => m.id === resolvedModel)?.shortName || resolvedModel;
      setSaveFeedback({
        type: 'success',
        message: `Connected (${modelLabel} · ${resolvedModels.length} ready) & saved!`,
      });
      setTimeout(() => {
        onSave(savePayload);
      }, 420);
    } else {
      setSaveFeedback({ type: 'error', message: 'API key check failed — see AI & Key section.' });
      scrollToSection('sec-api');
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
            onChange={(e) => setResume(e.target.value)}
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
            onChange={(e) => setJobDescription(e.target.value)}
            placeholder="e.g. Senior Full-Stack Engineer (React, Node.js, Distributed Systems) — paste JD requirements..."
          />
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
              onKeyDown={(e) => e.key === 'Enter' && !isValidating && handleSave()}
              disabled={isValidating}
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

          {apiFeedback && (
            <div className={`settings-inline-alert ${apiFeedback.type === 'success' ? 'alert-success' : 'alert-error'}`}>
              {apiFeedback.message}
            </div>
          )}

          <div className="model-scan-bar">
            <label className="field-label" style={{ margin: 0 }}>
              <span>{activeProviderMeta.shortLabel} Model</span>
            </label>
            <div className="model-scan-meta">
              {isValidating ? (
                <span className="model-scan-status">
                  {scanProgress?.total
                    ? `Testing ${scanProgress.completed}/${scanProgress.total} (${scanProgress.availableCount} ok)...`
                    : `Fetching models from ${activeProviderMeta.company}...`}
                </span>
              ) : (
                <span className="model-scan-status">
                  {hasScanned
                    ? `${availableModels.length} available`
                    : `${availableModels.length} defaults · Scan to test all`}
                </span>
              )}
              {unavailableModels.length > 0 && (
                <button
                  type="button"
                  className="model-unavailable-toggle"
                  onClick={() => setShowUnavailable((prev) => !prev)}
                >
                  {showUnavailable ? 'Hide' : 'Show'} {unavailableModels.length} unavailable
                </button>
              )}
            </div>
          </div>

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
                  onChange={() =>
                    setSelectedModelByProvider((prev) => ({
                      ...prev,
                      [provider]: m.id,
                    }))
                  }
                />
                <div className="model-option-text">
                  <div className="model-option-title">
                    <span>{m.fullName}</span>
                    <div className="model-option-badges">
                      {typeof m.latencyMs === 'number' && (
                        <span className="model-latency-pill">✓ {m.latencyMs}ms</span>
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

          {showUnavailable && unavailableModels.length > 0 && (
            <div className="model-unavailable-list">
              {unavailableModels.map((u) => (
                <div key={u.id} className="model-option-unavailable">
                  <div className="model-unavailable-top">
                    <span className="model-unavailable-name">{u.fullName}</span>
                    <span className="model-unavailable-id">{u.id}</span>
                  </div>
                  <div className="model-unavailable-reason">✕ {u.error || 'Unavailable'}</div>
                </div>
              ))}
            </div>
          )}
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
                  onClick={() => setInterviewMode(m.id)}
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
                  onClick={() => setLatencyMode(p.id)}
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
                  onClick={() => setResponseLength(opt.id)}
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
                  onClick={() => setResponseTone(opt.id)}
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
              onChange={(e) => setCustomInstructions(e.target.value)}
              placeholder='e.g. "Always write code in TypeScript, highlight my distributed caching work first, and end with 1 crisp trade-off."'
            />
          </div>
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
            <span className="opacity-val-badge">{opacity}%</span>
          </div>
          <p className="settings-desc">Adjust overlay glass opacity for effortless reading during live calls:</p>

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
            />
            <span className="slider-label">Solid</span>
          </div>

          <div className="preset-row">
            {OPACITY_PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                className={`preset-btn ${Math.abs(opacity - p.value) <= 5 ? 'preset-btn-active' : ''}`}
                onClick={() => handlePresetClick(p.value)}
                data-tip={p.desc}
              >
                {p.label}
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* ─── Sticky Save Footer ────────────────────────────────────── */}
      <div className="settings-sticky-footer">
        {saveFeedback && (
          <div className={`settings-inline-alert ${saveFeedback.type === 'success' ? 'alert-success' : 'alert-error'}`} style={{ marginBottom: '6px' }}>
            {saveFeedback.message}
          </div>
        )}
        <button
          type="button"
          className="btn-primary settings-save-btn"
          onClick={handleSave}
          disabled={!hasConfiguredActiveKey || isValidating}
        >
          {isValidating
            ? 'Scanning & Validating...'
            : `✓ Save ${activeProviderMeta.shortLabel} & All Settings`}
        </button>
      </div>
    </div>
  );
}
