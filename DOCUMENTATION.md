# NEONDECK PRO v3.0 — Dokumentasi Teknis & Panduan Pengguna Lengkap

**Versi:** 3.0.0 (2026 Pro Architecture · Dark Studio Tactile UI)  
**Stack:** Python FastAPI (SSE + SQLite WAL + Range 206) · `yt-dlp` · FFmpeg · Demucs *(Opsional)* · React 18 · Vite 6 · Tailwind CSS v4 · Web Audio API (`AudioBuffer` + Dual `AudioWorklet`) · OPFS · WebMIDI

---

## 1. Ringkasan Eksekutif

**NEONDECK PRO v3.0** adalah aplikasi konsol Web DJ Dual-Deck Full-Stack berstandar ergonomi 2026. Pengalaman mixing dirancang dengan estetika **Dark Studio Tactile** (`#090B0F` / `#12161F` / *Active-Only Glow*), **Stacked Parallel RGB Waveform** full-width di zona atas untuk *visual beatmatching*, serta rantai pemrosesan audio real-time berlatensi rendah di browser.

### Peningkatan Utama v3.0.0

| Area | Kapabilitas Baru di v3.0.0 |
| :--- | :--- |
| **UI/UX Pro Ergonomics** | **Stacked Parallel RGB Waveform** (Deck A & B menempel paralel di zona atas, Dual-View Overview Stripe + Zoomed `1x–16x`), **Dark Studio Tactile** (*Active-Only Glow*), **`+ Load Track`** popover, **Crate / Cache Library Drawer**, serta **Mobile Tab Switcher + Sticky Crossfader Bar** (`< 1024px`). |
| **Audio Engine & DSP** | **Key Lock (Master Tempo)** via `AudioWorklet` WSOLA, **Bipolar Color Filter** (`LPF ↔ Bypass ↔ HPF`), **Full-Kill EQ (`-60 dB`)**, **Beatgrid & Phase-Aligned SYNC**, **Headphone PFL** (`Split-Mono` & `setSinkId()`), dan **Live Mix Recorder (`REC MIX`)**. |
| **2026 Web APIs** | **OPFS Cache** untuk pemuatan ulang track instan tanpa jaringan, **WebMIDI Controller** dengan **Right-Click MIDI Learn**, serta UI **4-Stem Mute/Solo** (`VOC`, `DRM`, `BAS`, `OTH`). |
| **Backend FastAPI** | **SSE** (`GET /api/progress-stream/{job_id}`), state **SQLite WAL** yang aman untuk `uvicorn --workers 2+`, **Configurable CORS** (`DJ_ALLOWED_ORIGINS`), dan endpoint opsional **AI 4-Stem** (`POST /api/stems/{track_id}`). |

---

## 2. Tampilan Antarmuka Konsol

![Tampilan Konsol NEONDECK PRO v3.0](./docs/neondeck_pro_v3_preview.png)

---

## 3. Arsitektur Sistem Full-Stack

```mermaid
flowchart LR
    subgraph Client["Frontend SPA (React 18 + Vite + Tailwind v4)"]
        Rack["Stacked Parallel RGB Waveform Rack"]
        Decks["Deck A & B + Crate Drawer + Sticky Mobile Bar"]
        OPFS[("OPFS Browser Cache")]
        MIDI["WebMIDI Manager (MIDI Learn)"]
        Engine["Web Audio Engine (Global AudioContext)"]
        KeyLock["AudioWorklet: key-lock-processor"]
        Meter["AudioWorklet: dj-meter-processor"]
        Rack --> Engine
        Decks --> OPFS
        Decks --> Engine
        MIDI --> Decks
        Engine --> KeyLock --> Meter
    end

    subgraph Server["Backend API (Python FastAPI :8000)"]
        LoadEP["POST /api/load-youtube"]
        SSE["GET /api/progress-stream/{job_id} (SSE)"]
        StreamEP["GET /api/audio/{track_id} (Range 206 + CORS)"]
        StemsEP["POST /api/stems/{track_id} (Optional Demucs)"]
        TracksEP["GET /api/tracks"]
        WAL[("SQLite WAL (cache/state.db)")]
        Cache[("Local Disk Cache (/backend/cache)")]
        LoadEP --> WAL
        WAL --> SSE
        LoadEP --> Cache
        Cache --> StreamEP
        Cache --> TracksEP
        StemsEP --> Cache
    end

    Decks -- "EventSource SSE" --> SSE
    Decks -- "POST URL / Stems" --> LoadEP
    StreamEP -- "ArrayBuffer -> OPFS + decodeAudioData()" --> Engine
```

---

## 4. Rantai DSP Audio Engine

```mermaid
flowchart TD
    Src["AudioBufferSourceNode (atau 4x Stem BufferSourceNode)"]
    Micro["Micro-Fade Gain (3ms De-Click)"]
    KL["AudioWorkletNode: key-lock-processor (WSOLA Pitch-Preserve)"]
    Low["BiquadFilter: LowShelf 250 Hz (-60dB..+12dB)"]
    Mid["BiquadFilter: Peaking 1 kHz, Q=0.9 (-60dB..+12dB)"]
    High["BiquadFilter: HighShelf 4 kHz (-60dB..+12dB)"]
    Color["BiquadFilter: Color Filter (LPF ↔ Allpass ↔ HPF)"]
    Vol["GainNode: Channel Volume"]
    PFL["GainNode: PFL Send -> Cue Bus (Split-Mono R / setSinkId)"]
    CF["GainNode: Equal-Power Crossfader"]
    VUW["AudioWorkletNode: dj-meter-processor (Stereo RMS/Peak/Clip)"]
    An["AnalyserNode (Channel FFT)"]
    Master["Master Gain -> DynamicsCompressor (-2.5dB) -> Master Worklet -> Master Analyser"]
    Rec["MediaStreamAudioDestinationNode -> MediaRecorder (REC MIX)"]
    Out["AudioContext.destination (Stereo atau Split-Mono Merger)"]

    Src --> Micro --> KL --> Low --> Mid --> High --> Color --> Vol
    Vol --> PFL
    Vol --> CF --> VUW --> An --> Master
    Master --> Rec
    Master --> Out
```

---

## 5. Spesifikasi Backend API

| Method | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Status server v3.0, ketersediaan `ffmpeg`, `yt_dlp`, `demucs`, `allowed_origins`, & jumlah cache. |
| `POST` | `/api/load-youtube` | Ekstraksi audio YouTube (`mp3`/`wav`/`opus`) + metadata ke cache lokal. |
| `GET` | `/api/progress-stream/{job_id}` | **Server-Sent Events (SSE)** real-time progres dari SQLite WAL. |
| `GET` / `HEAD` | `/api/audio/{track_id}` | Streaming audio dengan **HTTP Range (`206 Partial Content`)** & CORS terkonfigurasi. |
| `POST` | `/api/stems/{track_id}` | Memulai pemisahan AI 4-Stem (`demucs`) di background dengan fallback graceful. |
| `GET` | `/api/stems/{track_id}/{stem_name}` | Streaming stem `vocals` / `drums` / `bass` / `other` dengan Range `206`. |
| `GET` / `DELETE` | `/api/tracks` · `/api/tracks/{track_id}` | Mengambil daftar Crate cache atau menghapus track dari cache. |

---

## 6. Pintasan Keyboard & Cara Menjalankan

| Aksi | Deck A | Deck B | Global |
| :--- | :---: | :---: | :---: |
| **Play / Pause** | `Q` | `P` | — |
| **Cue (Stop & Kembali ke IN)** | `W` | `O` | — |
| **Toggle Loop Cut** | `A` | `L` | — |
| **Hot Cue 1 / 2 / 3 / 4** | `1` `2` `3` `4` | `7` `8` `9` `0` | — |
| **Crossfader Kiri / Kanan** | — | — | `[` / `]` |

```powershell
# 1. Install FFmpeg (Windows)
winget install Gyan.FFmpeg

# 2. Jalankan Backend (port 8000)
cd backend
.\.venv\Scripts\Activate.ps1
uvicorn main:app --host 0.0.0.0 --port 8000 --workers 2

# 3. Jalankan Frontend (port 5173)
cd frontend
npm run dev
```
Buka **http://localhost:5173**.
