import React, { useEffect, useRef, useState } from 'react';
import {
  Sliders,
  Volume2,
  RotateCcw,
  ArrowLeftRight,
  Circle,
  Square,
  Download,
  Wand2,
} from 'lucide-react';
import { computeCrossfadeGains, djAudioEngine, formatTime } from '../audio/djAudioEngine';
import { midiManager } from '../utils/midiManager';
import RotaryKnob from './RotaryKnob';
import VerticalFader from './VerticalFader';
import { MasterSpectrumCanvas, StereoVuMeter } from './SpectrumMeter';

const EMPTY = { rmsL: 0, rmsR: 0, peakL: 0, peakR: 0, clipped: false };

const COLOR_FX_LIST = [
  { id: 'filter', label: 'FILTER' },
  { id: 'space', label: 'SPACE' },
  { id: 'dubEcho', label: 'DUB ECHO' },
  { id: 'crush', label: 'CRUSH' },
  { id: 'sweep', label: 'SWEEP' },
  { id: 'noise', label: 'NOISE' },
];

const BEAT_FX_TYPES = [
  { id: 'echo', label: 'ECHO' },
  { id: 'reverb', label: 'REVERB' },
  { id: 'trans', label: 'TRANS' },
  { id: 'flanger', label: 'FLANGER' },
];

const BEAT_SUBDIVS = [0.125, 0.25, 0.5, 1, 2, 4];

export default function Mixer({
  trimA,
  trimB,
  onTrimAChange,
  onTrimBChange,
  volumeA,
  volumeB,
  onVolumeAChange,
  onVolumeBChange,
  eqA,
  eqB,
  onEqAChange,
  onEqBChange,
  onResetEqA,
  onResetEqB,
  colorFxTypeA,
  colorFxTypeB,
  colorFxValA,
  colorFxValB,
  onColorFxTypeAChange,
  onColorFxTypeBChange,
  onColorFxValAChange,
  onColorFxValBChange,
  faderCurve,
  onFaderCurveChange,
  xfadeAssignA,
  xfadeAssignB,
  onXfadeAssignAChange,
  onXfadeAssignBChange,
  crossfader,
  onCrossfaderChange,
  crossfadeCurve,
  onCrossfadeCurveChange,
  masterVolume,
  onMasterVolumeChange,
  beatFx,
  onBeatFxChange,
}) {
  const [meters, setMeters] = useState({ A: EMPTY, B: EMPTY, master: EMPTY });
  const [autoFading, setAutoFading] = useState(false);
  const [macroMode, setMacroMode] = useState('latch'); // 'latch' | 'hold'
  const autoFadeRafRef = useRef(0);

  const [isRecording, setIsRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [lastRecording, setLastRecording] = useState(null);

  useEffect(() => {
    let rafId = 0;
    let lastTs = 0;
    const tick = (now) => {
      if (now - lastTs > 40) {
        lastTs = now;
        setMeters({
          A: djAudioEngine.getMeter('A'),
          B: djAudioEngine.getMeter('B'),
          master: djAudioEngine.getMeter('master'),
        });
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  useEffect(() => {
    if (!isRecording) return undefined;
    const id = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  useEffect(() => {
    return () => {
      if (autoFadeRafRef.current) window.cancelAnimationFrame(autoFadeRafRef.current);
      if (lastRecording?.url) URL.revokeObjectURL(lastRecording.url);
    };
  }, [lastRecording]);

  useEffect(() => {
    const mapEq = (norm) => Number((-60 + norm * 72).toFixed(1));
    const mapFilter = (norm) => Number((-1 + norm * 2).toFixed(2));
    const unsubs = [
      midiManager.registerHandler('mixer.volA', (v) => onVolumeAChange(Number(v.toFixed(3)))),
      midiManager.registerHandler('mixer.volB', (v) => onVolumeBChange(Number(v.toFixed(3)))),
      midiManager.registerHandler('mixer.crossfader', (v) =>
        onCrossfaderChange(Number((-1 + v * 2).toFixed(2)))
      ),
      midiManager.registerHandler('mixer.master', (v) => onMasterVolumeChange(Number(v.toFixed(2)))),
      midiManager.registerHandler('eqA.high', (v) => onEqAChange('high', mapEq(v))),
      midiManager.registerHandler('eqA.mid', (v) => onEqAChange('mid', mapEq(v))),
      midiManager.registerHandler('eqA.low', (v) => onEqAChange('low', mapEq(v))),
      midiManager.registerHandler('eqB.high', (v) => onEqBChange('high', mapEq(v))),
      midiManager.registerHandler('eqB.mid', (v) => onEqBChange('mid', mapEq(v))),
      midiManager.registerHandler('eqB.low', (v) => onEqBChange('low', mapEq(v))),
      midiManager.registerHandler('filterA', (v) => onColorFxValAChange(mapFilter(v))),
      midiManager.registerHandler('filterB', (v) => onColorFxValBChange(mapFilter(v))),
    ];
    return () => unsubs.forEach((u) => u());
  }, [
    onVolumeAChange,
    onVolumeBChange,
    onCrossfaderChange,
    onMasterVolumeChange,
    onEqAChange,
    onEqBChange,
    onColorFxValAChange,
    onColorFxValBChange,
  ]);

  const handleToggleRec = async () => {
    if (!isRecording) {
      try {
        if (lastRecording?.url) URL.revokeObjectURL(lastRecording.url);
        setLastRecording(null);
        setRecSeconds(0);
        await djAudioEngine.startRecording();
        setIsRecording(true);
      } catch {
        setIsRecording(false);
      }
    } else {
      const result = await djAudioEngine.stopRecording();
      setIsRecording(false);
      if (result) setLastRecording(result);
    }
  };

  const triggerAutoFade = (target) => {
    if (autoFadeRafRef.current) window.cancelAnimationFrame(autoFadeRafRef.current);
    const startVal = crossfader;
    const startTs = performance.now();
    const durationMs = 2400;
    setAutoFading(true);
    const step = (now) => {
      const p = Math.min(1, (now - startTs) / durationMs);
      const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      onCrossfaderChange(Number((startVal + (target - startVal) * eased).toFixed(3)));
      if (p < 1) autoFadeRafRef.current = window.requestAnimationFrame(step);
      else setAutoFading(false);
    };
    autoFadeRafRef.current = window.requestAnimationFrame(step);
  };

  const { gainA, gainB } = computeCrossfadeGains(crossfader, crossfadeCurve);

  return (
    <aside className="rounded-xl console-panel border border-white/[0.08] p-3 flex flex-col justify-between gap-2.5">
      {/* Master + REC MIX + FFT Spectrum */}
      <div className="space-y-2 pb-2 border-b border-white/[0.07]">
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Sliders className="w-4 h-4 text-slate-200" />
              <h2 className="font-display font-bold text-xs tracking-widest uppercase text-white">
                LR4 MIXER
              </h2>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleRec}
                className={`px-2 py-0.5 rounded-md text-[10px] font-mono-led font-bold border flex items-center gap-1 transition-all ${
                  isRecording
                    ? 'bg-rose-500/25 border-rose-400 text-rose-200 shadow-[0_0_12px_rgba(244,63,94,0.45)]'
                    : 'bg-[#0B0E14] border-white/[0.1] text-slate-300 hover:border-rose-400/70'
                }`}
              >
                {isRecording ? (
                  <Square className="w-2.5 h-2.5 fill-current text-rose-400" />
                ) : (
                  <Circle className="w-2.5 h-2.5 fill-current text-rose-500" />
                )}
                <span>{isRecording ? `REC ${formatTime(recSeconds, false)}` : 'REC MIX'}</span>
              </button>

              {lastRecording && !isRecording && (
                <a
                  href={lastRecording.url}
                  download={lastRecording.filename}
                  className="px-2 py-0.5 rounded-md text-[10px] font-mono-led font-bold bg-emerald-500/20 border border-emerald-400/70 text-emerald-200 flex items-center gap-1"
                >
                  <Download className="w-2.5 h-2.5" />
                  <span>SAVE</span>
                </a>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 bg-[#090B0F] border border-white/[0.08] rounded-lg px-2 py-1">
            <RotaryKnob
              label="MASTER"
              value={masterVolume}
              min={0}
              max={1}
              step={0.02}
              defaultValue={0.88}
              onChange={onMasterVolumeChange}
              accent="neutral"
              unit="%"
              size={36}
              midiControlId="mixer.master"
            />
            <StereoVuMeter
              rmsL={meters.master.rmsL}
              rmsR={meters.master.rmsR}
              clipped={meters.master.clipped}
              segments={9}
              height={50}
              compact
            />
          </div>
        </div>

        <MasterSpectrumCanvas height={34} />
      </div>

      {/* Trim + LR4 Isolator 3-Band EQ + 6 Sound Color FX */}
      <div className="rounded-lg console-inset border p-2.5 space-y-2">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-display font-bold tracking-widest text-cyan-300">
              ISO A (LR4)
            </span>
            <button
              type="button"
              onClick={() => {
                onResetEqA();
                onColorFxValAChange(0);
                onTrimAChange(0);
              }}
              className="text-[10px] text-slate-500 hover:text-cyan-300 flex items-center gap-0.5"
            >
              <RotateCcw className="w-2.5 h-2.5" />
              <span>0dB</span>
            </button>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-[10px] font-display font-bold tracking-widest text-orange-300">
              ISO B (LR4)
            </span>
            <button
              type="button"
              onClick={() => {
                onResetEqB();
                onColorFxValBChange(0);
                onTrimBChange(0);
              }}
              className="text-[10px] text-slate-500 hover:text-orange-300 flex items-center gap-0.5"
            >
              <RotateCcw className="w-2.5 h-2.5" />
              <span>0dB</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-2 divide-x divide-white/[0.06]">
          {/* Deck A Column */}
          <div className="flex flex-col items-center gap-1.5">
            <RotaryKnob label="TRIM" value={trimA} min={-24} max={9} step={0.5} defaultValue={0} onChange={onTrimAChange} accent="cyan" size={34} />
            <RotaryKnob label="HI" subLabel="2.5k" value={eqA.high} min={-60} max={12} onChange={(v) => onEqAChange('high', v)} accent="cyan" size={36} showKill midiControlId="eqA.high" />
            <RotaryKnob label="MID" subLabel="250-2.5" value={eqA.mid} min={-60} max={12} onChange={(v) => onEqAChange('mid', v)} accent="cyan" size={36} showKill midiControlId="eqA.mid" />
            <RotaryKnob label="LOW" subLabel="250" value={eqA.low} min={-60} max={12} onChange={(v) => onEqAChange('low', v)} accent="cyan" size={36} showKill midiControlId="eqA.low" />

            <select
              value={colorFxTypeA}
              onChange={(e) => onColorFxTypeAChange(e.target.value)}
              className="w-full px-1 py-0.5 rounded bg-[#090B0F] border border-white/[0.08] text-[9px] font-mono-led text-cyan-300 text-center"
              title="Sound Color FX Deck A"
            >
              {COLOR_FX_LIST.map((fx) => (
                <option key={fx.id} value={fx.id}>
                  {fx.label}
                </option>
              ))}
            </select>
            <RotaryKnob label="COLOR" value={colorFxValA} min={-1} max={1} step={0.02} defaultValue={0} onChange={onColorFxValAChange} accent="cyan" unit="filter" size={36} centerLock midiControlId="filterA" />
          </div>

          {/* Deck B Column */}
          <div className="flex flex-col items-center gap-1.5 pl-2">
            <RotaryKnob label="TRIM" value={trimB} min={-24} max={9} step={0.5} defaultValue={0} onChange={onTrimBChange} accent="sunset" size={34} />
            <RotaryKnob label="HI" subLabel="2.5k" value={eqB.high} min={-60} max={12} onChange={(v) => onEqBChange('high', v)} accent="sunset" size={36} showKill midiControlId="eqB.high" />
            <RotaryKnob label="MID" subLabel="250-2.5" value={eqB.mid} min={-60} max={12} onChange={(v) => onEqBChange('mid', v)} accent="sunset" size={36} showKill midiControlId="eqB.mid" />
            <RotaryKnob label="LOW" subLabel="250" value={eqB.low} min={-60} max={12} onChange={(v) => onEqBChange('low', v)} accent="sunset" size={36} showKill midiControlId="eqB.low" />

            <select
              value={colorFxTypeB}
              onChange={(e) => onColorFxTypeBChange(e.target.value)}
              className="w-full px-1 py-0.5 rounded bg-[#090B0F] border border-white/[0.08] text-[9px] font-mono-led text-orange-300 text-center"
              title="Sound Color FX Deck B"
            >
              {COLOR_FX_LIST.map((fx) => (
                <option key={fx.id} value={fx.id}>
                  {fx.label}
                </option>
              ))}
            </select>
            <RotaryKnob label="COLOR" value={colorFxValB} min={-1} max={1} step={0.02} defaultValue={0} onChange={onColorFxValBChange} accent="sunset" unit="filter" size={36} centerLock midiControlId="filterB" />
          </div>
        </div>
      </div>

      {/* Post-Fader Beat FX Unit (Echo Out, Reverb, Trans, Flanger + FX Freq) */}
      <div className="rounded-lg console-inset border p-2 space-y-1.5">
        <div className="flex items-center justify-between gap-1">
          <span className="flex items-center gap-1 text-[10px] font-display font-bold uppercase tracking-wider text-slate-200">
            <Wand2 className="w-3 h-3 text-purple-400" />
            <span>POST-FADER BEAT FX</span>
          </span>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setMacroMode((m) => (m === 'latch' ? 'hold' : 'latch'))}
              className="px-1.5 py-0.5 rounded text-[9px] font-mono-led bg-[#090B0F] border border-white/[0.08] text-slate-400 hover:text-white"
              title="Macro FX Mode: LATCH (klik toggle) atau HOLD (tahan untuk aktif)"
            >
              {macroMode === 'hold' ? 'HOLD' : 'LATCH'}
            </button>
            <button
              type="button"
              onClick={() => {
                if (macroMode === 'latch') onBeatFxChange({ enabled: !beatFx.enabled });
              }}
              onPointerDown={() => {
                if (macroMode === 'hold') onBeatFxChange({ enabled: true });
              }}
              onPointerUp={() => {
                if (macroMode === 'hold') onBeatFxChange({ enabled: false });
              }}
              onPointerLeave={() => {
                if (macroMode === 'hold' && beatFx.enabled) onBeatFxChange({ enabled: false });
              }}
              className={`px-2 py-0.5 rounded text-[10px] font-mono-led font-bold border transition-all select-none ${
                beatFx.enabled
                  ? 'bg-purple-500/25 border-purple-400 text-purple-200 shadow-[0_0_12px_rgba(168,85,247,0.45)]'
                  : 'bg-[#090B0F] border-white/[0.08] text-slate-400 hover:text-white'
              }`}
            >
              {beatFx.enabled ? 'FX ON' : 'FX OFF'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1">
          <select
            value={beatFx.type}
            onChange={(e) => onBeatFxChange({ type: e.target.value })}
            className="px-1 py-0.5 rounded bg-[#090B0F] border border-white/[0.08] text-[9px] font-mono-led text-slate-200"
          >
            {BEAT_FX_TYPES.map((f) => (
              <option key={f.id} value={f.id}>{f.label}</option>
            ))}
          </select>

          <select
            value={beatFx.channel}
            onChange={(e) => onBeatFxChange({ channel: e.target.value })}
            className="px-1 py-0.5 rounded bg-[#090B0F] border border-white/[0.08] text-[9px] font-mono-led text-slate-200"
          >
            <option value="A">CH A</option>
            <option value="B">CH B</option>
            <option value="MASTER">MASTER</option>
          </select>

          <select
            value={beatFx.beatDiv}
            onChange={(e) => onBeatFxChange({ beatDiv: parseFloat(e.target.value) })}
            className="px-1 py-0.5 rounded bg-[#090B0F] border border-white/[0.08] text-[9px] font-mono-led text-slate-200"
          >
            {BEAT_SUBDIVS.map((d) => (
              <option key={d} value={d}>
                {d < 1 ? `1/${1 / d}` : `${d}`} BEAT
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          {/* LR4 FX Frequency Selector */}
          <div className="flex items-center gap-0.5 bg-[#090B0F] p-0.5 rounded border border-white/[0.08]">
            {['ALL', 'LOW', 'MID', 'HI'].map((band) => (
              <button
                key={band}
                type="button"
                onClick={() => onBeatFxChange({ freqBand: band })}
                className={`px-1.5 py-0.5 rounded text-[8px] font-mono-led font-bold ${
                  beatFx.freqBand === band
                    ? 'bg-purple-500/30 text-purple-200'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {band}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 flex-1">
            <span className="text-[9px] font-mono-led text-slate-500">WET</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.02"
              value={beatFx.depth}
              onChange={(e) => onBeatFxChange({ depth: parseFloat(e.target.value) })}
              className="w-full accent-purple-400 h-1.5 bg-[#090B0F] rounded cursor-pointer"
              aria-label="Beat FX Wet Depth"
            />
          </div>
        </div>
      </div>

      {/* Dual Vertical Volume Faders + Channel Fader Curve + VU */}
      <div className="rounded-lg console-inset border px-2.5 py-2 space-y-1.5">
        <div className="flex items-center justify-between text-[9px] font-semibold uppercase tracking-wider">
          <span className="text-cyan-300">CH A</span>
          <div className="flex items-center gap-0.5 bg-[#090B0F] p-0.5 rounded border border-white/[0.08]">
            {[
              { id: 'exp', label: 'Exp' },
              { id: 'linear', label: 'Lin' },
              { id: 'log', label: 'Log' },
            ].map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onFaderCurveChange(c.id)}
                className={`px-1 py-0.5 rounded text-[8px] font-mono-led ${
                  faderCurve === c.id ? 'bg-white/15 text-white' : 'text-slate-500'
                }`}
                title={`Channel Fader Curve: ${c.label}`}
              >
                {c.label}
              </button>
            ))}
          </div>
          <span className="text-orange-300">CH B</span>
        </div>

        <div className="flex items-start justify-around gap-1">
          <div className="flex items-start gap-2">
            <VerticalFader label="Volume Deck A" value={volumeA} onChange={onVolumeAChange} accent="cyan" height={88} midiControlId="mixer.volA" />
            <StereoVuMeter rmsL={meters.A.rmsL} rmsR={meters.A.rmsR} clipped={meters.A.clipped} segments={9} height={88} />
          </div>

          <div className="h-[88px] flex flex-col justify-between items-center py-1 text-[8px] font-mono-led text-slate-600 select-none">
            <span>0dB</span>
            <span>-12</span>
            <span>-∞</span>
          </div>

          <div className="flex items-start gap-2">
            <StereoVuMeter rmsL={meters.B.rmsL} rmsR={meters.B.rmsR} clipped={meters.B.clipped} segments={9} height={88} />
            <VerticalFader label="Volume Deck B" value={volumeB} onChange={onVolumeBChange} accent="sunset" height={88} midiControlId="mixer.volB" />
          </div>
        </div>

        {/* Crossfader Assign A / THRU / B */}
        <div className="flex items-center justify-between text-[8px] font-mono-led pt-1 border-t border-white/[0.05]">
          <div className="flex gap-0.5 bg-[#090B0F] p-0.5 rounded border border-white/[0.08]">
            {['A', 'THRU', 'B'].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onXfadeAssignAChange(m)}
                className={`px-1 py-0.5 rounded ${
                  xfadeAssignA === m ? 'bg-cyan-500/25 text-cyan-200 font-bold' : 'text-slate-500'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <Volume2 className="w-3 h-3 text-slate-500" />

          <div className="flex gap-0.5 bg-[#090B0F] p-0.5 rounded border border-white/[0.08]">
            {['A', 'THRU', 'B'].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onXfadeAssignBChange(m)}
                className={`px-1 py-0.5 rounded ${
                  xfadeAssignB === m ? 'bg-orange-500/25 text-orange-200 font-bold' : 'text-slate-500'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Equal-Power Crossfader */}
      <div className="rounded-lg console-inset border p-2 space-y-1">
        <div className="flex items-center justify-between text-[10px]">
          <span className="font-display font-bold tracking-widest text-slate-300 uppercase">
            CROSSFADER
          </span>
          <div className="flex items-center gap-0.5 bg-[#090B0F] rounded p-0.5 border border-white/[0.08]">
            {[
              { id: 'equalPower', label: 'EqPow' },
              { id: 'blend', label: 'Blend' },
              { id: 'sharp', label: 'Cut' },
            ].map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onCrossfadeCurveChange(c.id)}
                className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${
                  crossfadeCurve === c.id ? 'bg-white/15 text-white' : 'text-slate-500'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between font-mono-led text-[9px]">
          <span className="text-cyan-300 font-bold">A {Math.round(gainA * 100)}%</span>
          <span className="text-slate-500">
            {Math.abs(crossfader) < 0.04 ? 'CENTER' : crossfader < 0 ? `A ${Math.round(Math.abs(crossfader) * 100)}%` : `B ${Math.round(crossfader * 100)}%`}
          </span>
          <span className="text-orange-300 font-bold">B {Math.round(gainB * 100)}%</span>
        </div>

        <input
          type="range"
          min="-1"
          max="1"
          step="0.01"
          value={crossfader}
          onChange={(e) => {
            if (autoFadeRafRef.current) {
              window.cancelAnimationFrame(autoFadeRafRef.current);
              setAutoFading(false);
            }
            onCrossfaderChange(parseFloat(e.target.value));
          }}
          onDoubleClick={() => onCrossfaderChange(0)}
          onContextMenu={(e) => {
            e.preventDefault();
            midiManager.startLearn('mixer.crossfader', 'Crossfader');
          }}
          className="dj-crossfader"
          aria-label="Equal-Power Crossfader"
        />

        <div className="grid grid-cols-5 gap-1">
          <button type="button" onClick={() => onCrossfaderChange(-1)} className="py-1 rounded bg-cyan-500/10 hover:bg-cyan-500/25 border border-cyan-500/35 text-[10px] font-display font-bold text-cyan-300">A</button>
          <button type="button" disabled={autoFading} onClick={() => triggerAutoFade(-1)} className="py-1 rounded bg-[#090B0F] hover:bg-white/[0.06] border border-white/[0.08] text-[9px] text-slate-300 disabled:opacity-40">← Fade</button>
          <button type="button" onClick={() => onCrossfaderChange(0)} className="py-1 rounded bg-[#090B0F] hover:bg-white/[0.06] border border-white/[0.08] text-slate-200 flex items-center justify-center"><ArrowLeftRight className="w-3 h-3" /></button>
          <button type="button" disabled={autoFading} onClick={() => triggerAutoFade(1)} className="py-1 rounded bg-[#090B0F] hover:bg-white/[0.06] border border-white/[0.08] text-[9px] text-slate-300 disabled:opacity-40">Fade →</button>
          <button type="button" onClick={() => onCrossfaderChange(1)} className="py-1 rounded bg-orange-500/10 hover:bg-orange-500/25 border border-orange-500/35 text-[10px] font-display font-bold text-orange-300">B</button>
        </div>
      </div>
    </aside>
  );
}
