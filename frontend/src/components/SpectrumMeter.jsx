import React, { useEffect, useRef } from 'react';
import { djAudioEngine } from '../audio/djAudioEngine';

/**
 * Stereo Dual-Bar Hardware LED VU Meter driven by AudioWorkletNode ('dj-meter-processor')
 */
export function StereoVuMeter({
  rmsL = 0,
  rmsR = 0,
  clipped = false,
  segments = 11,
  height = 114,
  compact = false,
}) {
  const renderBar = (level, key) => {
    const clamped = Math.max(0, Math.min(1, level));
    const lit = Math.round(clamped * segments);
    return (
      <div
        key={key}
        style={{ height }}
        className={`flex flex-col-reverse justify-between py-0.5 px-[2px] rounded bg-[#05070b] border border-slate-800/90 ${
          compact ? 'w-[7px]' : 'w-[9px]'
        }`}
      >
        {Array.from({ length: segments }, (_, idx) => {
          const isLit = idx < lit;
          const ratio = (idx + 1) / segments;
          let on = 'bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.75)]';
          let off = 'bg-emerald-950/55';
          if (ratio > 0.85) {
            on = 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.85)]';
            off = 'bg-rose-950/50';
          } else if (ratio > 0.65) {
            on = 'bg-amber-400 shadow-[0_0_5px_rgba(251,191,36,0.75)]';
            off = 'bg-amber-950/50';
          }
          return (
            <div
              key={idx}
              className={`w-full rounded-[1px] ${compact ? 'h-[4px]' : 'h-[6px]'} ${
                isLit ? on : off
              }`}
            />
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex flex-col items-center gap-1" aria-hidden="true">
      <div className="flex items-center gap-[2px]">
        {renderBar(rmsL, 'L')}
        {renderBar(rmsR, 'R')}
      </div>
      {!compact && (
        <span
          className={`text-[7px] font-mono-led tracking-wider px-1 rounded ${
            clipped
              ? 'bg-rose-500 text-white font-bold shadow-[0_0_6px_#f43f5e]'
              : 'text-slate-600'
          }`}
        >
          {clipped ? 'CLIP' : 'L R'}
        </span>
      )}
    </div>
  );
}

/**
 * Real-Time FFT Master Audio Spectrum Visualizer powered by Web Audio AnalyserNode
 */
export function MasterSpectrumCanvas({ height = 46 }) {
  const canvasRef = useRef(null);
  const peaksRef = useRef(new Float32Array(36));

  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = window.devicePixelRatio || 1;
        const w = canvas.clientWidth || 260;
        const h = canvas.clientHeight || height;
        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
          canvas.width = Math.floor(w * dpr);
          canvas.height = Math.floor(h * dpr);
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);
          ctx.clearRect(0, 0, w, h);

          // Subtle horizontal dB grid lines
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
          ctx.lineWidth = 1;
          for (let r = 1; r <= 2; r++) {
            const gy = (r / 3) * h;
            ctx.beginPath();
            ctx.moveTo(0, gy);
            ctx.lineTo(w, gy);
            ctx.stroke();
          }

          const freq = djAudioEngine.getFrequencyData('master');
          const numBars = 36;
          const usableBins = Math.min(freq.length, 76);
          const stepW = w / numBars;
          const barW = Math.max(2, stepW - 2);

          const grad = ctx.createLinearGradient(0, 0, w, 0);
          grad.addColorStop(0, '#22d3ee');
          grad.addColorStop(0.52, '#a855f7');
          grad.addColorStop(0.8, '#f472b6');
          grad.addColorStop(1, '#fb923c');

          const peaks = peaksRef.current;

          for (let i = 0; i < numBars; i++) {
            // Slight log-like bin mapping so bass & mid energy fill cleanly
            const binIdx = Math.min(
              usableBins - 1,
              Math.floor(Math.pow(i / numBars, 1.35) * usableBins)
            );
            const norm = (freq[binIdx] || 0) / 255;
            const barH = Math.max(2, norm * (h - 5));

            if (barH > peaks[i]) peaks[i] = barH;
            else peaks[i] = Math.max(2, peaks[i] - 0.55);

            const x = i * stepW + 1;

            ctx.fillStyle = grad;
            ctx.globalAlpha = 0.85;
            ctx.fillRect(x, h - barH, barW, barH);

            // Floating bright peak cap
            ctx.fillStyle = '#f8fafc';
            ctx.globalAlpha = norm > 0.04 ? 0.9 : 0.22;
            ctx.fillRect(x, h - peaks[i] - 1.5, barW, 1.5);
          }

          ctx.restore();
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [height]);

  return (
    <div className="w-full rounded-lg bg-[#05070c] border border-slate-800/90 px-2 py-1.5 shadow-inner">
      <div className="flex items-center justify-between text-[9px] font-mono-led text-slate-500 mb-1">
        <span>MASTER FFT SPECTRUM</span>
        <span>250Hz • 1kHz • 4kHz</span>
      </div>
      <canvas ref={canvasRef} style={{ height }} className="w-full block" />
    </div>
  );
}
