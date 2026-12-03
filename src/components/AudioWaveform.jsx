import { memo, useEffect, useRef } from 'react';
import meetingEar from '../services/meetingEar';

const BAR_WEIGHTS = [0.45, 0.75, 1.0, 0.85, 0.95, 0.65, 0.4];

/**
 * Isolated zero-re-render audio waveform meter.
 * Updates bar heights directly on DOM refs so 20 Hz audio ticks never re-render ChatView.
 */
function AudioWaveform({ earStatus = 'idle' }) {
  const barRefs = useRef([]);

  useEffect(() => {
    const updateBars = (level) => {
      const clamped = Math.max(0, Math.min(100, Number(level) || 0));
      for (let i = 0; i < BAR_WEIGHTS.length; i++) {
        const el = barRefs.current[i];
        if (!el) continue;
        const h = Math.max(4, Math.min(20, Math.round(4 + (clamped / 100) * 16 * BAR_WEIGHTS[i])));
        el.style.height = `${h}px`;
      }
    };

    const unsub = meetingEar.subscribeVolume(updateBars);
    return () => {
      unsub();
    };
  }, []);

  return (
    <div className="ear-waveform ear-waveform-compact">
      {BAR_WEIGHTS.map((_, idx) => (
        <span
          key={idx}
          ref={(el) => {
            barRefs.current[idx] = el;
          }}
          className={`ear-wave-bar ${earStatus === 'speaking' ? 'ear-wave-bar-speaking' : ''}`}
          style={{ height: '4px' }}
        />
      ))}
    </div>
  );
}

export default memo(AudioWaveform);
