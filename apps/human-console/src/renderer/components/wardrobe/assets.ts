import type { WardrobeId } from '../../contracts/wardrobe';
import type { AtelierClipId } from './clips';

// Vite emits content-hashed URLs relative to index.html in packaged Electron.
const media = import.meta.glob<string>('../../assets/wardrobe/*/*.{mp4,png,webp}', {
  eager: true, query: '?url', import: 'default',
});

export function garmentURL(id: WardrobeId, file: 'stage.webp' | 'look.png' | 'portrait.png' | `${AtelierClipId}.${'mp4' | 'webp'}`) {
  return media[`../../assets/wardrobe/${id}/${file}`];
}

// Motion plates for the launcher and zoom view. Resolve URLs at build time,
// but let the active video element load just the selected clip.
const stageMedia = import.meta.glob<string>('../../assets/wardrobe-hd/*/*.{mp4,webp}', {
  eager: true, query: '?url', import: 'default',
});

export function stageMotionURL(id: WardrobeId, clip: AtelierClipId, format: 'mp4' | 'webp') {
  return stageMedia[`../../assets/wardrobe-hd/${id}/${clip}.${format}`];
}
