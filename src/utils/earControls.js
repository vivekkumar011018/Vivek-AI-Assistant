export const EAR_SOURCE_MODES = [
  {
    id: 'system',
    icon: '🔊',
    shortLabel: 'Meeting',
    label: '🔊 Meeting',
    desc: 'Capture Teams / Meet / Zoom system audio only',
  },
  {
    id: 'dual',
    icon: '🔊+🎙️',
    shortLabel: 'Dual',
    label: '🔊+🎙️ Dual',
    desc: 'Capture both remote Meeting audio and your Microphone',
  },
  {
    id: 'mic',
    icon: '🎙️',
    shortLabel: 'Mic',
    label: '🎙️ Mic',
    desc: 'Capture Microphone voice input only',
  },
];

export function getEarSourceMeta(sourceMode = 'system') {
  return EAR_SOURCE_MODES.find((m) => m.id === sourceMode) || EAR_SOURCE_MODES[0];
}

export function getNextEarSourceMode(current = 'system') {
  const idx = EAR_SOURCE_MODES.findIndex((m) => m.id === current);
  return EAR_SOURCE_MODES[(idx + 1) % EAR_SOURCE_MODES.length].id;
}
