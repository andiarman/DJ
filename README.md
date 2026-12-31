# NEONDECK PRO — Full-Stack Dual-Deck Web DJ Console

Aplikasi Web DJ Dual-Deck Full-Stack profesional yang mengekstrak audio YouTube melalui **FastAPI + yt-dlp + FFmpeg** ke cache lokal, melakukan streaming dengan **HTTP Range Requests (`206 Partial Content`) + CORS**, lalu mendekode audio secara penuh ke **Web Audio API (`AudioBuffer` + `BufferSourceNode` + `AudioWorklet`)** untuk trimming milidetik, looping mulus, 4 Hot Cue Pads, 3-Band EQ (`250Hz / 1kHz / 4kHz`), BPM Sync, dan Equal-Power Crossfader tanpa lag.

## Struktur Folder

```text
neondeck-pro-fullstack/
├── backend/
│   ├── main.py                # FastAPI server (POST /api/load-youtube, GET /api/audio/{track_id}, /api/progress/{job_id}, /api/health)
│   ├── requirements.txt       # Dependensi Python
│   └── cache/                 # Folder otomatis untuk menyimpan cache audio & metadata JSON
└── frontend/
    ├── index.html
    ├── package.json
    ├── vite.config.js         # Vite + Tailwind CSS v4 + Proxy /api -> http://127.0.0.1:8000
    ├── public/
    │   └── worklets/
    │       └── dj-meter-processor.js  # Real-time AudioWorkletProcessor (Stereo RMS, Peak, Clip, Soft Limiter)
    └── src/
        ├── main.jsx
        ├── index.css
        ├── App.jsx
        ├── audio/
        │   └── djAudioEngine.js       # Global AudioContext + BufferSourceNode + 3-Band EQ + Crossfader + BPM Detector
        └── components/
            ├── Deck.jsx               # Deck A (Cyan) & Deck B (Magenta/Orange), YouTube Loader, Drag & Drop, Sync, Pitch
            ├── WaveformTrimmer.jsx    # Canvas Waveform High-DPI, Direct Region Trim & Slide, Loop, 4 Hot Cue Pads
            ├── Mixer.jsx              # Dual 3-Band EQ, Vertical Faders, Stereo VU, FFT Spectrum, Equal-Power Crossfader
            ├── RotaryKnob.jsx
            ├── VerticalFader.jsx
            └── SpectrumMeter.jsx
```

## Prasyarat & Cara Install FFmpeg + yt-dlp

### 1. Install FFmpeg
- **Windows (Winget):**
  ```powershell
  winget install Gyan.FFmpeg
  ```
  *(Tutup dan buka ulang terminal setelah instalasi agar `ffmpeg` dikenali di PATH.)*
- **macOS (Homebrew):**
  ```bash
  brew install ffmpeg
  ```
- **Linux (Ubuntu/Debian):**
  ```bash
  sudo apt update && sudo apt install -y ffmpeg
  ```

### 2. Jalankan Backend (FastAPI + yt-dlp)
```powershell
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```
Cek status backend di: `http://localhost:8000/api/health`

### 3. Jalankan Frontend (React + Vite + Tailwind)
Buka terminal baru:
```powershell
cd frontend
npm install
npm run dev
```
Buka browser ke: **http://localhost:5173**
