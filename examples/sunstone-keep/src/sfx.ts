/**
 * Audio playback for Sunstone Keep backed by real CC0-1.0 .ogg assets under assets/audio/
 * so every SFX is inspectable, auditionable, and reviewable in Mise Maker's Assets tab.
 */
type SfxKey = 'sword_slash' | 'impact_hit' | 'coin_pickup' | 'gate_open';

const SFX_FILES: Record<SfxKey, string> = {
  sword_slash: '/assets/audio/sword_slash.ogg',
  impact_hit: '/assets/audio/impact_hit.ogg',
  coin_pickup: '/assets/audio/coin_pickup.ogg',
  gate_open: '/assets/audio/gate_open.ogg',
};

class CourtyardSfx {
  private ctx: AudioContext | null = null;
  private readonly buffers = new Map<SfxKey, AudioBuffer>();
  private loadingStarted = false;

  private ensureCtx(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (!this.loadingStarted) {
      this.loadingStarted = true;
      void this.preloadAll();
    }
    return this.ctx;
  }

  private async preloadAll(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    await Promise.all(
      (Object.entries(SFX_FILES) as Array<[SfxKey, string]>).map(async ([key, url]) => {
        try {
          const resp = await fetch(url);
          if (!resp.ok) return;
          const arr = await resp.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arr.slice(0));
          this.buffers.set(key, decoded);
        } catch {
          // ignore offline decode issues
        }
      })
    );
  }

  public unlock(): void {
    this.ensureCtx();
  }

  private playBuffer(key: SfxKey, volume = 0.55, pitch = 1.0, delaySec = 0): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const buf = this.buffers.get(key);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = pitch;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(ctx.currentTime + delaySec);
  }

  public coin(): void {
    this.playBuffer('coin_pickup', 0.55, 1.05 + Math.random() * 0.12);
  }

  public slash(): void {
    this.playBuffer('sword_slash', 0.55, 0.96 + Math.random() * 0.14);
  }

  public dash(): void {
    this.playBuffer('sword_slash', 0.36, 1.38);
  }

  public barrelSmash(): void {
    this.playBuffer('impact_hit', 0.72, 0.72);
  }

  public hitEnemy(): void {
    this.playBuffer('impact_hit', 0.65, 1.0 + Math.random() * 0.14);
  }

  public hurt(): void {
    this.playBuffer('impact_hit', 0.7, 0.62);
  }

  public locked(): void {
    this.playBuffer('impact_hit', 0.4, 0.52);
  }

  public chestOpen(): void {
    this.playBuffer('coin_pickup', 0.62, 0.92);
    this.playBuffer('coin_pickup', 0.55, 1.18, 0.12);
  }

  public gateOpen(): void {
    this.playBuffer('gate_open', 0.72, 0.95);
  }

  public victory(): void {
    this.playBuffer('coin_pickup', 0.55, 1.0, 0);
    this.playBuffer('coin_pickup', 0.58, 1.25, 0.12);
    this.playBuffer('coin_pickup', 0.65, 1.5, 0.24);
  }
}

export const sfx = new CourtyardSfx();
