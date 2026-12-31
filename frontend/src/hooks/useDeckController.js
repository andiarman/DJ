import { useCallback, useEffect, useRef, useState } from 'react';
import { djAudioEngine, generateDemoTrackArrayBuffer } from '../audio/djAudioEngine';
import { loadTrackFromOPFS, saveTrackToOPFS } from '../utils/opfsCache';
import { midiManager } from '../utils/midiManager';

const MIN_CUT_GAP = 0.2;
const API_BASE = import.meta.env.VITE_API_BASE || '';
const STEM_KEYS = ['vocals', 'drums', 'bass', 'other'];

function extractClientYouTubeId(raw) {
  const m =
    raw?.trim().match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/)([a-zA-Z0-9_-]{11})/) ||
    (raw?.trim().match(/^[a-zA-Z0-9_-]{11}$/) ? [raw.trim(), raw.trim()] : null);
  return m ? m[1] : null;
}

export function useDeckController(deckId, { onTracksUpdated } = {}) {
  const otherDeckId = deckId === 'A' ? 'B' : 'A';

  const [hasTrack, setHasTrack] = useState(false);
  const [trackId, setTrackId] = useState('');
  const [trackTitle, setTrackTitle] = useState('');
  const [trackArtist, setTrackArtist] = useState('');
  const [thumbnail, setThumbnail] = useState('');
  const [audioBadge, setAudioBadge] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [loading, setLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadMessage, setLoadMessage] = useState('');

  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [startTime, setStartTime] = useState(0);
  const [endTime, setEndTime] = useState(0);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [pitchBend, setPitchBend] = useState(0);
  const [keyLock, setKeyLock] = useState(false);
  const [keyShift, setKeyShift] = useState(0);
  const [vinylBrake, setVinylBrake] = useState(false);
  const [pflEnabled, setPflEnabled] = useState(false);

  const [baseBpm, setBaseBpm] = useState(124);
  const [firstBeatOffset, setFirstBeatOffset] = useState(0);
  const [musicalKey, setMusicalKey] = useState('Am');
  const [camelot, setCamelot] = useState('8A');
  const [peaks, setPeaks] = useState([]);
  const [rms, setRms] = useState([]);
  const [rgbBands, setRgbBands] = useState([]);
  const [hotCues, setHotCues] = useState(Array(8).fill(null));
  const [padMode, setPadMode] = useState('cue'); // 'cue' | 'jump' | 'loop' | 'roll'
  const [slipEnabled, setSlipEnabled] = useState(false);
  const [slipReverseActive, setSlipReverseActive] = useState(false);
  const [shadowTime, setShadowTime] = useState(null);
  const [platterDeg, setPlatterDeg] = useState(0);

  const [stemsReady, setStemsReady] = useState(false);
  const [stemsLoading, setStemsLoading] = useState(false);
  const [stemNotice, setStemNotice] = useState('');
  const [stemStates, setStemStates] = useState({
    vocals: { muted: false, solo: false },
    drums: { muted: false, solo: false },
    bass: { muted: false, solo: false },
    other: { muted: false, solo: false },
  });

  const cuePreviewingRef = useRef(false);
  const lastFrameRef = useRef(performance.now());
  const sseRef = useRef(null);

  const stateRef = useRef({
    hasTrack,
    isPlaying,
    duration,
    startTime,
    endTime,
    loopEnabled,
    playbackRate,
    hotCues,
  });
  stateRef.current = {
    hasTrack,
    isPlaying,
    duration,
    startTime,
    endTime,
    loopEnabled,
    playbackRate,
    hotCues,
  };

  const effectiveBpm = Number((baseBpm * playbackRate).toFixed(1));

  useEffect(() => {
    return () => {
      if (sseRef.current) sseRef.current.close();
      djAudioEngine.eject(deckId);
    };
  }, [deckId]);

  // 60 FPS playhead + vinyl platter animation
  useEffect(() => {
    let rafId = 0;
    const tick = (now) => {
      const dt = Math.min(0.1, (now - lastFrameRef.current) / 1000);
      lastFrameRef.current = now;
      const s = stateRef.current;

      if (s.hasTrack && s.isPlaying) {
        const pos = djAudioEngine.getCurrentTime(deckId);
        setCurrentTime(pos);
        setShadowTime(djAudioEngine.getShadowTime(deckId));
        setPlatterDeg((prev) => (prev + dt * 195 * s.playbackRate) % 360);
      } else {
        setShadowTime(null);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [deckId]);

  const handleTrackEnded = useCallback((endedPos) => {
    setIsPlaying(false);
    setCurrentTime(endedPos);
  }, []);

  const applyDecodedResult = useCallback(
    (decoded, meta) => {
      const resolvedBpm = meta.overrideBpm || decoded.bpm || 124;
      setHasTrack(true);
      setTrackId(meta.trackId || '');
      setTrackTitle(meta.title);
      setTrackArtist(meta.artist);
      setThumbnail(meta.thumbnail || '');
      setAudioBadge(meta.badge);
      setDuration(decoded.duration);
      setCurrentTime(0);
      setStartTime(0);
      setEndTime(decoded.duration);
      setLoopEnabled(Boolean(meta.defaultLoop));
      setPlaybackRate(1.0);
      setBaseBpm(resolvedBpm);
      setFirstBeatOffset(decoded.firstBeatOffset || 0);
      setMusicalKey(meta.overrideKey || decoded.keyName || 'Am');
      setCamelot(meta.overrideCamelot || decoded.camelot || '8A');
      setPeaks(decoded.peaks);
      setRms(decoded.rms);
      setRgbBands(decoded.rgbBands || []);
      setHotCues(Array(8).fill(null));
      setIsPlaying(false);
      setSlipReverseActive(false);
      setShadowTime(null);
      setStemsReady(false);
      setStemNotice('');
      setStemStates({
        vocals: { muted: false, solo: false },
        drums: { muted: false, solo: false },
        bass: { muted: false, solo: false },
        other: { muted: false, solo: false },
      });

      djAudioEngine.decks[deckId].detectedBpm = resolvedBpm;
      setKeyShift(0);
      djAudioEngine.setKeyShift(deckId, 0);
      djAudioEngine.setPlaybackRate(deckId, 1.0);
      djAudioEngine.setTrimRegion(deckId, 0, decoded.duration);
      djAudioEngine.setLoop(deckId, Boolean(meta.defaultLoop));
    },
    [deckId]
  );

  // Load track from Crate / Cache Library
  const loadCachedTrack = useCallback(
    async (meta) => {
      if (!meta?.track_id) return;
      setErrorMsg('');
      setLoading(true);
      setLoadProgress(15);
      setLoadMessage(`Memuat ${meta.title}...`);

      try {
        const opfsHit = await loadTrackFromOPFS(meta.track_id);
        let arrayBuffer;
        let badge = `CACHE ${String(meta.format || 'MP3').toUpperCase()}`;

        if (opfsHit?.arrayBuffer) {
          arrayBuffer = opfsHit.arrayBuffer;
          badge = 'OPFS INSTANT';
          setLoadProgress(80);
        } else {
          setLoadProgress(45);
          const audioRes = await fetch(`${API_BASE}${meta.audio_url}`, { mode: 'cors' });
          if (!audioRes.ok) throw new Error(`Gagal memuat audio (${audioRes.status})`);
          arrayBuffer = await audioRes.arrayBuffer();
          saveTrackToOPFS(meta.track_id, arrayBuffer, meta).catch(() => {});
          setLoadProgress(82);
        }

        setLoadMessage('Mendekode AudioBuffer & RGB Waveform...');
        const decoded = await djAudioEngine.loadArrayBuffer(deckId, arrayBuffer, handleTrackEnded);
        applyDecodedResult(decoded, {
          trackId: meta.track_id,
          title: meta.title,
          artist: meta.artist || 'YouTube',
          thumbnail: meta.thumbnail,
          badge,
          defaultLoop: false,
        });
        setLoadProgress(100);
      } catch (err) {
        setErrorMsg(err?.message || 'Gagal memuat track dari Crate.');
      } finally {
        window.setTimeout(() => setLoading(false), 200);
      }
    },
    [deckId, handleTrackEnded, applyDecodedResult]
  );

  // Load YouTube URL via OPFS or FastAPI SSE + Range Stream
  const loadYouTubeUrl = useCallback(
    async (rawUrl) => {
      const trimmed = rawUrl?.trim();
      if (!trimmed) return false;

      if (sseRef.current) {
        sseRef.current.close();
        sseRef.current = null;
      }

      setErrorMsg('');
      setLoading(true);
      setLoadProgress(5);
      setLoadMessage('Memeriksa cache OPFS browser...');

      const clientVid = extractClientYouTubeId(trimmed);
      if (clientVid) {
        const opfsTrackId = `yt_${clientVid}_mp3`;
        const opfsHit = await loadTrackFromOPFS(opfsTrackId);
        if (opfsHit?.arrayBuffer && opfsHit?.meta) {
          setLoadProgress(88);
          setLoadMessage('OPFS Cache Hit! Mendekode AudioBuffer instan...');
          try {
            const decoded = await djAudioEngine.loadArrayBuffer(
              deckId,
              opfsHit.arrayBuffer,
              handleTrackEnded
            );
            applyDecodedResult(decoded, {
              trackId: opfsTrackId,
              title: opfsHit.meta.title,
              artist: opfsHit.meta.artist || 'YouTube',
              thumbnail: opfsHit.meta.thumbnail,
              badge: 'OPFS INSTANT',
              defaultLoop: false,
            });
            setLoadProgress(100);
            setLoading(false);
            return true;
          } catch {
            // fallback to backend
          }
        }
      }

      const jobId =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

      setLoadProgress(8);
      setLoadMessage('Menghubungkan SSE progress stream...');

      if (typeof EventSource !== 'undefined') {
        const es = new EventSource(`${API_BASE}/api/progress-stream/${jobId}`);
        sseRef.current = es;
        es.onmessage = (ev) => {
          try {
            const p = JSON.parse(ev.data);
            if (typeof p.percent === 'number' && p.percent > 0) {
              setLoadProgress((prev) => Math.max(prev, Math.min(84, Math.round(8 + p.percent * 0.76))));
            }
            if (p.message) setLoadMessage(p.message);
            if (p.stage === 'ready' || p.stage === 'error') es.close();
          } catch {
            // ignore
          }
        };
        es.onerror = () => es.close();
      }

      try {
        const res = await fetch(`${API_BASE}/api/load-youtube`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: trimmed, format: 'mp3', job_id: jobId }),
        });

        if (sseRef.current) {
          sseRef.current.close();
          sseRef.current = null;
        }

        if (!res.ok) {
          let detail = `Server error (${res.status})`;
          try {
            const errJson = await res.json();
            if (errJson?.detail) detail = errJson.detail;
          } catch {
            // ignore
          }
          throw new Error(detail);
        }

        const meta = await res.json();
        setLoadProgress(86);
        setLoadMessage('Mengunduh audio stream & menyimpan ke OPFS...');

        const audioRes = await fetch(`${API_BASE}${meta.audio_url}`, { mode: 'cors' });
        if (!audioRes.ok) throw new Error(`Gagal memuat stream audio (${audioRes.status}).`);

        const arrayBuffer = await audioRes.arrayBuffer();
        saveTrackToOPFS(meta.track_id, arrayBuffer, meta).catch(() => {});

        setLoadProgress(94);
        setLoadMessage('Mendekode AudioBuffer, RGB Waveform & Beatgrid...');

        const decoded = await djAudioEngine.loadArrayBuffer(deckId, arrayBuffer, handleTrackEnded);
        applyDecodedResult(decoded, {
          trackId: meta.track_id,
          title: meta.title,
          artist: meta.artist || 'YouTube',
          thumbnail: meta.thumbnail,
          badge: `YT ${String(meta.format || 'MP3').toUpperCase()}${meta.cached ? ' • CACHED' : ''}`,
          defaultLoop: false,
        });
        onTracksUpdated?.();
        setLoadProgress(100);
        return true;
      } catch (err) {
        if (sseRef.current) {
          sseRef.current.close();
          sseRef.current = null;
        }
        const isNetwork =
          err instanceof TypeError || /failed to fetch|networkerror/i.test(err?.message || '');
        setErrorMsg(
          isNetwork
            ? 'Backend FastAPI belum aktif di http://localhost:8000. Jalankan server backend, atau gunakan File Lokal / Demo.'
            : err?.message || 'Gagal memproses URL YouTube.'
        );
        return false;
      } finally {
        window.setTimeout(() => setLoading(false), 240);
      }
    },
    [deckId, handleTrackEnded, applyDecodedResult, onTracksUpdated]
  );

  // Load Local Audio File
  const loadLocalFile = useCallback(
    async (file) => {
      if (!file) return;
      const valid =
        file.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac|opus|webm)$/i.test(file.name);
      if (!valid) {
        setErrorMsg('Format file tidak didukung. Gunakan MP3, WAV, OGG, FLAC, atau M4A.');
        return;
      }

      setErrorMsg('');
      setLoading(true);
      setLoadProgress(35);
      setLoadMessage(`Membaca ${file.name}...`);

      try {
        const arrayBuffer = await file.arrayBuffer();
        setLoadProgress(72);
        setLoadMessage('Mendekode AudioBuffer, RGB Waveform & Beatgrid...');

        const decoded = await djAudioEngine.loadArrayBuffer(deckId, arrayBuffer, handleTrackEnded);
        const cleanName = file.name.replace(/\.[^/.]+$/, '');
        const ext = file.name.split('.').pop()?.toUpperCase() || 'AUDIO';

        applyDecodedResult(decoded, {
          trackId: '',
          title: cleanName,
          artist: `File Lokal • ${(file.size / (1024 * 1024)).toFixed(2)} MB`,
          thumbnail: '',
          badge: `LOCAL ${ext}`,
          defaultLoop: false,
        });
        setLoadProgress(100);
      } catch (err) {
        setErrorMsg(`Gagal mendekode file audio: ${err?.message || 'Codec tidak didukung'}`);
      } finally {
        setLoading(false);
      }
    },
    [deckId, handleTrackEnded, applyDecodedResult]
  );

  // Load Built-in Demo Beat
  const loadDemoTrack = useCallback(async () => {
    setErrorMsg('');
    setLoading(true);
    setLoadProgress(45);
    setLoadMessage('Mensintesis Demo Beat AudioBuffer...');

    try {
      const demo = generateDemoTrackArrayBuffer(deckId);
      setLoadProgress(82);
      const decoded = await djAudioEngine.loadArrayBuffer(deckId, demo.arrayBuffer, handleTrackEnded);

      applyDecodedResult(decoded, {
        trackId: '',
        title: demo.title,
        artist: demo.artist,
        thumbnail: '',
        badge: 'DEMO WAV',
        overrideBpm: demo.bpm,
        overrideKey: demo.keyName,
        overrideCamelot: demo.camelot,
        defaultLoop: true,
      });
      setLoadProgress(100);
    } catch (err) {
      setErrorMsg(`Gagal memuat Demo Beat: ${err?.message}`);
    } finally {
      setLoading(false);
    }
  }, [deckId, handleTrackEnded, applyDecodedResult]);

  // AI 4-Stem Separation
  const requestStems = useCallback(async () => {
    if (!trackId) {
      setStemNotice('AI Stems tersedia untuk track yang diekstrak dari backend YouTube.');
      return;
    }
    setStemsLoading(true);
    setStemNotice('Memeriksa AI 4-Stem processor...');

    try {
      const res = await fetch(`${API_BASE}/api/stems/${trackId}`, { method: 'POST' });
      const data = await res.json();

      if (!data.available) {
        setStemNotice(data.message || 'Demucs/ONNX belum terpasang di backend.');
        setStemsLoading(false);
        return;
      }

      const loadStemsIntoEngine = async (stemsMap) => {
        setStemNotice('Mengunduh 4 Stem (VOC, DRM, BAS, OTH)...');
        const entries = await Promise.all(
          STEM_KEYS.map(async (key) => {
            const r = await fetch(`${API_BASE}${stemsMap[key]}`, { mode: 'cors' });
            if (!r.ok) throw new Error(`Gagal unduh stem ${key}`);
            return [key, await r.arrayBuffer()];
          })
        );
        await djAudioEngine.loadStemBuffers(deckId, Object.fromEntries(entries));
        setStemsReady(true);
        setStemNotice('');
        setStemsLoading(false);
      };

      if (data.status === 'ready' && data.stems) {
        await loadStemsIntoEngine(data.stems);
      } else if (data.status === 'processing' && data.job_id) {
        setStemNotice(data.message || 'Memisahkan 4 stem di server...');
        const es = new EventSource(`${API_BASE}/api/progress-stream/${data.job_id}`);
        es.onmessage = async (ev) => {
          try {
            const p = JSON.parse(ev.data);
            if (p.message) setStemNotice(p.message);
            if (p.stage === 'ready' && p.extra?.stems) {
              es.close();
              await loadStemsIntoEngine(p.extra.stems);
            } else if (p.stage === 'error') {
              es.close();
              setStemNotice(p.message || 'Pemisahan stem gagal.');
              setStemsLoading(false);
            }
          } catch {
            // ignore
          }
        };
      }
    } catch (err) {
      setStemNotice(err?.message || 'Gagal menghubungi endpoint AI Stems.');
      setStemsLoading(false);
    }
  }, [trackId, deckId]);

  const toggleStemMute = useCallback(
    (stemKey) => {
      setStemStates((prev) => {
        const nextMuted = !prev[stemKey].muted;
        djAudioEngine.setStemState(deckId, stemKey, { muted: nextMuted });
        return { ...prev, [stemKey]: { ...prev[stemKey], muted: nextMuted } };
      });
    },
    [deckId]
  );

  const toggleStemSolo = useCallback(
    (stemKey) => {
      setStemStates((prev) => {
        const nextSolo = !prev[stemKey].solo;
        djAudioEngine.setStemState(deckId, stemKey, { solo: nextSolo });
        return { ...prev, [stemKey]: { ...prev[stemKey], solo: nextSolo } };
      });
    },
    [deckId]
  );

  // Transport
  const togglePlay = useCallback(async () => {
    const s = stateRef.current;
    if (!s.hasTrack) return;
    if (s.isPlaying) {
      const pos = djAudioEngine.pause(deckId);
      if (vinylBrake) {
        window.setTimeout(() => {
          setIsPlaying(false);
          setCurrentTime(djAudioEngine.getCurrentTime(deckId));
        }, 420);
      } else {
        setIsPlaying(false);
        setCurrentTime(pos);
      }
    } else {
      const ok = await djAudioEngine.play(deckId);
      if (ok) setIsPlaying(true);
    }
  }, [deckId, vinylBrake]);

  const handleCueDown = useCallback(async () => {
    const s = stateRef.current;
    if (!s.hasTrack) return;

    if (s.isPlaying) {
      djAudioEngine.pause(deckId);
      djAudioEngine.seek(deckId, s.startTime, false);
      setIsPlaying(false);
      setCurrentTime(s.startTime);
      cuePreviewingRef.current = false;
      return;
    }

    const pos = djAudioEngine.getCurrentTime(deckId);
    if (Math.abs(pos - s.startTime) > 0.15) {
      djAudioEngine.seek(deckId, s.startTime, false);
      setCurrentTime(s.startTime);
      cuePreviewingRef.current = false;
    } else {
      cuePreviewingRef.current = true;
      const ok = await djAudioEngine.play(deckId, s.startTime);
      if (ok) setIsPlaying(true);
    }
  }, [deckId]);

  const handleCueUp = useCallback(() => {
    if (!cuePreviewingRef.current) return;
    cuePreviewingRef.current = false;
    const s = stateRef.current;
    djAudioEngine.pause(deckId);
    djAudioEngine.seek(deckId, s.startTime, false);
    setIsPlaying(false);
    setCurrentTime(s.startTime);
  }, [deckId]);

  const jumpToCue = useCallback(() => {
    const s = stateRef.current;
    if (!s.hasTrack) return;
    cuePreviewingRef.current = false;
    djAudioEngine.pause(deckId);
    djAudioEngine.seek(deckId, s.startTime, false);
    setIsPlaying(false);
    setCurrentTime(s.startTime);
  }, [deckId]);

  useEffect(() => {
    const unsubPlay = midiManager.registerHandler(`deck${deckId}.play`, () => togglePlay());
    const unsubCue = midiManager.registerHandler(`deck${deckId}.cue`, () => jumpToCue());
    return () => {
      unsubPlay();
      unsubCue();
    };
  }, [deckId, togglePlay, jumpToCue]);

  const seek = useCallback(
    (sec) => {
      const next = djAudioEngine.seek(deckId, sec, false);
      setCurrentTime(next);
    },
    [deckId]
  );

  const setTrimRegion = useCallback(
    (nextStart, nextEnd) => {
      setStartTime(nextStart);
      setEndTime(nextEnd);
      djAudioEngine.setTrimRegion(deckId, nextStart, nextEnd);
    },
    [deckId]
  );

  const setStartNow = useCallback(() => {
    const s = stateRef.current;
    if (!s.hasTrack) return;
    const pos = djAudioEngine.getCurrentTime(deckId);
    const nextStart = Math.max(0, Math.min(s.duration - MIN_CUT_GAP, pos));
    const nextEnd = s.endTime <= nextStart + MIN_CUT_GAP ? Math.min(s.duration, nextStart + 4) : s.endTime;
    setTrimRegion(nextStart, nextEnd);
  }, [deckId, setTrimRegion]);

  const setEndNow = useCallback(() => {
    const s = stateRef.current;
    if (!s.hasTrack) return;
    const pos = djAudioEngine.getCurrentTime(deckId);
    const nextEnd = Math.max(MIN_CUT_GAP, Math.min(s.duration, pos));
    const nextStart = s.startTime >= nextEnd - MIN_CUT_GAP ? Math.max(0, nextEnd - 4) : s.startTime;
    setTrimRegion(nextStart, nextEnd);
  }, [deckId, setTrimRegion]);

  const toggleLoop = useCallback(() => {
    setLoopEnabled((prev) => {
      const next = !prev;
      djAudioEngine.setLoop(deckId, next);
      return next;
    });
  }, [deckId]);

  const scaleLoop = useCallback(
    (factor) => {
      const s = stateRef.current;
      if (!s.hasTrack) return;
      const len = Math.max(MIN_CUT_GAP, s.endTime - s.startTime);
      const nextLen = Math.max(MIN_CUT_GAP, Math.min(s.duration - s.startTime, len * factor));
      setTrimRegion(s.startTime, s.startTime + nextLen);
    },
    [setTrimRegion]
  );

  const resetCut = useCallback(() => {
    const s = stateRef.current;
    if (!s.hasTrack) return;
    setStartTime(0);
    setEndTime(s.duration);
    setLoopEnabled(false);
    djAudioEngine.setTrimRegion(deckId, 0, s.duration);
    djAudioEngine.setLoop(deckId, false);
  }, [deckId]);

  const triggerHotCue = useCallback(
    (idx) => {
      const s = stateRef.current;
      if (!s.hasTrack) return;
      const existing = s.hotCues[idx];
      if (existing === null || existing === undefined) {
        const nowPos = djAudioEngine.getCurrentTime(deckId);
        setHotCues((prev) => {
          const copy = [...prev];
          copy[idx] = nowPos;
          return copy;
        });
      } else {
        djAudioEngine.triggerHotCue(deckId, existing);
        setIsPlaying(true);
        setCurrentTime(existing);
      }
    },
    [deckId]
  );

  const clearHotCue = useCallback((idx) => {
    setHotCues((prev) => {
      const copy = [...prev];
      copy[idx] = null;
      return copy;
    });
  }, []);

  const setPitch = useCallback(
    (rate) => {
      const clamped = Math.max(0.5, Math.min(2.0, Number(rate.toFixed(3))));
      setPlaybackRate(clamped);
      djAudioEngine.setPlaybackRate(deckId, clamped);
    },
    [deckId]
  );

  const applyPitchBend = useCallback(
    (ratio) => {
      setPitchBend(ratio);
      djAudioEngine.setPitchBend(deckId, ratio);
    },
    [deckId]
  );

  const changeKeyShift = useCallback(
    (delta) => {
      setKeyShift((prev) => {
        const next = Math.max(-6, Math.min(6, prev + delta));
        djAudioEngine.setKeyShift(deckId, next);
        return next;
      });
    },
    [deckId]
  );

  const toggleVinylBrake = useCallback(() => {
    setVinylBrake((prev) => {
      const next = !prev;
      djAudioEngine.setVinylBrake(deckId, next);
      return next;
    });
  }, [deckId]);

  const exportCut = useCallback(async () => {
    const s = stateRef.current;
    if (!s.hasTrack || !trackId) {
      setErrorMsg('Export Cut memerlukan track YouTube yang sudah tersimpan di cache backend.');
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/export-cut`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          track_id: trackId,
          start_time: s.startTime,
          end_time: s.endTime || s.duration,
          format: 'mp3',
        }),
      });
      if (!res.ok) {
        let msg = `Export gagal (${res.status})`;
        try {
          const j = await res.json();
          if (j?.detail) msg = j.detail;
        } catch {}
        throw new Error(msg);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${trackId}_cut.mp3`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setErrorMsg(err?.message || 'Export Cut gagal.');
    }
  }, [trackId]);

  const toggleKeyLock = useCallback(() => {
    setKeyLock((prev) => {
      const next = !prev;
      djAudioEngine.setKeyLock(deckId, next);
      return next;
    });
  }, [deckId]);

  const togglePfl = useCallback(() => {
    setPflEnabled((prev) => {
      const next = !prev;
      djAudioEngine.setPFL(deckId, next);
      return next;
    });
  }, [deckId]);

  const syncWithOther = useCallback(() => {
    const synced = djAudioEngine.syncPhaseAndTempo(deckId, otherDeckId);
    if (synced) {
      setPlaybackRate(synced.rate);
      setCurrentTime(synced.alignedPos);
    }
  }, [deckId, otherDeckId]);

  const toggleSlip = useCallback(() => {
    setSlipEnabled((prev) => {
      const next = !prev;
      djAudioEngine.setSlipMode(deckId, next);
      return next;
    });
  }, [deckId]);

  const startSlipReverse = useCallback(() => {
    if (!stateRef.current.hasTrack || !stateRef.current.isPlaying) return;
    setSlipReverseActive(true);
    djAudioEngine.startSlipReverse(deckId);
  }, [deckId]);

  const stopSlipReverse = useCallback(() => {
    if (!slipReverseActive) return;
    setSlipReverseActive(false);
    const t = djAudioEngine.stopSlipReverse(deckId);
    if (t !== null) setCurrentTime(t);
    setShadowTime(null);
  }, [deckId, slipReverseActive]);

  const triggerBeatJump = useCallback(
    (beats) => {
      if (!stateRef.current.hasTrack) return;
      const next = djAudioEngine.beatJump(deckId, beats);
      setCurrentTime(next);
    },
    [deckId]
  );

  const triggerAutoBeatLoop = useCallback(
    (beats) => {
      if (!stateRef.current.hasTrack) return;
      const res = djAudioEngine.setAutoBeatLoop(deckId, beats);
      if (res) {
        setStartTime(res.startTime);
        setEndTime(res.endTime);
        setLoopEnabled(true);
      }
    },
    [deckId]
  );

  const preRollRef = useRef(null);
  const startSlipRoll = useCallback(
    (beats) => {
      const s = stateRef.current;
      if (!s.hasTrack || !s.isPlaying) return;
      preRollRef.current = { startTime: s.startTime, endTime: s.endTime, loopEnabled: s.loopEnabled };
      djAudioEngine.beginSlipHold(deckId);
      const res = djAudioEngine.setAutoBeatLoop(deckId, beats);
      if (res) {
        setStartTime(res.startTime);
        setEndTime(res.endTime);
        setLoopEnabled(true);
      }
    },
    [deckId]
  );

  const endSlipRoll = useCallback(() => {
    if (!preRollRef.current) return;
    const prev = preRollRef.current;
    preRollRef.current = null;
    setStartTime(prev.startTime);
    setEndTime(prev.endTime);
    setLoopEnabled(prev.loopEnabled);
    djAudioEngine.setLoop(deckId, prev.loopEnabled);
    djAudioEngine.setTrimRegion(deckId, prev.startTime, prev.endTime);
    const target = djAudioEngine.endSlipHold(deckId);
    if (target !== null) setCurrentTime(target);
    setShadowTime(null);
  }, [deckId]);

  const eject = useCallback(() => {
    djAudioEngine.eject(deckId);
    setHasTrack(false);
    setTrackId('');
    setTrackTitle('');
    setTrackArtist('');
    setThumbnail('');
    setAudioBadge('');
    setIsPlaying(false);
    setDuration(0);
    setCurrentTime(0);
    setStartTime(0);
    setEndTime(0);
    setLoopEnabled(false);
    setPeaks([]);
    setRms([]);
    setRgbBands([]);
    setHotCues(Array(8).fill(null));
    setSlipReverseActive(false);
    setShadowTime(null);
    setStemsReady(false);
    setStemNotice('');
    setErrorMsg('');
  }, [deckId]);

  return {
    deckId,
    hasTrack,
    trackId,
    trackTitle,
    trackArtist,
    thumbnail,
    audioBadge,
    errorMsg,
    loading,
    loadProgress,
    loadMessage,
    isPlaying,
    duration,
    currentTime,
    startTime,
    endTime,
    loopEnabled,
    playbackRate,
    pitchBend,
    keyLock,
    keyShift,
    vinylBrake,
    pflEnabled,
    baseBpm,
    effectiveBpm,
    firstBeatOffset,
    musicalKey,
    camelot,
    peaks,
    rms,
    rgbBands,
    hotCues,
    padMode,
    setPadMode,
    slipEnabled,
    slipReverseActive,
    shadowTime,
    platterDeg,
    setPlatterDeg,
    stemsReady,
    stemsLoading,
    stemNotice,
    stemStates,
    // Actions
    loadYouTubeUrl,
    loadLocalFile,
    loadCachedTrack,
    loadDemoTrack,
    requestStems,
    toggleStemMute,
    toggleStemSolo,
    togglePlay,
    handleCueDown,
    handleCueUp,
    jumpToCue,
    seek,
    setTrimRegion,
    setStartNow,
    setEndNow,
    toggleLoop,
    scaleLoop,
    resetCut,
    triggerHotCue,
    clearHotCue,
    setPitch,
    applyPitchBend,
    changeKeyShift,
    toggleVinylBrake,
    exportCut,
    toggleKeyLock,
    togglePfl,
    toggleSlip,
    startSlipReverse,
    stopSlipReverse,
    triggerBeatJump,
    triggerAutoBeatLoop,
    startSlipRoll,
    endSlipRoll,
    syncWithOther,
    eject,
  };
}
