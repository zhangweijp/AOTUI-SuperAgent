import { size as compactPixels, stageMotionSize } from '../../../../scripts/atelier/web.json';

// Both motion tiers now use the same expanded Blender camera. Never crop
// one again at playback. Small canvases get up to two samples per CSS pixel.
export function framePixels(size: number, still: boolean, hd: boolean) {
  if (still) return 1080;
  return hd ? stageMotionSize : Math.min(compactPixels, Math.round(size * 2));
}

export const hdThreshold = compactPixels / 2;
