export type AmbientPreset = 'off' | 'rain' | 'vinyl' | 'night';

class AmbientSoundMixer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private extraTimer: ReturnType<typeof setInterval> | null = null;
  private currentPreset: AmbientPreset = 'off';
  private volume = 0.25;
  private listeners = new Set<() => void>();

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  getPreset(): AmbientPreset {
    return this.currentPreset;
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(val: number) {
    this.volume = Math.max(0, Math.min(1, val));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume * 0.45, this.ctx.currentTime, 0.05);
    }
    this.notify();
  }

  stop() {
    if (this.extraTimer) {
      clearInterval(this.extraTimer);
      this.extraTimer = null;
    }
    try {
      this.sourceNode?.stop();
      this.sourceNode?.disconnect();
    } catch {}
    this.sourceNode = null;
    this.currentPreset = 'off';
    this.notify();
  }

  async setPreset(preset: AmbientPreset) {
    if (preset === this.currentPreset) {
      if (preset !== 'off') this.stop();
      return;
    }
    this.stop();
    if (preset === 'off') return;

    try {
      if (!this.ctx) {
        this.ctx = new AudioContext();
      }
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }

      const ctx = this.ctx;
      const master = ctx.createGain();
      master.gain.value = this.volume * 0.45;
      master.connect(ctx.destination);
      this.masterGain = master;

      const bufferSize = ctx.sampleRate * 3;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const output = noiseBuffer.getChannelData(0);

      if (preset === 'rain') {
        // Pink-ish rain noise
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99765 * b0 + white * 0.099046;
          b1 = 0.96300 * b1 + white * 0.2965164;
          b2 = 0.57000 * b2 + white * 1.0526913;
          output[i] = (b0 + b1 + b2 + white * 0.1848) * 0.12;
        }
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        src.loop = true;

        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 1800;

        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 260;

        src.connect(hp);
        hp.connect(lp);
        lp.connect(master);
        src.start();
        this.sourceNode = src;
      } else if (preset === 'vinyl') {
        // Warm low hum + subtle vinyl crackle pops
        let lastOut = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          lastOut = (lastOut + 0.02 * white) / 1.02;
          const crackle = Math.random() < 0.0012 ? (Math.random() * 2 - 1) * 0.55 : 0;
          output[i] = lastOut * 0.75 + crackle;
        }
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        src.loop = true;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 950;
        bp.Q.value = 0.6;

        src.connect(bp);
        bp.connect(master);
        src.start();
        this.sourceNode = src;
      } else if (preset === 'night') {
        // Soft night wind brown noise + gentle cricket chirps
        let lastOut = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          lastOut = (lastOut + 0.015 * white) / 1.015;
          output[i] = lastOut * 1.1;
        }
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        src.loop = true;

        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 420;

        src.connect(lp);
        lp.connect(master);
        src.start();
        this.sourceNode = src;

        this.extraTimer = setInterval(() => {
          if (!this.ctx || !this.masterGain || this.currentPreset !== 'night') return;
          try {
            const now = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const g = this.ctx.createGain();
            osc.frequency.value = 4100 + Math.random() * 250;
            g.gain.setValueAtTime(0.0001, now);
            g.gain.exponentialRampToValueAtTime(0.035, now + 0.03);
            g.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
            osc.connect(g);
            g.connect(this.masterGain);
            osc.start(now);
            osc.stop(now + 0.15);
          } catch {}
        }, 2400);
      }

      this.currentPreset = preset;
      this.notify();
    } catch (e) {
      console.warn('Ambient mixer error:', e);
      this.currentPreset = 'off';
      this.notify();
    }
  }
}

export const ambientMixer = new AmbientSoundMixer();
