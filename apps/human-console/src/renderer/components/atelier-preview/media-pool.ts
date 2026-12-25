import { ATELIER_IDLE_SEQUENCE, type AtelierClipId } from '../wardrobe/clips';
import { ATELIER_FPS, ATELIER_HEAD_TRACKS } from './tracking';

export interface AtelierFrameSample {
  readonly clipId: AtelierClipId;
  readonly source: HTMLVideoElement | HTMLImageElement;
  readonly frameIndex: number;
}

interface Subscriber {
  mode: 'idle-playlist' | 'single-clip' | 'static-still';
  clipId: AtelierClipId;
  visible: boolean;
  onFrame: (sample: AtelierFrameSample) => void;
  onError: () => void;
}

interface ClipSlot {
  video: HTMLVideoElement;
  callback?: number;
  failed: boolean;
  presented: number;
}

// Blender frame minus the first frame of its shot. Only used when motion is disabled.
const poseFrames: Partial<Record<AtelierClipId, number>> = {
  idle_stretch: 140 - 86,
  idle_coffee: 259 - 199,
  error_panic: 242 - 205,
};

export function frameAt(clip: AtelierClipId, seconds: number) {
  // WebM timestamps are rounded to milliseconds, e.g. 2/36 s may be 0.056 s.
  return Math.min(ATELIER_HEAD_TRACKS[clip].length - 1, Math.max(0, Math.round(seconds * ATELIER_FPS)));
}

class AtelierMediaPool {
  private subscribers = new Set<Subscriber>();
  private slots = new Map<AtelierClipId, ClipSlot>();
  private stills = new Map<string, HTMLImageElement>();
  private idleIndex = 0;
  private fallbacks = 0;
  private draws: number[] = [];
  private releaseTimer?: number;

  private get idleClip() {
    return ATELIER_IDLE_SEQUENCE[this.idleIndex];
  }

  private current(sub: Subscriber) {
    return sub.mode === 'idle-playlist' ? this.idleClip : sub.clipId;
  }

  private visible(sub: Subscriber) {
    return sub.visible && !document.hidden;
  }

  private onVisibility = () => {
    this.sync();
    if (!document.hidden) this.subscribers.forEach(sub => this.paintInitial(sub));
  };

  public subscribeManaged(sub: Subscriber) {
    if (!this.subscribers.size) {
      window.clearTimeout(this.releaseTimer);
      document.addEventListener('visibilitychange', this.onVisibility);
      Object.assign(window, { __ATELIER_PREVIEW_METRICS__: () => this.getMetrics() });
    }
    this.subscribers.add(sub);
    this.sync();
    this.paintInitial(sub);
    return {
      setVisible: (visible: boolean) => {
        if (visible === sub.visible) return;
        sub.visible = visible;
        this.sync();
        if (visible) this.paintInitial(sub);
      },
      unsubscribe: () => {
        this.subscribers.delete(sub);
        if (sub.mode === 'idle-playlist' && ![...this.subscribers].some(s => s.mode === 'idle-playlist')) {
          this.idleIndex = 0;
        }
        this.sync();
        if (!this.subscribers.size) {
          document.removeEventListener('visibilitychange', this.onVisibility);
          // State changes and React strict mode briefly remove all subscribers.
          this.releaseTimer = window.setTimeout(() => {
            for (const { video } of this.slots.values()) {
              video.removeAttribute('src');
              video.load();
            }
            this.slots.clear();
            this.stills.clear();
            this.idleIndex = 0;
          }, 1200);
        }
      },
    };
  }

  public recordFallback() {
    this.fallbacks++;
  }

  private fail(sub: Subscriber) {
    if (!this.subscribers.delete(sub)) return;
    this.recordFallback();
    sub.onError();
  }

  private paintInitial(sub: Subscriber) {
    if (!this.visible(sub)) return;
    const clipId = this.current(sub);
    const frozen = sub.mode === 'static-still';
    const slot = frozen ? undefined : this.slots.get(clipId);
    if (slot?.failed) return this.fail(sub);
    if (slot && slot.video.readyState >= 2) {
      sub.onFrame({ clipId, source: slot.video, frameIndex: frameAt(clipId, slot.video.currentTime) });
      return;
    }
    const frameIndex = frozen ? poseFrames[clipId] ?? 0 : 0;
    const poster = frameIndex ? clipId + '-pose'
      : clipId === 'idle_stretch' || clipId === 'idle_coffee' ? 'idle_breathe' : clipId;
    let image = this.stills.get(poster);
    if (!image) {
      image = new Image();
      image.src = './' + poster + '.png';
      this.stills.set(poster, image);
    }
    const source = image;
    const paint = () => {
      // A slow poster must never replace a playing shot or a later state.
      if (!this.subscribers.has(sub) || !this.visible(sub) || this.current(sub) !== clipId) return;
      if (slot && (slot.failed || slot.video.readyState >= 2)) return;
      if (source.naturalWidth) sub.onFrame({ clipId, source, frameIndex });
      else if (frozen) this.fail(sub);
    };
    if (source.complete) paint();
    else source.decode().then(paint, paint);
  }

  private ensureSlot(clipId: AtelierClipId) {
    const cached = this.slots.get(clipId);
    if (cached) return cached;
    const video = document.createElement('video');
    const slot: ClipSlot = { video, failed: false, presented: 0 };
    this.slots.set(clipId, slot);
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    if (typeof video.requestVideoFrameCallback !== 'function') {
      slot.failed = true;
      return slot;
    }
    video.src = './' + clipId + '.webm';
    video.onerror = () => this.failSlot(clipId, slot);
    video.onended = () => {
      if (this.slots.get(clipId) !== slot || document.hidden) return;
      if (this.idleClip === clipId && this.hasPlaylist()) {
        this.idleIndex = (this.idleIndex + 1) % ATELIER_IDLE_SEQUENCE.length;
      }
      video.currentTime = 0;
      this.sync();
    };
    return slot;
  }

  private failSlot(clipId: AtelierClipId, slot: ClipSlot) {
    if (this.slots.get(clipId) !== slot || slot.failed) return;
    slot.failed = true;
    this.sync();
  }

  private hasPlaylist() {
    return [...this.subscribers].some(s => this.visible(s) && s.mode === 'idle-playlist');
  }

  private sync() {
    const active = new Set<AtelierClipId>();
    for (const sub of this.subscribers) {
      if (this.visible(sub) && sub.mode !== 'static-still') {
        const id = this.current(sub);
        this.ensureSlot(id);
        active.add(id);
      }
    }
    const playlist = this.hasPlaylist();
    if (playlist) this.ensureSlot(ATELIER_IDLE_SEQUENCE[(this.idleIndex + 1) % ATELIER_IDLE_SEQUENCE.length]);
    for (const [id, slot] of this.slots) {
      const { video } = slot;
      if (!active.has(id) || slot.failed) {
        if (!video.paused) {
          video.pause();
          // Preserve position when scrolled away. A fresh activity starts at frame zero.
          if (!slot.failed && ![...this.subscribers].some(s => s.mode !== 'static-still' && this.current(s) === id)) {
            video.currentTime = 0;
          }
        }
        if (slot.callback !== undefined) video.cancelVideoFrameCallback(slot.callback);
        slot.callback = undefined;
        if (slot.failed && active.has(id)) {
          for (const sub of this.subscribers) {
            if (this.visible(sub) && sub.mode !== 'static-still' && this.current(sub) === id) this.fail(sub);
          }
        }
        continue;
      }
      video.loop = !(playlist && id === this.idleClip);
      if (video.paused) {
        void video.play().catch(error => {
          if (error.name !== 'AbortError') this.failSlot(id, slot);
        });
      }
      if (slot.callback === undefined) this.pump(id, slot);
    }
  }

  private pump(clipId: AtelierClipId, slot: ClipSlot) {
    const { video } = slot;
    slot.callback = video.requestVideoFrameCallback((now, { mediaTime }) => {
      slot.callback = undefined;
      if (video.paused || document.hidden || this.slots.get(clipId) !== slot) return;
      const sample = { clipId, source: video, frameIndex: frameAt(clipId, mediaTime) };
      slot.presented++;
      for (const sub of this.subscribers) {
        if (sub.visible && sub.mode !== 'static-still' && this.current(sub) === clipId) {
          sub.onFrame(sample);
          this.draws.push(now);
        }
      }
      this.trimDraws(now);
      this.pump(clipId, slot);
    });
  }

  private trimDraws(now: number) {
    while (this.draws.length && this.draws[0] < now - 1000) this.draws.shift();
  }

  public getMetrics() {
    this.trimDraws(performance.now());
    const documentHidden = typeof document !== 'undefined' && document.hidden;
    const subs = [...this.subscribers];
    const animations = subs.filter(s => s.mode !== 'static-still');
    const visible = animations.filter(s => s.visible && !documentHidden).length;
    const sources = [...this.slots].map(([id, { video, failed, presented }]) => {
      const quality = video.getVideoPlaybackQuality();
      return { id, playing: !failed && !video.paused, presented,
        dropped: quality.droppedVideoFrames, total: quality.totalVideoFrames };
    });
    const activeClipIds = sources.filter(s => s.playing).map(s => s.id);
    return {
      sources, activeClipIds,
      createdDecoders: sources.length, playingDecoders: activeClipIds.length,
      visibleAnimatedSubscribers: visible,
      hiddenAnimatedSubscribers: animations.length - visible,
      staticSubscribers: subs.length - animations.length,
      fallbackCount: this.fallbacks, drawsPerSecond: this.draws.length,
      idlePlaylistIndex: this.idleIndex, idlePlaylistClip: this.idleClip, documentHidden,
    };
  }
}

export const atelierMediaPool = /* @__PURE__ */ new AtelierMediaPool();
export type AtelierPoolMetrics = ReturnType<typeof atelierMediaPool.getMetrics>;
