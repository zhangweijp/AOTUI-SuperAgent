import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { CatAvatar } from '../pixel-cat/CatAvatar';
import { defaultCatRecipeForAgent } from '../pixel-cat/deterministic';
import { frameAt } from './media-pool';
import { computeAtelierHeadCrop } from './AtelierCatPreview';
import { ATELIER_IDLE_SEQUENCE, resolvePrimaryClipForState, type AtelierClipId } from '../wardrobe/clips';
import {
  shouldAnimateAtelierAvatar,
  useCatPreviewStore,
} from './preview-store';
import {
  ATELIER_FPS,
  ATELIER_FRAME_SIZE,
  ATELIER_HEAD_TRACKS,
} from './tracking';

describe('02.6 Xiaobai reversible preview contract & SSR safety', () => {
  afterEach(() => {
    useCatPreviewStore.getState().resetPreview();
  });

  it('uses wardrobe as the default renderer and preserves recipe contract', () => {
    expect(useCatPreviewStore.getState().mode).toBe('wardrobe');
    const recipe = defaultCatRecipeForAgent('tenant:ten-1:chief', 'chief');
    const html = renderToStaticMarkup(
      createElement(CatAvatar, { recipe, mode: 'sprite', size: 128, state: 'idle' }),
    );
    expect(html).toContain('data-cat-renderer="wardrobe"');
    expect(html).not.toContain('data-cat-renderer="atelier-02.6-preview"');
  });

  it('renders 02.6 preview cleanly when explicitly enabled and falls back to the current wardrobe on decode failure', () => {
    const recipe = defaultCatRecipeForAgent('tenant:ten-1:chief', 'chief');

    const previewHtml = renderToStaticMarkup(
      createElement(CatAvatar, {
        recipe,
        mode: 'icon',
        size: 32,
        state: 'working',
        previewOverride: 'atelier-preview',
      }),
    );
    expect(previewHtml).toContain('data-cat-renderer="atelier-02.6-preview"');
    expect(previewHtml).toContain('data-cat-sample="xiaobai-white-male"');
    expect(previewHtml).toContain('data-cat-state="working"');

    // Simulate decode/asset failure -> must fall back cleanly to the current wardrobe
    useCatPreviewStore.getState().setSimulateDecodeFailure(true);
    const fallbackHtml = renderToStaticMarkup(
      createElement(CatAvatar, {
        recipe,
        mode: 'icon',
        size: 32,
        state: 'working',
        previewOverride: 'atelier-preview',
      }),
    );
    expect(fallbackHtml).toContain('data-atelier-fallback="wardrobe"');
    expect(fallbackHtml).toContain('data-cat-renderer="wardrobe"');
    expect(fallbackHtml).toContain('data-cat-state="working"');
    expect(fallbackHtml).toContain(`data-outfit="${recipe.wardrobeId}"`);
    expect(fallbackHtml).toContain(`data-breed="${recipe.breedId}"`);
    expect(fallbackHtml).toContain(`data-eyes="${recipe.eyeId}"`);
  });

  it('matches 02.6 618-frame tracking data, idle playlist order, and reduced-motion rules', () => {
    expect(ATELIER_FPS).toBe(36);
    expect(ATELIER_IDLE_SEQUENCE).toEqual([
      'idle_breathe',
      'idle_breathe',
      'idle_stretch',
      'idle_breathe',
      'idle_breathe',
      'idle_coffee',
    ]);

    const expectedCounts: Record<AtelierClipId, number> = {
      idle_breathe: 84,
      idle_stretch: 112,
      idle_coffee: 120,
      working_typing: 90,
      sleeping_nap: 112,
      error_panic: 100,
    };
    let total = 0;
    for (const [clip, count] of Object.entries(expectedCounts) as [AtelierClipId, number][]) {
      expect(ATELIER_HEAD_TRACKS[clip]).toHaveLength(count);
      total += count;
    }
    expect(total).toBe(618);

    expect(resolvePrimaryClipForState('idle')).toBe('idle_breathe');
    expect(resolvePrimaryClipForState('working')).toBe('working_typing');
    expect(resolvePrimaryClipForState('sleeping')).toBe('sleeping_nap');
    expect(resolvePrimaryClipForState('error')).toBe('error_panic');

    // Icon mode freezes idle and sleeping, animates working and error
    expect(shouldAnimateAtelierAvatar('idle', 'icon', undefined, false)).toBe(false);
    expect(shouldAnimateAtelierAvatar('sleeping', 'icon', undefined, false)).toBe(false);
    expect(shouldAnimateAtelierAvatar('working', 'icon', undefined, false)).toBe(true);
    expect(shouldAnimateAtelierAvatar('error', 'icon', undefined, false)).toBe(true);
    // Sprite mode animates all 4 states when reduced motion is off
    expect(shouldAnimateAtelierAvatar('idle', 'sprite', undefined, false)).toBe(true);
    expect(shouldAnimateAtelierAvatar('sleeping', 'sprite', undefined, false)).toBe(true);
    // Reduced motion pauses every mode and state
    expect(shouldAnimateAtelierAvatar('working', 'sprite', true, true)).toBe(false);
    expect(shouldAnimateAtelierAvatar('error', 'icon', true, true)).toBe(false);
  });

  it('keeps head-tracking avatar crops bounded and tightly framed around the head across all 618 frames', () => {
    for (const clip of Object.keys(ATELIER_HEAD_TRACKS) as AtelierClipId[]) {
      const frames = ATELIER_HEAD_TRACKS[clip].length;
      for (const size of [24, 32, 64]) {
        for (let f = 0; f < frames; f++) {
          const roundedTimestamp = Math.round(f * 1000 / ATELIER_FPS) / 1000;
          expect(frameAt(clip, roundedTimestamp)).toBe(f);
          const crop = computeAtelierHeadCrop(clip, f, size);
          expect(crop.sx).toBeGreaterThanOrEqual(0);
          expect(crop.sy).toBeGreaterThanOrEqual(0);
          expect(crop.sx + crop.sw).toBeLessThanOrEqual(ATELIER_FRAME_SIZE + 0.001);
          expect(crop.sy + crop.sh).toBeLessThanOrEqual(ATELIER_FRAME_SIZE + 0.001);
          // Never shrink the entire 720x720 desk scene into an icon
          expect(crop.sw).toBeLessThan(ATELIER_FRAME_SIZE * 0.3);
          expect(crop.sw).toBeGreaterThan(ATELIER_FRAME_SIZE * 0.15);
        }
      }
    }
  });
});
