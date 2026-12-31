import React, { useCallback, useEffect, useState } from 'react';
import {
  Disc3,
  Keyboard,
  Sparkles,
  Radio,
  Server,
  X,
  RefreshCw,
  Headphones,
  Usb,
  Play,
  Pause,
  Grid,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import Deck from './components/Deck';
import Mixer from './components/Mixer';
import ParallelWaveformRack from './components/ParallelWaveformRack';
import CrateDrawer from './components/CrateDrawer';
import { djAudioEngine } from './audio/djAudioEngine';
import { midiManager } from './utils/midiManager';
import { useDeckController } from './hooks/useDeckController';

const DEFAULT_EQ = { low: 0, mid: 0, high: 0 };
const API_BASE = import.meta.env.VITE_API_BASE || '';

export default function App() {
  const [crateRefreshToken, setCrateRefreshToken] = useState(0);
  const bumpCrate = useCallback(() => setCrateRefreshToken((t) => t + 1), []);

  const deckA = useDeckController('A', { onTracksUpdated: bumpCrate });
  const deckB = useDeckController('B', { onTracksUpdated: bumpCrate });

  // Fase 1 Mixer State
  const [trimA, setTrimA] = useState(0);
  const [trimB, setTrimB] = useState(0);
  const [volumeA, setVolumeA] = useState(0.85);
  const [volumeB, setVolumeB] = useState(0.85);
  const [eqA, setEqA] = useState(DEFAULT_EQ);
  const [eqB, setEqB] = useState(DEFAULT_EQ);
  const [colorFxTypeA, setColorFxTypeA] = useState('filter');
  const [colorFxTypeB, setColorFxTypeB] = useState('filter');
  const [colorFxValA, setColorFxValA] = useState(0);
  const [colorFxValB, setColorFxValB] = useState(0);
  const [faderCurve, setFaderCurve] = useState('exp');
  const [xfadeAssignA, setXfadeAssignA] = useState('A');
  const [xfadeAssignB, setXfadeAssignB] = useState('B');
  const [crossfader, setCrossfader] = useState(0);
  const [crossfadeCurve, setCrossfadeCurve] = useState('equalPower');
  const [masterVolume, setMasterVolume] = useState(0.88);
  const [beatFx, setBeatFx] = useState({
    type: 'echo',
    enabled: false,
    channel: 'A',
    freqBand: 'ALL',
    beatDiv: 0.5,
    depth: 0.55,
  });

  // Fase 2 Quantize State
  const [quantizeEnabled, setQuantizeEnabled] = useState(true);
  const [quantizeGridBeats, setQuantizeGridBeats] = useState(1);

  // Mobile Tab Switcher (< 1024px)
  const [mobileTab, setMobileTab] = useState('A');

  // Header Panels & Zen Club Mode
  const [zenMode, setZenMode] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showRouting, setShowRouting] = useState(false);
  const [routingMode, setRoutingMode] = useState('stereo');
  const [audioOutputs, setAudioOutputs] = useState([]);
  const [cueDeviceId, setCueDeviceId] = useState('default');
  const [midiState, setMidiState] = useState(midiManager.getStatus());

  const [backendStatus, setBackendStatus] = useState({
    checking: true,
    online: false,
    ffmpeg: false,
    demucs: false,
  });

  const checkBackendHealth = useCallback(async () => {
    setBackendStatus((prev) => ({ ...prev, checking: true }));
    try {
      const res = await fetch(`${API_BASE}/api/health`);
      if (!res.ok) throw new Error('offline');
      const data = await res.json();
      setBackendStatus({
        checking: false,
        online: true,
        ffmpeg: Boolean(data.ffmpeg_available),
        demucs: Boolean(data.demucs_available),
      });
    } catch {
      setBackendStatus({ checking: false, online: false, ffmpeg: false, demucs: false });
    }
  }, []);

  useEffect(() => {
    checkBackendHealth();
    return midiManager.subscribe(setMidiState);
  }, [checkBackendHealth]);

  // Sync Mixer & Quantize -> Audio Engine
  useEffect(() => { djAudioEngine.setTrimGain('A', trimA); }, [trimA]);
  useEffect(() => { djAudioEngine.setTrimGain('B', trimB); }, [trimB]);
  useEffect(() => { djAudioEngine.setVolume('A', volumeA); }, [volumeA]);
  useEffect(() => { djAudioEngine.setVolume('B', volumeB); }, [volumeB]);
  useEffect(() => {
    djAudioEngine.setEQ('A', 'low', eqA.low);
    djAudioEngine.setEQ('A', 'mid', eqA.mid);
    djAudioEngine.setEQ('A', 'high', eqA.high);
  }, [eqA]);
  useEffect(() => {
    djAudioEngine.setEQ('B', 'low', eqB.low);
    djAudioEngine.setEQ('B', 'mid', eqB.mid);
    djAudioEngine.setEQ('B', 'high', eqB.high);
  }, [eqB]);
  useEffect(() => { djAudioEngine.setColorFx('A', colorFxTypeA, colorFxValA); }, [colorFxTypeA, colorFxValA]);
  useEffect(() => { djAudioEngine.setColorFx('B', colorFxTypeB, colorFxValB); }, [colorFxTypeB, colorFxValB]);
  useEffect(() => { djAudioEngine.setChannelFaderCurve(faderCurve); }, [faderCurve]);
  useEffect(() => { djAudioEngine.setCrossfaderAssign('A', xfadeAssignA); }, [xfadeAssignA]);
  useEffect(() => { djAudioEngine.setCrossfaderAssign('B', xfadeAssignB); }, [xfadeAssignB]);
  useEffect(() => { djAudioEngine.setCrossfader(crossfader, crossfadeCurve); }, [crossfader, crossfadeCurve]);
  useEffect(() => { djAudioEngine.setMasterVolume(masterVolume); }, [masterVolume]);
  useEffect(() => { djAudioEngine.setBeatFx(beatFx); }, [beatFx]);
  useEffect(() => {
    djAudioEngine.quantizeEnabled = quantizeEnabled;
    djAudioEngine.quantizeGridBeats = quantizeGridBeats;
  }, [quantizeEnabled, quantizeGridBeats]);

  const handleBeatFxChange = useCallback((partial) => {
    setBeatFx((prev) => ({ ...prev, ...partial }));
  }, []);

  const handleLoadDualDemo = () => {
    deckA.loadDemoTrack();
    deckB.loadDemoTrack();
  };

  const handleLoadFromCrate = (targetDeckId, trackMeta) => {
    if (targetDeckId === 'A') deckA.loadCachedTrack(trackMeta);
    else deckB.loadCachedTrack(trackMeta);
  };

  const refreshOutputDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'));
    } catch {}
  };

  const handleRoutingChange = async (mode, devId = cueDeviceId) => {
    setRoutingMode(mode);
    setCueDeviceId(devId);
    try {
      await djAudioEngine.setAudioRouting(mode, devId);
    } catch {}
  };

  // Global Keyboard Shortcuts (Q/P, W/O, A/L, 1-4, 7-0, [/])
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === 'q') {
        e.preventDefault();
        deckA.togglePlay();
      } else if (k === 'w') {
        e.preventDefault();
        deckA.jumpToCue();
      } else if (k === 'a') {
        e.preventDefault();
        deckA.toggleLoop();
      } else if (['1', '2', '3', '4'].includes(k)) {
        e.preventDefault();
        deckA.triggerHotCue(Number(k) - 1);
      } else if (k === 'p') {
        e.preventDefault();
        deckB.togglePlay();
      } else if (k === 'o') {
        e.preventDefault();
        deckB.jumpToCue();
      } else if (k === 'l') {
        e.preventDefault();
        deckB.toggleLoop();
      } else if (['7', '8', '9', '0'].includes(k)) {
        e.preventDefault();
        const idx = k === '0' ? 3 : Number(k) - 7;
        deckB.triggerHotCue(idx);
      } else if (e.key === '[') {
        e.preventDefault();
        setCrossfader((prev) => Math.max(-1, Number((prev - 0.1).toFixed(2))));
      } else if (e.key === ']') {
        e.preventDefault();
        setCrossfader((prev) => Math.min(1, Number((prev + 0.1).toFixed(2))));
      } else if (k === 'f') {
        e.preventDefault();
        setZenMode((z) => !z);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deckA, deckB]);

  const anyPlaying = deckA.isPlaying || deckB.isPlaying;
  const sinkIdSupported =
    typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

  return (
    <div className="min-h-screen flex flex-col bg-[#090B0F] pb-[76px] lg:pb-0">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#0B0E14]/95 backdrop-blur-md">
        <div className="max-w-[1680px] mx-auto px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#12161F] border border-white/[0.12] flex items-center justify-center">
              <Disc3
                className={`w-4 h-4 ${
                  anyPlaying ? 'text-cyan-300 animate-spin [animation-duration:2.5s]' : 'text-slate-300'
                }`}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display font-bold text-sm sm:text-base tracking-wider text-white">
                NEONDECK <span className="text-cyan-400">PRO</span>{' '}
                <span className="text-[10px] font-mono-led px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.1] text-slate-300">
                  v4.0-DSP
                </span>
              </h1>

              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono-led bg-[#12161F] border border-white/[0.08] text-slate-300">
                <Radio className={`w-3 h-3 ${anyPlaying ? 'text-emerald-400 animate-pulse' : 'text-slate-500'}`} />
                {anyPlaying ? 'ON AIR' : 'STANDBY'}
              </span>

              <button
                type="button"
                onClick={checkBackendHealth}
                className={`${zenMode ? 'hidden' : 'inline-flex'} items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono-led border transition-colors ${
                  backendStatus.online
                    ? backendStatus.ffmpeg
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                      : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                    : 'bg-[#12161F] border-white/[0.08] text-slate-400 hover:text-white'
                }`}
              >
                <Server className="w-3 h-3" />
                <span>
                  {backendStatus.checking
                    ? 'API...'
                    : backendStatus.online
                      ? backendStatus.ffmpeg
                        ? 'API: ONLINE • FFmpeg READY'
                        : 'API: ONLINE • FFmpeg MISSING'
                      : 'API: OFFLINE'}
                </span>
                <RefreshCw className={`w-2.5 h-2.5 ${backendStatus.checking ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* QUANTIZE Toggle + Grid */}
            <div className="flex items-center rounded-md border border-white/[0.08] bg-[#12161F] overflow-hidden">
              <button
                type="button"
                onClick={() => setQuantizeEnabled((q) => !q)}
                className={`px-2 py-1 text-xs font-mono-led font-bold flex items-center gap-1 transition-colors ${
                  quantizeEnabled ? 'bg-rose-500/20 text-rose-200' : 'text-slate-400 hover:text-white'
                }`}
                title="Quantize: jepit Hot Cue & Auto Loop ke ketukan beatgrid terdekat"
              >
                <Grid className="w-3 h-3" />
                <span>QNT</span>
              </button>
              <select
                value={quantizeGridBeats}
                onChange={(e) => setQuantizeGridBeats(parseFloat(e.target.value))}
                className="px-1 py-1 bg-[#090B0F] text-[10px] font-mono-led text-slate-300 border-l border-white/[0.08]"
                aria-label="Quantize Grid Resolution"
              >
                <option value={0.125}>1/8</option>
                <option value={0.25}>1/4</option>
                <option value={0.5}>1/2</option>
                <option value={1}>1</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowRouting((v) => !v);
                refreshOutputDevices();
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
                showRouting || routingMode !== 'stereo'
                  ? 'bg-amber-500/15 border-amber-400/60 text-amber-200'
                  : 'bg-[#12161F] border-white/[0.08] text-slate-300 hover:text-white'
              }`}
            >
              <Headphones className="w-3.5 h-3.5" />
              <span className="hidden md:inline">
                {routingMode === 'splitMono'
                  ? 'Split-Mono'
                  : routingMode === 'separateDevice'
                    ? 'Dual Output'
                    : 'Audio Routing'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => midiManager.init()}
              disabled={!midiState.supported}
              className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors disabled:opacity-40 ${
                midiState.learningTarget
                  ? 'bg-purple-500/25 border-purple-400 text-purple-200 animate-pulse'
                  : midiState.connected
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-200'
                    : 'bg-[#12161F] border-white/[0.08] text-slate-300 hover:text-white'
              }`}
            >
              <Usb className="w-3.5 h-3.5" />
              <span className="hidden md:inline">
                {midiState.connected ? `MIDI (${midiState.devices.length})` : 'MIDI'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleLoadDualDemo}
              className="px-2.5 py-1 rounded-md text-xs font-semibold bg-[#12161F] hover:bg-white/[0.06] border border-white/[0.12] text-slate-100 flex items-center gap-1.5 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-300" />
              <span>Muat Dual Demo Beat</span>
            </button>

            <button
              type="button"
              onClick={() => setZenMode((z) => !z)}
              className={`px-2 py-1 rounded-md text-xs font-medium border flex items-center gap-1 transition-colors ${
                zenMode
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                  : 'bg-[#12161F] border-white/[0.08] text-slate-300 hover:text-white'
              }`}
              title="Mode Fokus Performa / Zen Club View (Pintasan: F)"
            >
              {zenMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setShowShortcuts((v) => !v)}
              className={`px-2 py-1 rounded-md text-xs font-medium border flex items-center gap-1 transition-colors ${
                showShortcuts
                  ? 'bg-white/10 border-white/25 text-white'
                  : 'bg-[#12161F] border-white/[0.08] text-slate-300 hover:text-white'
              }`}
            >
              <Keyboard className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {midiState.learningTarget && (
          <div className="border-t border-purple-500/40 bg-purple-950/60 px-4 py-1.5 flex items-center justify-between text-xs text-purple-200">
            <span>
              <strong>MIDI Learn:</strong> Gerakkan knob/fader/tombol di MIDI Controller untuk{' '}
              <span className="text-white font-semibold">{midiState.learningTarget.label}</span>...
            </span>
            <button
              type="button"
              onClick={() => midiManager.cancelLearn()}
              className="px-2 py-0.5 rounded bg-purple-900 border border-purple-400/50 text-[11px]"
            >
              Batal
            </button>
          </div>
        )}

        {showRouting && (
          <div className="border-t border-white/[0.08] bg-[#0B0E14] px-4 py-2">
            <div className="max-w-[1680px] mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display font-bold text-amber-300 uppercase text-[11px]">
                  Headphone PFL Routing:
                </span>
                {[
                  { id: 'stereo', label: 'Stereo Master (Standard)' },
                  { id: 'splitMono', label: 'Split-Mono (L = Master, R = PFL Cue)' },
                  { id: 'separateDevice', label: 'Separate Output (setSinkId)' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={opt.id === 'separateDevice' && !sinkIdSupported}
                    onClick={() => handleRoutingChange(opt.id)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium border disabled:opacity-40 ${
                      routingMode === opt.id
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-[#12161F] border-white/[0.08] text-slate-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
                {routingMode === 'separateDevice' && (
                  <select
                    value={cueDeviceId}
                    onChange={(e) => handleRoutingChange('separateDevice', e.target.value)}
                    className="px-2 py-1 rounded bg-[#12161F] border border-white/[0.1] text-slate-200 text-[11px]"
                  >
                    <option value="default">Default Output Device</option>
                    {audioOutputs.map((dev) => (
                      <option key={dev.deviceId} value={dev.deviceId}>
                        {dev.label || `Audio Output (${dev.deviceId.slice(0, 6)})`}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <button type="button" onClick={() => setShowRouting(false)} className="p-1 text-slate-400 hover:text-white">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {showShortcuts && (
          <div className="border-t border-white/[0.08] bg-[#0B0E14] px-4 py-2">
            <div className="max-w-[1680px] mx-auto flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-cyan-300 font-semibold">
                  Deck A: <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">Q</kbd> Play,{' '}
                  <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">W</kbd> Cue,{' '}
                  <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">A</kbd> Loop,{' '}
                  <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">1-4</kbd> Cues
                </span>
                <span className="text-orange-300 font-semibold">
                  Deck B: <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">P</kbd> Play,{' '}
                  <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">O</kbd> Cue,{' '}
                  <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">L</kbd> Loop,{' '}
                  <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">7-0</kbd> Cues
                </span>
                <span>
                  Crossfader: <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">[</kbd> /{' '}
                  <kbd className="px-1 rounded bg-[#12161F] border border-white/10 font-mono-led">]</kbd>
                </span>
              </div>
              <button type="button" onClick={() => setShowShortcuts(false)} className="p-1 text-slate-400 hover:text-white">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </header>

      {/* 1. STACKED PARALLEL RGB WAVEFORM ZONE + CDJ PHASE METER */}
      <ParallelWaveformRack deckA={deckA} deckB={deckB} />

      {/* Mobile Tab Switcher (< 1024px) */}
      <div className="lg:hidden sticky top-[49px] z-20 bg-[#0B0E14] border-b border-white/[0.08] px-3 py-1.5 grid grid-cols-3 gap-1.5">
        {[
          { id: 'A', label: 'DECK A', activeClass: 'bg-cyan-500/20 border-cyan-400 text-cyan-200' },
          { id: 'mixer', label: 'LR4 MIXER', activeClass: 'bg-white/15 border-white/40 text-white' },
          { id: 'B', label: 'DECK B', activeClass: 'bg-orange-500/20 border-orange-400 text-orange-200' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setMobileTab(tab.id)}
            className={`py-1.5 rounded-md text-xs font-display font-bold tracking-wider border transition-colors ${
              mobileTab === tab.id ? tab.activeClass : 'bg-[#12161F] border-white/[0.08] text-slate-400'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 2. MAIN 3-COLUMN CONSOLE */}
      <main className="flex-1 max-w-[1680px] w-full mx-auto px-3 sm:px-4 py-3">
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_316px_minmax(0,1fr)] gap-3.5 items-stretch">
          <div className={mobileTab === 'A' ? 'block' : 'hidden lg:block'}>
            <Deck
              deck={deckA}
              accent="cyan"
              otherDeckBpm={deckB.hasTrack ? deckB.effectiveBpm : null}
              otherDeckCamelot={deckB.hasTrack ? deckB.camelot : null}
              demucsAvailable={backendStatus.demucs}
            />
          </div>

          <div className={mobileTab === 'mixer' ? 'block' : 'hidden lg:block'}>
            <Mixer
              trimA={trimA}
              trimB={trimB}
              onTrimAChange={setTrimA}
              onTrimBChange={setTrimB}
              volumeA={volumeA}
              volumeB={volumeB}
              onVolumeAChange={setVolumeA}
              onVolumeBChange={setVolumeB}
              eqA={eqA}
              eqB={eqB}
              onEqAChange={(band, val) => setEqA((p) => ({ ...p, [band]: val }))}
              onEqBChange={(band, val) => setEqB((p) => ({ ...p, [band]: val }))}
              onResetEqA={() => setEqA(DEFAULT_EQ)}
              onResetEqB={() => setEqB(DEFAULT_EQ)}
              colorFxTypeA={colorFxTypeA}
              colorFxTypeB={colorFxTypeB}
              colorFxValA={colorFxValA}
              colorFxValB={colorFxValB}
              onColorFxTypeAChange={setColorFxTypeA}
              onColorFxTypeBChange={setColorFxTypeB}
              onColorFxValAChange={setColorFxValA}
              onColorFxValBChange={setColorFxValB}
              faderCurve={faderCurve}
              onFaderCurveChange={setFaderCurve}
              xfadeAssignA={xfadeAssignA}
              xfadeAssignB={xfadeAssignB}
              onXfadeAssignAChange={setXfadeAssignA}
              onXfadeAssignBChange={setXfadeAssignB}
              crossfader={crossfader}
              onCrossfaderChange={setCrossfader}
              crossfadeCurve={crossfadeCurve}
              onCrossfadeCurveChange={setCrossfadeCurve}
              masterVolume={masterVolume}
              onMasterVolumeChange={setMasterVolume}
              beatFx={beatFx}
              onBeatFxChange={handleBeatFxChange}
            />
          </div>

          <div className={mobileTab === 'B' ? 'block' : 'hidden lg:block'}>
            <Deck
              deck={deckB}
              accent="sunset"
              otherDeckBpm={deckA.hasTrack ? deckA.effectiveBpm : null}
              otherDeckCamelot={deckA.hasTrack ? deckA.camelot : null}
              demucsAvailable={backendStatus.demucs}
            />
          </div>
        </div>
      </main>

      {/* 3. COLLAPSIBLE CRATE / CACHE LIBRARY DRAWER (hidden in Zen Club Mode) */}
      {!zenMode && (
        <CrateDrawer refreshToken={crateRefreshToken} onLoadToDeck={handleLoadFromCrate} />
      )}

      {/* 4. STICKY MOBILE/TABLET PERFORMANCE BAR */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#0B0E14]/95 backdrop-blur-md border-t border-white/[0.1] px-3 py-2">
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={!deckA.hasTrack}
            onClick={deckA.togglePlay}
            className={`w-10 h-10 rounded-full border-2 flex items-center justify-center shrink-0 disabled:opacity-35 ${
              deckA.isPlaying ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 glow-cyan' : 'bg-[#12161F] border-white/20 text-slate-200'
            }`}
            aria-label="Mobile Play/Pause Deck A"
          >
            {deckA.isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
          </button>

          <div className="flex-1 flex flex-col">
            <div className="flex justify-between text-[9px] font-mono-led text-slate-400 mb-0.5">
              <span className="text-cyan-300">A</span>
              <span>CROSSFADER</span>
              <span className="text-orange-300">B</span>
            </div>
            <input
              type="range"
              min="-1"
              max="1"
              step="0.01"
              value={crossfader}
              onChange={(e) => setCrossfader(parseFloat(e.target.value))}
              className="dj-crossfader"
              aria-label="Sticky Mobile Crossfader"
            />
          </div>

          <button
            type="button"
            disabled={!deckB.hasTrack}
            onClick={deckB.togglePlay}
            className={`w-10 h-10 rounded-full border-2 flex items-center justify-center shrink-0 disabled:opacity-35 ${
              deckB.isPlaying ? 'bg-orange-500/20 border-orange-400 text-orange-200 glow-sunset' : 'bg-[#12161F] border-white/20 text-slate-200'
            }`}
            aria-label="Mobile Play/Pause Deck B"
          >
            {deckB.isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
          </button>
        </div>
      </div>
    </div>
  );
}
