/**
 * NEONDECK PRO v3.0 — WebMIDI Controller & MIDI Learn Manager
 * Supports CC knobs/faders and Note On/Off pads with localStorage persistence.
 * Fails gracefully when WebMIDI API or hardware controllers are unavailable.
 */

const STORAGE_KEY = 'neondeck_midi_mappings_v3';

class MidiManager {
  constructor() {
    this.access = null;
    this.supported = typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
    this.connected = false;
    this.devices = [];
    this.learningTarget = null; // { controlId, label }
    this.mappings = this._loadMappings(); // { [midiKey]: { controlId, label, type } }
    this.handlers = new Map(); // controlId -> callback(normalizedValue 0..1, isNote)
    this.listeners = new Set(); // UI state subscribers
  }

  _loadMappings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  _saveMappings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.mappings));
    } catch {
      // ignore storage quota errors
    }
  }

  subscribe(listener) {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => this.listeners.delete(listener);
  }

  _notify() {
    const status = this.getStatus();
    this.listeners.forEach((fn) => fn(status));
  }

  getStatus() {
    return {
      supported: this.supported,
      connected: this.connected,
      devices: this.devices,
      learningTarget: this.learningTarget,
      mappingCount: Object.keys(this.mappings).length,
      mappings: this.mappings,
    };
  }

  async init() {
    if (!this.supported) {
      this._notify();
      return { ok: false, reason: 'Browser tidak mendukung WebMIDI API (gunakan Chrome/Edge).' };
    }

    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this._bindInputs();
      this.access.onstatechange = () => this._bindInputs();
      this.connected = true;
      this._notify();
      return { ok: true, devices: this.devices };
    } catch (err) {
      this.connected = false;
      this._notify();
      return { ok: false, reason: err?.message || 'Izin akses MIDI ditolak.' };
    }
  }

  _bindInputs() {
    if (!this.access) return;
    const list = [];
    for (const input of this.access.inputs.values()) {
      list.push({ id: input.id, name: input.name || 'MIDI Device', manufacturer: input.manufacturer || '' });
      input.onmidimessage = (ev) => this._onMidiMessage(ev);
    }
    this.devices = list;
    this._notify();
  }

  _onMidiMessage(event) {
    const [status, data1, data2 = 0] = event.data || [];
    if (status === undefined) return;

    const cmd = status & 0xf0;
    const ch = status & 0x0f;

    let midiKey = null;
    let normVal = 0;
    let isNote = false;

    if (cmd === 0xb0) {
      // Control Change (Faders / Knobs)
      midiKey = `cc:${ch}:${data1}`;
      normVal = data2 / 127;
    } else if (cmd === 0x90 && data2 > 0) {
      // Note On (Buttons / Pads)
      midiKey = `note:${ch}:${data1}`;
      normVal = 1;
      isNote = true;
    } else {
      return;
    }

    // Active MIDI Learn capture
    if (this.learningTarget) {
      const { controlId, label } = this.learningTarget;
      // Remove any previous key bound to this controlId
      for (const [k, v] of Object.entries(this.mappings)) {
        if (v.controlId === controlId) delete this.mappings[k];
      }
      this.mappings[midiKey] = { controlId, label, type: isNote ? 'note' : 'cc' };
      this.learningTarget = null;
      this._saveMappings();
      this._notify();
      return;
    }

    const mapped = this.mappings[midiKey];
    if (mapped) {
      const handler = this.handlers.get(mapped.controlId);
      if (handler) handler(normVal, isNote);
    }
  }

  registerHandler(controlId, handler) {
    this.handlers.set(controlId, handler);
    return () => {
      if (this.handlers.get(controlId) === handler) {
        this.handlers.delete(controlId);
      }
    };
  }

  startLearn(controlId, label) {
    if (!this.connected && this.supported) {
      this.init();
    }
    this.learningTarget = { controlId, label };
    this._notify();
  }

  cancelLearn() {
    this.learningTarget = null;
    this._notify();
  }

  clearAllMappings() {
    this.mappings = {};
    this.learningTarget = null;
    this._saveMappings();
    this._notify();
  }

  isMapped(controlId) {
    return Object.values(this.mappings).some((m) => m.controlId === controlId);
  }
}

export const midiManager = new MidiManager();
