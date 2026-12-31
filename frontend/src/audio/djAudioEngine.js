/**
 * NEONDECK PRO v4.0 — Club-Standard Web Audio DSP Engine
 *
 * Per-Deck Signal Chain:
 *   [Main AudioBufferSourceNode / Reversed Slip Buffer / 4x Stem BufferSourceNodes]
 *     -> microFadeGain (3ms de-click)
 *     -> AudioWorkletNode ('key-lock-processor': WSOLA pitch-preserving time-stretch)
 *     -> GainNode (TRIM Gain: -∞ .. +9 dB)
 *     -> 3-Band Parallel Linkwitz-Riley 4th-Order (LR4, 24dB/oct) Isolator:
 *          LOW  (<=250Hz):  LPF(250,-3.01dB) -> LPF(250,-3.01dB) -> Allpass(2500,0.7071) -> lowGain  (0 = -∞dB)
 *          MID  (250-2.5k): HPF(250,-3.01dB) -> HPF(250,-3.01dB) -> LPF(2500,-3.01dB) -> LPF(2500,-3.01dB) -> midGain
 *          HIGH (>=2.5kHz): HPF(2500,-3.01dB)-> HPF(2500,-3.01dB)-> highGain
 *        -> isoSumNode
 *     -> Sound Color FX Rack (Filter, Space, Dub Echo, Crush, Sweep, Noise)
 *     -> GainNode (Channel Fader with Exp / Linear / Log curve)
 *     ├──> PFL GainNode -> Cue Bus (Split-Mono Right or setSinkId)
 *     └──> GainNode (Crossfader A / THRU / B)
 *            ├──> Post-Fader Beat FX Send (Echo, Reverb, Trans, Flanger + LR4 FX Freq)
 *            └──> AudioWorkletNode ('dj-meter-processor') -> AnalyserNode -> Master Bus
 */

import { detectMusicalKey } from './keyDetector';

const EMPTY_METER = { rmsL: 0, rmsR: 0, peakL: 0, peakR: 0, clipped: false };
const STEM_NAMES = ['vocals', 'drums', 'bass', 'other'];

// Exact W3C Web Audio Butterworth Q in dB for lowpass/highpass: 20*log10(1/sqrt(2))
const LR4_Q_DB = -3.010299956639812;
const LR4_Q_ALLPASS = Math.SQRT1_2; // 0.70710678 (allpass uses linear Q in Web Audio)
const XO_LOW = 250;
const XO_HIGH = 2500;

export function applyChannelFaderCurve(value, curve = 'exp') {
  const v = Math.max(0, Math.min(1, value));
  if (curve === 'linear') return v;
  if (curve === 'log') return Math.sqrt(v);
  // Default 'exp': club-style steep top-end control
  return Math.pow(v, 2.15);
}

export function computeCrossfadeGains(crossfader, curve = 'equalPower') {
  const x = Math.max(-1, Math.min(1, crossfader));
  if (curve === 'blend') {
    return {
      gainA: x <= 0 ? 1 : Math.cos((x * Math.PI) / 2),
      gainB: x >= 0 ? 1 : Math.cos((-x * Math.PI) / 2),
    };
  }
  if (curve === 'sharp') {
    return {
      gainA: x < 0.8 ? 1 : Math.max(0, (1 - x) / 0.2),
      gainB: x > -0.8 ? 1 : Math.max(0, (1 + x) / 0.2),
    };
  }
  const t = (x + 1) * 0.5;
  return {
    gainA: Math.cos(t * (Math.PI / 2)),
    gainB: Math.sin(t * (Math.PI / 2)),
  };
}

class ProDJAudioEngine {
  constructor() {
    this.ctx = null;
    this.workletLoaded = false;
    this.keyLockWorkletLoaded = false;
    this.workletInitPromise = null;

    // Master Bus
    this.masterGain = null;
    this.masterLimiter = null;
    this.masterWorklet = null;
    this.masterAnalyser = null;
    this.masterFreqData = new Uint8Array(128);
    this.masterTimeData = new Uint8Array(256);
    this.masterMeter = { ...EMPTY_METER };

    // Post-Fader Beat FX Bus
    this.beatFx = {
      type: 'echo', // 'echo' | 'reverb' | 'trans' | 'flanger'
      enabled: false,
      channel: 'A', // 'A' | 'B' | 'MASTER'
      freqBand: 'ALL', // 'ALL' | 'LOW' | 'MID' | 'HI'
      beatDiv: 0.5, // 0.125, 0.25, 0.5, 1, 2, 4
      depth: 0.55,
      // Nodes
      sumNode: null,
      freqLow1: null,
      freqLow2: null,
      freqHigh1: null,
      freqHigh2: null,
      bandOut: null,
      wetGain: null,
      // Echo
      echoDelay: null,
      echoFb: null,
      echoDamp: null,
      // Reverb
      reverbConvolver: null,
      reverbGain: null,
      // Trans (rhythmic gate)
      transGain: null,
      transLfo: null,
      transLfoGain: null,
      // Flanger
      flangerDelay: null,
      flangerFb: null,
      flangerLfo: null,
      flangerLfoGain: null,
    };

    // Shared Noise Buffer for Color FX 'noise'
    this.noiseBuffer = null;

    // Output Routing
    this.routingMode = 'stereo';
    this.splitMerger = null;
    this.masterMonoGain = null;
    this.cueBusGain = null;
    this.cueMonoGain = null;
    this.cueStreamDest = null;
    this.cueSinkAudioEl = null;
    this.cueDeviceId = 'default';

    // Live Mix Recorder
    this.recStreamDest = null;
    this.mediaRecorder = null;
    this.recChunks = [];
    this.isRecording = false;
    this.recStartTime = 0;

    this.masterVolume = 0.88;
    this.crossfader = 0;
    this.crossfadeCurve = 'equalPower';
    this.channelFaderCurve = 'exp';

    // Quantize
    this.quantizeEnabled = false;
    this.quantizeGridBeats = 1; // 0.125, 0.25, 0.5, 1

    this.decks = {
      A: this._createDeckState('A'),
      B: this._createDeckState('B'),
    };
  }

  _createDeckState(id) {
    return {
      id,
      initialized: false,
      inputNode: null,
      keyLockNode: null,
      trimGain: null,

      // LR4 Isolator gains
      isoLowGain: null,
      isoMidGain: null,
      isoHighGain: null,
      isoSumNode: null,

      // 6 Sound Color FX nodes
      colorDryGain: null,
      colorFilterNode: null,
      colorDelayNode: null,
      colorFeedbackGain: null,
      colorDampFilter: null,
      colorShaperNode: null,
      colorShaperGain: null,
      colorNoiseGain: null,
      colorNoiseFilter: null,
      colorOutNode: null,

      channelGain: null,
      pflGain: null,
      crossfadeGain: null,
      fxSendGain: null,
      workletNode: null,
      analyser: null,
      freqData: new Uint8Array(128),
      timeData: new Uint8Array(256),

      // Buffer & Playback
      buffer: null,
      reversedBuffer: null,
      stemBuffers: null,
      stemStates: {
        vocals: { muted: false, solo: false },
        drums: { muted: false, solo: false },
        bass: { muted: false, solo: false },
        other: { muted: false, solo: false },
      },
      activeSources: [],
      sourceMicroGain: null,
      activeStemGains: null,
      sessionId: 0,

      isPlaying: false,
      isReversed: false,
      duration: 0,
      startTime: 0,
      endTime: 0,
      pausedAt: 0,
      anchorBufferPos: 0,
      anchorCtxTime: 0,
      loopEnabled: false,
      playbackRate: 1.0,
      pitchBend: 0, // temporary ±0.04 outer-rim bend
      keyLock: false,
      keyShiftSemitones: 0, // -6..+6 semitones
      vinylBrake: false,

      // Slip Mode (Shadow Playhead)
      slipEnabled: false,
      slipHolding: false,
      slipAnchorPos: 0,
      slipAnchorCtxTime: 0,

      // Mixer State
      trimDb: 0,
      eq: { low: 0, mid: 0, high: 0 },
      colorFxType: 'filter', // 'filter' | 'space' | 'dubEcho' | 'crush' | 'sweep' | 'noise'
      colorFxValue: 0,
      volume: 0.85,
      xfadeAssign: id, // 'A' | 'THRU' | 'B'
      pflEnabled: false,

      // Analysis
      detectedBpm: 124,
      firstBeatOffset: 0,
      musicalKey: 'Am',
      camelot: '8A',
      onEnded: null,
      meter: { ...EMPTY_METER },
    };
  }

  async ensureContext() {
    if (typeof window === 'undefined') return null;

    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.masterLimiter = this.ctx.createDynamicsCompressor();
      this.masterLimiter.threshold.value = -2.5;
      this.masterLimiter.knee.value = 10;
      this.masterLimiter.ratio.value = 8;
      this.masterLimiter.attack.value = 0.003;
      this.masterLimiter.release.value = 0.12;

      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 256;
      this.masterAnalyser.smoothingTimeConstant = 0.78;
      this.masterFreqData = new Uint8Array(this.masterAnalyser.frequencyBinCount);
      this.masterTimeData = new Uint8Array(this.masterAnalyser.fftSize);

      // Shared white/pink noise buffer
      this.noiseBuffer = this._createNoiseBuffer(2.0);

      // PFL & Split-Mono
      this.cueBusGain = this.ctx.createGain();
      this.cueBusGain.gain.value = 1.0;

      this.masterMonoGain = this.ctx.createGain();
      this.masterMonoGain.channelCount = 1;
      this.masterMonoGain.channelCountMode = 'explicit';

      this.cueMonoGain = this.ctx.createGain();
      this.cueMonoGain.channelCount = 1;
      this.cueMonoGain.channelCountMode = 'explicit';

      this.splitMerger = this.ctx.createChannelMerger(2);
      this.masterMonoGain.connect(this.splitMerger, 0, 0);
      this.cueMonoGain.connect(this.splitMerger, 0, 1);

      this.recStreamDest = this.ctx.createMediaStreamDestination();
      this.cueStreamDest = this.ctx.createMediaStreamDestination();
      this.cueBusGain.connect(this.cueStreamDest);

      this.masterGain.connect(this.masterLimiter);
      this.masterLimiter.connect(this.masterAnalyser);
      this.masterAnalyser.connect(this.recStreamDest);

      this._initBeatFxBus();
      this._applyOutputRoutingGraph();
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }

    if (!this.workletInitPromise) {
      this.workletInitPromise = this._initWorklets();
    }
    await this.workletInitPromise;

    this._ensureDeckGraph('A');
    this._ensureDeckGraph('B');
    this._applyCrossfaderToGraph();
    this._updateBeatFxRouting();

    return this.ctx;
  }

  _createNoiseBuffer(seconds = 2.0) {
    const len = Math.floor(this.ctx.sampleRate * seconds);
    const buf = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.099046;
        b1 = 0.96300 * b1 + white * 0.2965164;
        b2 = 0.57000 * b2 + white * 1.0526913;
        data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.14;
      }
    }
    return buf;
  }

  _createImpulseResponse(seconds = 2.1, decay = 2.8) {
    const len = Math.floor(this.ctx.sampleRate * seconds);
    const impulse = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return impulse;
  }

  _initBeatFxBus() {
    const fx = this.beatFx;
    fx.sumNode = this.ctx.createGain();
    fx.sumNode.gain.value = 1.0;

    // LR4 FX Frequency Filter (ALL / LOW / MID / HI)
    fx.freqLow1 = this.ctx.createBiquadFilter();
    fx.freqLow2 = this.ctx.createBiquadFilter();
    fx.freqHigh1 = this.ctx.createBiquadFilter();
    fx.freqHigh2 = this.ctx.createBiquadFilter();
    fx.bandOut = this.ctx.createGain();

    fx.sumNode.connect(fx.freqHigh1);
    fx.freqHigh1.connect(fx.freqHigh2);
    fx.freqHigh2.connect(fx.freqLow1);
    fx.freqLow1.connect(fx.freqLow2);
    fx.freqLow2.connect(fx.bandOut);

    fx.wetGain = this.ctx.createGain();
    fx.wetGain.gain.value = 0;
    fx.wetGain.connect(this.masterLimiter);

    // 1. Echo Engine (Post-Fader Echo Out!)
    fx.echoDelay = this.ctx.createDelay(4.0);
    fx.echoDelay.delayTime.value = 0.24;
    fx.echoFb = this.ctx.createGain();
    fx.echoFb.gain.value = 0.56;
    fx.echoDamp = this.ctx.createBiquadFilter();
    fx.echoDamp.type = 'lowpass';
    fx.echoDamp.frequency.value = 5200;

    fx.echoDelay.connect(fx.echoDamp);
    fx.echoDamp.connect(fx.echoFb);
    fx.echoFb.connect(fx.echoDelay);
    fx.echoDamp.connect(fx.wetGain);

    // 2. Reverb Engine
    fx.reverbConvolver = this.ctx.createConvolver();
    fx.reverbConvolver.buffer = this._createImpulseResponse(2.2, 2.6);
    fx.reverbGain = this.ctx.createGain();
    fx.reverbGain.gain.value = 0;
    fx.reverbConvolver.connect(fx.reverbGain);
    fx.reverbGain.connect(fx.wetGain);

    // 3. Flanger Engine
    fx.flangerDelay = this.ctx.createDelay(0.05);
    fx.flangerDelay.delayTime.value = 0.005;
    fx.flangerFb = this.ctx.createGain();
    fx.flangerFb.gain.value = 0.65;
    fx.flangerLfo = this.ctx.createOscillator();
    fx.flangerLfo.frequency.value = 0.45;
    fx.flangerLfoGain = this.ctx.createGain();
    fx.flangerLfoGain.gain.value = 0.003;
    fx.flangerLfo.connect(fx.flangerLfoGain);
    fx.flangerLfoGain.connect(fx.flangerDelay.delayTime);
    fx.flangerLfo.start();
    fx.flangerDelay.connect(fx.flangerFb);
    fx.flangerFb.connect(fx.flangerDelay);
    fx.flangerDelay.connect(fx.wetGain);

    // 4. Trans (Rhythmic BPM Gate)
    fx.transGain = this.ctx.createGain();
    fx.transGain.gain.value = 0.5;
    fx.transLfo = this.ctx.createOscillator();
    fx.transLfo.type = 'square';
    fx.transLfo.frequency.value = 4.0;
    fx.transLfoGain = this.ctx.createGain();
    fx.transLfoGain.gain.value = 0.5;
    fx.transLfo.connect(fx.transLfoGain);
    fx.transLfoGain.connect(fx.transGain.gain);
    fx.transLfo.start();
    fx.transGain.connect(fx.wetGain);

    this._configureBeatFxParams();
  }

  _configureBeatFxParams() {
    if (!this.ctx || !this.beatFx.sumNode) return;
    const fx = this.beatFx;
    const now = this.ctx.currentTime;

    // Configure LR4 FX Frequency band selector
    const setPass = (type, freq, q) => [type, freq, q];
    if (fx.freqBand === 'LOW') {
      fx.freqHigh1.type = 'allpass';
      fx.freqHigh2.type = 'allpass';
      fx.freqLow1.type = 'lowpass';
      fx.freqLow1.frequency.setTargetAtTime(250, now, 0.015);
      fx.freqLow1.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
      fx.freqLow2.type = 'lowpass';
      fx.freqLow2.frequency.setTargetAtTime(250, now, 0.015);
      fx.freqLow2.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
    } else if (fx.freqBand === 'MID') {
      fx.freqHigh1.type = 'highpass';
      fx.freqHigh1.frequency.setTargetAtTime(250, now, 0.015);
      fx.freqHigh1.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
      fx.freqHigh2.type = 'highpass';
      fx.freqHigh2.frequency.setTargetAtTime(250, now, 0.015);
      fx.freqHigh2.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
      fx.freqLow1.type = 'lowpass';
      fx.freqLow1.frequency.setTargetAtTime(2500, now, 0.015);
      fx.freqLow1.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
      fx.freqLow2.type = 'lowpass';
      fx.freqLow2.frequency.setTargetAtTime(2500, now, 0.015);
      fx.freqLow2.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
    } else if (fx.freqBand === 'HI') {
      fx.freqHigh1.type = 'highpass';
      fx.freqHigh1.frequency.setTargetAtTime(2500, now, 0.015);
      fx.freqHigh1.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
      fx.freqHigh2.type = 'highpass';
      fx.freqHigh2.frequency.setTargetAtTime(2500, now, 0.015);
      fx.freqHigh2.Q.setTargetAtTime(LR4_Q_DB, now, 0.015);
      fx.freqLow1.type = 'allpass';
      fx.freqLow2.type = 'allpass';
    } else {
      fx.freqHigh1.type = 'allpass';
      fx.freqHigh2.type = 'allpass';
      fx.freqLow1.type = 'allpass';
      fx.freqLow2.type = 'allpass';
    }
    void setPass;

    // Route bandOut to selected FX engine
    try {
      fx.bandOut.disconnect();
    } catch {
      // ignore
    }

    const refDeck = fx.channel === 'B' ? this.decks.B : this.decks.A;
    const bpm = Math.max(60, (refDeck.detectedBpm || 124) * (refDeck.playbackRate || 1));
    const beatSec = 60 / bpm;
    const subSec = Math.max(0.03, Math.min(3.5, beatSec * fx.beatDiv));

    if (fx.type === 'echo') {
      fx.echoDelay.delayTime.setTargetAtTime(subSec, now, 0.02);
      fx.echoFb.gain.setTargetAtTime(0.32 + fx.depth * 0.45, now, 0.02);
      fx.bandOut.connect(fx.echoDelay);
    } else if (fx.type === 'reverb') {
      fx.reverbGain.gain.setTargetAtTime(0.95, now, 0.02);
      fx.bandOut.connect(fx.reverbConvolver);
    } else if (fx.type === 'flanger') {
      fx.flangerLfo.frequency.setTargetAtTime(1 / Math.max(0.25, subSec * 4), now, 0.02);
      fx.bandOut.connect(fx.flangerDelay);
    } else if (fx.type === 'trans') {
      fx.transLfo.frequency.setTargetAtTime(1 / Math.max(0.04, subSec), now, 0.02);
      fx.bandOut.connect(fx.transGain);
    }

    fx.wetGain.gain.setTargetAtTime(fx.enabled ? fx.depth : 0, now, 0.02);
  }

  _updateBeatFxRouting() {
    if (!this.ctx || !this.beatFx.sumNode) return;
    const now = this.ctx.currentTime;
    const ch = this.beatFx.channel;
    const sendA = this.beatFx.enabled && (ch === 'A' || ch === 'MASTER') ? 1.0 : 0.0;
    const sendB = this.beatFx.enabled && (ch === 'B' || ch === 'MASTER') ? 1.0 : 0.0;
    this.decks.A.fxSendGain?.gain.setTargetAtTime(sendA, now, 0.015);
    this.decks.B.fxSendGain?.gain.setTargetAtTime(sendB, now, 0.015);
  }

  setBeatFx(partial) {
    Object.assign(this.beatFx, partial);
    if (this.ctx) {
      this._configureBeatFxParams();
      this._updateBeatFxRouting();
    }
  }

  async _initWorklets() {
    if (!this.ctx || !this.ctx.audioWorklet) return;
    try {
      await this.ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/dj-meter-processor.js`);
      this.workletLoaded = true;

      const masterWorklet = new AudioWorkletNode(this.ctx, 'dj-meter-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      masterWorklet.port.onmessage = (ev) => {
        this.masterMeter = ev.data;
      };

      this.masterLimiter.disconnect();
      this.masterLimiter.connect(masterWorklet);
      masterWorklet.connect(this.masterAnalyser);
      this.masterWorklet = masterWorklet;
    } catch {
      this.workletLoaded = false;
    }

    try {
      await this.ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/pitch-shifter-processor.js`);
      this.keyLockWorkletLoaded = true;
    } catch {
      this.keyLockWorkletLoaded = false;
    }
  }

  _applyOutputRoutingGraph() {
    if (!this.ctx || !this.masterAnalyser) return;
    try {
      this.masterAnalyser.disconnect(this.ctx.destination);
    } catch {}
    try {
      this.masterAnalyser.disconnect(this.masterMonoGain);
    } catch {}
    try {
      this.cueBusGain.disconnect(this.cueMonoGain);
    } catch {}
    try {
      this.splitMerger.disconnect(this.ctx.destination);
    } catch {}

    if (this.routingMode === 'splitMono') {
      this.masterAnalyser.connect(this.masterMonoGain);
      this.cueBusGain.connect(this.cueMonoGain);
      this.splitMerger.connect(this.ctx.destination);
    } else {
      this.masterAnalyser.connect(this.ctx.destination);
    }
  }

  async setAudioRouting(mode, deviceId = 'default') {
    await this.ensureContext();
    this.routingMode = mode;
    this.cueDeviceId = deviceId;
    this._applyOutputRoutingGraph();

    if (mode === 'separateDevice' && this.cueStreamDest) {
      if (!this.cueSinkAudioEl) {
        this.cueSinkAudioEl = new Audio();
        this.cueSinkAudioEl.srcObject = this.cueStreamDest.stream;
        this.cueSinkAudioEl.autoplay = true;
      }
      if (typeof this.cueSinkAudioEl.setSinkId === 'function' && deviceId) {
        await this.cueSinkAudioEl.setSinkId(deviceId);
      }
      await this.cueSinkAudioEl.play().catch(() => {});
    } else if (this.cueSinkAudioEl) {
      this.cueSinkAudioEl.pause();
    }
  }

  _dbToIsoGain(db) {
    if (db <= -59) return 0; // True -∞ dB digital silence
    return Math.pow(10, db / 20);
  }

  _ensureDeckGraph(deckId) {
    const deck = this.decks[deckId];
    if (!this.ctx || deck.initialized) return deck;

    const inputNode = this.ctx.createGain();
    inputNode.gain.value = 1.0;

    let keyLockNode = null;
    if (this.keyLockWorkletLoaded) {
      try {
        keyLockNode = new AudioWorkletNode(this.ctx, 'key-lock-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        keyLockNode.parameters.get('enabled').value = deck.keyLock || deck.keyShiftSemitones !== 0 ? 1 : 0;
        keyLockNode.parameters.get('pitchFactor').value =
          Math.pow(2, deck.keyShiftSemitones / 12) / deck.playbackRate;
      } catch {
        keyLockNode = null;
      }
    }

    const trimGain = this.ctx.createGain();
    trimGain.gain.value = this._dbToIsoGain(deck.trimDb);

    // -----------------------------------------------------------------------
    // 3-Band Parallel Linkwitz-Riley 4th-Order (LR4, 24 dB/oct) Isolator
    // -----------------------------------------------------------------------
    const makeLR4Filter = (type, freq, qVal) => {
      const f = this.ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = qVal;
      return f;
    };

    // LOW band (<=250Hz) + Allpass phase alignment at 2500Hz
    const lowLp1 = makeLR4Filter('lowpass', XO_LOW, LR4_Q_DB);
    const lowLp2 = makeLR4Filter('lowpass', XO_LOW, LR4_Q_DB);
    const lowAp = makeLR4Filter('allpass', XO_HIGH, LR4_Q_ALLPASS);
    const isoLowGain = this.ctx.createGain();
    isoLowGain.gain.value = this._dbToIsoGain(deck.eq.low);

    // MID band (250Hz..2500Hz)
    const midHp1 = makeLR4Filter('highpass', XO_LOW, LR4_Q_DB);
    const midHp2 = makeLR4Filter('highpass', XO_LOW, LR4_Q_DB);
    const midLp1 = makeLR4Filter('lowpass', XO_HIGH, LR4_Q_DB);
    const midLp2 = makeLR4Filter('lowpass', XO_HIGH, LR4_Q_DB);
    const isoMidGain = this.ctx.createGain();
    isoMidGain.gain.value = this._dbToIsoGain(deck.eq.mid);

    // HIGH band (>=2500Hz)
    const highHp1 = makeLR4Filter('highpass', XO_HIGH, LR4_Q_DB);
    const highHp2 = makeLR4Filter('highpass', XO_HIGH, LR4_Q_DB);
    const isoHighGain = this.ctx.createGain();
    isoHighGain.gain.value = this._dbToIsoGain(deck.eq.high);

    const isoSumNode = this.ctx.createGain();
    isoSumNode.gain.value = 1.0;

    if (keyLockNode) {
      inputNode.connect(keyLockNode);
      keyLockNode.connect(trimGain);
    } else {
      inputNode.connect(trimGain);
    }

    trimGain.connect(lowLp1);
    lowLp1.connect(lowLp2);
    lowLp2.connect(lowAp);
    lowAp.connect(isoLowGain);
    isoLowGain.connect(isoSumNode);

    trimGain.connect(midHp1);
    midHp1.connect(midHp2);
    midHp2.connect(midLp1);
    midLp1.connect(midLp2);
    midLp2.connect(isoMidGain);
    isoMidGain.connect(isoSumNode);

    trimGain.connect(highHp1);
    highHp1.connect(highHp2);
    highHp2.connect(isoHighGain);
    isoHighGain.connect(isoSumNode);

    // -----------------------------------------------------------------------
    // 6 Sound Color FX Rack (Filter, Space, Dub Echo, Crush, Sweep, Noise)
    // -----------------------------------------------------------------------
    const colorFilterNode = this.ctx.createBiquadFilter();
    colorFilterNode.type = 'allpass';

    const colorDryGain = this.ctx.createGain();
    colorDryGain.gain.value = 1.0;

    const colorDelayNode = this.ctx.createDelay(1.0);
    colorDelayNode.delayTime.value = 0.18;
    const colorFeedbackGain = this.ctx.createGain();
    colorFeedbackGain.gain.value = 0;
    const colorDampFilter = this.ctx.createBiquadFilter();
    colorDampFilter.type = 'lowpass';
    colorDampFilter.frequency.value = 4000;

    const colorShaperNode = this.ctx.createWaveShaper();
    const colorShaperGain = this.ctx.createGain();
    colorShaperGain.gain.value = 0;

    const colorNoiseSrc = this.ctx.createBufferSource();
    colorNoiseSrc.buffer = this.noiseBuffer;
    colorNoiseSrc.loop = true;
    colorNoiseSrc.start();
    const colorNoiseFilter = this.ctx.createBiquadFilter();
    colorNoiseFilter.type = 'bandpass';
    colorNoiseFilter.frequency.value = 1200;
    colorNoiseFilter.Q.value = 1.5;
    const colorNoiseGain = this.ctx.createGain();
    colorNoiseGain.gain.value = 0;

    const colorOutNode = this.ctx.createGain();
    colorOutNode.gain.value = 1.0;

    isoSumNode.connect(colorFilterNode);
    colorFilterNode.connect(colorDryGain);
    colorDryGain.connect(colorOutNode);

    // Space / Dub Echo parallel loop
    colorFilterNode.connect(colorDelayNode);
    colorDelayNode.connect(colorDampFilter);
    colorDampFilter.connect(colorFeedbackGain);
    colorFeedbackGain.connect(colorDelayNode);
    colorDampFilter.connect(colorOutNode);

    // Crush parallel shaper
    colorFilterNode.connect(colorShaperNode);
    colorShaperNode.connect(colorShaperGain);
    colorShaperGain.connect(colorOutNode);

    // Noise Color FX
    colorNoiseSrc.connect(colorNoiseFilter);
    colorNoiseFilter.connect(colorNoiseGain);
    colorNoiseGain.connect(colorOutNode);

    // Channel Volume Fader + PFL + Crossfader + Post-Fader Beat FX Send
    const channelGain = this.ctx.createGain();
    channelGain.gain.value = applyChannelFaderCurve(deck.volume, this.channelFaderCurve);

    const pflGain = this.ctx.createGain();
    pflGain.gain.value = deck.pflEnabled ? 1.0 : 0.0;

    const crossfadeGain = this.ctx.createGain();
    crossfadeGain.gain.value = 1.0;

    const fxSendGain = this.ctx.createGain();
    fxSendGain.gain.value = 0;

    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;

    colorOutNode.connect(channelGain);
    channelGain.connect(pflGain);
    pflGain.connect(this.cueBusGain);

    channelGain.connect(crossfadeGain);

    // Post-fader & post-crossfader send to Beat FX Bus
    crossfadeGain.connect(fxSendGain);
    fxSendGain.connect(this.beatFx.sumNode);

    let workletNode = null;
    if (this.workletLoaded) {
      try {
        workletNode = new AudioWorkletNode(this.ctx, 'dj-meter-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        workletNode.port.onmessage = (ev) => {
          deck.meter = ev.data;
        };
        crossfadeGain.connect(workletNode);
        workletNode.connect(analyser);
      } catch {
        crossfadeGain.connect(analyser);
      }
    } else {
      crossfadeGain.connect(analyser);
    }

    analyser.connect(this.masterGain);

    deck.inputNode = inputNode;
    deck.keyLockNode = keyLockNode;
    deck.trimGain = trimGain;
    deck.isoLowGain = isoLowGain;
    deck.isoMidGain = isoMidGain;
    deck.isoHighGain = isoHighGain;
    deck.isoSumNode = isoSumNode;
    deck.colorDryGain = colorDryGain;
    deck.colorFilterNode = colorFilterNode;
    deck.colorDelayNode = colorDelayNode;
    deck.colorFeedbackGain = colorFeedbackGain;
    deck.colorDampFilter = colorDampFilter;
    deck.colorShaperNode = colorShaperNode;
    deck.colorShaperGain = colorShaperGain;
    deck.colorNoiseGain = colorNoiseGain;
    deck.colorNoiseFilter = colorNoiseFilter;
    deck.colorOutNode = colorOutNode;
    deck.channelGain = channelGain;
    deck.pflGain = pflGain;
    deck.crossfadeGain = crossfadeGain;
    deck.fxSendGain = fxSendGain;
    deck.workletNode = workletNode;
    deck.analyser = analyser;
    deck.freqData = new Uint8Array(analyser.frequencyBinCount);
    deck.timeData = new Uint8Array(analyser.fftSize);
    deck.initialized = true;

    this._applyColorFx(deck);
    return deck;
  }

  _makeCrushCurve(amount) {
    const steps = Math.max(3, Math.round(32 - amount * 27));
    const n = 256;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = Math.round(x * steps) / steps;
    }
    return curve;
  }

  _applyColorFx(deck) {
    if (!this.ctx || !deck.initialized) return;
    const now = this.ctx.currentTime;
    const v = Math.max(-1, Math.min(1, deck.colorFxValue));
    const mag = Math.abs(v);
    const active = mag >= 0.03;

    // Reset auxiliary FX gains
    deck.colorDryGain.gain.setTargetAtTime(1.0, now, 0.015);
    deck.colorFeedbackGain.gain.setTargetAtTime(0, now, 0.015);
    deck.colorShaperGain.gain.setTargetAtTime(0, now, 0.015);
    deck.colorNoiseGain.gain.setTargetAtTime(0, now, 0.015);

    if (!active) {
      deck.colorFilterNode.type = 'allpass';
      deck.colorFilterNode.frequency.setTargetAtTime(1000, now, 0.015);
      deck.colorFilterNode.Q.setTargetAtTime(0.7, now, 0.015);
      return;
    }

    if (deck.colorFxType === 'filter' || deck.colorFxType === 'noise') {
      if (v < 0) {
        const freq = 18000 * Math.pow(140 / 18000, mag);
        deck.colorFilterNode.type = 'lowpass';
        deck.colorFilterNode.frequency.setTargetAtTime(freq, now, 0.015);
        deck.colorFilterNode.Q.setTargetAtTime(2.2, now, 0.015);
      } else {
        const freq = 30 * Math.pow(7500 / 30, mag);
        deck.colorFilterNode.type = 'highpass';
        deck.colorFilterNode.frequency.setTargetAtTime(freq, now, 0.015);
        deck.colorFilterNode.Q.setTargetAtTime(2.2, now, 0.015);
      }
      if (deck.colorFxType === 'noise') {
        const nFreq = v < 0 ? 900 * (1 - mag * 0.65) : 1200 + mag * 5500;
        deck.colorNoiseFilter.frequency.setTargetAtTime(nFreq, now, 0.015);
        deck.colorNoiseGain.gain.setTargetAtTime(mag * 0.42, now, 0.015);
      }
    } else if (deck.colorFxType === 'sweep') {
      const freq = v < 0 ? 4500 * Math.pow(180 / 4500, mag) : 350 * Math.pow(6500 / 350, mag);
      deck.colorFilterNode.type = 'bandpass';
      deck.colorFilterNode.frequency.setTargetAtTime(freq, now, 0.015);
      deck.colorFilterNode.Q.setTargetAtTime(2.8, now, 0.015);
    } else if (deck.colorFxType === 'space') {
      deck.colorFilterNode.type = v < 0 ? 'lowpass' : 'highpass';
      deck.colorFilterNode.frequency.setTargetAtTime(v < 0 ? 18000 * Math.pow(400 / 18000, mag) : 40 * Math.pow(3500 / 40, mag), now, 0.015);
      deck.colorDelayNode.delayTime.setTargetAtTime(0.085, now, 0.02);
      deck.colorDampFilter.frequency.setTargetAtTime(5500, now, 0.02);
      deck.colorFeedbackGain.gain.setTargetAtTime(0.25 + mag * 0.55, now, 0.02);
    } else if (deck.colorFxType === 'dubEcho') {
      const beatSec = 60 / Math.max(60, (deck.detectedBpm || 124) * (deck.playbackRate || 1));
      deck.colorFilterNode.type = v < 0 ? 'lowpass' : 'highpass';
      deck.colorFilterNode.frequency.setTargetAtTime(v < 0 ? 18000 * Math.pow(350 / 18000, mag) : 40 * Math.pow(2800 / 40, mag), now, 0.015);
      deck.colorDelayNode.delayTime.setTargetAtTime(Math.min(0.95, beatSec * 0.75), now, 0.02);
      deck.colorDampFilter.frequency.setTargetAtTime(2400, now, 0.02);
      deck.colorFeedbackGain.gain.setTargetAtTime(0.22 + mag * 0.52, now, 0.02);
    } else if (deck.colorFxType === 'crush') {
      deck.colorFilterNode.type = 'allpass';
      deck.colorShaperNode.curve = this._makeCrushCurve(mag);
      deck.colorDryGain.gain.setTargetAtTime(Math.max(0.15, 1 - mag * 0.85), now, 0.015);
      deck.colorShaperGain.gain.setTargetAtTime(mag * 0.9, now, 0.015);
    }
  }

  async loadArrayBuffer(deckId, arrayBuffer, onEnded = null) {
    const ctx = await this.ensureContext();
    const deck = this.decks[deckId];
    this._stopActiveSource(deck);

    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const { peaks, rms, rgbBands } = extractWaveformData(decoded, 280);
    const { bpm, firstBeatOffset } = estimateBPMAndBeatgrid(decoded);
    const { keyName, camelot } = detectMusicalKey(decoded);

    deck.buffer = decoded;
    deck.reversedBuffer = null;
    deck.stemBuffers = null;
    deck.stemStates = {
      vocals: { muted: false, solo: false },
      drums: { muted: false, solo: false },
      bass: { muted: false, solo: false },
      other: { muted: false, solo: false },
    };
    deck.duration = decoded.duration;
    deck.startTime = 0;
    deck.endTime = decoded.duration;
    deck.pausedAt = 0;
    deck.anchorBufferPos = 0;
    deck.isPlaying = false;
    deck.isReversed = false;
    deck.detectedBpm = bpm;
    deck.firstBeatOffset = firstBeatOffset;
    deck.musicalKey = keyName;
    deck.camelot = camelot;
    deck.onEnded = onEnded;

    return {
      duration: decoded.duration,
      sampleRate: decoded.sampleRate,
      channels: decoded.numberOfChannels,
      peaks,
      rms,
      rgbBands,
      bpm,
      firstBeatOffset,
      keyName,
      camelot,
    };
  }

  _getOrCreateReversedBuffer(deck) {
    if (deck.reversedBuffer) return deck.reversedBuffer;
    if (!deck.buffer || !this.ctx) return null;
    const src = deck.buffer;
    const rev = this.ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let ch = 0; ch < src.numberOfChannels; ch++) {
      const sData = src.getChannelData(ch);
      const rData = rev.getChannelData(ch);
      for (let i = 0, j = src.length - 1; i < src.length; i++, j--) {
        rData[i] = sData[j];
      }
    }
    deck.reversedBuffer = rev;
    return rev;
  }

  async loadStemBuffers(deckId, rawStemArrayBuffers) {
    const ctx = await this.ensureContext();
    const deck = this.decks[deckId];
    const decodedStems = {};
    for (const sName of STEM_NAMES) {
      if (rawStemArrayBuffers[sName]) {
        decodedStems[sName] = await ctx.decodeAudioData(rawStemArrayBuffers[sName].slice(0));
      }
    }
    deck.stemBuffers = decodedStems;
    if (deck.isPlaying) {
      await this.play(deckId, this.getCurrentTime(deckId));
    }
    return true;
  }

  setStemState(deckId, stemName, { muted, solo }) {
    const deck = this.decks[deckId];
    if (!deck.stemStates[stemName]) return;
    if (typeof muted === 'boolean') deck.stemStates[stemName].muted = muted;
    if (typeof solo === 'boolean') deck.stemStates[stemName].solo = solo;
    if (!deck.activeStemGains || !this.ctx) return;
    const anySolo = STEM_NAMES.some((s) => deck.stemStates[s].solo);
    const now = this.ctx.currentTime;
    for (const sName of STEM_NAMES) {
      const gNode = deck.activeStemGains[sName];
      if (!gNode) continue;
      const st = deck.stemStates[sName];
      const audible = anySolo ? st.solo && !st.muted : !st.muted;
      gNode.gain.setTargetAtTime(audible ? 1.0 : 0.0, now, 0.012);
    }
  }

  eject(deckId) {
    const deck = this.decks[deckId];
    this._stopActiveSource(deck);
    deck.buffer = null;
    deck.reversedBuffer = null;
    deck.stemBuffers = null;
    deck.duration = 0;
    deck.startTime = 0;
    deck.endTime = 0;
    deck.pausedAt = 0;
    deck.anchorBufferPos = 0;
    deck.isPlaying = false;
    deck.isReversed = false;
    deck.slipHolding = false;
    deck.meter = { ...EMPTY_METER };
  }

  _stopActiveSource(deck) {
    deck.sessionId += 1;
    if (deck.activeSources.length > 0) {
      const oldSources = deck.activeSources;
      const oldMicro = deck.sourceMicroGain;
      deck.activeSources = [];
      deck.sourceMicroGain = null;
      deck.activeStemGains = null;
      oldSources.forEach((s) => {
        s.onended = null;
      });
      try {
        if (this.ctx && oldMicro) {
          const now = this.ctx.currentTime;
          oldMicro.gain.cancelScheduledValues(now);
          oldMicro.gain.setValueAtTime(oldMicro.gain.value, now);
          oldMicro.gain.linearRampToValueAtTime(0.0001, now + 0.004);
          oldSources.forEach((s) => s.stop(now + 0.005));
        } else {
          oldSources.forEach((s) => s.stop());
        }
      } catch {}
      window.setTimeout(() => {
        try {
          oldSources.forEach((s) => s.disconnect());
          oldMicro?.disconnect();
        } catch {}
      }, 25);
    }
  }

  async play(deckId, explicitOffset = null) {
    const ctx = await this.ensureContext();
    const deck = this.decks[deckId];
    if (!deck.buffer || deck.duration <= 0) return false;

    const effStart = Math.max(0, Math.min(deck.duration - 0.05, deck.startTime));
    const effEnd = Math.max(effStart + 0.05, Math.min(deck.duration, deck.endTime || deck.duration));

    let offset = explicitOffset !== null ? explicitOffset : deck.pausedAt;
    if (explicitOffset === null && (offset < effStart - 0.02 || offset >= effEnd - 0.03)) {
      offset = effStart;
    }
    offset = Math.max(0, Math.min(deck.duration - 0.01, offset));
    if (deck.loopEnabled && offset >= effEnd - 0.01) offset = effStart;

    this._stopActiveSource(deck);

    const sessionId = deck.sessionId;
    const now = ctx.currentTime;

    const microGain = ctx.createGain();
    microGain.gain.setValueAtTime(0.001, now);
    microGain.gain.linearRampToValueAtTime(1.0, now + 0.003);
    microGain.connect(deck.inputNode);

    const sources = [];
    let stemGains = null;

    if (deck.isReversed) {
      const revBuf = this._getOrCreateReversedBuffer(deck);
      const src = ctx.createBufferSource();
      src.buffer = revBuf;
      src.playbackRate.setValueAtTime(deck.playbackRate, now);
      src.connect(microGain);
      const revOffset = Math.max(0, Math.min(deck.duration - 0.01, deck.duration - offset));
      src.start(now, revOffset);
      sources.push(src);
    } else if (deck.stemBuffers && STEM_NAMES.every((s) => deck.stemBuffers[s])) {
      stemGains = {};
      const anySolo = STEM_NAMES.some((s) => deck.stemStates[s].solo);
      for (const sName of STEM_NAMES) {
        const src = ctx.createBufferSource();
        src.buffer = deck.stemBuffers[sName];
        src.playbackRate.setValueAtTime(deck.playbackRate, now);
        const sg = ctx.createGain();
        const st = deck.stemStates[sName];
        sg.gain.setValueAtTime((anySolo ? st.solo && !st.muted : !st.muted) ? 1.0 : 0.0, now);
        src.connect(sg);
        sg.connect(microGain);
        if (deck.loopEnabled) {
          src.loop = true;
          src.loopStart = effStart;
          src.loopEnd = effEnd;
          src.start(now, offset);
        } else {
          src.start(now, offset, Math.max(0.01, effEnd - offset));
        }
        sources.push(src);
        stemGains[sName] = sg;
      }
    } else {
      const src = ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.playbackRate.setValueAtTime(deck.playbackRate, now);
      src.connect(microGain);
      if (deck.loopEnabled) {
        src.loop = true;
        src.loopStart = effStart;
        src.loopEnd = effEnd;
        src.start(now, offset);
      } else {
        src.start(now, offset, Math.max(0.01, effEnd - offset));
      }
      sources.push(src);
    }

    deck.activeSources = sources;
    deck.sourceMicroGain = microGain;
    deck.activeStemGains = stemGains;
    deck.isPlaying = true;
    deck.anchorBufferPos = offset;
    deck.anchorCtxTime = now;
    deck.pausedAt = offset;

    sources[0].onended = () => {
      if (deck.sessionId !== sessionId) return;
      deck.isPlaying = false;
      deck.activeSources = [];
      deck.sourceMicroGain = null;
      deck.activeStemGains = null;
      deck.pausedAt = effEnd;
      deck.anchorBufferPos = effEnd;
      deck.onEnded?.(effEnd);
    };

    return true;
  }

  pause(deckId, withBrake = null) {
    const deck = this.decks[deckId];
    if (!deck.isPlaying) return deck.pausedAt;
    const useBrake = withBrake !== null ? withBrake : deck.vinylBrake;

    if (useBrake && this.ctx && deck.activeSources.length > 0) {
      const now = this.ctx.currentTime;
      const brakeDur = 0.4;
      const capturedPos = this.getCurrentTime(deckId);
      deck.activeSources.forEach((src) => {
        try {
          src.playbackRate.cancelScheduledValues(now);
          src.playbackRate.setValueAtTime(Math.max(0.1, deck.playbackRate), now);
          src.playbackRate.exponentialRampToValueAtTime(0.05, now + brakeDur);
        } catch {}
      });
      const brakeSession = deck.sessionId;
      window.setTimeout(() => {
        if (deck.sessionId !== brakeSession || !deck.isPlaying) return;
        this._stopActiveSource(deck);
        deck.isPlaying = false;
        const finalPos = Math.min(deck.duration, capturedPos + brakeDur * deck.playbackRate * 0.4);
        deck.pausedAt = finalPos;
        deck.anchorBufferPos = finalPos;
      }, brakeDur * 1000);
      return capturedPos;
    }

    const pos = this.getCurrentTime(deckId);
    this._stopActiveSource(deck);
    deck.isPlaying = false;
    deck.pausedAt = pos;
    deck.anchorBufferPos = pos;
    return pos;
  }

  seek(deckId, targetSec, forcePlay = false) {
    const deck = this.decks[deckId];
    if (!deck.buffer) return 0;
    const clamped = Math.max(0, Math.min(deck.duration - 0.005, targetSec));
    deck.pausedAt = clamped;
    deck.anchorBufferPos = clamped;
    if (deck.isPlaying || forcePlay) {
      this.play(deckId, clamped);
    }
    return clamped;
  }

  // Quantize helper
  quantizeTime(deckId, rawTime) {
    if (!this.quantizeEnabled) return rawTime;
    const deck = this.decks[deckId];
    if (!deck.buffer || deck.detectedBpm <= 0) return rawTime;
    const beatDur = 60 / deck.detectedBpm;
    const stepDur = beatDur * this.quantizeGridBeats;
    const steps = Math.round((rawTime - deck.firstBeatOffset) / stepDur);
    return Math.max(0, Math.min(deck.duration - 0.05, deck.firstBeatOffset + steps * stepDur));
  }

  triggerHotCue(deckId, cueTime) {
    const target = this.quantizeTime(deckId, cueTime);
    return this.seek(deckId, target, true);
  }

  beatJump(deckId, beats) {
    const deck = this.decks[deckId];
    if (!deck.buffer || deck.detectedBpm <= 0) return 0;
    const beatDur = 60 / deck.detectedBpm;
    const cur = this.getCurrentTime(deckId);
    const target = Math.max(0, Math.min(deck.duration - 0.05, cur + beats * beatDur));
    return this.seek(deckId, target, deck.isPlaying);
  }

  setAutoBeatLoop(deckId, beats) {
    const deck = this.decks[deckId];
    if (!deck.buffer || deck.detectedBpm <= 0) return null;
    const beatDur = 60 / deck.detectedBpm;
    const cur = this.getCurrentTime(deckId);
    const s = this.quantizeTime(deckId, cur);
    const e = Math.min(deck.duration, s + beats * beatDur);
    deck.loopEnabled = true;
    this.setTrimRegion(deckId, s, e);
    return { startTime: s, endTime: e };
  }

  // -------------------------------------------------------------------------
  // Slip Mode (Shadow Playhead) + Slip Loop Roll + Slip Reverse
  // -------------------------------------------------------------------------
  setSlipMode(deckId, enabled) {
    this.decks[deckId].slipEnabled = Boolean(enabled);
  }

  beginSlipHold(deckId) {
    const deck = this.decks[deckId];
    if (!deck.buffer || !this.ctx) return;
    deck.slipHolding = true;
    deck.slipAnchorPos = this.getCurrentTime(deckId);
    deck.slipAnchorCtxTime = this.ctx.currentTime;
  }

  getShadowTime(deckId) {
    const deck = this.decks[deckId];
    if (!deck.slipHolding || !this.ctx || !deck.isPlaying) return null;
    const elapsed = (this.ctx.currentTime - deck.slipAnchorCtxTime) * deck.playbackRate;
    return Math.max(0, Math.min(deck.duration - 0.01, deck.slipAnchorPos + elapsed));
  }

  endSlipHold(deckId) {
    const deck = this.decks[deckId];
    if (!deck.slipHolding) return null;
    const target = this.getShadowTime(deckId);
    deck.slipHolding = false;
    deck.isReversed = false;
    if (target !== null && deck.isPlaying) {
      this.play(deckId, target);
    }
    return target;
  }

  startSlipReverse(deckId) {
    const deck = this.decks[deckId];
    if (!deck.buffer || !deck.isPlaying) return;
    this.beginSlipHold(deckId);
    const cur = this.getCurrentTime(deckId);
    deck.isReversed = true;
    this.play(deckId, cur);
  }

  stopSlipReverse(deckId) {
    const deck = this.decks[deckId];
    if (!deck.isReversed) return null;
    return this.endSlipHold(deckId);
  }

  getCurrentTime(deckId) {
    const deck = this.decks[deckId];
    if (!deck.buffer || deck.duration <= 0) return 0;
    if (!deck.isPlaying || !this.ctx) {
      return Math.max(0, Math.min(deck.duration, deck.pausedAt));
    }

    const elapsedBuffer = (this.ctx.currentTime - deck.anchorCtxTime) * deck.playbackRate;
    if (deck.isReversed) {
      return Math.max(0, Math.min(deck.duration, deck.anchorBufferPos - elapsedBuffer));
    }

    let pos = deck.anchorBufferPos + elapsedBuffer;
    const effStart = Math.max(0, deck.startTime);
    const effEnd = Math.min(deck.duration, deck.endTime || deck.duration);
    const loopLen = effEnd - effStart;

    if (deck.loopEnabled && loopLen > 0.05) {
      if (pos >= effEnd) {
        pos = effStart + ((pos - effStart) % loopLen);
      }
    } else if (pos > effEnd) {
      pos = effEnd;
    }

    return Math.max(0, Math.min(deck.duration, pos));
  }

  _syncRateAndPitchNodes(deck) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const effectiveRate = Math.max(0.4, Math.min(2.2, deck.playbackRate * (1 + deck.pitchBend)));
    if (deck.isPlaying && deck.activeSources.length > 0) {
      deck.anchorBufferPos = this.getCurrentTime(deck.id);
      deck.anchorCtxTime = now;
      deck.activeSources.forEach((src) => {
        src.playbackRate.setTargetAtTime(effectiveRate, now, 0.01);
      });
    }
    if (deck.keyLockNode) {
      const enabled = deck.keyLock || deck.keyShiftSemitones !== 0 ? 1 : 0;
      const factor = Math.pow(2, deck.keyShiftSemitones / 12) / effectiveRate;
      deck.keyLockNode.parameters.get('enabled').setValueAtTime(enabled, now);
      deck.keyLockNode.parameters.get('pitchFactor').setTargetAtTime(factor, now, 0.01);
    }
  }

  setPlaybackRate(deckId, rate) {
    const clamped = Math.max(0.5, Math.min(2.0, rate));
    const deck = this.decks[deckId];
    if (deck.isPlaying && this.ctx && deck.activeSources.length > 0) {
      deck.anchorBufferPos = this.getCurrentTime(deckId);
      deck.anchorCtxTime = this.ctx.currentTime;
    }
    deck.playbackRate = clamped;
    this._syncRateAndPitchNodes(deck);
    this._configureBeatFxParams();
  }

  setPitchBend(deckId, bendRatio) {
    const deck = this.decks[deckId];
    deck.pitchBend = Math.max(-0.08, Math.min(0.08, bendRatio));
    this._syncRateAndPitchNodes(deck);
  }

  setKeyLock(deckId, enabled) {
    const deck = this.decks[deckId];
    deck.keyLock = Boolean(enabled);
    this._syncRateAndPitchNodes(deck);
  }

  setKeyShift(deckId, semitones) {
    const deck = this.decks[deckId];
    deck.keyShiftSemitones = Math.max(-6, Math.min(6, Math.round(semitones)));
    this._syncRateAndPitchNodes(deck);
  }

  setVinylBrake(deckId, enabled) {
    this.decks[deckId].vinylBrake = Boolean(enabled);
  }

  syncPhaseAndTempo(deckId, otherDeckId) {
    const deck = this.decks[deckId];
    const other = this.decks[otherDeckId];
    if (!deck.buffer || !other.buffer || deck.detectedBpm <= 0 || other.detectedBpm <= 0) return null;

    const targetBpm = other.detectedBpm * other.playbackRate;
    let ratio = targetBpm / deck.detectedBpm;
    if (ratio < 0.65) ratio *= 2;
    else if (ratio > 1.65) ratio /= 2;
    ratio = Math.max(0.5, Math.min(2.0, Number(ratio.toFixed(3))));
    this.setPlaybackRate(deckId, ratio);

    const otherPos = this.getCurrentTime(otherDeckId);
    const otherBeatDur = 60 / other.detectedBpm;
    const otherPhase = (((otherPos - other.firstBeatOffset) / otherBeatDur) % 1 + 1) % 1;

    const myPos = this.getCurrentTime(deckId);
    const myBeatDur = 60 / deck.detectedBpm;
    const myPhase = (((myPos - deck.firstBeatOffset) / myBeatDur) % 1 + 1) % 1;

    let phaseDelta = otherPhase - myPhase;
    if (phaseDelta > 0.5) phaseDelta -= 1;
    if (phaseDelta < -0.5) phaseDelta += 1;

    const alignedPos = Math.max(0, Math.min(deck.duration - 0.05, myPos + phaseDelta * myBeatDur));
    this.seek(deckId, alignedPos, false);
    return { rate: ratio, alignedPos };
  }

  setTrimRegion(deckId, startTime, endTime) {
    const deck = this.decks[deckId];
    if (!deck.buffer) return;
    const s = Math.max(0, Math.min(deck.duration - 0.1, startTime));
    const e = Math.max(s + 0.1, Math.min(deck.duration, endTime));
    deck.startTime = s;
    deck.endTime = e;

    if (deck.isPlaying && deck.activeSources.length > 0 && this.ctx && !deck.isReversed) {
      const current = this.getCurrentTime(deckId);
      if (deck.loopEnabled) {
        deck.activeSources.forEach((src) => {
          src.loopStart = s;
          src.loopEnd = e;
        });
        if (current < s || current >= e) this.play(deckId, s);
        else {
          deck.anchorBufferPos = current;
          deck.anchorCtxTime = this.ctx.currentTime;
        }
      } else if (current >= e) {
        this.pause(deckId);
        deck.pausedAt = e;
      } else {
        this.play(deckId, Math.max(s, current));
      }
    }
  }

  setLoop(deckId, enabled) {
    const deck = this.decks[deckId];
    deck.loopEnabled = Boolean(enabled);
    if (deck.isPlaying && deck.buffer) {
      const pos = this.getCurrentTime(deckId);
      const targetPos =
        deck.loopEnabled && (pos < deck.startTime || pos >= deck.endTime) ? deck.startTime : pos;
      this.play(deckId, targetPos);
    }
  }

  setTrimGain(deckId, db) {
    const clamped = Math.max(-60, Math.min(9, db));
    const deck = this.decks[deckId];
    deck.trimDb = clamped;
    if (this.ctx && deck.trimGain) {
      deck.trimGain.gain.setTargetAtTime(this._dbToIsoGain(clamped), this.ctx.currentTime, 0.012);
    }
  }

  setEQ(deckId, band, gainDb) {
    const clamped = Math.max(-60, Math.min(12, gainDb));
    const deck = this.decks[deckId];
    deck.eq[band] = clamped;
    if (!this.ctx || !deck.initialized) return;

    const targetGain = this._dbToIsoGain(clamped);
    const node =
      band === 'low' ? deck.isoLowGain : band === 'mid' ? deck.isoMidGain : deck.isoHighGain;
    node?.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.012);
  }

  setColorFx(deckId, type, value) {
    const deck = this.decks[deckId];
    if (type) deck.colorFxType = type;
    if (typeof value === 'number') deck.colorFxValue = Math.max(-1, Math.min(1, value));
    this._applyColorFx(deck);
  }

  setPFL(deckId, enabled) {
    const deck = this.decks[deckId];
    deck.pflEnabled = Boolean(enabled);
    if (deck.pflGain && this.ctx) {
      deck.pflGain.gain.setTargetAtTime(deck.pflEnabled ? 1.0 : 0.0, this.ctx.currentTime, 0.012);
    }
  }

  setVolume(deckId, volume) {
    const clamped = Math.max(0, Math.min(1, volume));
    const deck = this.decks[deckId];
    deck.volume = clamped;
    if (this.ctx && deck.channelGain) {
      const shaped = applyChannelFaderCurve(clamped, this.channelFaderCurve);
      deck.channelGain.gain.setTargetAtTime(shaped, this.ctx.currentTime, 0.012);
    }
  }

  setChannelFaderCurve(curve) {
    this.channelFaderCurve = curve;
    this.setVolume('A', this.decks.A.volume);
    this.setVolume('B', this.decks.B.volume);
  }

  setCrossfaderAssign(deckId, assign) {
    this.decks[deckId].xfadeAssign = assign; // 'A' | 'THRU' | 'B'
    this._applyCrossfaderToGraph();
  }

  setCrossfader(value, curve = this.crossfadeCurve) {
    this.crossfader = Math.max(-1, Math.min(1, value));
    this.crossfadeCurve = curve;
    this._applyCrossfaderToGraph();
  }

  _applyCrossfaderToGraph() {
    if (!this.ctx) return;
    const { gainA, gainB } = computeCrossfadeGains(this.crossfader, this.crossfadeCurve);
    const now = this.ctx.currentTime;

    for (const id of ['A', 'B']) {
      const deck = this.decks[id];
      const g =
        deck.xfadeAssign === 'THRU'
          ? 1.0
          : deck.xfadeAssign === 'A'
            ? gainA
            : gainB;
      deck.crossfadeGain?.gain.setTargetAtTime(g, now, 0.012);
    }
  }

  setMasterVolume(vol) {
    const clamped = Math.max(0, Math.min(1, vol));
    this.masterVolume = clamped;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.012);
    }
  }

  async startRecording() {
    await this.ensureContext();
    if (!this.recStreamDest || typeof MediaRecorder === 'undefined') {
      throw new Error('MediaRecorder tidak didukung di browser ini.');
    }
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    this.recChunks = [];
    this.mediaRecorder = mimeType
      ? new MediaRecorder(this.recStreamDest.stream, { mimeType })
      : new MediaRecorder(this.recStreamDest.stream);
    this.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.recChunks.push(ev.data);
    };
    this.mediaRecorder.start(250);
    this.isRecording = true;
    this.recStartTime = performance.now();
    return true;
  }

  stopRecording() {
    return new Promise((resolve) => {
      if (!this.mediaRecorder || !this.isRecording) {
        resolve(null);
        return;
      }
      const rec = this.mediaRecorder;
      const mimeType = rec.mimeType || 'audio/webm';
      const durationSec = (performance.now() - this.recStartTime) / 1000;
      rec.onstop = () => {
        const blob = new Blob(this.recChunks, { type: mimeType });
        const url = URL.createObjectURL(blob);
        const ext = mimeType.includes('ogg') ? 'ogg' : 'webm';
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        this.recChunks = [];
        this.isRecording = false;
        resolve({ blob, url, filename: `neondeck-mix-${stamp}.${ext}`, durationSec });
      };
      rec.stop();
    });
  }

  getMeter(target = 'master') {
    if (target === 'master') {
      if (this.workletLoaded && this.masterWorklet) return this.masterMeter;
      return this._fallbackAnalyserMeter(this.masterAnalyser, this.masterTimeData);
    }
    const deck = this.decks[target];
    if (!deck) return EMPTY_METER;
    if (this.workletLoaded && deck.workletNode) return deck.meter;
    return this._fallbackAnalyserMeter(deck.analyser, deck.timeData);
  }

  _fallbackAnalyserMeter(analyser, buf) {
    if (!analyser || !buf) return EMPTY_METER;
    analyser.getByteTimeDomainData(buf);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sumSq += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    const rms = Math.min(1, Math.sqrt(sumSq / buf.length) * 2.2);
    return { rmsL: rms, rmsR: rms, peakL: peak, peakR: peak, clipped: peak >= 0.99 };
  }

  getFrequencyData(target = 'master') {
    if (target === 'master') {
      if (!this.masterAnalyser) return this.masterFreqData;
      this.masterAnalyser.getByteFrequencyData(this.masterFreqData);
      return this.masterFreqData;
    }
    const deck = this.decks[target];
    if (!deck?.analyser) return deck?.freqData || new Uint8Array(64);
    deck.analyser.getByteFrequencyData(deck.freqData);
    return deck.freqData;
  }
}

export const djAudioEngine = new ProDJAudioEngine();

export function extractWaveformData(audioBuffer, numBars = 280) {
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
  const sr = audioBuffer.sampleRate || 44100;
  const blockSize = Math.max(1, Math.floor(ch0.length / numBars));

  const peaks = new Array(numBars);
  const rms = new Array(numBars);
  const bassArr = new Array(numBars);
  const midArr = new Array(numBars);
  const highArr = new Array(numBars);

  let maxPeak = 0.001;
  const alphaLow = Math.min(0.5, (2 * Math.PI * 260) / sr);
  const alphaHigh = Math.min(0.85, (2 * Math.PI * 2800) / sr);

  for (let i = 0; i < numBars; i++) {
    const start = i * blockSize;
    const end = Math.min(start + blockSize, ch0.length);
    const step = Math.max(1, Math.floor((end - start) / 96));

    let localPeak = 0;
    let sumSq = 0;
    let sumBass = 0;
    let sumMid = 0;
    let sumHigh = 0;
    let count = 0;
    let lp = 0;
    let hpState = 0;
    let prevSample = 0;

    for (let j = start; j < end; j += step) {
      const s = (ch0[j] + ch1[j]) * 0.5;
      const absS = Math.abs(s);
      if (absS > localPeak) localPeak = absS;
      sumSq += s * s;

      lp += alphaLow * (s - lp);
      hpState = alphaHigh * (hpState + s - prevSample);
      prevSample = s;
      const midSample = s - lp - hpState * 0.7;

      sumBass += lp * lp;
      sumHigh += hpState * hpState;
      sumMid += midSample * midSample;
      count++;
    }

    peaks[i] = localPeak;
    rms[i] = count > 0 ? Math.sqrt(sumSq / count) : 0;
    bassArr[i] = count > 0 ? Math.sqrt(sumBass / count) : 0;
    midArr[i] = count > 0 ? Math.sqrt(sumMid / count) : 0;
    highArr[i] = count > 0 ? Math.sqrt(sumHigh / count) : 0;

    if (localPeak > maxPeak) maxPeak = localPeak;
  }

  const norm = (val, boost = 1) => Math.max(0.05, Math.min(1, (val / maxPeak) * boost));
  const rgbBands = peaks.map((_, i) => ({
    bass: norm(bassArr[i], 1.65),
    mid: norm(midArr[i], 1.85),
    high: norm(highArr[i], 2.2),
  }));

  return {
    peaks: peaks.map((p) => Math.max(0.06, Math.min(1, p / maxPeak))),
    rms: rms.map((r) => Math.max(0.04, Math.min(1, (r / maxPeak) * 1.2))),
    rgbBands,
  };
}

export function estimateBPMAndBeatgrid(audioBuffer) {
  try {
    const sr = audioBuffer.sampleRate;
    const data = audioBuffer.getChannelData(0);
    const maxSamples = Math.min(data.length, sr * 45);
    const hop = Math.floor(sr / 100);
    const numFrames = Math.floor(maxSamples / hop);
    if (numFrames < 200) return { bpm: 124, firstBeatOffset: 0 };

    const flux = new Float32Array(numFrames);
    let prevEnergy = 0;
    for (let f = 0; f < numFrames; f++) {
      let sum = 0;
      const offset = f * hop;
      for (let k = 0; k < hop; k += 4) {
        const s = data[offset + k];
        sum += s * s;
      }
      const energy = Math.sqrt(sum / (hop / 4));
      flux[f] = Math.max(0, energy - prevEnergy);
      prevEnergy = energy;
    }

    const minLag = Math.floor((60 / 165) * 100);
    const maxLag = Math.ceil((60 / 75) * 100);
    let bestLag = 48;
    let bestScore = -1;

    for (let lag = minLag; lag <= maxLag; lag++) {
      let corr = 0;
      for (let i = 0; i < numFrames - lag; i++) corr += flux[i] * flux[i + lag];
      const bpmCand = 6000 / lag;
      const weight = bpmCand >= 112 && bpmCand <= 140 ? 1.08 : 1.0;
      if (corr * weight > bestScore) {
        bestScore = corr * weight;
        bestLag = lag;
      }
    }

    let bestPhaseFrame = 0;
    let bestPhaseEnergy = -1;
    const beatsToScan = Math.min(16, Math.floor(numFrames / bestLag));
    for (let phase = 0; phase < bestLag; phase++) {
      let energySum = 0;
      for (let b = 0; b < beatsToScan; b++) {
        const idx = phase + b * bestLag;
        if (idx < numFrames) energySum += flux[idx];
      }
      if (energySum > bestPhaseEnergy) {
        bestPhaseEnergy = energySum;
        bestPhaseFrame = phase;
      }
    }

    return {
      bpm: Math.round((6000 / bestLag) * 10) / 10,
      firstBeatOffset: Number(((bestPhaseFrame * hop) / sr).toFixed(4)),
    };
  } catch {
    return { bpm: 124, firstBeatOffset: 0 };
  }
}

export function generateDemoTrackArrayBuffer(variant = 'A') {
  const sampleRate = 44100;
  const bpm = variant === 'A' ? 124 : 128;
  const beatDur = 60 / bpm;
  const duration = 32 * beatDur;
  const numSamples = Math.floor(sampleRate * duration);

  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);

  let rng = variant === 'A' ? 4242 : 9090;
  const noise = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return (rng / 4294967296) * 2 - 1;
  };

  const bassA = [55.0, 55.0, 65.41, 73.42, 55.0, 55.0, 82.41, 73.42];
  const arpB = [220.0, 261.63, 329.63, 392.0, 440.0, 392.0, 329.63, 293.66];

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPos = t / beatDur;
    const beatIdx = Math.floor(beatPos);
    const beatFrac = beatPos - beatIdx;
    const stepPos = beatPos * 4;
    const stepIdx = Math.floor(stepPos);
    const stepFrac = stepPos - stepIdx;
    const barIdx = Math.floor(beatIdx / 4);

    let sL = 0;
    let sR = 0;

    if (variant === 'A') {
      const kick =
        Math.sin(2 * Math.PI * (45 + 120 * Math.exp(-beatFrac * 30)) * (beatFrac * beatDur)) *
        Math.exp(-beatFrac * 11) *
        0.62;
      const sidechain = Math.min(1, beatFrac * 3.8);
      const bFreq = bassA[barIdx % bassA.length] * (stepIdx % 8 === 6 ? 2 : 1);
      const bass =
        (Math.sin(2 * Math.PI * bFreq * t) * 0.65 +
          Math.sin(4 * Math.PI * bFreq * t) * 0.28 +
          Math.sin(6 * Math.PI * bFreq * t) * 0.12) *
        Math.exp(-stepFrac * 4.0) *
        sidechain *
        0.38;
      const hat = noise() * Math.exp(-((beatPos + 0.5) % 1) * 28) * 0.15;
      const clap = beatIdx % 2 === 1 ? noise() * Math.exp(-beatFrac * 18) * 0.22 : 0;
      const shimmer = barIdx >= 6 ? Math.sin(2 * Math.PI * (440 + (t % 4) * 90) * t) * 0.11 : 0;
      sL = kick + bass + hat * 0.85 + clap + shimmer;
      sR = kick + bass + hat * 1.15 + clap - shimmer * 0.7;
    } else {
      const kick =
        Math.sin(2 * Math.PI * (52 + 135 * Math.exp(-beatFrac * 34)) * (beatFrac * beatDur)) *
        Math.exp(-beatFrac * 14) *
        0.5;
      const noteFreq = arpB[stepIdx % arpB.length] * (barIdx >= 4 ? 1.5 : 1);
      const arp =
        (Math.sin(2 * Math.PI * noteFreq * t) * 0.55 +
          Math.sin(4 * Math.PI * noteFreq * t) * 0.25 +
          Math.sin(2 * Math.PI * noteFreq * 1.006 * t) * 0.2) *
        Math.exp(-stepFrac * 7.2) *
        0.35;
      const pan = stepIdx % 2 === 0 ? 0.76 : 0.24;
      const shaker = noise() * Math.exp(-stepFrac * 22) * (stepIdx % 2 === 1 ? 0.16 : 0.06);
      const sub = Math.sin(2 * Math.PI * 110 * t) * Math.exp(-beatFrac * 5.2) * 0.24;
      sL = kick + sub + arp * pan + shaker * 1.1;
      sR = kick + sub + arp * (1 - pan) + shaker * 0.8;
    }

    left[i] = Math.tanh(sL * 1.1) * 0.86;
    right[i] = Math.tanh(sR * 1.1) * 0.86;
  }

  return {
    arrayBuffer: encodeWavStereo(left, right, sampleRate),
    title:
      variant === 'A'
        ? 'DEMO A — Deep Cyber House (124 BPM)'
        : 'DEMO B — Neon Techno Arp (128 BPM)',
    artist: 'NEONDECK Internal Synth',
    bpm,
    keyName: 'Am',
    camelot: '8A',
    duration,
  };
}

function encodeWavStereo(left, right, sampleRate) {
  const numChannels = 2;
  const numFrames = left.length;
  const dataSize = numFrames * numChannels * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    offset += 2;
    view.setInt16(offset, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

export function formatTime(seconds, showTenths = true) {
  if (!Number.isFinite(seconds) || seconds < 0) return showTenths ? '00:00.0' : '00:00';
  const totalTenths = Math.floor(seconds * 10);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  const base = hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  return showTenths ? `${base}.${tenths}` : base;
}
