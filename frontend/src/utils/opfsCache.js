/**
 * NEONDECK PRO v3.0 — Origin Private File System (OPFS) Browser Cache
 * Caches decoded/fetched audio ArrayBuffers + metadata locally in the browser's
 * high-speed private storage so reloading the same YouTube track is 0ms instant
 * with zero redundant network requests.
 */

const OPFS_DIR = 'neondeck_audio_v3';

export function isOPFSSupported() {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage) &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

async function getAudioCacheDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR, { create: true });
}

export async function saveTrackToOPFS(trackId, arrayBuffer, meta) {
  if (!isOPFSSupported() || !trackId || !arrayBuffer) return false;
  try {
    const dir = await getAudioCacheDir();

    const binHandle = await dir.getFileHandle(`${trackId}.bin`, { create: true });
    const binWritable = await binHandle.createWritable();
    await binWritable.write(arrayBuffer);
    await binWritable.close();

    const metaHandle = await dir.getFileHandle(`${trackId}.json`, { create: true });
    const metaWritable = await metaHandle.createWritable();
    await metaWritable.write(JSON.stringify({ ...meta, cachedAt: Date.now() }));
    await metaWritable.close();

    return true;
  } catch {
    return false;
  }
}

export async function loadTrackFromOPFS(trackId) {
  if (!isOPFSSupported() || !trackId) return null;
  try {
    const dir = await getAudioCacheDir();
    const metaHandle = await dir.getFileHandle(`${trackId}.json`, { create: false });
    const metaFile = await metaHandle.getFile();
    const meta = JSON.parse(await metaFile.text());

    const binHandle = await dir.getFileHandle(`${trackId}.bin`, { create: false });
    const binFile = await binHandle.getFile();
    const arrayBuffer = await binFile.arrayBuffer();

    return { arrayBuffer, meta };
  } catch {
    return null;
  }
}

export async function clearOPFSCache() {
  if (!isOPFSSupported()) return false;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_DIR, { recursive: true });
    return true;
  } catch {
    return false;
  }
}
