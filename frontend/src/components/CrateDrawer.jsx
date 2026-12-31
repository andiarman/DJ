import React, { useCallback, useEffect, useState } from 'react';
import { FolderOpen, ChevronUp, ChevronDown, RefreshCw, Music, GripVertical } from 'lucide-react';
import { formatTime } from '../audio/djAudioEngine';

const API_BASE = import.meta.env.VITE_API_BASE || '';

/**
 * Collapsible Bottom Drawer: "CRATE / CACHE LIBRARY"
 * Fetches cached tracks from GET /api/tracks with quick Load A / Load B & Drag-and-Drop.
 */
export default function CrateDrawer({ refreshToken = 0, onLoadToDeck }) {
  const [open, setOpen] = useState(false);
  const [tracks, setTracks] = useState([]);
  const [loading, setLoading] = useState(false);

  const fetchTracks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/tracks`);
      if (!res.ok) throw new Error('offline');
      const data = await res.json();
      setTracks(Array.isArray(data.tracks) ? data.tracks : []);
    } catch {
      setTracks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTracks();
  }, [fetchTracks, refreshToken]);

  const handleDragStart = (track) => (e) => {
    e.dataTransfer.setData('application/x-neondeck-track', JSON.stringify(track));
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <section className="w-full border-t border-white/[0.08] bg-[#0D1017]">
      <div className="max-w-[1680px] mx-auto">
        {/* Drawer Toggle Bar */}
        <div className="px-4 py-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex items-center gap-2 text-xs font-display font-bold tracking-wider uppercase text-slate-200 hover:text-white transition-colors"
          >
            <FolderOpen className="w-4 h-4 text-cyan-400" />
            <span>CRATE / CACHE LIBRARY</span>
            <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] text-[10px] font-mono-led text-slate-300">
              {tracks.length}
            </span>
            {open ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronUp className="w-4 h-4 text-slate-400" />}
          </button>

          <div className="flex items-center gap-2">
            <span className="hidden sm:inline text-[11px] text-slate-500">
              Seret track ke Deck A / B atau klik Load A / Load B
            </span>
            <button
              type="button"
              onClick={fetchTracks}
              className="p-1.5 rounded bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-slate-400 hover:text-white transition-colors"
              title="Refresh daftar cache server"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Collapsible Track List */}
        {open && (
          <div className="px-4 pb-4 pt-1 border-t border-white/[0.06] max-h-[240px] overflow-y-auto">
            {tracks.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500 font-mono-led">
                Belum ada track YouTube di cache server. Ekstrak link YouTube di Deck A atau B untuk mengisi Crate.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                {tracks.map((tr) => (
                  <div
                    key={tr.track_id}
                    draggable
                    onDragStart={handleDragStart(tr)}
                    className="flex items-center gap-2.5 p-2 rounded-lg bg-[#12161F] border border-white/[0.08] hover:border-white/20 cursor-grab active:cursor-grabbing transition-colors"
                  >
                    <GripVertical className="w-3.5 h-3.5 text-slate-600 shrink-0" />

                    {tr.thumbnail ? (
                      <img
                        src={tr.thumbnail}
                        alt={tr.title}
                        className="w-10 h-10 rounded object-cover bg-black shrink-0 border border-white/10"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded bg-[#090B0F] flex items-center justify-center shrink-0 border border-white/10">
                        <Music className="w-4 h-4 text-slate-500" />
                      </div>
                    )}

                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold text-slate-100 truncate">{tr.title}</div>
                      <div className="text-[10px] font-mono-led text-slate-400 truncate">
                        {formatTime(tr.duration, false)} • {String(tr.format || 'mp3').toUpperCase()} • {tr.artist}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onLoadToDeck('A', tr)}
                        className="px-2 py-1 rounded text-[10px] font-display font-bold bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 transition-colors"
                      >
                        Load A
                      </button>
                      <button
                        type="button"
                        onClick={() => onLoadToDeck('B', tr)}
                        className="px-2 py-1 rounded text-[10px] font-display font-bold bg-orange-500/15 hover:bg-orange-500/30 border border-orange-500/40 text-orange-300 transition-colors"
                      >
                        Load B
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
