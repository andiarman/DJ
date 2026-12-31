import React, { useId, useRef, useState } from 'react';
import { midiManager } from '../utils/midiManager';

/**
 * Hardware-style SVG DJ Rotary Knob
 * Supports vertical drag, mouse wheel, keyboard arrows, double-click reset,
 * Full-Kill (-60 dB), Bipolar Filter readout (LPF/BYP/HPF), and Right-Click MIDI Learn.
 */
export default function RotaryKnob({
  label,
  subLabel = '',
  value,
  min = -60,
  max = 12,
  step = 0.5,
  defaultValue = 0,
  onChange,
  accent = 'cyan', // 'cyan' | 'sunset' | 'neutral'
  unit = 'dB', // 'dB' | '%' | 'filter'
  size = 44,
  showKill = false,
  centerLock = false,
  midiControlId = null,
}) {
  const gradId = useId();
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef({ y: 0, startValue: 0 });

  const normalized = (value - min) / (max - min);
  const centerNorm = (defaultValue - min) / (max - min);
  const startAngle = -135;
  const endAngle = 135;
  const angle = startAngle + normalized * (endAngle - startAngle);
  const centerAngle = startAngle + centerNorm * (endAngle - startAngle);

  const accentHex =
    accent === 'cyan' ? '#22d3ee' : accent === 'sunset' ? '#fb923c' : '#e2e8f0';
  const accentGlow =
    accent === 'cyan'
      ? 'rgba(34,211,238,0.55)'
      : accent === 'sunset'
        ? 'rgba(244,114,182,0.55)'
        : 'rgba(226,232,240,0.4)';

  const clampAndStep = (raw) => {
    const clamped = Math.max(min, Math.min(max, raw));
    const stepped = Math.round(clamped / step) * step;
    const detentThreshold = centerLock ? Math.max(step * 1.5, 0.055) : step * 0.65;
    if (Math.abs(stepped - defaultValue) < detentThreshold) return defaultValue;
    return Number(stepped.toFixed(2));
  };

  const handlePointerDown = (e) => {
    if (e.button === 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = { y: e.clientY, startValue: value };
  };

  const handlePointerMove = (e) => {
    if (!dragging) return;
    const dy = dragStartRef.current.y - e.clientY;
    const range = max - min;
    const sensitivity = e.shiftKey ? 280 : 125;
    const next = clampAndStep(dragStartRef.current.startValue + (dy / sensitivity) * range);
    if (next !== value) onChange(next);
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

  const handleWheel = (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? step * 2 : -step * 2;
    onChange(clampAndStep(value + delta));
  };

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(clampAndStep(value + step * 2));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(clampAndStep(value - step * 2));
    } else if (e.key === 'Home' || e.key === '0') {
      e.preventDefault();
      onChange(defaultValue);
    }
  };

  const handleContextMenu = (e) => {
    if (!midiControlId) return;
    e.preventDefault();
    midiManager.startLearn(midiControlId, `${label}${subLabel ? ` ${subLabel}` : ''}`);
  };

  const r = 21;
  const cx = 28;
  const cy = 28;
  const polarToCartesian = (deg) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };

  const describeArc = (deg1, deg2) => {
    const a = Math.min(deg1, deg2);
    const b = Math.max(deg1, deg2);
    if (Math.abs(b - a) < 1) return '';
    const s = polarToCartesian(a);
    const e = polarToCartesian(b);
    return `M ${s.x} ${s.y} A ${r} ${r} 0 ${b - a <= 180 ? '0' : '1'} 1 ${e.x} ${e.y}`;
  };

  const isKilled = showKill && value <= min + 1;
  const displayVal =
    unit === '%'
      ? `${Math.round(value * 100)}%`
      : unit === 'filter'
        ? Math.abs(value) < 0.03
          ? 'BYP'
          : value < 0
            ? `LPF ${Math.round(Math.abs(value) * 100)}%`
            : `HPF ${Math.round(value * 100)}%`
        : isKilled
          ? 'KILL'
          : `${value > 0 ? '+' : ''}${value.toFixed(1)}`;

  const badgeText =
    unit === 'dB' && !isKilled ? `${displayVal} dB` : displayVal;

  const activeStroke =
    unit === 'filter' && Math.abs(value) >= 0.03
      ? value < 0
        ? '#38bdf8'
        : '#f472b6'
      : isKilled
        ? '#fb7185'
        : accentHex;

  return (
    <div
      onContextMenu={handleContextMenu}
      className="flex flex-col items-center select-none"
      title={`${label} ${subLabel ? `(${subLabel})` : ''}: ${displayVal} — Seret vertikal / klik 2× reset${midiControlId ? ' / Klik kanan: MIDI Learn' : ''}`}
    >
      <div className="flex items-center gap-1 mb-0.5">
        <span className="text-[10px] font-semibold tracking-wider text-slate-300 uppercase">
          {label}
        </span>
        {subLabel && (
          <span className="text-[8px] font-mono-led text-slate-500">{subLabel}</span>
        )}
        {showKill && (
          <button
            type="button"
            onClick={() => onChange(isKilled ? defaultValue : min)}
            className={`px-1 py-0 text-[8px] font-mono-led font-bold rounded border transition-colors ${
              isKilled
                ? 'bg-rose-500/25 border-rose-400/80 text-rose-300'
                : 'bg-slate-900 border-slate-700/80 text-slate-500 hover:text-slate-200 hover:border-slate-500'
            }`}
            title="Full-Kill frekuensi (-60 dB)"
          >
            K
          </button>
        )}
      </div>

      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label} ${subLabel}`}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onDoubleClick={() => onChange(defaultValue)}
        onKeyDown={handleKeyDown}
        style={{ width: size, height: size }}
        className={`relative flex items-center justify-center rounded-full touch-none focus:outline-none focus-visible:ring-2 ${
          accent === 'cyan'
            ? 'focus-visible:ring-cyan-400/60'
            : accent === 'sunset'
              ? 'focus-visible:ring-orange-400/60'
              : 'focus-visible:ring-slate-300/50'
        } ${dragging ? 'cursor-grabbing' : 'cursor-ns-resize'}`}
      >
        {/* Floating Value Badge while dragging */}
        {dragging && (
          <div className="absolute -top-7 left-1/2 -translate-x-1/2 z-40 px-1.5 py-0.5 rounded bg-[#090B0F] border border-white/20 text-[10px] font-mono-led font-bold text-white whitespace-nowrap shadow-lg pointer-events-none">
            {badgeText}
          </div>
        )}
        <svg viewBox="0 0 56 56" className="w-full h-full overflow-visible">
          <path
            d={describeArc(startAngle, endAngle)}
            fill="none"
            stroke="#1e293b"
            strokeWidth="3.5"
            strokeLinecap="round"
          />

          <path
            d={unit === '%' ? describeArc(startAngle, angle) : describeArc(centerAngle, angle)}
            fill="none"
            stroke={activeStroke}
            strokeWidth="3.5"
            strokeLinecap="round"
            style={{
              filter: `drop-shadow(0 0 4px ${isKilled ? 'rgba(251,113,133,0.6)' : accentGlow})`,
            }}
          />

          {unit !== '%' && <circle cx={cx} cy={cy - r - 3.5} r="1.2" fill="#64748b" />}

          <circle
            cx={cx}
            cy={cy}
            r="15.5"
            fill={`url(#${gradId})`}
            stroke={dragging ? activeStroke : '#334155'}
            strokeWidth="1.25"
          />
          <circle cx={cx} cy={cy} r="12.5" fill="#0d1322" stroke="#1e293b" strokeWidth="0.8" />

          <g transform={`rotate(${angle} ${cx} ${cy})`}>
            <line
              x1={cx}
              y1={cy - 4.5}
              x2={cx}
              y2={cy - 13}
              stroke={activeStroke}
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          </g>

          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#334155" />
              <stop offset="50%" stopColor="#1e293b" />
              <stop offset="100%" stopColor="#090f1d" />
            </linearGradient>
          </defs>
        </svg>
      </div>

      <span
        className={`text-[10px] font-mono-led leading-none mt-0.5 ${
          isKilled
            ? 'text-rose-400 font-semibold'
            : value !== defaultValue
              ? unit === 'filter'
                ? value < 0
                  ? 'text-sky-300'
                  : 'text-pink-300'
                : accent === 'cyan'
                  ? 'text-cyan-300'
                  : accent === 'sunset'
                    ? 'text-orange-300'
                    : 'text-slate-200'
              : 'text-slate-500'
        }`}
      >
        {displayVal}
      </span>
    </div>
  );
}
