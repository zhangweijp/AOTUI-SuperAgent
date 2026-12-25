import { AtelierWebGL2Renderer, EYE_PRESETS, BREED_CONFIGS } from './compositor/compositor.js';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';

let renderer: AtelierWebGL2Renderer | undefined;

export function paintCat(target: HTMLCanvasElement, source: HTMLVideoElement | HTMLImageElement, recipe: CatAvatarRecipe) {
  if (!renderer || renderer.gl.isContextLost()) {
    const shared = document.createElement('canvas');
    shared.width = shared.height = 384;
    renderer = new AtelierWebGL2Renderer(shared);
  }
  // Match the source tile pitch on the full-size stage. Keep the compact
  // path supersampled before reducing to the size of an avatar.
  const resolution = Math.max(384, target.width);
  if (renderer.canvas.width !== resolution) {
    renderer.canvas.width = renderer.canvas.height = resolution;
  }
  const eyes = EYE_PRESETS.find(e => e.id === recipe.eyeId);
  if (!eyes || !BREED_CONFIGS.some(b => b.id === recipe.breedId)) {
    throw new Error('Unknown cat palette');
  }
  renderer.renderFrame({ video: source, breedId: recipe.breedId, eyeLeft: eyes.left, eyeRight: eyes.right });
  if (renderer.gl.isContextLost()) throw new Error('Lost wardrobe rendering context');
  const ctx = target.getContext('2d');
  if (!ctx) throw new Error('No canvas context');
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(renderer.canvas, 0, 0, target.width, target.height);
}
