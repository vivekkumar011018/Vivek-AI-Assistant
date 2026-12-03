import {
  DEFAULT_ANSWER_BOX_WIDTH,
  DEFAULT_ANSWER_BOX_MAX_HEIGHT,
  clampAnswerBoxWidth,
  clampAnswerBoxMaxHeight,
} from './answerBoxLayout.js';

/**
 * Helpers for building isolated per-section save payloads and tracking
 * unsaved edits per Settings section without overwriting other sections.
 */

function clampOpacityPercent(val, fallback = 82) {
  if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
  return Math.max(15, Math.min(98, Math.round(val)));
}

export function buildSectionSavePayload(sectionId, draft = {}) {
  switch (sectionId) {
    case 'pdf':
      return {
        resume: typeof draft.resume === 'string' ? draft.resume : '',
        resumeFileName: typeof draft.resumeFileName === 'string' ? draft.resumeFileName : '',
      };

    case 'role':
      return {
        resume: typeof draft.resume === 'string' ? draft.resume : '',
        resumeFileName: typeof draft.resumeFileName === 'string' ? draft.resumeFileName : '',
        jobDescription: typeof draft.jobDescription === 'string' ? draft.jobDescription : '',
      };

    case 'api':
      return {
        provider: draft.provider || 'gemini',
        newApiKey: draft.newApiKey || '',
        newProviderKeys: draft.newProviderKeys || {},
        useStoredKey: Boolean(draft.useStoredKey),
        model: draft.model || '',
        vertexai: Boolean(draft.vertexai),
        availableModels: Array.isArray(draft.availableModels) ? draft.availableModels : [],
        availableModelsByProvider: draft.availableModelsByProvider || {},
        unavailableModelsByProvider: draft.unavailableModelsByProvider || {},
      };

    case 'tuning':
      return {
        interviewMode: draft.interviewMode || 'quick',
        latencyMode: draft.latencyMode || 'instant',
        responseLength: draft.responseLength || 'concise',
        responseTone: draft.responseTone || 'natural',
        customInstructions: typeof draft.customInstructions === 'string' ? draft.customInstructions : '',
      };

    case 'display': {
      const outerOpacity = clampOpacityPercent(draft.opacity, 82);
      const responseOpacity = clampOpacityPercent(draft.responseOpacity, outerOpacity);
      const answerBoxWidth = clampAnswerBoxWidth(draft.answerBoxWidth, DEFAULT_ANSWER_BOX_WIDTH);
      const answerBoxMaxHeight = clampAnswerBoxMaxHeight(
        draft.answerBoxMaxHeight,
        DEFAULT_ANSWER_BOX_MAX_HEIGHT
      );
      return {
        opacity: outerOpacity,
        responseOpacity,
        answerBoxWidth,
        answerBoxMaxHeight,
      };
    }

    default:
      return {};
  }
}

export function getSectionDirtyState(draft = {}, saved = {}) {
  const resumeDirty =
    (draft.resume || '') !== (saved.resume || '') ||
    (draft.resumeFileName || '') !== (saved.resumeFileName || '');

  const roleDirty =
    resumeDirty || (draft.jobDescription || '') !== (saved.jobDescription || '');

  const apiDirty =
    Boolean(draft.cleanDraftKey) ||
    (draft.provider || 'gemini') !== (saved.provider || 'gemini') ||
    (draft.model || '') !== (saved.model || '') ||
    Boolean(draft.vertexai) !== Boolean(saved.vertexai) ||
    Boolean(draft.hasPendingScanChanges);

  const tuningDirty =
    (draft.interviewMode || 'quick') !== (saved.interviewMode || 'quick') ||
    (draft.latencyMode || 'instant') !== (saved.latencyMode || 'instant') ||
    (draft.responseLength || 'concise') !== (saved.responseLength || 'concise') ||
    (draft.responseTone || 'natural') !== (saved.responseTone || 'natural') ||
    (draft.customInstructions || '') !== (saved.customInstructions || '');

  const savedOuterOpacity = saved.opacity ?? 82;
  const savedResponseOpacity = saved.responseOpacity ?? savedOuterOpacity;
  const savedAnswerBoxWidth = saved.answerBoxWidth ?? DEFAULT_ANSWER_BOX_WIDTH;
  const savedAnswerBoxMaxHeight = saved.answerBoxMaxHeight ?? DEFAULT_ANSWER_BOX_MAX_HEIGHT;
  const displayDirty =
    (draft.opacity ?? savedOuterOpacity) !== savedOuterOpacity ||
    (draft.responseOpacity ?? savedResponseOpacity) !== savedResponseOpacity ||
    (draft.answerBoxWidth ?? savedAnswerBoxWidth) !== savedAnswerBoxWidth ||
    (draft.answerBoxMaxHeight ?? savedAnswerBoxMaxHeight) !== savedAnswerBoxMaxHeight;

  return {
    pdf: resumeDirty,
    role: roleDirty,
    api: apiDirty,
    tuning: tuningDirty,
    display: displayDirty,
  };
}
