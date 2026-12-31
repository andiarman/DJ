import React, { useRef, useState } from 'react';
import {
  Upload,
  Youtube,
  Play,
  Pause,
  SkipBack,
  Sparkles,
  AlertCircle,
  Trash2,
  Gauge,
  Music2,
  Loader2,
  Link2,
  CheckCircle2,
  Lock,
  Unlock,
  Headphones,
  Layers,
  Plus,
  X,
  Repeat,
  RotateCcw,
  ArrowRightToLine,
  ArrowLeftToLine,
  Zap,
  Rewind,
} from 'lucide-react';
import { djAudioEngine, formatTime } from '../audio/djAudioEngine';
import { isCamelotCompatible } from '../audio/keyDetector';
import { midiManager } from '../utils/midiManager';

const STEM_DEFS = [
  { key: 'vocals', short: 'VOC', label: 'Vocals' },
  { key: 'drums', short: 'DRM', label: 'Drums' },
  { key: 'bass', short: 'BAS', label: 'Bass' },
  { key: 'other', short: 'OTH', label: 'Other' },
];

// Tactile MPC / Pioneer 8-Pad Colors
const MPC_PAD_STYLES = [
  { id: 0, label: '1', active: 'bg-red-500/20 border-red-500 text-red-100 shadow-[0_0_10px_rgba(239,68,68,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-red-500/50', dot: 'bg-red-500' },
  { id: 1, label: '2', active: 'bg-blue-500/20 border-blue-500 text-blue-100 shadow-[0_0_10px_rgba(59,130,246,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-blue-500/50', dot: 'bg-blue-500' },
  { id: 2, label: '3', active: 'bg-emerald-500/20 border-emerald-500 text-emerald-100 shadow-[0_0_10px_rgba(16,185,129,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-emerald-500/50', dot: 'bg-emerald-500' },
  { id: 3, label: '4', active: 'bg-yellow-500/20 border-yellow-400 text-yellow-100 shadow-[0_0_10px_rgba(234,179,8,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-yellow-400/50', dot: 'bg-yellow-400' },
  { id: 4, label: '5', active: 'bg-purple-500/20 border-purple-400 text-purple-100 shadow-[0_0_10px_rgba(168,85,247,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-purple-400/50', dot: 'bg-purple-400' },
  { id: 5, label: '6', active: 'bg-orange-500/20 border-orange-400 text-orange-100 shadow-[0_0_10px_rgba(249,115,22,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-orange-400/50', dot: 'bg-orange-400' },
  { id: 6, label: '7', active: 'bg-cyan-500/20 border-cyan-400 text-cyan-100 shadow-[0_0_10px_rgba(6,182,212,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-cyan-400/50', dot: 'bg-cyan-400' },
  { id: 7, label: '8', active: 'bg-pink-500/20 border-pink-400 text-pink-100 shadow-[0_0_10px_rgba(236,72,153,0.35)]', idle: 'bg-[#0B0E14] border-white/[0.08] text-white/75 hover:border-pink-400/50', dot: 'bg-pink-400' },
];

const BEAT_JUMP_OPTIONS = [-16, -8, -4, -1, 1, 4, 8, 16];
const BEAT_LOOP_OPTIONS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
const SLIP_ROLL_OPTIONS = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16];

export default function Deck({
  deck,
  accent = 'cyan', // 'cyan' | 'sunset'
  otherDeckBpm = null,
  otherDeckCamelot = null,
  demucsAvailable = false,
}) {
  const isCyan = accent === 'cyan';
  const otherDeckId = deck.deckId === 'A' ? 'B' : 'A';

  const [showLoadPopover, setShowLoadPopover] = useState(false);
  const [ytInput, setYtInput] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);

  const fileInputRef = useRef(null);
  const jogDragRef = useRef(null);
  const rimDragRef = useRef(null);

  const handleYouTubeSubmit = async (e) => {
    e.preventDefault();
    if (!ytInput.trim()) return;
    setShowLoadPopover(false);
    await deck.loadYouTubeUrl(ytInput);
  };

  const onDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragOver) setIsDragOver(true);
  };
  const onDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setIsDragOver(false);
  };
  const onDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);

    const crateRaw = e.dataTransfer?.getData('application/x-neondeck-track');
    if (crateRaw) {
      try {
        deck.loadCachedTrack(JSON.parse(crateRaw));
        return;
      } catch {}
    }
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      setShowLoadPopover(false);
      deck.loadLocalFile(file);
    }
  };

  const onJogDown = (e) => {
    e.stopPropagation();
    if (!deck.hasTrack || deck.duration <= 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    jogDragRef.current = { x: e.clientX, t: djAudioEngine.getCurrentTime(deck.deckId) };
  };
  const onJogMove = (e) => {
    if (!jogDragRef.current) return;
    const dx = e.clientX - jogDragRef.current.x;
    deck.seek(jogDragRef.current.t + dx * 0.035);
    deck.setPlatterDeg((prev) => (prev + dx * 0.35) % 360);
  };
  const onJogUp = (e) => {
    if (jogDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      jogDragRef.current = null;
    }
  };

  // Outer Rim: Temporary Pitch Bend (±4%) while dragging
  const onRimDown = (e) => {
    if (!deck.hasTrack || !deck.isPlaying) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    rimDragRef.current = { x: e.clientX };
  };
  const onRimMove = (e) => {
    if (!rimDragRef.current) return;
    const dx = e.clientX - rimDragRef.current.x;
    const bend = Math.max(-0.04, Math.min(0.04, (dx / 120) * 0.04));
    deck.applyPitchBend(bend);
  };
  const onRimUp = (e) => {
    if (rimDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      rimDragRef.current = null;
      deck.applyPitchBend(0);
    }
  };

  const remainingTime = Math.max(0, deck.duration - deck.currentTime);
  const pitchPct = Math.round((deck.playbackRate - 1) * 100);
  const isSynced =
    deck.hasTrack && otherDeckBpm && Math.abs(deck.effectiveBpm - otherDeckBpm) < 0.25;
  const isTrimmed =
    deck.hasTrack && (deck.startTime > 0.04 || deck.endTime < deck.duration - 0.04);
  const harmonicMatch =
    deck.hasTrack && otherDeckCamelot && isCamelotCompatible(deck.camelot, otherDeckCamelot);

  return (
    <section
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`relative rounded-xl console-panel border p-3.5 flex flex-col gap-2.5 transition-colors ${
        isDragOver
          ? isCyan
            ? 'border-cyan-400 ring-1 ring-cyan-400/50'
            : 'border-orange-400 ring-1 ring-orange-400/50'
          : 'border-white/[0.08]'
      }`}
    >
      {isDragOver && (
        <div
          className={`absolute inset-2 z-40 rounded-lg border-2 border-dashed flex flex-col items-center justify-center gap-2 backdrop-blur-sm pointer-events-none ${
            isCyan
              ? 'border-cyan-400 bg-cyan-950/80 text-cyan-100'
              : 'border-orange-400 bg-pink-950/80 text-orange-100'
          }`}
        >
          <Upload className="w-8 h-8 animate-bounce" />
          <p className="font-display font-bold text-sm">Lepas Track ke DECK {deck.deckId}</p>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.ogg,.flac,.m4a"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            setShowLoadPopover(false);
            deck.loadLocalFile(f);
          }
          e.target.value = '';
        }}
      />

      {/* Deck Header + PFL + Load Track */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`px-2 py-1 rounded-md font-display font-bold text-xs tracking-widest border flex items-center gap-1.5 shrink-0 transition-all ${
              deck.isPlaying
                ? isCyan
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 glow-cyan'
                  : 'bg-orange-500/20 border-orange-400 text-orange-200 glow-sunset'
                : 'bg-[#0B0E14] border-white/[0.08] text-slate-300'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                deck.isPlaying
                  ? isCyan
                    ? 'bg-cyan-300 animate-pulse'
                    : 'bg-orange-300 animate-pulse'
                  : 'bg-slate-600'
              }`}
            />
            DECK {deck.deckId}
          </div>

          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 truncate">
              {deck.trackTitle || 'Empty Deck'}
            </h2>
            <p className="text-[11px] text-slate-400 truncate">
              {deck.trackArtist || 'Klik + Load Track atau seret file audio'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={deck.togglePfl}
            className={`px-2 py-1 rounded-md text-[10px] font-display font-bold border flex items-center gap-1 transition-all ${
              deck.pflEnabled
                ? 'bg-amber-500/20 border-amber-400 text-amber-200 shadow-[0_0_10px_rgba(245,158,11,0.35)]'
                : 'bg-[#0B0E14] border-white/[0.08] text-slate-400 hover:text-slate-200'
            }`}
            title="Headphone Pre-Cueing (PFL)"
          >
            <Headphones className="w-3 h-3" />
            <span>PFL</span>
          </button>

          <button
            type="button"
            onClick={() => setShowLoadPopover((v) => !v)}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border flex items-center gap-1 transition-colors ${
              showLoadPopover
                ? isCyan
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                  : 'bg-orange-500/20 border-orange-400 text-orange-200'
                : 'bg-[#0B0E14] border-white/[0.1] text-slate-200 hover:border-white/25'
            }`}
          >
            {showLoadPopover ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span>Load Track</span>
          </button>

          {deck.hasTrack && (
            <button
              type="button"
              onClick={deck.eject}
              className="p-1.5 rounded-md bg-[#0B0E14] border border-white/[0.08] text-slate-400 hover:text-rose-300 hover:border-rose-500/50 transition-colors"
              title="Eject Track"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Progressive Disclosure Popover */}
      {showLoadPopover && (
        <div className="rounded-lg console-inset border border-white/[0.12] p-2.5 space-y-2">
          <form onSubmit={handleYouTubeSubmit} className="flex gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Youtube className="w-4 h-4 text-red-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={ytInput}
                onChange={(e) => setYtInput(e.target.value)}
                placeholder="Tempel URL YouTube (SSE + OPFS cache)..."
                className="w-full pl-8 pr-2.5 py-1.5 rounded-md text-xs bg-[#090B0F] border border-white/[0.1] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-white/30"
              />
            </div>
            <button
              type="submit"
              disabled={deck.loading || !ytInput.trim()}
              className="px-3 py-1.5 rounded-md text-xs font-bold bg-red-600/90 hover:bg-red-500 text-white shrink-0 disabled:opacity-40"
            >
              Ekstrak YT
            </button>
          </form>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1 py-1.5 px-2.5 rounded-md text-xs font-semibold bg-[#12161F] hover:bg-white/[0.06] border border-white/[0.08] text-slate-200 flex items-center justify-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Pilih File Lokal (MP3/WAV/OGG)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShowLoadPopover(false);
                deck.loadDemoTrack();
              }}
              className="py-1.5 px-3 rounded-md text-xs font-semibold bg-[#12161F] hover:bg-white/[0.06] border border-white/[0.08] text-slate-200 flex items-center gap-1"
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-300" />
              <span>Demo</span>
            </button>
          </div>
        </div>
      )}

      {deck.loading && (
        <div className="rounded-lg bg-[#0B0E14] border border-white/[0.1] px-3 py-2 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1.5 text-slate-200 font-medium truncate">
              <Loader2 className={`w-3.5 h-3.5 animate-spin shrink-0 ${isCyan ? 'text-cyan-400' : 'text-orange-400'}`} />
              <span className="truncate">{deck.loadMessage || 'Memproses audio...'}</span>
            </span>
            <span className={`font-mono-led font-bold shrink-0 ${isCyan ? 'text-cyan-300' : 'text-orange-300'}`}>
              {deck.loadProgress}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[#090B0F] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${isCyan ? 'bg-cyan-400' : 'bg-orange-400'}`}
              style={{ width: `${Math.max(5, deck.loadProgress)}%` }}
            />
          </div>
        </div>
      )}

      {deck.errorMsg && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
          <span>{deck.errorMsg}</span>
        </div>
      )}

      {/* Platter + Digital LED Readout + Camelot Key + Stems */}
      <div className="rounded-lg console-inset border p-3 flex flex-col gap-2.5">
        {!deck.hasTrack ? (
          <div
            onClick={() => setShowLoadPopover(true)}
            className="w-full flex flex-col items-center justify-center gap-1.5 py-4 text-center cursor-pointer group"
          >
            <div className="w-10 h-10 rounded-full border border-dashed border-white/15 bg-[#12161F] flex items-center justify-center text-slate-400 group-hover:text-white group-hover:border-white/30 transition-colors">
              <Music2 className="w-4 h-4" />
            </div>
            <p className="text-xs font-medium text-slate-300">
              Klik <span className="text-white font-semibold">+ Load Track</span> atau seret audio ke sini
            </p>
            <p className="text-[10px] text-slate-500 font-mono-led">
              LR4 Isolator • 8 Pads • Slip Mode • Camelot Harmonic Key
            </p>
          </div>
        ) : (
          <>
            <div className="w-full flex flex-col sm:flex-row items-center gap-3">
              {/* Dual-Zone Jog Wheel (Outer Rim = Pitch Bend ±4%, Inner Platter = Scratch + LED Ring) */}
              <div
                onPointerDown={onRimDown}
                onPointerMove={onRimMove}
                onPointerUp={onRimUp}
                onPointerCancel={onRimUp}
                className={`relative w-[96px] h-[96px] shrink-0 rounded-full p-2 select-none touch-none cursor-ew-resize transition-shadow bg-[#090B0F] border ${
                  Math.abs(deck.pitchBend) > 0.002
                    ? 'border-amber-400 shadow-[0_0_12px_rgba(245,158,11,0.4)]'
                    : deck.isPlaying
                      ? isCyan
                        ? 'border-cyan-400/50 glow-cyan'
                        : 'border-orange-400/50 glow-sunset'
                      : 'border-white/15'
                }`}
                title="Outer Rim: Seret untuk Pitch Bend ±4% | Inner Platter: Scratch/Scrub"
              >
                {/* Rotating LED Ring */}
                <div
                  onPointerDown={onJogDown}
                  onPointerMove={onJogMove}
                  onPointerUp={onJogUp}
                  onPointerCancel={onJogUp}
                  className={`w-full h-full rounded-full border-2 flex items-center justify-center relative cursor-grab active:cursor-grabbing ${
                    deck.isPlaying
                      ? isCyan
                        ? 'border-cyan-400/80'
                        : 'border-orange-400/80'
                      : 'border-white/20'
                  }`}
                  style={{
                    background:
                      'repeating-radial-gradient(circle at center, #090B0F 0px, #090B0F 3px, #151a24 4px, #090B0F 5px)',
                    transform: `rotate(${deck.platterDeg}deg)`,
                  }}
                >
                  <div
                    className={`absolute top-0.5 left-1/2 -translate-x-1/2 w-1.5 h-4 rounded-full z-10 ${
                      isCyan ? 'bg-cyan-300 shadow-[0_0_6px_#22d3ee]' : 'bg-orange-300 shadow-[0_0_6px_#fb923c]'
                    }`}
                  />
                  {deck.thumbnail ? (
                    <img
                      src={deck.thumbnail}
                      alt={deck.trackTitle}
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                      className="w-8 h-8 rounded-full object-cover border border-white/20"
                    />
                  ) : (
                    <div className="w-7 h-7 rounded-full border border-white/15 flex items-center justify-center bg-[#090B0F] text-slate-300">
                      <span className="font-display font-bold text-[10px]">{deck.deckId}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* LED Telemetry + Camelot Key */}
              <div className="w-full flex-1 grid grid-cols-3 gap-1.5">
                <div className="rounded-md bg-[#090B0F] border border-white/[0.06] px-2 py-1.5 min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-slate-500">Elapsed</div>
                  <div
                    className={`text-xs sm:text-sm font-mono-led font-bold mt-0.5 truncate ${
                      deck.isPlaying ? (isCyan ? 'text-cyan-300' : 'text-orange-300') : 'text-slate-200'
                    }`}
                  >
                    {formatTime(deck.currentTime)}
                  </div>
                </div>

                <div className="rounded-md bg-[#090B0F] border border-white/[0.06] px-2 py-1.5 min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-slate-500">Remaining</div>
                  <div className="text-xs sm:text-sm font-mono-led font-bold mt-0.5 text-slate-300 truncate">
                    -{formatTime(remainingTime)}
                  </div>
                </div>

                <div className="rounded-md bg-[#090B0F] border border-white/[0.06] px-2 py-1.5 min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-slate-500">Live BPM</div>
                  <div className="text-xs sm:text-sm font-mono-led font-bold mt-0.5 text-emerald-300 truncate">
                    {deck.effectiveBpm.toFixed(1)}
                  </div>
                </div>

                <div className="col-span-3 rounded-md bg-[#090B0F] border border-white/[0.06] px-2 py-1 flex items-center justify-between gap-2 text-[10px]">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono-led font-bold border ${
                        harmonicMatch
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.3)]'
                          : 'bg-[#12161F] border-white/[0.1] text-slate-200'
                      }`}
                      title="Camelot Wheel Harmonic Key (Hijau = Kompatibel harmonik dengan deck lawan)"
                    >
                      {deck.camelot} • {deck.musicalKey}
                    </span>
                    {harmonicMatch && (
                      <span className="text-[9px] font-mono-led text-emerald-400 hidden sm:inline">
                        HARMONIC
                      </span>
                    )}
                  </div>
                  <span className="font-mono-led text-slate-400 truncate">{deck.audioBadge}</span>
                </div>
              </div>
            </div>

            {/* 4-Stem Mute/Solo Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
              <div className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-slate-400" />
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Stems
                </span>
                {!deck.stemsReady && (
                  <button
                    type="button"
                    disabled={deck.stemsLoading || !deck.trackId}
                    onClick={deck.requestStems}
                    className="px-2 py-0.5 rounded text-[9px] font-mono-led font-semibold bg-[#090B0F] border border-white/[0.08] text-slate-300 hover:border-white/25 disabled:opacity-35 flex items-center gap-1"
                    title={
                      deck.trackId
                        ? demucsAvailable
                          ? 'Pisahkan menjadi 4 stem'
                          : 'Demucs opsional belum terpasang di backend'
                        : 'Ekstrak track YouTube untuk AI 4-Stem'
                    }
                  >
                    {deck.stemsLoading && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                    <span>{deck.stemsLoading ? 'Splitting...' : 'Split'}</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-4 gap-1">
                {STEM_DEFS.map(({ key, short, label }) => {
                  const st = deck.stemStates[key];
                  return (
                    <div
                      key={key}
                      className={`flex items-center rounded border text-[9px] font-mono-led overflow-hidden ${
                        !deck.stemsReady
                          ? 'opacity-35 border-white/[0.06] bg-[#090B0F]'
                          : st.solo
                            ? 'border-amber-400 bg-amber-500/15'
                            : st.muted
                              ? 'border-rose-500/60 bg-rose-950/30'
                              : isCyan
                                ? 'border-cyan-500/40 bg-cyan-500/10'
                                : 'border-orange-500/40 bg-orange-500/10'
                      }`}
                      title={`${label}: Klik = Mute, S = Solo`}
                    >
                      <button
                        type="button"
                        disabled={!deck.stemsReady}
                        onClick={() => deck.toggleStemMute(key)}
                        className={`px-1.5 py-0.5 font-bold ${st.muted ? 'line-through text-rose-300' : 'text-slate-200'}`}
                      >
                        {short}
                      </button>
                      <button
                        type="button"
                        disabled={!deck.stemsReady}
                        onClick={() => deck.toggleStemSolo(key)}
                        className={`px-1 py-0.5 border-l border-white/[0.08] font-bold ${
                          st.solo ? 'bg-amber-400 text-slate-950' : 'text-slate-500 hover:text-amber-300'
                        }`}
                      >
                        S
                      </button>
                    </div>
                  );
                })}
              </div>

              {deck.stemNotice && (
                <div className="w-full text-[10px] text-amber-300/90 font-mono-led truncate">
                  {deck.stemNotice}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Trimmer + Slip Mode + Slip Reverse Bar */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          disabled={!deck.hasTrack}
          onClick={deck.setStartNow}
          className="flex-1 min-w-[60px] flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-md text-[10px] font-semibold bg-[#0B0E14] border border-white/[0.08] text-slate-300 hover:border-white/25 disabled:opacity-35"
        >
          <ArrowRightToLine className="w-3 h-3" />
          <span>IN</span>
        </button>

        <button
          type="button"
          disabled={!deck.hasTrack}
          onClick={deck.setEndNow}
          className="flex-1 min-w-[60px] flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-md text-[10px] font-semibold bg-[#0B0E14] border border-white/[0.08] text-slate-300 hover:border-white/25 disabled:opacity-35"
        >
          <ArrowLeftToLine className="w-3 h-3" />
          <span>OUT</span>
        </button>

        <button
          type="button"
          disabled={!deck.hasTrack}
          onClick={deck.toggleLoop}
          className={`flex-1 min-w-[72px] flex items-center justify-center gap-1 px-2 py-1.5 rounded-md text-[10px] font-bold border transition-all disabled:opacity-35 ${
            deck.loopEnabled
              ? isCyan
                ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 glow-cyan'
                : 'bg-orange-500/20 border-orange-400 text-orange-100 glow-sunset'
              : 'bg-[#0B0E14] border-white/[0.08] text-slate-300 hover:border-white/25'
          }`}
        >
          <Repeat className={`w-3 h-3 ${deck.loopEnabled ? 'animate-spin [animation-duration:3.2s]' : ''}`} />
          <span>{deck.loopEnabled ? 'LOOP' : 'LOOP'}</span>
        </button>

        <button
          type="button"
          disabled={!deck.hasTrack}
          onClick={deck.toggleSlip}
          className={`px-2 py-1.5 rounded-md text-[10px] font-mono-led font-bold border transition-all disabled:opacity-35 ${
            deck.slipEnabled
              ? 'bg-amber-500/20 border-amber-400 text-amber-200 shadow-[0_0_8px_rgba(245,158,11,0.35)]'
              : 'bg-[#0B0E14] border-white/[0.08] text-slate-400 hover:text-white'
          }`}
          title="Slip Mode: jalankan shadow playhead di latar belakang"
        >
          SLIP
        </button>

        <button
          type="button"
          disabled={!deck.hasTrack || !deck.isPlaying}
          onPointerDown={deck.startSlipReverse}
          onPointerUp={deck.stopSlipReverse}
          onPointerLeave={deck.stopSlipReverse}
          className={`px-2 py-1.5 rounded-md text-[10px] font-mono-led font-bold border flex items-center gap-1 select-none transition-all disabled:opacity-35 ${
            deck.slipReverseActive
              ? 'bg-rose-500/25 border-rose-400 text-rose-200 shadow-[0_0_10px_rgba(244,63,94,0.4)]'
              : 'bg-[#0B0E14] border-white/[0.08] text-slate-300 hover:border-white/25'
          }`}
          title="Tahan SLIP REV untuk memutar mundur sementara (lepas untuk kembali ke ketukan)"
        >
          <Rewind className="w-3 h-3" />
          <span>REV</span>
        </button>

        <button
          type="button"
          disabled={!deck.hasTrack}
          onClick={deck.toggleVinylBrake}
          className={`px-2 py-1.5 rounded-md text-[10px] font-mono-led font-bold border transition-all disabled:opacity-35 ${
            deck.vinylBrake
              ? 'bg-purple-500/20 border-purple-400 text-purple-200'
              : 'bg-[#0B0E14] border-white/[0.08] text-slate-400 hover:text-white'
          }`}
          title="Vinyl Brake: perlambatan pitch 0.4s ala turntable saat Pause ditekan"
        >
          BRK
        </button>

        <button
          type="button"
          disabled={!deck.hasTrack || !deck.trackId}
          onClick={deck.exportCut}
          className="px-2 py-1.5 rounded-md text-[10px] font-mono-led font-bold bg-[#0B0E14] border border-white/[0.08] text-slate-300 hover:border-emerald-400/60 hover:text-emerald-200 disabled:opacity-35"
          title="Export Cut: unduh potongan IN–OUT via FFmpeg"
        >
          CUT
        </button>

        <button
          type="button"
          disabled={!deck.hasTrack || (!isTrimmed && !deck.loopEnabled)}
          onClick={deck.resetCut}
          className="px-2 py-1.5 rounded-md text-[10px] bg-[#0B0E14] border border-white/[0.08] text-slate-300 hover:border-amber-400/60 disabled:opacity-35"
          title="Reset Cut"
        >
          <RotateCcw className="w-3 h-3" />
        </button>
      </div>

      {/* 8 Performance Pads Multi-Mode (4x2 MPC/Pioneer Matrix) */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <Zap className="w-3 h-3 text-amber-400" />
            <span>8 Pads</span>
          </span>

          <div className="flex items-center gap-0.5 bg-[#090B0F] p-0.5 rounded border border-white/[0.08]">
            {[
              { id: 'cue', label: 'HOT CUE' },
              { id: 'jump', label: 'BEAT JUMP' },
              { id: 'loop', label: 'BEAT LOOP' },
              { id: 'roll', label: 'SLIP ROLL' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => deck.setPadMode(m.id)}
                className={`px-1.5 py-0.5 rounded text-[9px] font-mono-led font-bold transition-colors ${
                  deck.padMode === m.id
                    ? isCyan
                      ? 'bg-cyan-500/25 text-cyan-200'
                      : 'bg-orange-500/25 text-orange-200'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {deck.padMode === 'cue' &&
            MPC_PAD_STYLES.map((pad, idx) => {
              const cueVal = deck.hotCues[idx];
              const isSet = cueVal !== null && cueVal !== undefined;
              return (
                <div key={pad.id} className="relative group">
                  <button
                    type="button"
                    disabled={!deck.hasTrack}
                    onClick={(e) => {
                      if (e.shiftKey && isSet) deck.clearHotCue(idx);
                      else deck.triggerHotCue(idx);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (isSet) deck.clearHotCue(idx);
                    }}
                    className={`w-full py-2 px-1 rounded-md border text-center transition-all active:scale-95 disabled:opacity-35 ${
                      isSet ? pad.active : pad.idle
                    }`}
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${pad.dot} ${isSet ? 'opacity-100' : 'opacity-40'}`} />
                      <span className="text-[10px] font-display font-bold leading-none">
                        CUE {pad.label}
                      </span>
                    </div>
                    <div className="text-[8px] font-mono-led mt-1 opacity-90">
                      {isSet ? formatTime(cueVal) : '+ SET'}
                    </div>
                  </button>
                  {isSet && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deck.clearHotCue(idx);
                      }}
                      className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[#090B0F] border border-white/25 text-slate-300 hover:bg-rose-600 flex items-center justify-center opacity-80 group-hover:opacity-100"
                    >
                      <X className="w-2 h-2" />
                    </button>
                  )}
                </div>
              );
            })}

          {deck.padMode === 'jump' &&
            BEAT_JUMP_OPTIONS.map((beats) => (
              <button
                key={beats}
                type="button"
                disabled={!deck.hasTrack}
                onClick={() => deck.triggerBeatJump(beats)}
                className="py-2 px-1 rounded-md border bg-[#0B0E14] border-white/[0.08] hover:border-cyan-400/50 text-slate-200 text-center transition-all active:scale-95 disabled:opacity-35"
              >
                <div className="text-[10px] font-mono-led font-bold">
                  {beats > 0 ? `+${beats}` : beats}
                </div>
                <div className="text-[8px] text-slate-500">BEATS</div>
              </button>
            ))}

          {deck.padMode === 'loop' &&
            BEAT_LOOP_OPTIONS.map((beats) => (
              <button
                key={beats}
                type="button"
                disabled={!deck.hasTrack}
                onClick={() => deck.triggerAutoBeatLoop(beats)}
                className="py-2 px-1 rounded-md border bg-[#0B0E14] border-white/[0.08] hover:border-emerald-400/50 text-slate-200 text-center transition-all active:scale-95 disabled:opacity-35"
              >
                <div className="text-[10px] font-mono-led font-bold">
                  {beats < 1 ? `1/${1 / beats}` : beats}
                </div>
                <div className="text-[8px] text-slate-500">LOOP</div>
              </button>
            ))}

          {deck.padMode === 'roll' &&
            SLIP_ROLL_OPTIONS.map((beats) => (
              <button
                key={beats}
                type="button"
                disabled={!deck.hasTrack || !deck.isPlaying}
                onPointerDown={() => deck.startSlipRoll(beats)}
                onPointerUp={deck.endSlipRoll}
                onPointerLeave={deck.endSlipRoll}
                className="py-2 px-1 rounded-md border bg-[#0B0E14] border-white/[0.08] hover:border-amber-400/60 active:bg-amber-500/20 text-slate-200 text-center transition-all select-none disabled:opacity-35"
              >
                <div className="text-[10px] font-mono-led font-bold">
                  {beats < 1 ? `1/${1 / beats}` : beats}
                </div>
                <div className="text-[8px] text-amber-400/80">ROLL</div>
              </button>
            ))}
        </div>
      </div>

      {/* Transport + Tempo & Key Lock */}
      <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-2.5 items-center pt-2 border-t border-white/[0.06]">
        <div className="flex items-center justify-center sm:justify-start gap-2">
          <button
            type="button"
            disabled={!deck.hasTrack || deck.loading}
            onClick={deck.togglePlay}
            onContextMenu={(e) => {
              e.preventDefault();
              midiManager.startLearn(`deck${deck.deckId}.play`, `Deck ${deck.deckId} Play/Pause`);
            }}
            className={`w-12 h-12 rounded-full border-2 flex items-center justify-center transition-all active:scale-95 disabled:opacity-35 ${
              deck.isPlaying
                ? isCyan
                  ? 'bg-cyan-400/20 border-cyan-300 text-cyan-200 glow-cyan'
                  : 'bg-orange-400/20 border-orange-300 text-orange-100 glow-sunset'
                : 'bg-[#0B0E14] border-white/20 text-slate-200 hover:border-emerald-400 hover:text-emerald-300'
            }`}
          >
            {deck.isPlaying ? (
              <Pause className="w-5 h-5 fill-current" />
            ) : (
              <Play className="w-5 h-5 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            disabled={!deck.hasTrack || deck.loading}
            onPointerDown={deck.handleCueDown}
            onPointerUp={deck.handleCueUp}
            onPointerLeave={deck.handleCueUp}
            onContextMenu={(e) => {
              e.preventDefault();
              midiManager.startLearn(`deck${deck.deckId}.cue`, `Deck ${deck.deckId} Cue`);
            }}
            className="w-11 h-11 rounded-full border border-amber-500/60 bg-[#0B0E14] text-amber-300 hover:bg-amber-500/15 font-display font-bold text-[10px] flex flex-col items-center justify-center transition-all active:scale-95 disabled:opacity-35 select-none"
          >
            <SkipBack className="w-3 h-3" />
            <span>CUE</span>
          </button>

          <button
            type="button"
            disabled={!deck.hasTrack || !otherDeckBpm}
            onClick={deck.syncWithOther}
            className={`px-2.5 h-11 rounded-lg border text-[11px] font-display font-bold tracking-wider flex flex-col items-center justify-center transition-all active:scale-95 disabled:opacity-30 ${
              isSynced
                ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.35)]'
                : 'bg-[#0B0E14] border-white/[0.1] text-slate-300 hover:border-emerald-400/60 hover:text-emerald-300'
            }`}
            title={
              otherDeckBpm
                ? `Phase-Aligned SYNC ke Deck ${otherDeckId} (${otherDeckBpm.toFixed(1)} BPM)`
                : 'Muat kedua deck untuk SYNC'
            }
          >
            {isSynced ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
            <span>SYNC</span>
          </button>
        </div>

        <div className="rounded-lg console-inset border px-3 py-1.5 space-y-1">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="flex items-center gap-1.5 text-slate-300 font-semibold">
              <Gauge className="w-3.5 h-3.5 text-slate-400" />
              <span>TEMPO</span>
            </span>

            <div className="flex items-center gap-1">
              <div className="flex items-center rounded border border-white/[0.08] bg-[#090B0F] overflow-hidden text-[9px] font-mono-led">
                <button
                  type="button"
                  onClick={() => deck.changeKeyShift(-1)}
                  className="px-1.5 py-0.5 text-slate-400 hover:text-white hover:bg-white/10"
                  title="Turunkan nada -1 Semitone"
                >
                  -
                </button>
                <span className="px-1 text-slate-200" title="Key Shift Semitones">
                  {deck.keyShift > 0 ? `+${deck.keyShift}` : deck.keyShift}ST
                </span>
                <button
                  type="button"
                  onClick={() => deck.changeKeyShift(1)}
                  className="px-1.5 py-0.5 text-slate-400 hover:text-white hover:bg-white/10"
                  title="Naikkan nada +1 Semitone"
                >
                  +
                </button>
              </div>

              <button
                type="button"
                onClick={deck.toggleKeyLock}
                className={`px-1.5 py-0.5 rounded text-[9px] font-mono-led font-bold border flex items-center gap-1 transition-all ${
                  deck.keyLock
                    ? isCyan
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 glow-cyan'
                      : 'bg-orange-500/20 border-orange-400 text-orange-200 glow-sunset'
                    : 'bg-[#090B0F] border-white/[0.08] text-slate-400 hover:text-slate-200'
                }`}
              >
                {deck.keyLock ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
                <span>KEY</span>
              </button>

              <button
                type="button"
                onClick={() => deck.setPitch(1.0)}
                className="px-1.5 py-0.5 rounded bg-[#090B0F] hover:bg-white/[0.06] border border-white/[0.08] text-[10px] font-mono-led text-slate-200"
              >
                {deck.playbackRate.toFixed(2)}x ({pitchPct >= 0 ? `+${pitchPct}` : pitchPct}%)
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono-led text-slate-500">0.5x</span>
            <input
              type="range"
              min="0.5"
              max="2.0"
              step="0.001"
              value={deck.playbackRate}
              onChange={(e) => deck.setPitch(parseFloat(e.target.value))}
              onDoubleClick={() => deck.setPitch(1.0)}
              className={`dj-pitch-slider ${accent}`}
              aria-label={`Tempo Pitch Deck ${deck.deckId}`}
            />
            <span className="text-[10px] font-mono-led text-slate-500">2.0x</span>
          </div>
        </div>
      </div>
    </section>
  );
}
