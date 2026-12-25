import type { WardrobeId } from '../../contracts/wardrobe';
import { ATELIER_IDLE_SEQUENCE, type AtelierClipId } from './clips';
import { garmentURL, stageMotionURL } from './assets';

type Listener = (source: HTMLVideoElement | null, clip: AtelierClipId) => void;
const streams = new Map<string, ReturnType<typeof createStream>>();

function createStream(id: WardrobeId, primary: AtelierClipId, hd: boolean) {
  const video = document.createElement('video');
  const listeners = new Set<Listener>();
  let segment = 0;
  let clip = primary;
  let frame: number | undefined;
  let failed = false;
  const playlist = primary === 'idle_breathe';
  video.muted = true;
  video.playsInline = true;
  video.loop = !playlist && primary !== 'error_panic';
  const notify = () => {
    for (const listener of listeners) listener(failed ? null : video, clip);
  };
  const fail = () => {
    failed = true;
    notify();
  };
  function draw() {
    if (!listeners.size || failed) return;
    if (video.readyState >= 2) notify();
    frame = video.requestVideoFrameCallback(draw);
  }
  function load() {
    if (frame !== undefined) video.cancelVideoFrameCallback(frame);
    const url = hd ? stageMotionURL(id, clip, 'mp4') : garmentURL(id, `${clip}.mp4`);
    if (!url) return fail();
    video.src = url;
    void video.play().catch(() => { if (listeners.size) fail(); });
  }
  // A shared stream advances its own idle playlist. Swapping a coat never restarts it.
  video.onerror = fail;
  video.onloadeddata = draw;
  if (playlist) video.onended = () => {
    segment = (segment + 1) % ATELIER_IDLE_SEQUENCE.length;
    clip = ATELIER_IDLE_SEQUENCE[segment];
    load();
  };
  return {
    add(listener: Listener) {
      listeners.add(listener);
      if (listeners.size === 1) load();
      else if (failed || video.readyState >= 2) listener(failed ? null : video, clip);
    },
    remove(listener: Listener) {
      listeners.delete(listener);
      if (listeners.size) return false;
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
      video.onended = video.onloadeddata = video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      return true;
    },
  };
}

export function watchMotion(id: WardrobeId, clip: AtelierClipId, hd: boolean, listener: Listener) {
  if (clip === 'error_panic') {
    const once = createStream(id, clip, hd);
    once.add(listener);
    return () => once.remove(listener);
  }
  const key = [id, clip, hd].join('/');
  const stream = streams.get(key) ?? createStream(id, clip, hd);
  streams.set(key, stream);
  stream.add(listener);
  return () => {
    if (stream.remove(listener)) streams.delete(key);
  };
}
