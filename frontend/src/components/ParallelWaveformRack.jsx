import React, { useEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Palette, Scissors } from 'lucide-react';
import { formatTime } from '../audio/djAudioEngine';

const MIN_CUT_GAP = 0.2;

// MPC / Pioneer 8-Pad Hot Cue Colors (1-4: Red, Blue, Green, Yellow; 5-8: Purple, Orange, Cyan, Pink)
export const HOT_CUE_COLORS = [
  { id: 0, label: '1', hex: '#ef4444' },
  { id: 1, label: '2', hex: '#3b82f6' },
  { id: 2, label: '3', hex: '#10b981' },
  { id: 3, label: '4', hex: '#eab308' },
  { id: 4, label: '5', hex: '#a855f7' },
  { id: 5, label: '6', hex: '#f97316' },
  { id: 6, label: '7', hex: '#06b6d4' },
  { id: 7, label: '8', hex: '#ec4899' },
];

/**
 * Computes 3-Band RGB color from bass/mid/high energies
 * Bass = Red/Orange, Mid = Yellow/Green, High = Cyan/White
 */
function computeRgbBarColor(band, isPlayed) {
  const b = band?.bass ?? 0.4;
  const m = band?.mid ?? 0.4;
  const h = band?.high ?? 0.3;

  const r = Math.min(255, Math.round(b * 245 + m * 120 + h * 45));
  const g = Math.min(255, Math.round(b * 55 + m * 220 + h * 175));
  const bl = Math.min(255, Math.round(b * 30 + m * 75 + h * 255));
  const alpha = isPlayed ? 0.96 : 0.48;
  return `rgba(${r}, ${g}, ${bl}, ${alpha})`;
}

/**
 * Single Deck Dual-View Waveform Lane:
 *  - Overview Stripe (100% duration): Direct Region Trim (IN/OUT handles & slide), Hot Cues, Click-to-Seek
 *  - Zoomed Waveform (1x..16x): Centered on live playhead for visual beatmatching & transient precision
 */
function DeckWaveformLane({
  deck,
  accent, // 'cyan' | 'sunset'
  zoom,
  onZoomChange,
  colorMode, // 'rgb' | 'accent'
  snapToBeat = true,
  isBottom = false,
}) {
  const overviewRef = useRef(null);
  const overviewCanvasRef = useRef(null);
  const zoomedRef = useRef(null);
  const zoomedCanvasRef = useRef(null);

  const [dragState, setDragState] = useState(null);
  const [hoverTime, setHoverTime] = useState(null);
  const [widthPx, setWidthPx] = useState(900);

  const isCyan = accent === 'cyan';
  const hasTrack = deck.hasTrack && deck.duration > 0 && deck.peaks.length > 0;
  const duration = deck.duration || 0;
  const effEnd = hasTrack
    ? Math.max(deck.startTime + MIN_CUT_GAP, Math.min(duration, deck.endTime || duration))
    : 0;
  const startPct = hasTrack ? (deck.startTime / duration) * 100 : 0;
  const endPct = hasTrack ? (effEnd / duration) * 100 : 100;
  const playheadPct = hasTrack ? Math.max(0, Math.min(100, (deck.currentTime / duration) * 100)) : 0;
  const isTrimmed = hasTrack && (deck.startTime > 0.04 || effEnd < duration - 0.04);

  useEffect(() => {
    const el = zoomedRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && Math.abs(w - widthPx) > 1) setWidthPx(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [widthPx]);

  // 1. Draw Overview Stripe (100% duration)
  useEffect(() => {
    const canvas = overviewCanvasRef.current;
    const wrap = overviewRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth || 900;
    const h = wrap.clientHeight || 26;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (!hasTrack) {
      ctx.fillStyle = 'rgba(255,255,255,0.04)';
      ctx.fillRect(0, h / 2 - 0.5, w, 1);
      ctx.restore();
      return;
    }

    const count = deck.peaks.length;
    const stepX = w / count;
    const barW = Math.max(1.2, stepX * 0.72);
    const midY = h / 2;

    for (let i = 0; i < count; i++) {
      const bt = ((i + 0.5) / count) * duration;
      const amp = Math.max(1.5, (deck.peaks[i] ?? 0.2) * (h * 0.44));
      const x = i * stepX;
      const inside = bt >= deck.startTime && bt <= effEnd;
      const played = bt <= deck.currentTime;

      if (!inside) {
        ctx.fillStyle = 'rgba(71, 85, 105, 0.32)';
      } else if (colorMode === 'rgb' && deck.rgbBands[i]) {
        ctx.fillStyle = computeRgbBarColor(deck.rgbBands[i], played);
      } else {
        ctx.fillStyle = played
          ? isCyan
            ? '#22d3ee'
            : '#fb923c'
          : isCyan
            ? 'rgba(34, 211, 238, 0.32)'
            : 'rgba(244, 114, 182, 0.32)';
      }
      ctx.fillRect(x, midY - amp, barW, amp * 2);
    }

    ctx.restore();
  }, [
    hasTrack,
    deck.peaks,
    deck.rgbBands,
    deck.startTime,
    effEnd,
    deck.currentTime,
    duration,
    colorMode,
    isCyan,
    widthPx,
  ]);

  // 2. Draw Zoomed Waveform (Centered on Playhead, 60fps smooth scrolling)
  useEffect(() => {
    const canvas = zoomedCanvasRef.current;
    const wrap = zoomedRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth || 900;
    const h = wrap.clientHeight || 62;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    // Subtle horizontal zero-crossing line
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (!hasTrack) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(
        `DECK ${deck.deckId} — Muat Audio Lokal, YouTube, atau klik "Muat Dual Demo Beat"`,
        w / 2,
        h / 2 + 4
      );
      ctx.restore();
      return;
    }

    const windowDur = zoom <= 1.05 ? duration : duration / zoom;
    const viewStart = zoom <= 1.05 ? 0 : deck.currentTime - windowDur * 0.5;
    const viewEnd = viewStart + windowDur;

    const midY = h / 2;
    const maxHalf = h * 0.44;
    const totalBars = deck.peaks.length;
    const pxPerSec = w / windowDur;
    const barDuration = duration / totalBars;
    const barW = Math.max(1.6, barDuration * pxPerSec * 0.72);

    // Draw Beatgrid Lines across visible window
    if (deck.baseBpm > 20) {
      const beatDur = 60 / deck.baseBpm;
      const firstBeatIdx = Math.floor((viewStart - deck.firstBeatOffset) / beatDur);
      const lastBeatIdx = Math.ceil((viewEnd - deck.firstBeatOffset) / beatDur);
      const step = lastBeatIdx - firstBeatIdx > 140 ? 4 : 1;

      for (let b = firstBeatIdx; b <= lastBeatIdx; b += step) {
        const bt = deck.firstBeatOffset + b * beatDur;
        if (bt < 0 || bt > duration) continue;
        const bx = ((bt - viewStart) / windowDur) * w;
        const isDownbeat = ((b % 4) + 4) % 4 === 0;
        ctx.strokeStyle = isDownbeat
          ? isCyan
            ? 'rgba(34, 211, 238, 0.34)'
            : 'rgba(251, 146, 60, 0.34)'
          : 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = isDownbeat ? 1.3 : 0.75;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx, h);
        ctx.stroke();
      }
    }

    // Draw visible waveform bars (Peak outer + sharp RMS inner core)
    const firstBar = Math.max(0, Math.floor((viewStart / duration) * totalBars) - 1);
    const lastBar = Math.min(totalBars - 1, Math.ceil((viewEnd / duration) * totalBars) + 1);

    for (let i = firstBar; i <= lastBar; i++) {
      const bt = ((i + 0.5) / totalBars) * duration;
      const x = ((bt - viewStart) / windowDur) * w - barW / 2;
      const peakH = Math.max(2, (deck.peaks[i] ?? 0.15) * maxHalf);
      const rmsH = Math.max(1, (deck.rms[i] ?? (deck.peaks[i] ?? 0.15) * 0.5) * maxHalf);

      const inside = bt >= deck.startTime && bt <= effEnd;
      const played = bt <= deck.currentTime;

      if (!inside) {
        ctx.fillStyle = 'rgba(71, 85, 105, 0.28)';
        ctx.fillRect(x, midY - peakH, barW, peakH * 2);
      } else if (colorMode === 'rgb' && deck.rgbBands[i]) {
        ctx.fillStyle = computeRgbBarColor(deck.rgbBands[i], played);
        ctx.fillRect(x, midY - peakH, barW, peakH * 2);
        // Bright RMS transient core
        ctx.fillStyle = played ? 'rgba(255,255,255,0.65)' : 'rgba(255,255,255,0.25)';
        ctx.fillRect(x, midY - rmsH * 0.55, barW, rmsH * 1.1);
      } else {
        ctx.fillStyle = played
          ? isCyan
            ? '#22d3ee'
            : '#f472b6'
          : isCyan
            ? 'rgba(34, 211, 238, 0.30)'
            : 'rgba(251, 146, 60, 0.30)';
        ctx.fillRect(x, midY - peakH, barW, peakH * 2);
        ctx.fillStyle = played ? (isCyan ? '#cffafe' : '#ffedd5') : 'rgba(255,255,255,0.18)';
        ctx.fillRect(x, midY - rmsH * 0.58, barW, rmsH * 1.16);
      }
    }

    // Draw Hot Cue Flags on Zoomed Waveform
    deck.hotCues.forEach((cueT, idx) => {
      if (cueT === null || cueT === undefined) return;
      if (cueT < viewStart || cueT > viewEnd) return;
      const cx = ((cueT - viewStart) / windowDur) * w;
      const cHex = (HOT_CUE_COLORS[idx] || HOT_CUE_COLORS[0]).hex;
      ctx.fillStyle = cHex;
      ctx.fillRect(cx - 1, 0, 2, h);
      ctx.fillRect(cx, 2, 13, 12);
      ctx.fillStyle = '#090B0F';
      ctx.font = 'bold 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(String(idx + 1), cx + 3, 11);
    });

    // Draw Slip Mode Shadow Playhead if active
    if (deck.shadowTime !== null && deck.shadowTime !== undefined) {
      if (deck.shadowTime >= viewStart && deck.shadowTime <= viewEnd) {
        const sx = ((deck.shadowTime - viewStart) / windowDur) * w;
        ctx.save();
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, h);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Draw Playhead Needle (center when zoomed, proportional when 1x)
    const phX = zoom <= 1.05 ? (deck.currentTime / duration) * w : w * 0.5;
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = isCyan ? '#22d3ee' : '#fb923c';
    ctx.shadowBlur = deck.isPlaying ? 8 : 0;
    ctx.fillRect(phX - 1, 0, 2, h);
    ctx.shadowBlur = 0;

    ctx.restore();
  }, [
    hasTrack,
    deck.deckId,
    deck.peaks,
    deck.rms,
    deck.rgbBands,
    deck.startTime,
    effEnd,
    deck.currentTime,
    deck.baseBpm,
    deck.firstBeatOffset,
    deck.hotCues,
    deck.shadowTime,
    deck.isPlaying,
    duration,
    zoom,
    colorMode,
    isCyan,
    widthPx,
  ]);

  const timeFromOverviewX = (clientX) => {
    const rect = overviewRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || duration <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration;
  };

  const handleOverviewDown = (e) => {
    if (!hasTrack) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({ type: 'seek' });
    deck.seek(timeFromOverviewX(e.clientX));
  };

  const handleHandleDown = (type) => (e) => {
    if (!hasTrack) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      type,
      originX: e.clientX,
      origStart: deck.startTime,
      origEnd: effEnd,
    });
  };

  const snapTime = (rawTime) => {
    if (!snapToBeat || !hasTrack || deck.baseBpm <= 20) return rawTime;
    const beatDur = 60 / deck.baseBpm;
    const idx = Math.round((rawTime - deck.firstBeatOffset) / beatDur);
    return Math.max(0, Math.min(duration, deck.firstBeatOffset + idx * beatDur));
  };

  const handleOverviewMove = (e) => {
    if (!hasTrack) return;
    const t = timeFromOverviewX(e.clientX);
    setHoverTime(t);
    if (!dragState) return;

    if (dragState.type === 'seek') {
      deck.seek(t);
    } else if (dragState.type === 'start') {
      const snapped = snapTime(t);
      deck.setTrimRegion(Math.max(0, Math.min(effEnd - MIN_CUT_GAP, snapped)), effEnd);
    } else if (dragState.type === 'end') {
      const snapped = snapTime(t);
      deck.setTrimRegion(deck.startTime, Math.min(duration, Math.max(deck.startTime + MIN_CUT_GAP, snapped)));
    } else if (dragState.type === 'moveRegion') {
      const rect = overviewRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const dt = ((e.clientX - dragState.originX) / rect.width) * duration;
      const span = dragState.origEnd - dragState.origStart;
      const nextStart = Math.max(0, Math.min(duration - span, dragState.origStart + dt));
      deck.setTrimRegion(nextStart, nextStart + span);
    }
  };

  const handleOverviewUp = (e) => {
    if (dragState) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      setDragState(null);
    }
  };

  const handleZoomedClick = (e) => {
    if (!hasTrack) return;
    const rect = zoomedRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = (e.clientX - rect.left) / rect.width;
    const windowDur = zoom <= 1.05 ? duration : duration / zoom;
    const viewStart = zoom <= 1.05 ? 0 : deck.currentTime - windowDur * 0.5;
    const target = Math.max(0, Math.min(duration, viewStart + ratio * windowDur));
    deck.seek(target);
  };

  const handleZoomWheel = (e) => {
    if (!hasTrack) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.25 : 0.8;
    onZoomChange(Math.max(1, Math.min(16, Number((zoom * factor).toFixed(2)))));
  };

  const overviewStripe = (
    <div
      ref={overviewRef}
      onPointerDown={handleOverviewDown}
      onPointerMove={handleOverviewMove}
      onPointerUp={handleOverviewUp}
      onPointerCancel={handleOverviewUp}
      onPointerLeave={() => setHoverTime(null)}
      className="relative h-[26px] w-full bg-[#080A0E] border-y border-white/[0.06] select-none touch-none cursor-pointer overflow-hidden"
      title="Overview Stripe (100%) — Klik untuk lompat, seret IN/OUT untuk Direct Region Trim"
    >
      <canvas ref={overviewCanvasRef} className="w-full h-full block" />

      {hasTrack && (
        <>
          {startPct > 0.1 && (
            <div className="absolute top-0 bottom-0 left-0 bg-black/65 pointer-events-none" style={{ width: `${startPct}%` }} />
          )}
          {endPct < 99.9 && (
            <div className="absolute top-0 bottom-0 right-0 bg-black/65 pointer-events-none" style={{ width: `${100 - endPct}%` }} />
          )}

          {/* Region Border */}
          <div
            className={`absolute top-0 bottom-0 pointer-events-none border-y ${
              deck.loopEnabled
                ? isCyan
                  ? 'border-cyan-400 bg-cyan-400/10'
                  : 'border-orange-400 bg-orange-400/10'
                : isTrimmed
                  ? 'border-white/30 bg-white/[0.04]'
                  : 'border-transparent'
            }`}
            style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }}
          />

          {/* Slide Entire Region Handle */}
          {isTrimmed && (
            <div
              onPointerDown={handleHandleDown('moveRegion')}
              onPointerMove={handleOverviewMove}
              onPointerUp={handleOverviewUp}
              onPointerCancel={handleOverviewUp}
              style={{ left: `${startPct}%`, width: `${Math.max(2, endPct - startPct)}%` }}
              className="absolute top-0 h-2.5 z-20 cursor-grab active:cursor-grabbing bg-white/15 hover:bg-white/30"
              title="Seret untuk menggeser seluruh area potongan"
            />
          )}

          {/* Hot Cue dots on Overview */}
          {deck.hotCues.map((ct, idx) =>
            ct !== null && ct !== undefined ? (
              <div
                key={idx}
                className="absolute top-0 bottom-0 w-[2px] pointer-events-none z-10"
                style={{ left: `${(ct / duration) * 100}%`, backgroundColor: (HOT_CUE_COLORS[idx] || HOT_CUE_COLORS[0]).hex }}
              />
            ) : null
          )}

          {/* Slip Mode Shadow Playhead on Overview */}
          {deck.shadowTime !== null && deck.shadowTime !== undefined && (
            <div
              className="absolute top-0 bottom-0 w-[2px] bg-amber-400 pointer-events-none z-20"
              style={{ left: `calc(${(deck.shadowTime / duration) * 100}% - 1px)` }}
            />
          )}

          {/* Hover time */}
          {hoverTime !== null && !dragState && (
            <div
              className="absolute top-0 bottom-0 w-px bg-white/40 pointer-events-none z-10"
              style={{ left: `${(hoverTime / duration) * 100}%` }}
            />
          )}

          {/* Overview Playhead */}
          <div
            className="absolute top-0 bottom-0 w-[2px] bg-white pointer-events-none z-20"
            style={{ left: `calc(${playheadPct}% - 1px)` }}
          />

          {/* Drag IN Handle */}
          <div
            onPointerDown={handleHandleDown('start')}
            onPointerMove={handleOverviewMove}
            onPointerUp={handleOverviewUp}
            onPointerCancel={handleOverviewUp}
            style={{ left: `${startPct}%` }}
            className="absolute top-0 bottom-0 w-3.5 -ml-1.5 z-30 cursor-ew-resize flex items-center justify-center group"
            title={`IN: ${formatTime(deck.startTime)}`}
          >
            <div className={`w-[2.5px] h-full ${isCyan ? 'bg-cyan-400' : 'bg-orange-400'}`} />
            <span
              className={`absolute bottom-0 left-1.5 px-1 text-[7px] font-mono-led font-bold text-slate-950 rounded-xs ${
                isCyan ? 'bg-cyan-300' : 'bg-orange-300'
              }`}
            >
              IN
            </span>
          </div>

          {/* Drag OUT Handle */}
          <div
            onPointerDown={handleHandleDown('end')}
            onPointerMove={handleOverviewMove}
            onPointerUp={handleOverviewUp}
            onPointerCancel={handleOverviewUp}
            style={{ left: `${endPct}%` }}
            className="absolute top-0 bottom-0 w-3.5 -ml-1.5 z-30 cursor-ew-resize flex items-center justify-center group"
            title={`OUT: ${formatTime(effEnd)}`}
          >
            <div className={`w-[2.5px] h-full ${isCyan ? 'bg-cyan-400' : 'bg-pink-400'}`} />
            <span
              className={`absolute bottom-0 right-1.5 px-1 text-[7px] font-mono-led font-bold text-slate-950 rounded-xs ${
                isCyan ? 'bg-cyan-300' : 'bg-pink-300'
              }`}
            >
              OUT
            </span>
          </div>
        </>
      )}
    </div>
  );

  const zoomedLane = (
    <div
      ref={zoomedRef}
      onClick={handleZoomedClick}
      onWheel={handleZoomWheel}
      className="relative h-[60px] w-full bg-[#090B0F] cursor-crosshair select-none overflow-hidden"
      title="Zoomed RGB Waveform — Scroll wheel untuk Zoom In/Out, klik untuk seek presisi"
    >
      <canvas ref={zoomedCanvasRef} className="w-full h-full block" />

      {/* Minimalist Corner Badge */}
      <div className="absolute top-1 left-2 flex items-center gap-1.5 pointer-events-none">
        <span
          className={`px-1.5 py-0.5 rounded text-[9px] font-mono-led font-bold border ${
            isCyan
              ? 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300'
              : 'bg-orange-500/15 border-orange-500/35 text-orange-300'
          }`}
        >
          {deck.deckId}
        </span>
        {hasTrack && (
          <span className="text-[10px] font-mono-led text-slate-400 bg-[#090B0F]/80 px-1.5 rounded">
            {deck.effectiveBpm.toFixed(1)} BPM • {formatTime(deck.currentTime)}
          </span>
        )}
      </div>

      {hasTrack && (
        <div className="absolute top-1 right-2 pointer-events-none text-[9px] font-mono-led text-slate-400 bg-[#090B0F]/80 px-1.5 rounded">
          IN {formatTime(deck.startTime)} — OUT {formatTime(effEnd)}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex flex-col">
      {!isBottom ? (
        <>
          {overviewStripe}
          {zoomedLane}
        </>
      ) : (
        <>
          {zoomedLane}
          {overviewStripe}
        </>
      )}
    </div>
  );
}

/**
 * CDJ Phase Meter (Type 1: Phase Deviation Bar, Type 2: 4-Beat Bar Blocks)
 */
function PhaseMeterStrip({ deckA, deckB, type = 1, onToggleType }) {
  const getBeatInfo = (d) => {
    if (!d.hasTrack || d.baseBpm <= 0) return { phase: 0, beatInBar: 0, active: false };
    const beatDur = 60 / d.baseBpm;
    const totalBeats = (d.currentTime - d.firstBeatOffset) / beatDur;
    const phase = ((totalBeats % 1) + 1) % 1;
    const beatInBar = ((Math.floor(totalBeats) % 4) + 4) % 4;
    return { phase, beatInBar, active: true };
  };

  const infoA = getBeatInfo(deckA);
  const infoB = getBeatInfo(deckB);

  // Signed phase delta in [-0.5, +0.5]
  let delta = infoB.phase - infoA.phase;
  if (delta > 0.5) delta -= 1;
  if (delta < -0.5) delta += 1;
  const aligned = infoA.active && infoB.active && Math.abs(delta) < 0.08;

  return (
    <button
      type="button"
      onClick={onToggleType}
      className="flex items-center gap-2 px-2 py-0.5 rounded bg-[#090B0F] border border-white/[0.08] hover:border-white/20 transition-colors"
      title={`CDJ Phase Meter (Type ${type}) — Klik untuk ganti mode`}
    >
      <span className="text-[9px] font-mono-led text-slate-400">PH{type}</span>
      {type === 1 ? (
        <div className="relative w-24 h-2.5 rounded-sm bg-[#12161F] border border-white/[0.06] overflow-hidden">
          <div className="absolute left-1/2 top-0 bottom-0 w-px bg-white/40" />
          {infoA.active && infoB.active && (
            <div
              className={`absolute top-0.5 bottom-0.5 w-2 rounded-xs transition-transform duration-75 ${
                aligned ? 'bg-emerald-400 shadow-[0_0_6px_#10b981]' : 'bg-orange-400'
              }`}
              style={{ left: `calc(${50 + delta * 90}% - 4px)` }}
            />
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <div className="flex gap-0.5">
            {[0, 1, 2, 3].map((b) => (
              <span
                key={b}
                className={`w-2.5 h-2 rounded-xs ${
                  infoA.active && infoA.beatInBar === b
                    ? b === 0
                      ? 'bg-cyan-300 shadow-[0_0_6px_#22d3ee]'
                      : 'bg-cyan-500'
                    : 'bg-white/10'
                }`}
              />
            ))}
          </div>
          <div className="flex gap-0.5">
            {[0, 1, 2, 3].map((b) => (
              <span
                key={b}
                className={`w-2.5 h-2 rounded-xs ${
                  infoB.active && infoB.beatInBar === b
                    ? b === 0
                      ? 'bg-orange-300 shadow-[0_0_6px_#fb923c]'
                      : 'bg-orange-500'
                    : 'bg-white/10'
                }`}
              />
            ))}
          </div>
        </div>
      )}
    </button>
  );
}

/**
 * Full-Width Stacked Parallel RGB Waveform Zone (Deck A on top, Deck B directly below)
 */
export default function ParallelWaveformRack({ deckA, deckB }) {
  const [zoom, setZoom] = useState(2.5);
  const [colorMode, setColorMode] = useState('rgb'); // 'rgb' | 'accent'
  const [phaseType, setPhaseType] = useState(1); // 1 | 2
  const [snapToBeat, setSnapToBeat] = useState(true);

  return (
    <section className="w-full border-b border-white/[0.08] bg-[#0C0F16]">
      <div className="max-w-[1680px] mx-auto">
        {/* Compact Waveform Toolbar */}
        <div className="px-3 sm:px-4 py-1 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#10141D]">
          <div className="flex items-center gap-2 text-[10px] font-mono-led text-slate-400">
            <Scissors className="w-3 h-3 text-slate-300" />
            <span className="font-semibold text-slate-200 uppercase tracking-wider">
              Parallel Beatmatch Waveforms
            </span>
            <span className="hidden xl:inline text-slate-500">
              • Bass: Red/Orange • Mid: Green/Yellow • High: Cyan/White
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSnapToBeat((s) => !s)}
              className={`px-2 py-0.5 rounded text-[10px] font-mono-led font-bold border transition-colors ${
                snapToBeat
                  ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-300'
                  : 'bg-[#090B0F] border-white/[0.08] text-slate-400'
              }`}
              title="Snap-to-Beat saat menyeret handle IN / OUT"
            >
              SNAP
            </button>

            <PhaseMeterStrip
              deckA={deckA}
              deckB={deckB}
              type={phaseType}
              onToggleType={() => setPhaseType((t) => (t === 1 ? 2 : 1))}
            />
            <button
              type="button"
              onClick={() => setColorMode((m) => (m === 'rgb' ? 'accent' : 'rgb'))}
              className={`px-2 py-0.5 rounded text-[10px] font-mono-led border flex items-center gap-1 transition-colors ${
                colorMode === 'rgb'
                  ? 'bg-white/10 border-white/20 text-white'
                  : 'bg-transparent border-white/10 text-slate-400 hover:text-white'
              }`}
              title="Toggle pewarnaan spektrum RGB 3-Band vs warna Deck"
            >
              <Palette className="w-3 h-3" />
              <span>{colorMode === 'rgb' ? 'RGB 3-Band' : 'Deck Color'}</span>
            </button>

            <div className="flex items-center rounded border border-white/10 bg-[#090B0F] overflow-hidden">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(1, Number((z / 1.5).toFixed(2))))}
                className="px-1.5 py-0.5 text-slate-300 hover:bg-white/10"
                title="Zoom Out"
              >
                <ZoomOut className="w-3 h-3" />
              </button>
              <span className="px-2 text-[10px] font-mono-led text-slate-200">
                {zoom.toFixed(1)}×
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(16, Number((z * 1.5).toFixed(2))))}
                className="px-1.5 py-0.5 text-slate-300 hover:bg-white/10"
                title="Zoom In"
              >
                <ZoomIn className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>

        {/* Deck A (Top) & Deck B (Bottom) Stacked Touching Parallel */}
        <DeckWaveformLane
          deck={deckA}
          accent="cyan"
          zoom={zoom}
          onZoomChange={setZoom}
          colorMode={colorMode}
          snapToBeat={snapToBeat}
          isBottom={false}
        />

        <div className="h-[2px] bg-white/[0.12]" />

        <DeckWaveformLane
          deck={deckB}
          accent="sunset"
          zoom={zoom}
          onZoomChange={setZoom}
          colorMode={colorMode}
          snapToBeat={snapToBeat}
          isBottom={true}
        />
      </div>
    </section>
  );
}
