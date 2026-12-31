"""
NEONDECK PRO v3.0.0 — FastAPI Audio Extraction, SSE Progress, AI Stems & Range Streaming Backend
- SSE real-time progress streaming: GET /api/progress-stream/{job_id}
- Multi-worker safe job state via SQLite WAL (cache/state.db)
- Configurable CORS via DJ_ALLOWED_ORIGINS
- HTTP Range Requests (Accept-Ranges / 206 Partial Content) on /api/audio/{track_id}
- Optional AI 4-Stem separation (Demucs) via POST /api/stems/{track_id} with graceful fallback
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import parse_qs, urlparse

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

try:
    import yt_dlp
except ImportError:  # pragma: no cover
    yt_dlp = None  # type: ignore

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent
CACHE_DIR = Path(os.getenv("DJ_CACHE_DIR", str(BASE_DIR / "cache")))
CACHE_DIR.mkdir(parents=True, exist_ok=True)
STEMS_DIR = CACHE_DIR / "stems"
STEMS_DIR.mkdir(parents=True, exist_ok=True)
STATE_DB_PATH = CACHE_DIR / "state.db"

MAX_CACHE_TRACKS = int(os.getenv("DJ_MAX_CACHE_TRACKS", "30"))
MAX_VIDEO_DURATION_SEC = int(os.getenv("DJ_MAX_DURATION_SEC", "1800"))
CHUNK_SIZE = 64 * 1024

RAW_ORIGINS = os.getenv(
    "DJ_ALLOWED_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173",
)
ALLOWED_ORIGINS = [o.strip() for o in RAW_ORIGINS.split(",") if o.strip()]

MIME_MAP = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "opus": "audio/ogg",
    "ogg": "audio/ogg",
    "m4a": "audio/mp4",
}

TRACK_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{4,64}$")
YT_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{11}$")
STEM_NAMES = ("vocals", "drums", "bass", "other")


# ---------------------------------------------------------------------------
# Multi-Worker Safe SQLite WAL State Store
# ---------------------------------------------------------------------------
def _get_db_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(STATE_DB_PATH), timeout=10.0, isolation_level=None)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def init_state_db() -> None:
    with _get_db_conn() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS jobs (
                job_id TEXT PRIMARY KEY,
                kind TEXT NOT NULL DEFAULT 'extract',
                stage TEXT NOT NULL,
                percent REAL NOT NULL,
                message TEXT NOT NULL,
                extra_json TEXT,
                updated_at REAL NOT NULL
            )
            """
        )


init_state_db()


def set_job_progress(
    job_id: Optional[str],
    stage: str,
    percent: float,
    message: str,
    *,
    kind: str = "extract",
    extra: Optional[dict[str, Any]] = None,
) -> None:
    if not job_id:
        return
    pct = round(max(0.0, min(100.0, percent)), 1)
    now = time.time()
    extra_str = json.dumps(extra, ensure_ascii=False) if extra else None
    try:
        with _get_db_conn() as conn:
            conn.execute(
                """
                INSERT INTO jobs (job_id, kind, stage, percent, message, extra_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(job_id) DO UPDATE SET
                    kind = excluded.kind,
                    stage = excluded.stage,
                    percent = excluded.percent,
                    message = excluded.message,
                    extra_json = COALESCE(excluded.extra_json, jobs.extra_json),
                    updated_at = excluded.updated_at
                """,
                (job_id, kind, stage, pct, message, extra_str, now),
            )
    except sqlite3.Error:
        pass


def get_job_progress(job_id: str) -> Optional[dict[str, Any]]:
    try:
        with _get_db_conn() as conn:
            row = conn.execute(
                "SELECT job_id, kind, stage, percent, message, extra_json, updated_at FROM jobs WHERE job_id = ?",
                (job_id,),
            ).fetchone()
        if not row:
            return None
        return {
            "job_id": row[0],
            "kind": row[1],
            "stage": row[2],
            "percent": row[3],
            "message": row[4],
            "extra": json.loads(row[5]) if row[5] else None,
            "updated_at": row[6],
        }
    except sqlite3.Error:
        return None


# ---------------------------------------------------------------------------
# FastAPI App & Configurable CORS
# ---------------------------------------------------------------------------
app = FastAPI(
    title="NEONDECK PRO v3.0 — DJ Audio Backend",
    version="3.0.0",
    description="YouTube extractor (yt-dlp + FFmpeg), SSE progress, SQLite WAL multi-worker state, Range streaming & AI Stems.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "HEAD", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length", "Content-Type"],
)


def _resolve_cors_origin(request: Request) -> Optional[str]:
    origin = request.headers.get("origin")
    if origin and (origin in ALLOWED_ORIGINS or "*" in ALLOWED_ORIGINS):
        return origin
    if "*" in ALLOWED_ORIGINS:
        return "*"
    return ALLOWED_ORIGINS[0] if ALLOWED_ORIGINS else None


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------
class LoadYouTubeRequest(BaseModel):
    url: str = Field(..., min_length=5, description="URL video YouTube atau ID video 11 karakter")
    format: Literal["mp3", "wav", "opus"] = Field(default="mp3")
    job_id: Optional[str] = Field(default=None)


class TrackMetadataResponse(BaseModel):
    track_id: str
    video_id: str
    title: str
    artist: str
    duration: float
    thumbnail: str
    format: str
    file_size: int
    audio_url: str
    cached: bool


class ExportCutRequest(BaseModel):
    track_id: str = Field(..., min_length=4, max_length=64)
    start_time: float = Field(..., ge=0.0)
    end_time: float = Field(..., gt=0.0)
    format: Literal["mp3", "wav"] = Field(default="mp3")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def extract_youtube_video_id(raw: str) -> Optional[str]:
    text = raw.strip()
    if YT_ID_RE.match(text):
        return text

    if not re.match(r"^https?://", text, re.IGNORECASE):
        text = "https://" + text

    try:
        parsed = urlparse(text)
    except Exception:
        return None

    host = (parsed.hostname or "").lower().removeprefix("www.")
    if host == "youtu.be":
        seg = parsed.path.strip("/").split("/")[0]
        return seg if YT_ID_RE.match(seg) else None

    if host in {"youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"}:
        qs = parse_qs(parsed.query)
        v_list = qs.get("v")
        if v_list and YT_ID_RE.match(v_list[0]):
            return v_list[0]

        parts = [p for p in parsed.path.split("/") if p]
        for idx, part in enumerate(parts):
            if part.lower() in {"embed", "shorts", "live", "v"} and idx + 1 < len(parts):
                cand = parts[idx + 1]
                if YT_ID_RE.match(cand):
                    return cand

    return None


def find_ffmpeg_path() -> Optional[str]:
    env_loc = os.getenv("FFMPEG_LOCATION")
    if env_loc and Path(env_loc).exists():
        return env_loc
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        return sys_ffmpeg
    try:
        import imageio_ffmpeg

        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled and Path(bundled).exists():
            return bundled
    except Exception:
        pass
    return None


def has_demucs_support() -> bool:
    return importlib.util.find_spec("demucs") is not None


def prune_old_cache() -> None:
    meta_files = sorted(
        CACHE_DIR.glob("*.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for stale_meta in meta_files[MAX_CACHE_TRACKS:]:
        stem = stale_meta.stem
        for f in CACHE_DIR.glob(f"{stem}.*"):
            try:
                f.unlink(missing_ok=True)
            except OSError:
                pass
        stale_stems = STEMS_DIR / stem
        if stale_stems.exists():
            shutil.rmtree(stale_stems, ignore_errors=True)


def find_cached_audio_file(track_id: str) -> Optional[Path]:
    for ext in ("mp3", "wav", "opus", "ogg", "m4a"):
        candidate = CACHE_DIR / f"{track_id}.{ext}"
        if candidate.exists() and candidate.is_file():
            return candidate
    return None


def _download_and_extract_sync(
    canonical_url: str,
    video_id: str,
    audio_format: str,
    track_id: str,
    job_id: Optional[str],
) -> dict[str, Any]:
    if yt_dlp is None:
        raise RuntimeError("Library 'yt-dlp' belum terpasang. Jalankan: pip install yt-dlp")

    ffmpeg_path = find_ffmpeg_path()
    if not ffmpeg_path:
        raise RuntimeError(
            "FFmpeg tidak ditemukan di PATH. Install FFmpeg terlebih dahulu "
            "(Windows: 'winget install Gyan.FFmpeg', macOS: 'brew install ffmpeg', Linux: 'sudo apt install ffmpeg')."
        )

    meta_path = CACHE_DIR / f"{track_id}.json"
    existing_audio = find_cached_audio_file(track_id)

    if existing_audio and meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            existing_audio.touch(exist_ok=True)
            meta_path.touch(exist_ok=True)
            set_job_progress(job_id, "ready", 100.0, "Cache hit! Memuat dari cache lokal...")
            meta["cached"] = True
            meta["file_size"] = existing_audio.stat().st_size
            return meta
        except Exception:
            pass

    set_job_progress(job_id, "metadata", 10.0, "Mengambil info & metadata YouTube...")

    def progress_hook(d: dict[str, Any]) -> None:
        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            if total > 0:
                ratio = downloaded / total
                pct = 15.0 + ratio * 58.0
                set_job_progress(job_id, "downloading", pct, f"Mengunduh audio ({int(ratio * 100)}%)...")
            else:
                set_job_progress(job_id, "downloading", 40.0, "Mengunduh stream audio YouTube...")
        elif status == "finished":
            set_job_progress(job_id, "converting", 76.0, "Unduhan selesai, memproses via FFmpeg...")

    def postprocessor_hook(d: dict[str, Any]) -> None:
        status = d.get("status")
        if status == "started":
            set_job_progress(
                job_id,
                "converting",
                84.0,
                f"Mengonversi audio ke {audio_format.upper()} via FFmpeg...",
            )
        elif status == "finished":
            set_job_progress(job_id, "finalizing", 95.0, "Menyiapkan stream audio...")

    for leftover in CACHE_DIR.glob(f"{track_id}.*"):
        leftover.unlink(missing_ok=True)

    outtmpl = str(CACHE_DIR / f"{track_id}.%(ext)s")
    codec_map = {
        "mp3": ("mp3", "192"),
        "wav": ("wav", "0"),
        "opus": ("opus", "160"),
    }
    preferred_codec, preferred_quality = codec_map.get(audio_format, ("mp3", "192"))

    ydl_opts: dict[str, Any] = {
        "format": "bestaudio/best",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "overwrites": True,
        "ffmpeg_location": ffmpeg_path,
        "progress_hooks": [progress_hook],
        "postprocessor_hooks": [postprocessor_hook],
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": preferred_codec,
                "preferredquality": preferred_quality,
            }
        ],
    }

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info_preview = ydl.extract_info(canonical_url, download=False)
        if not info_preview:
            raise ValueError("Tidak dapat membaca metadata video YouTube tersebut.")

        if info_preview.get("is_live"):
            raise ValueError(
                "Livestream YouTube aktif tidak bisa diekstrak menjadi AudioBuffer. "
                "Gunakan video/musik VOD YouTube."
            )

        dur = float(info_preview.get("duration") or 0)
        if dur > MAX_VIDEO_DURATION_SEC:
            raise ValueError(
                f"Durasi video terlalu panjang ({int(dur // 60)} menit). "
                f"Batas maksimal adalah {MAX_VIDEO_DURATION_SEC // 60} menit."
            )

        set_job_progress(job_id, "downloading", 16.0, "Memulai unduhan audio terbaik...")
        info = ydl.extract_info(canonical_url, download=True)

    output_file = find_cached_audio_file(track_id)
    if not output_file or not output_file.exists():
        raise RuntimeError("Ekstraksi selesai tetapi file audio hasil FFmpeg tidak ditemukan.")

    actual_ext = output_file.suffix.lstrip(".").lower()
    metadata = {
        "track_id": track_id,
        "video_id": video_id,
        "title": info.get("title") or f"YouTube Track ({video_id})",
        "artist": info.get("artist") or info.get("uploader") or info.get("channel") or "YouTube",
        "duration": float(info.get("duration") or 0.0),
        "thumbnail": info.get("thumbnail") or f"https://img.youtube.com/vi/{video_id}/hqdefault.jpg",
        "format": actual_ext,
        "file_size": output_file.stat().st_size,
        "audio_url": f"/api/audio/{track_id}",
        "cached": False,
    }

    meta_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
    prune_old_cache()
    set_job_progress(job_id, "ready", 100.0, "Audio siap didekode ke Web Audio Engine!")
    return metadata


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/health")
async def health_check() -> dict[str, Any]:
    ffmpeg_path = find_ffmpeg_path()
    cached_count = len(list(CACHE_DIR.glob("*.json")))
    return {
        "status": "ok",
        "version": "3.0.0",
        "ffmpeg_available": bool(ffmpeg_path),
        "ffmpeg_path": ffmpeg_path,
        "yt_dlp_available": yt_dlp is not None,
        "yt_dlp_version": getattr(yt_dlp, "version", None).__version__
        if yt_dlp and hasattr(yt_dlp, "version")
        else None,
        "demucs_available": has_demucs_support(),
        "allowed_origins": ALLOWED_ORIGINS,
        "cached_tracks": cached_count,
    }


@app.get("/api/progress/{job_id}")
async def get_extraction_progress(job_id: str) -> dict[str, Any]:
    job = get_job_progress(job_id)
    if not job:
        return {
            "job_id": job_id,
            "stage": "queued",
            "percent": 5.0,
            "message": "Menunggu server memproses URL...",
        }
    return job


@app.get("/api/progress-stream/{job_id}")
async def stream_extraction_progress(job_id: str, request: Request) -> StreamingResponse:
    """
    Server-Sent Events (SSE) endpoint replacing 260ms frontend polling.
    Multi-worker safe: reads updates from SQLite WAL state store.
    """
    if not TRACK_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Format job_id tidak valid.")

    async def event_generator():
        last_signature = None
        last_ping = time.monotonic()
        deadline = time.monotonic() + 600.0  # 10 min max stream guard

        while time.monotonic() < deadline:
            if await request.is_disconnected():
                break

            job = get_job_progress(job_id)
            if job:
                sig = (job["stage"], job["percent"], job["message"], job["updated_at"])
                if sig != last_signature:
                    last_signature = sig
                    yield f"data: {json.dumps(job, ensure_ascii=False)}\n\n"
                    if job["stage"] in {"ready", "error"}:
                        break
            else:
                if last_signature is None:
                    init_payload = {
                        "job_id": job_id,
                        "stage": "queued",
                        "percent": 4.0,
                        "message": "Menghubungkan stream progres...",
                    }
                    last_signature = ("queued", 4.0, init_payload["message"], 0)
                    yield f"data: {json.dumps(init_payload, ensure_ascii=False)}\n\n"

            if time.monotonic() - last_ping > 10.0:
                last_ping = time.monotonic()
                yield ": keepalive\n\n"

            await asyncio.sleep(0.22)

    cors_origin = _resolve_cors_origin(request)
    headers = {
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
    }
    if cors_origin:
        headers["Access-Control-Allow-Origin"] = cors_origin

    return StreamingResponse(event_generator(), media_type="text/event-stream", headers=headers)


@app.post("/api/load-youtube", response_model=TrackMetadataResponse)
async def load_youtube(payload: LoadYouTubeRequest) -> TrackMetadataResponse:
    video_id = extract_youtube_video_id(payload.url)
    if not video_id:
        raise HTTPException(
            status_code=400,
            detail="URL YouTube tidak valid. Gunakan link youtube.com/watch?v=... atau youtu.be/...",
        )

    job_id = payload.job_id or uuid.uuid4().hex[:12]
    track_id = f"yt_{video_id}_{payload.format}"
    canonical_url = f"https://www.youtube.com/watch?v={video_id}"

    set_job_progress(job_id, "starting", 5.0, "Menghubungi yt-dlp...")

    try:
        result = await asyncio.to_thread(
            _download_and_extract_sync,
            canonical_url,
            video_id,
            payload.format,
            track_id,
            job_id,
        )
        return TrackMetadataResponse(**result)
    except ValueError as exc:
        set_job_progress(job_id, "error", 0.0, str(exc))
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        set_job_progress(job_id, "error", 0.0, str(exc))
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        msg = f"Gagal mengekstrak audio YouTube: {exc}"
        set_job_progress(job_id, "error", 0.0, msg)
        raise HTTPException(status_code=500, detail=msg) from exc


# ---------------------------------------------------------------------------
# Optional AI 4-Stem Separation (Demucs)
# ---------------------------------------------------------------------------
def _get_existing_stems(track_id: str) -> Optional[dict[str, str]]:
    track_stem_dir = STEMS_DIR / track_id
    if not track_stem_dir.exists():
        return None
    found: dict[str, str] = {}
    for s_name in STEM_NAMES:
        for ext in ("wav", "mp3", "ogg"):
            f = track_stem_dir / f"{s_name}.{ext}"
            if f.exists() and f.is_file():
                found[s_name] = f"/api/stems/{track_id}/{s_name}"
                break
    return found if len(found) == len(STEM_NAMES) else None


def _run_demucs_sync(track_id: str, audio_file: Path, job_id: str) -> None:
    try:
        set_job_progress(job_id, "separating", 18.0, "Memisahkan 4 stem (Demucs htdemucs)...", kind="stems")
        tmp_out = STEMS_DIR / f"_tmp_{track_id}"
        tmp_out.mkdir(parents=True, exist_ok=True)

        cmd = [
            sys.executable,
            "-m",
            "demucs",
            "-n",
            "htdemucs",
            "-o",
            str(tmp_out),
            str(audio_file),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip() or "Demucs gagal memproses track.")

        # Locate Demucs output folder: tmp_out/htdemucs/<stem_name>/<vocals,drums,bass,other>.wav
        model_dir = tmp_out / "htdemucs" / audio_file.stem
        if not model_dir.exists():
            candidates = list((tmp_out / "htdemucs").glob("*")) if (tmp_out / "htdemucs").exists() else []
            if not candidates:
                raise RuntimeError("Output folder stem Demucs tidak ditemukan.")
            model_dir = candidates[0]

        dest_dir = STEMS_DIR / track_id
        dest_dir.mkdir(parents=True, exist_ok=True)
        for s_name in STEM_NAMES:
            src_wav = model_dir / f"{s_name}.wav"
            if not src_wav.exists():
                raise RuntimeError(f"File stem '{s_name}.wav' tidak dihasilkan.")
            shutil.move(str(src_wav), str(dest_dir / f"{s_name}.wav"))

        shutil.rmtree(tmp_out, ignore_errors=True)
        stems_map = _get_existing_stems(track_id)
        set_job_progress(
            job_id,
            "ready",
            100.0,
            "4 Stem (VOC, DRM, BAS, OTH) siap!",
            kind="stems",
            extra={"stems": stems_map},
        )
    except Exception as exc:
        set_job_progress(job_id, "error", 0.0, f"Stem separation gagal: {exc}", kind="stems")


@app.post("/api/stems/{track_id}")
async def request_stem_separation(track_id: str) -> dict[str, Any]:
    if not TRACK_ID_RE.match(track_id):
        raise HTTPException(status_code=400, detail="Format track_id tidak valid.")

    audio_file = find_cached_audio_file(track_id)
    if not audio_file:
        raise HTTPException(status_code=404, detail="Track belum ada di cache server.")

    existing = _get_existing_stems(track_id)
    if existing:
        return {
            "available": True,
            "status": "ready",
            "track_id": track_id,
            "stems": existing,
            "message": "4 Stem sudah tersedia di cache.",
        }

    if not has_demucs_support():
        return {
            "available": False,
            "status": "unavailable",
            "track_id": track_id,
            "stems": None,
            "message": "AI Stem Separation opsional belum aktif (Demucs/ONNX tidak terpasang di backend).",
        }

    job_id = f"stem_{track_id}"
    current = get_job_progress(job_id)
    if current and current["stage"] in {"queued", "separating"}:
        return {
            "available": True,
            "status": "processing",
            "job_id": job_id,
            "track_id": track_id,
            "message": current["message"],
        }

    set_job_progress(job_id, "queued", 5.0, "Menjadwalkan pemisahan 4 stem...", kind="stems")
    asyncio.create_task(asyncio.to_thread(_run_demucs_sync, track_id, audio_file, job_id))

    return {
        "available": True,
        "status": "processing",
        "job_id": job_id,
        "track_id": track_id,
        "message": "Pemisahan 4 stem dimulai di background...",
    }


@app.get("/api/stems/{track_id}/{stem_name}")
async def stream_stem_audio(track_id: str, stem_name: str, request: Request) -> Response:
    if not TRACK_ID_RE.match(track_id) or stem_name not in STEM_NAMES:
        raise HTTPException(status_code=400, detail="Parameter stem tidak valid.")

    stem_dir = STEMS_DIR / track_id
    stem_file = next(
        (stem_dir / f"{stem_name}.{ext}" for ext in ("wav", "mp3", "ogg") if (stem_dir / f"{stem_name}.{ext}").exists()),
        None,
    )
    if not stem_file:
        raise HTTPException(status_code=404, detail="File stem tidak ditemukan.")
    return _serve_ranged_audio(stem_file, request)


# ---------------------------------------------------------------------------
# HTTP Range Audio Streaming (206 Partial Content + Configurable CORS)
# ---------------------------------------------------------------------------
def _parse_range_header(range_header: str, file_size: int) -> tuple[int, int]:
    match = re.match(r"^bytes=(\d*)-(\d*)$", range_header.strip())
    if not match:
        raise ValueError("Invalid Range syntax")

    start_str, end_str = match.groups()
    if start_str == "" and end_str == "":
        raise ValueError("Empty Range")

    if start_str == "":
        suffix_len = int(end_str)
        if suffix_len <= 0:
            raise ValueError("Zero suffix length")
        start = max(0, file_size - suffix_len)
        end = file_size - 1
    else:
        start = int(start_str)
        end = int(end_str) if end_str != "" else file_size - 1

    if start < 0 or start >= file_size or end < start:
        raise ValueError("Range out of bounds")

    end = min(end, file_size - 1)
    return start, end


def _iter_file_range(file_path: Path, start: int, end: int):
    remaining = end - start + 1
    with file_path.open("rb") as f:
        f.seek(start)
        while remaining > 0:
            chunk = f.read(min(CHUNK_SIZE, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def _serve_ranged_audio(file_path: Path, request: Request) -> Response:
    file_size = file_path.stat().st_size
    ext = file_path.suffix.lstrip(".").lower()
    content_type = MIME_MAP.get(ext, "application/octet-stream")
    cors_origin = _resolve_cors_origin(request)

    base_headers: dict[str, str] = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
    }
    if cors_origin:
        base_headers["Access-Control-Allow-Origin"] = cors_origin

    range_header = request.headers.get("range")
    if not range_header:
        headers = {**base_headers, "Content-Length": str(file_size)}
        if request.method == "HEAD":
            return Response(status_code=200, headers=headers, media_type=content_type)
        return StreamingResponse(
            _iter_file_range(file_path, 0, file_size - 1),
            status_code=200,
            headers=headers,
            media_type=content_type,
        )

    try:
        start, end = _parse_range_header(range_header, file_size)
    except ValueError:
        return Response(
            status_code=416,
            headers={**base_headers, "Content-Range": f"bytes */{file_size}"},
        )

    content_length = end - start + 1
    headers = {
        **base_headers,
        "Content-Range": f"bytes {start}-{end}/{file_size}",
        "Content-Length": str(content_length),
    }

    if request.method == "HEAD":
        return Response(status_code=206, headers=headers, media_type=content_type)

    return StreamingResponse(
        _iter_file_range(file_path, start, end),
        status_code=206,
        headers=headers,
        media_type=content_type,
    )


@app.api_route("/api/audio/{track_id}", methods=["GET", "HEAD"])
async def stream_audio(track_id: str, request: Request) -> Response:
    if not TRACK_ID_RE.match(track_id):
        raise HTTPException(status_code=400, detail="Format track_id tidak valid.")

    file_path = find_cached_audio_file(track_id)
    if not file_path:
        raise HTTPException(status_code=404, detail="Audio track tidak ditemukan di cache.")

    return _serve_ranged_audio(file_path, request)


@app.get("/api/tracks")
async def list_cached_tracks() -> JSONResponse:
    tracks = []
    for meta_file in sorted(CACHE_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            tracks.append(json.loads(meta_file.read_text(encoding="utf-8")))
        except Exception:
            continue
    return JSONResponse({"tracks": tracks})


@app.delete("/api/tracks/{track_id}")
async def delete_cached_track(track_id: str) -> dict[str, Any]:
    if not TRACK_ID_RE.match(track_id):
        raise HTTPException(status_code=400, detail="Format track_id tidak valid.")
    removed = 0
    for f in CACHE_DIR.glob(f"{track_id}.*"):
        f.unlink(missing_ok=True)
        removed += 1
    stem_dir = STEMS_DIR / track_id
    if stem_dir.exists():
        shutil.rmtree(stem_dir, ignore_errors=True)
    return {"deleted": removed > 0, "track_id": track_id}


@app.post("/api/export-cut")
async def export_cut_audio(payload: ExportCutRequest) -> Response:
    """
    Slices a cached track between start_time (-ss) and end_time (-to) using FFmpeg
    and returns the trimmed audio clip directly as a downloadable attachment.
    """
    if not TRACK_ID_RE.match(payload.track_id):
        raise HTTPException(status_code=400, detail="Format track_id tidak valid.")
    if payload.end_time <= payload.start_time + 0.1:
        raise HTTPException(status_code=400, detail="end_time harus lebih besar dari start_time.")

    ffmpeg_path = find_ffmpeg_path()
    if not ffmpeg_path:
        raise HTTPException(
            status_code=503,
            detail="FFmpeg belum terpasang di server. Install FFmpeg untuk menggunakan Export Cut.",
        )

    src_file = find_cached_audio_file(payload.track_id)
    if not src_file:
        raise HTTPException(status_code=404, detail="Track sumber tidak ditemukan di cache server.")

    out_ext = payload.format
    out_file = CACHE_DIR / f"_export_{payload.track_id}_{uuid.uuid4().hex[:8]}.{out_ext}"

    cmd = [
        ffmpeg_path,
        "-y",
        "-ss",
        f"{payload.start_time:.3f}",
        "-to",
        f"{payload.end_time:.3f}",
        "-i",
        str(src_file),
        "-vn",
        str(out_file),
    ]

    proc = await asyncio.to_thread(
        subprocess.run,
        cmd,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0 or not out_file.exists():
        out_file.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"FFmpeg export gagal: {proc.stderr.strip()}")

    data = out_file.read_bytes()
    out_file.unlink(missing_ok=True)
    mime = MIME_MAP.get(out_ext, "application/octet-stream")
    return Response(
        content=data,
        media_type=mime,
        headers={
            "Content-Disposition": f'attachment; filename="{payload.track_id}_cut.{out_ext}"',
            "Content-Length": str(len(data)),
        },
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
