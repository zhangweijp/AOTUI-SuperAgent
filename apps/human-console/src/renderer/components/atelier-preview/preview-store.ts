import { create } from 'zustand';
import type { CatActivityState } from '../../contracts/cat-avatar';
import type { AtelierClipId } from '../wardrobe/clips';

// Only development, tests and the dedicated fixture build include the film plates.
export const atelierEnabled = import.meta.env.DEV || import.meta.env.MODE === 'atelier';

export type CatRendererPreviewMode = 'wardrobe' | 'atelier-preview';

export function isDeskClip(clipId: AtelierClipId): boolean {
  return clipId === 'working_typing' || clipId === 'sleeping_nap' || clipId === 'error_panic';
}

export function shouldAnimateAtelierAvatar(
  state: CatActivityState,
  mode: 'icon' | 'sprite',
  explicitAnimate?: boolean,
  reducedMotion = false,
): boolean {
  if (reducedMotion) return false;
  if (mode === 'icon' && (state === 'idle' || state === 'sleeping')) return false;
  if (explicitAnimate !== undefined) return explicitAnimate;
  return mode === 'sprite' || state === 'working' || state === 'error';
}

interface CatPreviewStoreState {
  /** 默认使用世界衣橱，仅在用户主动开启实验预览或传入预览 hash 时切换为 'atelier-preview' */
  mode: CatRendererPreviewMode;
  /** 可选覆盖系统减少动态效果，用于验收与对照 */
  simulateReducedMotion: boolean;
  /** 注入解码/加载故障，用于验证自动回退到正式衣橱 */
  simulateDecodeFailure: boolean;
  /** 新旧对照与多成员压测弹窗 */
  compareModalOpen: boolean;

  setMode: (mode: CatRendererPreviewMode) => void;
  setSimulateReducedMotion: (value: boolean) => void;
  setSimulateDecodeFailure: (value: boolean) => void;
  setCompareModalOpen: (open: boolean) => void;
  resetPreview: () => void;
}

export const useCatPreviewStore = create<CatPreviewStoreState>((set) => ({
  mode: 'wardrobe',
  simulateReducedMotion: false,
  simulateDecodeFailure: false,
  compareModalOpen: false,

  setMode: (mode) => set({ mode }),
  setSimulateReducedMotion: (simulateReducedMotion) => set({ simulateReducedMotion }),
  setSimulateDecodeFailure: (simulateDecodeFailure) => set({ simulateDecodeFailure }),
  setCompareModalOpen: (compareModalOpen) => set({ compareModalOpen }),
  resetPreview: () =>
    set({
      mode: 'wardrobe',
      simulateReducedMotion: false,
      simulateDecodeFailure: false,
      compareModalOpen: false,
    }),
}));
