/**
 * NEONDECK PRO v4.0 — Pure-JS Krumhansl-Schmuckler 12-Chroma Key & Camelot Wheel Detector
 * Zero copyleft dependencies; runs in milliseconds on decoded AudioBuffer.
 */

const PITCH_CLASSES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// Krumhansl-Schmuckler major & minor key profiles
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

// Standard Camelot Wheel mapping
const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

function pearsonCorr(a, b) {
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < 12; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= 12;
  meanB /= 12;

  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < 12; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den > 0 ? num / den : 0;
}

/**
 * Estimates musical key & Camelot code from an AudioBuffer
 */
export function detectMusicalKey(audioBuffer) {
  try {
    const sr = audioBuffer.sampleRate || 44100;
    const data = audioBuffer.getChannelData(0);
    // Downsample by 4x for fast Goertzel chroma analysis across ~45s
    const dsFactor = 4;
    const dsRate = sr / dsFactor;
    const maxSamples = Math.min(data.length, sr * 50);

    const chroma = new Float64Array(12);
    // Target frequencies for octaves 2..4 (MIDI 48..83)
    const testNotes = [];
    for (let midi = 48; midi <= 83; midi++) {
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      const pc = midi % 12;
      testNotes.push({ pc, omega: (2 * Math.PI * freq) / dsRate });
    }

    const frameSize = 1024;
    const hop = 2048; // sample across track evenly
    const totalDs = Math.floor(maxSamples / dsFactor);

    for (let start = 0; start + frameSize < totalDs; start += hop) {
      for (let n = 0; n < testNotes.length; n++) {
        const { pc, omega } = testNotes[n];
        const coeff = 2 * Math.cos(omega);
        let q1 = 0;
        let q2 = 0;
        for (let k = 0; k < frameSize; k++) {
          const sample = data[(start + k) * dsFactor];
          const q0 = coeff * q1 - q2 + sample;
          q2 = q1;
          q1 = q0;
        }
        const power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
        if (power > 0) chroma[pc] += Math.sqrt(power);
      }
    }

    let bestScore = -Infinity;
    let bestKey = 'Am';
    let bestCamelot = '8A';

    for (let root = 0; root < 12; root++) {
      const rotated = new Array(12);
      for (let i = 0; i < 12; i++) {
        rotated[i] = chroma[(root + i) % 12];
      }

      const majScore = pearsonCorr(rotated, MAJOR_PROFILE);
      if (majScore > bestScore) {
        bestScore = majScore;
        bestKey = `${PITCH_CLASSES[root]}`;
        bestCamelot = CAMELOT_MAJOR[root];
      }

      const minScore = pearsonCorr(rotated, MINOR_PROFILE);
      if (minScore > bestScore) {
        bestScore = minScore;
        bestKey = `${PITCH_CLASSES[root]}m`;
        bestCamelot = CAMELOT_MINOR[root];
      }
    }

    return {
      keyName: bestKey,
      camelot: bestCamelot,
      confidence: Math.max(0, Math.min(1, bestScore)),
    };
  } catch {
    return { keyName: 'Am', camelot: '8A', confidence: 0 };
  }
}

/**
 * Checks if two Camelot codes (e.g. '8A' and '9A' or '8B') are harmonically compatible
 */
export function isCamelotCompatible(camA, camB) {
  if (!camA || !camB) return false;
  if (camA === camB) return true;
  const numA = parseInt(camA.slice(0, -1), 10);
  const letA = camA.slice(-1);
  const numB = parseInt(camB.slice(0, -1), 10);
  const letB = camB.slice(-1);

  if (numA === numB && letA !== letB) return true; // Relative major/minor (8A <-> 8B)
  if (letA === letB) {
    const diff = Math.abs(numA - numB);
    if (diff === 1 || diff === 11) return true; // Adjacent +/-1 on Camelot wheel
  }
  return false;
}
