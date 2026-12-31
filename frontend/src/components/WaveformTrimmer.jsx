import React, { useEffect, useRef, useState } from 'react';
import {
  Repeat,
  RotateCcw,
  Scissors,
  ArrowRightToLine,
  ArrowLeftToLine,
  X,
  Zap,
} from 'lucide-react';
import { formatTime } from '../audio/djAudioEngine';

const MIN_CUT_GAP = 0.2;

export const HOT_CUE_STYLES = [
  {
    id: 0,
    label: '1',
    hex: '#10b981',
    active: 'bg-emerald-500/20 border-emerald-400 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.35)]',
    idle: 'bg-slate-900/90 border-slate-700/80 text-slate-400 hover:border-emerald-400/60 hover:text-emerald-300',
  },
  {
    id: 1,
    label: '2',
    hex: '#f59e0b',
    active: 'bg-amber-500/20 border-amber-400 text-amber-200 shadow-[0_0_12px_rgba(245,158,11,0.35)]',
    idle: 'bg-slate-900/90 border-slate-700/80 text-slate-400 hover:border-amber-400/60 hover:text-amber-300',
  },
  {
    id: 2,
    label: '3',
    hex: '#a855f7',
    active: 'bg-purple-500/20 border-purple-400 text-purple-200 shadow-[0_0_12px_rgba(168,85,247,0.35)]',
    idle: 'bg-slate-900/90 border-slate-700/80 text-slate-400 hover:border-purple-400/60 hover:text-purple-300',
  },
  {
    id: 3,
    label: '4',
    hex: '#f43f5e',
    active: 'bg-rose-500/20 border-rose-400 text-rose-200 shadow-[0_0_12px_rgba(244,63,94,0.35)]',
    idle: 'bg-slate-900/90 border-slate-700/80 text-slate-400 hover:border-rose-400/60 hover:text-rose-300',
  },
];

/**
 * High-DPI Real AudioBuffer Waveform + Direct Region Select Trimmer + 4 Hot Cue Pads
 * - Click/drag waveform for instant 0ms seeking
 * - Drag IN / OUT handles to trim start & end visually
 * - Drag top region bar to slide the entire cut/loop window across the waveform!
 * - Visual Hot Cue flags (1, 2, 3, 4) directly on waveform + tactile pad bank below
 */
export default function WaveformTrimmer({
  peaks = [],
  rms = [],
  duration = 0,
  currentTime = 0,
  startTime = 0,
  endTime = 0,
  loopEnabled = false,
  bpm = 124,
  firstBeatOffset = 0,
  hotCues = [null, null, null, null],
  accent = 'cyan', // 'cyan' | 'sunset'
  onSeek,
  onRegionChange,
  onSetStartNow,
  onSetEndNow,
  onToggleLoop,
  onResetCut,
  onScaleLoop,
  onHotCuePress,
  onHotCueClear,
}) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const [dragState, setDragState] = useState(null);
  // dragState: { type: 'seek' | 'start' | 'end' | 'moveRegion', originX?, origStart?, origEnd? }
  const [hoverTime, setHoverTime] = useState(null);
  const [canvasW, setCanvasW] = useState(440);

  const hasTrack = duration > 0 && peaks.length > 0;
  const effEnd = hasTrack
    ? Math.max(startTime + MIN_CUT_GAP, Math.min(duration, endTime || duration))
    : 0;
  const startPct = hasTrack ? (startTime / duration) * 100 : 0;
  const endPct = hasTrack ? (effEnd / duration) * 100 : 100;
  const playheadPct = hasTrack ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const isTrimmed = hasTrack && (startTime > 0.04 || effEnd < duration - 0.04);
  const cutLength = hasTrack ? Math.max(0, effEnd - startTime) : 0;

  const isCyan = accent === 'cyan';
  const mainPlayed = isCyan ? '#22d3ee' : '#f472b6';
  const corePlayed = isCyan ? '#a5f3fc' : '#fed7aa';
  const mainUnplayed = isCyan ? 'rgba(34, 211, 238, 0.30)' : 'rgba(251, 146, 60, 0.32)';

  // ResizeObserver keeps canvas sharp on viewport resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && Math.abs(w - canvasW) > 1) setCanvasW(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [canvasW]);

  // Render High-DPI Layered AudioBuffer Waveform
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = containerRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const width = wrap.clientWidth || 440;
    const height = wrap.clientHeight || 88;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Center axis & beat grid markers
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.055)';
    for (let g = 1; g < 16; g++) {
      const gx = (g / 16) * width;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
    }

    // Real Beatgrid Lines (Downbeats & Beats from estimateBPMAndBeatgrid)
    if (hasTrack && bpm > 20) {
      const beatDur = 60 / bpm;
      const totalBeats = Math.floor((duration - firstBeatOffset) / beatDur);
      // Thin out if track is very long (>180 beats) to keep grid readable
      const beatStep = totalBeats > 180 ? 4 : 1;
      for (let b = 0; b <= totalBeats; b += beatStep) {
        const bt = firstBeatOffset + b * beatDur;
        if (bt < 0 || bt > duration) continue;
        const bx = (bt / duration) * width;
        const isDownbeat = b % 4 === 0;
        ctx.strokeStyle = isDownbeat
          ? isCyan
            ? 'rgba(34, 211, 238, 0.28)'
            : 'rgba(251, 146, 60, 0.28)'
          : 'rgba(255, 255, 255, 0.09)';
        ctx.lineWidth = isDownbeat ? 1.2 : 0.75;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx, height);
        ctx.stroke();
      }
    }

    const barPeaks = hasTrack
      ? peaks
      : Array.from({ length: 140 }, (_, i) => 0.12 + 0.05 * Math.sin(i * 0.35));
    const barRms = hasTrack ? rms : [];
    const count = barPeaks.length;
    const stepX = width / count;
    const barW = Math.max(1.4, stepX * 0.65);
    const midY = height / 2;
    const maxHalf = height * 0.43;

    for (let i = 0; i < count; i++) {
      const barTime = ((i + 0.5) / count) * duration;
      const peakH = Math.max(2, (barPeaks[i] ?? 0.15) * maxHalf);
      const rmsH = Math.max(1, (barRms[i] ?? (barPeaks[i] ?? 0.15) * 0.55) * maxHalf);
      const x = i * stepX + (stepX - barW) / 2;

      if (!hasTrack) {
        ctx.fillStyle = 'rgba(51, 65, 85, 0.32)';
        ctx.fillRect(x, midY - peakH, barW, peakH * 2);
        continue;
      }

      const insideCut = barTime >= startTime && barTime <= effEnd;
      const played = barTime <= currentTime;

      if (!insideCut) {
        ctx.fillStyle = 'rgba(51, 65, 85, 0.32)';
        ctx.fillRect(x, midY - peakH, barW, peakH * 2);
      } else if (played) {
        ctx.fillStyle = mainPlayed;
        ctx.fillRect(x, midY - peakH, barW, peakH * 2);
        // Bright inner RMS core
        ctx.fillStyle = corePlayed;
        ctx.fillRect(x, midY - rmsH * 0.62, barW, rmsH * 1.24);
      } else {
        ctx.fillStyle = mainUnplayed;
        ctx.fillRect(x, midY - peakH, barW, peakH * 2);
      }
    }

    ctx.restore();
  }, [
    peaks,
    rms,
    duration,
    currentTime,
    startTime,
    effEnd,
    hasTrack,
    mainPlayed,
    corePlayed,
    mainUnplayed,
    canvasW,
    bpm,
    firstBeatOffset,
    isCyan,
  ]);

  const timeFromClientX = (clientX) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || duration <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const handleTrackDown = (e) => {
    if (!hasTrack) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({ type: 'seek' });
    onSeek(timeFromClientX(e.clientX));
  };

  const handleHandleDown = (type) => (e) => {
    if (!hasTrack) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      type,
      originX: e.clientX,
      origStart: startTime,
      origEnd: effEnd,
    });
  };

  const handlePointerMove = (e) => {
    if (!hasTrack) return;
    const t = timeFromClientX(e.clientX);
    setHoverTime(t);
    if (!dragState) return;

    if (dragState.type === 'seek') {
      onSeek(t);
    } else if (dragState.type === 'start') {
      const nextStart = Math.max(0, Math.min(effEnd - MIN_CUT_GAP, t));
      onRegionChange(nextStart, effEnd);
    } else if (dragState.type === 'end') {
      const nextEnd = Math.min(duration, Math.max(startTime + MIN_CUT_GAP, t));
      onRegionChange(startTime, nextEnd);
    } else if (dragState.type === 'moveRegion') {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const dt = ((e.clientX - dragState.originX) / rect.width) * duration;
      const span = dragState.origEnd - dragState.origStart;
      let nextStart = dragState.origStart + dt;
      nextStart = Math.max(0, Math.min(duration - span, nextStart));
      onRegionChange(nextStart, nextStart + span);
    }
  };

  const handlePointerUp = (e) => {
    if (dragState) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      setDragState(null);
    }
  };

  return (
    <div className="space-y-2.5">
      {/* Trimmer Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5">
          <Scissors className={`w-3.5 h-3.5 ${isCyan ? 'text-cyan-400' : 'text-orange-400'}`} />
          <span className="font-semibold tracking-wider uppercase text-slate-300">
            Waveform &amp; Region Trim
          </span>
        </div>

        <div className="flex items-center gap-1.5 font-mono-led text-[10px]">
          <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300">
            IN <strong className={isCyan ? 'text-cyan-300' : 'text-orange-300'}>{formatTime(startTime)}</strong>
          </span>
          <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300">
            OUT <strong className={isCyan ? 'text-cyan-300' : 'text-pink-300'}>{formatTime(effEnd)}</strong>
          </span>
          <span className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400">
            LEN {formatTime(cutLength)}
          </span>
        </div>
      </div>

      {/* High-DPI Canvas Waveform + Interactive Region Overlay + Hot Cue Markers */}
      <div
        ref={containerRef}
        onPointerDown={handleTrackDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => setHoverTime(null)}
        className={`relative h-[88px] w-full rounded-lg console-inset border overflow-hidden select-none touch-none ${
          hasTrack
            ? isCyan
              ? 'border-slate-700/80 hover:border-cyan-500/45 cursor-pointer'
              : 'border-slate-700/80 hover:border-orange-500/45 cursor-pointer'
            : 'border-slate-800/80 cursor-default'
        }`}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />

        {!hasTrack && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-4 text-center">
            <span className="text-[11px] font-mono-led text-slate-500">
              Tempel URL YouTube atau Drag &amp; Drop audio lokal untuk render Waveform asli (AudioBuffer)
            </span>
          </div>
        )}

        {hasTrack && (
          <>
            {/* Trimmed-out dim curtains */}
            {startPct > 0.1 && (
              <div
                className="absolute top-0 bottom-0 left-0 bg-slate-950/72 pointer-events-none"
                style={{ width: `${startPct}%` }}
              />
            )}
            {endPct < 99.9 && (
              <div
                className="absolute top-0 bottom-0 right-0 bg-slate-950/72 pointer-events-none"
                style={{ width: `${100 - endPct}%` }}
              />
            )}

            {/* Selected Region Highlight Box + Draggable Top Slide Bar */}
            <div
              className={`absolute top-0 bottom-0 pointer-events-none border-y transition-colors ${
                loopEnabled
                  ? isCyan
                    ? 'bg-cyan-400/12 border-cyan-400/85'
                    : 'bg-orange-400/12 border-orange-400/85'
                  : isTrimmed
                    ? isCyan
                      ? 'bg-cyan-400/6 border-cyan-500/45'
                      : 'bg-pink-400/6 border-pink-500/45'
                    : 'border-transparent'
              }`}
              style={{
                left: `${startPct}%`,
                width: `${Math.max(0, endPct - startPct)}%`,
              }}
            />

            {isTrimmed && (
              <div
                onPointerDown={handleHandleDown('moveRegion')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                style={{
                  left: `${startPct}%`,
                  width: `${Math.max(2, endPct - startPct)}%`,
                }}
                className={`absolute top-0 h-3.5 z-20 cursor-grab active:cursor-grabbing flex items-center justify-center ${
                  isCyan ? 'bg-cyan-400/25 hover:bg-cyan-400/40' : 'bg-orange-400/25 hover:bg-orange-400/40'
                }`}
                title="Seret bar ini untuk menggeser seluruh area potongan/loop"
              >
                <span className="w-6 h-[2px] rounded-full bg-white/60" />
              </div>
            )}

            {/* Visual Hot Cue Markers (1, 2, 3, 4) on Waveform */}
            {hotCues.map((cueTime, idx) => {
              if (cueTime === null || cueTime === undefined) return null;
              const style = HOT_CUE_STYLES[idx];
              const pct = Math.max(0, Math.min(100, (cueTime / duration) * 100));
              return (
                <div
                  key={idx}
                  className="absolute top-0 bottom-0 w-[2px] pointer-events-none z-10"
                  style={{ left: `${pct}%`, backgroundColor: style.hex }}
                >
                  <span
                    className="absolute top-1 left-0.5 px-1 rounded text-[8px] font-mono-led font-bold text-slate-950 leading-tight shadow"
                    style={{ backgroundColor: style.hex }}
                  >
                    {style.label}
                  </span>
                </div>
              );
            })}

            {/* Hover timestamp cursor */}
            {hoverTime !== null && !dragState && (
              <div
                className="absolute top-0 bottom-0 w-px bg-white/30 pointer-events-none z-10"
                style={{ left: `${(hoverTime / duration) * 100}%` }}
              >
                <span className="absolute top-4 left-1 px-1 py-0.5 rounded bg-slate-950/90 text-[9px] font-mono-led text-slate-200 whitespace-nowrap border border-slate-700">
                  {formatTime(hoverTime)}
                </span>
              </div>
            )}

            {/* Live Playhead */}
            <div
              className="absolute top-0 bottom-0 w-[2px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.95)] pointer-events-none z-20"
              style={{ left: `calc(${playheadPct}% - 1px)` }}
            >
              <div
                className={`w-2.5 h-2.5 -ml-[4px] -mt-[1px] rotate-45 ${
                  isCyan ? 'bg-cyan-300' : 'bg-orange-300'
                }`}
              />
            </div>

            {/* Drag Handle: IN (Start Time) */}
            <div
              role="slider"
              aria-label="Start Trim Handle"
              aria-valuemin={0}
              aria-valuemax={Number(duration.toFixed(1))}
              aria-valuenow={Number(startTime.toFixed(1))}
              onPointerDown={handleHandleDown('start')}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ left: `${startPct}%` }}
              className="absolute top-0 bottom-0 w-4 -ml-2 z-30 cursor-ew-resize flex items-center justify-center group"
              title={`Seret untuk atur Start Time (${formatTime(startTime)})`}
            >
              <div
                className={`w-[3px] h-full ${
                  isCyan ? 'bg-cyan-400' : 'bg-orange-400'
                } shadow-[0_0_8px_currentColor]`}
              />
              <div
                className={`absolute bottom-1 left-2 px-1 py-0.5 rounded text-[8px] font-mono-led font-bold text-slate-950 shadow group-hover:scale-110 transition-transform ${
                  isCyan ? 'bg-cyan-300' : 'bg-orange-300'
                }`}
              >
                IN
              </div>
            </div>

            {/* Drag Handle: OUT (End Time) */}
            <div
              role="slider"
              aria-label="End Trim Handle"
              aria-valuemin={0}
              aria-valuemax={Number(duration.toFixed(1))}
              aria-valuenow={Number(effEnd.toFixed(1))}
              onPointerDown={handleHandleDown('end')}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ left: `${endPct}%` }}
              className="absolute top-0 bottom-0 w-4 -ml-2 z-30 cursor-ew-resize flex items-center justify-center group"
              title={`Seret untuk atur End Time (${formatTime(effEnd)})`}
            >
              <div
                className={`w-[3px] h-full ${
                  isCyan ? 'bg-cyan-400' : 'bg-pink-400'
                } shadow-[0_0_8px_currentColor]`}
              />
              <div
                className={`absolute bottom-1 right-2 px-1 py-0.5 rounded text-[8px] font-mono-led font-bold text-slate-950 shadow group-hover:scale-110 transition-transform ${
                  isCyan ? 'bg-cyan-300' : 'bg-pink-300'
                }`}
              >
                OUT
              </div>
            </div>
          </>
        )}
      </div>

      {/* Trimmer Action Row */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={!hasTrack}
          onClick={onSetStartNow}
          className={`flex-1 min-w-[78px] flex items-center justify-center gap-1 px-2 py-1.5 rounded-md text-[11px] font-semibold border transition-all disabled:opacity-35 disabled:cursor-not-allowed ${
            isCyan
              ? 'bg-slate-900 border-slate-700/90 text-slate-200 hover:border-cyan-400/70 hover:text-cyan-200'
              : 'bg-slate-900 border-slate-700/90 text-slate-200 hover:border-orange-400/70 hover:text-orange-200'
          }`}
          title="Set Start Time (IN) ke posisi playhead saat ini"
        >
          <ArrowRightToLine className="w-3 h-3" />
          <span>Set IN</span>
        </button>

        <button
          type="button"
          disabled={!hasTrack}
          onClick={onSetEndNow}
          className={`flex-1 min-w-[78px] flex items-center justify-center gap-1 px-2 py-1.5 rounded-md text-[11px] font-semibold border transition-all disabled:opacity-35 disabled:cursor-not-allowed ${
            isCyan
              ? 'bg-slate-900 border-slate-700/90 text-slate-200 hover:border-cyan-400/70 hover:text-cyan-200'
              : 'bg-slate-900 border-slate-700/90 text-slate-200 hover:border-pink-400/70 hover:text-pink-200'
          }`}
          title="Set End Time (OUT) ke posisi playhead saat ini"
        >
          <ArrowLeftToLine className="w-3 h-3" />
          <span>Set OUT</span>
        </button>

        <button
          type="button"
          disabled={!hasTrack}
          onClick={onToggleLoop}
          className={`flex-1 min-w-[84px] flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-bold border transition-all disabled:opacity-35 disabled:cursor-not-allowed ${
            loopEnabled
              ? isCyan
                ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 glow-cyan'
                : 'bg-gradient-to-r from-pink-500/25 to-orange-500/25 border-orange-400 text-orange-100 glow-sunset'
              : 'bg-slate-900 border-slate-700/90 text-slate-300 hover:border-slate-500'
          }`}
          title="Loop sample-accurate pada area potongan IN–OUT"
        >
          <Repeat className={`w-3 h-3 ${loopEnabled ? 'animate-spin [animation-duration:3.2s]' : ''}`} />
          <span>{loopEnabled ? 'Loop ON' : 'Loop Cut'}</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!hasTrack}
            onClick={() => onScaleLoop(0.5)}
            className="px-2 py-1.5 rounded-md text-[10px] font-mono-led font-bold bg-slate-900 border border-slate-700/90 text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
            title="Potong panjang area loop menjadi setengah (1/2x)"
          >
            ½×
          </button>
          <button
            type="button"
            disabled={!hasTrack}
            onClick={() => onScaleLoop(2)}
            className="px-2 py-1.5 rounded-md text-[10px] font-mono-led font-bold bg-slate-900 border border-slate-700/90 text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
            title="Gandakan panjang area loop (2x)"
          >
            2×
          </button>
          <button
            type="button"
            disabled={!hasTrack || (!isTrimmed && !loopEnabled)}
            onClick={onResetCut}
            className="px-2 py-1.5 rounded-md text-[11px] font-semibold bg-slate-900 border border-slate-700/90 text-slate-300 hover:border-amber-400/70 hover:text-amber-200 disabled:opacity-35 disabled:cursor-not-allowed flex items-center gap-1"
            title="Reset durasi potongan ke awal"
          >
            <RotateCcw className="w-3 h-3" />
            <span className="hidden sm:inline">Reset</span>
          </button>
        </div>
      </div>

      {/* 4 Hot Cue Performance Pads */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] text-slate-400">
          <span className="flex items-center gap-1 font-semibold uppercase tracking-wider">
            <Zap className="w-3 h-3 text-amber-400" />
            Hot Cue Pads (Klik: Set / Jump &amp; Play)
          </span>
          <span className="text-[9px] text-slate-500 font-mono-led">Klik × / Klik kanan untuk hapus</span>
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {HOT_CUE_STYLES.map((pad, idx) => {
            const cueVal = hotCues[idx];
            const isSet = cueVal !== null && cueVal !== undefined;
            return (
              <div key={pad.id} className="relative group">
                <button
                  type="button"
                  disabled={!hasTrack}
                  onClick={(e) => {
                    if (e.shiftKey && isSet) {
                      onHotCueClear(idx);
                    } else {
                      onHotCuePress(idx);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (isSet) onHotCueClear(idx);
                  }}
                  className={`w-full py-2 px-1.5 rounded-lg border text-center transition-all active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed ${
                    isSet ? pad.active : pad.idle
                  }`}
                  title={
                    isSet
                      ? `Hot Cue ${pad.label}: ${formatTime(cueVal)} — Klik untuk lompat & putar instan`
                      : `Hot Cue ${pad.label} kosong — Klik untuk menandai posisi saat ini`
                  }
                >
                  <div className="text-[11px] font-display font-bold leading-none">
                    CUE {pad.label}
                  </div>
                  <div className="text-[9px] font-mono-led mt-1 opacity-90">
                    {isSet ? formatTime(cueVal) : '+ SET'}
                  </div>
                </button>

                {isSet && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onHotCueClear(idx);
                    }}
                    className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-slate-950 border border-slate-600 text-slate-300 hover:bg-rose-600 hover:border-rose-400 hover:text-white flex items-center justify-center opacity-80 group-hover:opacity-100 transition-opacity"
                    title={`Hapus Hot Cue ${pad.label}`}
                    aria-label={`Hapus Hot Cue ${pad.label}`}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
