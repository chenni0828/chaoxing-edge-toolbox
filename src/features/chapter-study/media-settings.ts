import type { StudyTaskScope } from './task-scope';
import type { StudyPreferences } from './types';

const sameRate = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;

/** An active media task owns its own preference writes and preserves later player changes. */
export class StudyMediaSettings {
  private selected: number;
  private maxSafeRate?: number;
  private fallback?: number;
  private observed: number;
  private restoreRate: number;
  private ownedRate?: number;
  private followPlayer = false;
  private reloading = false;
  private pending?: { rate: number };
  private selectedMute: boolean;
  private restoreMute: boolean;
  private ownedMute?: boolean;
  private displays = new Map<HTMLElement, string>();
  private stopped = false;

  constructor(
    private readonly media: HTMLMediaElement,
    private readonly scope: StudyTaskScope,
    preferences: StudyPreferences,
    options?: { maxSafeRate?: number },
  ) {
    this.selected = preferences.playbackRate;
    this.maxSafeRate = options?.maxSafeRate;
    this.selectedMute = preferences.muted;
    this.observed = this.restoreRate = media.playbackRate;
    this.restoreMute = media.muted;
  }

  private targetSelected(): number {
    return this.maxSafeRate !== undefined ? Math.min(this.selected, this.maxSafeRate) : this.selected;
  }

  setMaxSafeRate(limit: number | undefined): boolean {
    if (this.maxSafeRate === limit) return false;
    const before = this.fallback ?? this.targetSelected();
    this.maxSafeRate = limit;
    if (this.fallback !== undefined && limit !== undefined && this.fallback > limit) this.fallback = limit;
    const after = this.fallback ?? this.targetSelected();
    return !sameRate(before, after);
  }

  private selectMenuRate(rate: number): boolean {
    const doc = this.media.ownerDocument;
    const root = this.media.closest('#video, #audio') ?? doc;
    const match = (container: ParentNode) => Array.from(container.querySelectorAll<HTMLElement>('.speedList [rate]'))
      .find(entry => sameRate(Number.parseFloat(entry.getAttribute('rate') ?? ''), rate));
    const entry = match(root) ?? (root !== doc && doc.querySelectorAll('#video,#audio').length === 1 ? match(doc) : undefined);
    if (!entry) return false;
    const list = entry.closest<HTMLElement>('.speedList');
    const bar = list?.closest<HTMLElement>('.controlsBar') ?? root.querySelector<HTMLElement>('.controlsBar');
    for (const control of [bar, list]) {
      if (!control) continue;
      if (!this.displays.has(control)) this.displays.set(control, control.style.display);
      control.style.display = 'block';
    }
    try { entry.click(); return true; } catch { return false; }
  }

  /** ratechange also fires for platform or user changes. Observe those without writing them back. */
  observeRate(): void {
    const actual = this.media.playbackRate;
    if (sameRate(actual, this.observed)) return;
    this.observed = actual;
    if ((this.pending && sameRate(actual, this.pending.rate))
        || (this.reloading && sameRate(actual, this.media.defaultPlaybackRate))) {
      this.ownedRate = actual;
    } else {
      this.pending = undefined;
      this.ownedRate = undefined;
      this.restoreRate = actual;
      this.followPlayer = true;
    }
  }

  setReloading(reloading: boolean): void {
    // load() can restore defaultPlaybackRate. It belongs to our recovery operation.
    this.observeRate();
    this.reloading = reloading;
  }

  describeRate(): string {
    const actual = this.media.playbackRate;
    const target = this.targetSelected();
    if (this.fallback !== undefined && !sameRate(this.fallback, target)) {
      return `实际 ${actual} 倍速，设定 ${this.selected} 倍，已降档至 ${this.fallback} 倍`;
    }
    if (this.maxSafeRate !== undefined && this.selected > this.maxSafeRate) {
      return `实际 ${actual} 倍速（禁拖视频已限速 ≤${this.maxSafeRate} 倍）`;
    }
    return sameRate(actual, this.selected) ? `${actual} 倍速` : `实际 ${actual} 倍速，设定 ${this.selected} 倍`;
  }

  applyMute(): void {
    if (this.media.muted === this.selectedMute) return;
    if (this.media.muted !== this.ownedMute) this.restoreMute = this.media.muted;
    this.media.muted = this.selectedMute;
    this.ownedMute = this.media.muted;
  }

  async update(preferences: StudyPreferences): Promise<void> {
    if (this.stopped) return;
    if (this.selectedMute !== preferences.muted) {
      this.selectedMute = preferences.muted;
      this.applyMute();
    }
    if (this.selected === preferences.playbackRate) return;
    this.selected = preferences.playbackRate;
    this.fallback = undefined;
    await this.applyRate(true);
  }

  /** The fallback is local to this video and survives unrelated preference updates. */
  recoveryRate(retryAtOne: boolean): number | undefined {
    this.observeRate();
    // A failed source reload can reset playbackRate to 1 before the lower rate was tried.
    const failed = this.fallback ?? (this.followPlayer ? this.media.playbackRate : this.targetSelected());
    this.pending = undefined;
    this.followPlayer = false;
    if (failed <= 1 && !retryAtOne) return undefined;
    this.fallback = failed > 2 ? 2 : 1;
    return this.fallback;
  }

  async applyRate(syncMenu = false): Promise<void> {
    this.scope.check();
    this.observeRate();
    if (this.stopped || (this.followPlayer && !syncMenu)) return;
    const rate = this.fallback ?? this.targetSelected();
    if (!syncMenu && (this.pending?.rate === rate || sameRate(this.media.playbackRate, rate))) return;
    this.followPlayer = false;
    const attempt = { rate };
    this.pending = attempt;
    try {
      if (this.selectMenuRate(rate)) {
        this.observeRate();
        await this.scope.wait(120);
      }
      if (this.pending !== attempt) return;
      this.observeRate();
      if (this.pending !== attempt || sameRate(this.media.playbackRate, rate)) return;
      try { this.media.playbackRate = rate; } catch { /* Playback can continue at the supported rate. */ }
      this.observeRate();
    } finally {
      if (this.pending === attempt) this.pending = undefined;
    }
  }

  restore(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.observeRate();
    this.pending = undefined;
    try {
      if (this.ownedRate !== undefined && sameRate(this.media.playbackRate, this.ownedRate)) {
        this.selectMenuRate(this.restoreRate);
        try {
          if (!sameRate(this.media.playbackRate, this.restoreRate)) this.media.playbackRate = this.restoreRate;
        } catch { /* A disposed or replaced player may no longer accept changes. */ }
      }
      if (this.media.muted === this.ownedMute) this.media.muted = this.restoreMute;
    } finally {
      for (const [control, display] of this.displays) {
        if (control.style.display === 'block') control.style.display = display;
      }
      this.displays.clear();
    }
  }
}
