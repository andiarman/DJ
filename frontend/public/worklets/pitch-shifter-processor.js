/**
 * NEONDECK PRO v3.0 — Real-Time Key Lock (Pitch-Preserving) AudioWorkletProcessor
 * Uses a dual-tap Hann-windowed WSOLA/granular delay-line pitch shifter.
 * When keyLock is disabled or rate === 1.0, operates as a bit-exact zero-latency passthrough.
 */
class KeyLockPitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'pitchFactor',
        defaultValue: 1.0,
        minValue: 0.45,
        maxValue: 2.2,
        automationRate: 'k-rate',
      },
      {
        name: 'enabled',
        defaultValue: 0,
        minValue: 0,
        maxValue: 1,
        automationRate: 'k-rate',
      },
    ];
  }

  constructor() {
    super();
    this.bufSize = 4096; // ~92ms @ 44.1kHz
    this.mask = this.bufSize - 1;
    this.grainSize = 2048; // ~46ms Hann window
    this.ringL = new Float32Array(this.bufSize);
    this.ringR = new Float32Array(this.bufSize);
    this.writeIdx = 0;
    this.phase = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : input[0];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const len = inL.length;

    const enabled = parameters.enabled[0] >= 0.5;
    const pitchFactor = parameters.pitchFactor[0];

    // Bit-exact passthrough when Key Lock is off or tempo is ~1.00x
    if (!enabled || Math.abs(pitchFactor - 1.0) < 0.004) {
      for (let i = 0; i < len; i++) {
        const sL = inL[i];
        const sR = inR[i];
        this.ringL[this.writeIdx] = sL;
        this.ringR[this.writeIdx] = sR;
        this.writeIdx = (this.writeIdx + 1) & this.mask;
        outL[i] = sL;
        if (outR) outR[i] = sR;
      }
      return true;
    }

    // Dual-tap Hann-windowed granular delay-line pitch shifter
    // pitchFactor = 1 / playbackRate
    const phaseInc = (1.0 - pitchFactor) / this.grainSize;

    for (let i = 0; i < len; i++) {
      this.ringL[this.writeIdx] = inL[i];
      this.ringR[this.writeIdx] = inR[i];

      const p1 = this.phase;
      const p2 = p1 >= 0.5 ? p1 - 0.5 : p1 + 0.5;

      // Hann windows (sum to 1.0 for 50% overlap)
      const w1 = 0.5 - 0.5 * Math.cos(2.0 * Math.PI * p1);
      const w2 = 0.5 - 0.5 * Math.cos(2.0 * Math.PI * p2);

      const d1 = p1 * this.grainSize;
      const d2 = p2 * this.grainSize;

      const idx1A = (this.writeIdx - Math.floor(d1) + this.bufSize) & this.mask;
      const idx1B = (idx1A - 1 + this.bufSize) & this.mask;
      const frac1 = d1 - Math.floor(d1);

      const idx2A = (this.writeIdx - Math.floor(d2) + this.bufSize) & this.mask;
      const idx2B = (idx2A - 1 + this.bufSize) & this.mask;
      const frac2 = d2 - Math.floor(d2);

      const l1 = this.ringL[idx1A] * (1.0 - frac1) + this.ringL[idx1B] * frac1;
      const l2 = this.ringL[idx2A] * (1.0 - frac2) + this.ringL[idx2B] * frac2;
      outL[i] = l1 * w1 + l2 * w2;

      if (outR) {
        const r1 = this.ringR[idx1A] * (1.0 - frac1) + this.ringR[idx1B] * frac1;
        const r2 = this.ringR[idx2A] * (1.0 - frac2) + this.ringR[idx2B] * frac2;
        outR[i] = r1 * w1 + r2 * w2;
      }

      this.writeIdx = (this.writeIdx + 1) & this.mask;
      this.phase += phaseInc;
      if (this.phase >= 1.0) this.phase -= 1.0;
      else if (this.phase < 0.0) this.phase += 1.0;
    }

    return true;
  }
}

registerProcessor('key-lock-processor', KeyLockPitchProcessor);
