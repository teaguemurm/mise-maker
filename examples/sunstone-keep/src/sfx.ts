/**
 * Zero-asset procedural Web Audio API sound effects for Sunstone Keep.
 * Keeps assets/ 100% CC0-1.0 while delivering crisp tactile combat & interaction feedback.
 */
class CourtyardSfx {
  private ctx: AudioContext | null = null;
  private muted = false;

  private ensureCtx(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureCtx();
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    delay = 0
  ): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + duration);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  private playNoise(duration: number, filterFreq: number, volume: number): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  }

  public coin(): void {
    this.playTone(880, 1320, 0.11, 'sine', 0.14);
    this.playTone(1320, 1760, 0.16, 'triangle', 0.12, 0.06);
  }

  public slash(): void {
    this.playNoise(0.11, 1400, 0.16);
    this.playTone(340, 120, 0.1, 'sawtooth', 0.06);
  }

  public dash(): void {
    this.playNoise(0.14, 900, 0.12);
    this.playTone(220, 420, 0.12, 'triangle', 0.06);
  }

  public barrelSmash(): void {
    this.playNoise(0.22, 420, 0.24);
    this.playTone(140, 48, 0.16, 'square', 0.12);
  }

  public hitEnemy(): void {
    this.playNoise(0.09, 800, 0.18);
    this.playTone(240, 90, 0.11, 'square', 0.11);
  }

  public hurt(): void {
    this.playTone(190, 75, 0.18, 'sawtooth', 0.16);
    this.playNoise(0.14, 520, 0.15);
  }

  public locked(): void {
    this.playTone(200, 150, 0.08, 'square', 0.09);
    this.playTone(150, 120, 0.1, 'square', 0.09, 0.09);
  }

  public chestOpen(): void {
    this.playTone(523.25, 523.25, 0.14, 'triangle', 0.14, 0);
    this.playTone(659.25, 659.25, 0.14, 'triangle', 0.14, 0.09);
    this.playTone(783.99, 783.99, 0.16, 'triangle', 0.15, 0.18);
    this.playTone(1046.5, 1046.5, 0.34, 'sine', 0.16, 0.27);
  }

  public gateOpen(): void {
    this.playTone(88, 56, 0.65, 'sawtooth', 0.12);
    this.playNoise(0.55, 220, 0.14);
  }

  public victory(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((f, idx) => {
      this.playTone(f, f * 1.01, idx === notes.length - 1 ? 0.5 : 0.16, 'triangle', 0.14, idx * 0.09);
    });
  }
}

export const sfx = new CourtyardSfx();
