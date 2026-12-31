/**
 * NEONDECK PRO — Real-Time AudioWorkletProcessor ('dj-meter-processor')
 * Runs on the dedicated Web Audio rendering thread (128-sample blocks):
 *  1. Pass-through with subtle transparent soft-limiter (>0.96 headroom protection)
 *  2. True Stereo RMS + Peak Hold + Clip Detection posted to UI at ~30 Hz
 */
class DJMeterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._sumSqL = 0;
    this._sumSqR = 0;
    this._peakL = 0;
    this._peakR = 0;
    this._clipped = false;
    this._sampleCount = 0;
    this._reportInterval = Math.max(512, Math.floor(sampleRate / 30)); // ~30 fps
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];

    if (!output || output.length === 0) {
      return true;
    }

    if (!input || input.length === 0) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
      this._sampleCount += 128;
      if (this._sampleCount >= this._reportInterval) {
        this.port.postMessage({
          rmsL: 0,
          rmsR: 0,
          peakL: 0,
          peakR: 0,
          clipped: false,
        });
        this._sampleCount = 0;
      }
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : input[0];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const len = inL.length;

    for (let i = 0; i < len; i++) {
      let sL = inL[i];
      let sR = inR[i];

      const absL = Math.abs(sL);
      const absR = Math.abs(sR);

      if (absL >= 0.99 || absR >= 0.99) {
        this._clipped = true;
      }

      // Soft-knee headroom saturation above 0.96 to keep DJ blends warm & clip-free
      if (absL > 0.96) {
        sL = Math.sign(sL) * (0.96 + 0.04 * Math.tanh((absL - 0.96) * 8));
      }
      if (absR > 0.96) {
        sR = Math.sign(sR) * (0.96 + 0.04 * Math.tanh((absR - 0.96) * 8));
      }

      outL[i] = sL;
      if (outR) outR[i] = sR;

      this._sumSqL += sL * sL;
      this._sumSqR += sR * sR;
      if (absL > this._peakL) this._peakL = absL;
      if (absR > this._peakR) this._peakR = absR;
    }

    this._sampleCount += len;

    if (this._sampleCount >= this._reportInterval) {
      const rmsL = Math.sqrt(this._sumSqL / this._sampleCount);
      const rmsR = Math.sqrt(this._sumSqR / this._sampleCount);

      this.port.postMessage({
        rmsL: Math.min(1, rmsL * 2.15),
        rmsR: Math.min(1, rmsR * 2.15),
        peakL: Math.min(1, this._peakL),
        peakR: Math.min(1, this._peakR),
        clipped: this._clipped,
      });

      this._sumSqL = 0;
      this._sumSqR = 0;
      this._peakL = 0;
      this._peakR = 0;
      this._clipped = false;
      this._sampleCount = 0;
    }

    return true;
  }
}

registerProcessor('dj-meter-processor', DJMeterProcessor);
