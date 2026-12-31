import React, { useRef, useState } from 'react';
import { midiManager } from '../utils/midiManager';

export default function VerticalFader({
  value,
  onChange,
  accent = 'cyan', // 'cyan' | 'sunset'
  label = 'VOL',
  height = 114,
  midiControlId = null,
}) {
  const trackRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const updateFromClientY = (clientY) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    const ratio = 1 - (clientY - rect.top) / rect.height;
    onChange(Number(Math.max(0, Math.min(1, ratio)).toFixed(3)));
  };

  const handlePointerDown = (e) => {
    if (e.button === 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e) => {
    if (!dragging) return;
    updateFromClientY(e.clientY);
  };

  const handlePointerUp = (e) => {
    if (dragging) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      setDragging(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(Math.min(1, Number((value + 0.05).toFixed(3))));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(Math.max(0, Number((value - 0.05).toFixed(3))));
    }
  };

  const pct = Math.max(0, Math.min(100, value * 100));
  const isCyan = accent === 'cyan';

  return (
    <div className="flex flex-col items-center select-none">
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => onChange(0.85)}
        onContextMenu={(e) => {
          if (!midiControlId) return;
          e.preventDefault();
          midiManager.startLearn(midiControlId, label);
        }}
        onKeyDown={handleKeyDown}
        style={{ height }}
        className="relative w-10 flex items-center justify-center cursor-ns-resize touch-none focus:outline-none group"
        title={`${label}: ${Math.round(pct)}% (Klik 2× reset ke 85%)`}
      >
        <div className="absolute inset-y-2 inset-x-0.5 flex flex-col justify-between pointer-events-none">
          {[0, 1, 2, 3, 4, 5, 6].map((tick) => (
            <div key={tick} className="flex items-center justify-between">
              <span className={`h-px ${tick % 2 === 0 ? 'w-2.5 bg-slate-500/80' : 'w-1.5 bg-slate-700/80'}`} />
              <span className={`h-px ${tick % 2 === 0 ? 'w-2.5 bg-slate-500/80' : 'w-1.5 bg-slate-700/80'}`} />
            </div>
          ))}
        </div>

        <div className="relative w-2 h-full rounded-full bg-[#05070c] border border-slate-800 shadow-inner overflow-hidden">
          <div
            className={`absolute bottom-0 inset-x-0 rounded-full ${
              isCyan
                ? 'bg-gradient-to-t from-cyan-600/75 to-cyan-300 shadow-[0_0_8px_rgba(34,211,238,0.6)]'
                : 'bg-gradient-to-t from-pink-600/75 via-fuchsia-400 to-orange-300 shadow-[0_0_8px_rgba(251,146,60,0.6)]'
            }`}
            style={{ height: `${pct}%` }}
          />
        </div>

        <div
          className={`absolute left-1/2 -translate-x-1/2 w-8 h-5 rounded-[4px] border shadow-[0_4px_10px_rgba(0,0,0,0.9)] flex items-center justify-center transition-colors ${
            dragging
              ? isCyan
                ? 'border-cyan-300 scale-105'
                : 'border-orange-300 scale-105'
              : 'border-slate-500/75 group-hover:border-slate-300'
          }`}
          style={{
            bottom: `calc(${pct}% - 10px)`,
            background:
              'linear-gradient(180deg, #475569 0%, #1e293b 45%, #0f172a 55%, #334155 100%)',
          }}
        >
          <span
            className={`w-6 h-[2.5px] rounded-full ${
              isCyan
                ? 'bg-cyan-300 shadow-[0_0_6px_rgba(34,211,238,0.9)]'
                : 'bg-gradient-to-r from-pink-400 to-orange-300 shadow-[0_0_6px_rgba(251,146,60,0.9)]'
            }`}
          />
        </div>
      </div>

      <span className="mt-1.5 text-[10px] font-mono-led text-slate-300 font-medium">
        {Math.round(pct)}%
      </span>
    </div>
  );
}
