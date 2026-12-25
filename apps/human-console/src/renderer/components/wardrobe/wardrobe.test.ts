import { describe, expect, it } from 'vitest';
import { BREED_CONFIGS, EYE_PRESETS } from './compositor/compositor.js';
import { selectedGarment, wardrobe } from '../../contracts/wardrobe';
import { CAT_BADGE_BGS, CAT_BREEDS, CAT_EYES, CAT_OUTFITS } from '../pixel-cat/catalog';
import { chooseCatSex, rerollCat, defaultCatRecipeForAgent, normalizeCatRecipe, randomizeCatRecipe, switchRecipeBodyType } from '../pixel-cat/deterministic';
import { garmentURL, stageMotionURL } from './assets';

describe('production wardrobe', () => {
  it('uses the same 16 breeds and ten iris palettes as the compositor', () => {
    expect(BREED_CONFIGS.map(b => b.id).sort()).toEqual(CAT_BREEDS.map(b => b.id).sort());
    expect(EYE_PRESETS.map(e => e.id).sort()).toEqual(CAT_EYES.map(e => e.id).sort());
    expect(BREED_CONFIGS).toHaveLength(16);
    expect(EYE_PRESETS).toHaveLength(10);
  });

  it('ships distinct sources for each garment, including the baked-in crowns', () => {
    const files = new Set<string>();
    for (const list of Object.values(wardrobe)) {
      expect(list).toHaveLength(10);
      for (const { id } of list) {
        for (const file of ['stage.webp', 'working_typing.webp', 'sleeping_nap.webp', 'error_panic.webp', 'portrait.png', 'look.png', 'idle_breathe.mp4', 'idle_stretch.mp4', 'idle_coffee.mp4',
          'working_typing.mp4', 'sleeping_nap.mp4', 'error_panic.mp4'] as const) {
          const url = garmentURL(id, file);
          expect(url, id + '/' + file).toBeTruthy();
          files.add(url);
        }
      }
    }
    expect(files.size).toBe(240);
  });

  it('locks even a same-sex choice and clears only the lock when choosing 不限', () => {
    for (const body of ['male', 'female'] as const) {
      const initial = chooseCatSex(randomizeCatRecipe(body), null);
      const locked = chooseCatSex(initial, body);
      expect(locked).toEqual({ ...initial, bodyTypeLocked: true });
      let current = normalizeCatRecipe(locked)!;
      for (let roll = 0; roll < 20; roll++) {
        current = rerollCat(current);
        expect(current.bodyType).toBe(body);
        expect(current.bodyTypeLocked).toBe(true);
        expect(wardrobe[body].some(o => o.id === current.wardrobeId)).toBe(true);
      }
      const free = chooseCatSex(current, null);
      expect({ ...free, bodyTypeLocked: true }).toEqual(current);
      expect(rerollCat(free).bodyTypeLocked).toBeUndefined();
      expect(normalizeCatRecipe({ ...initial, bodyTypeLocked: 'false' })?.bodyTypeLocked).toBeUndefined();
    }
  });

  it('preserves all ten backgrounds and eye choices through a sex change and reload', () => {
    expect(CAT_BADGE_BGS).toHaveLength(10);
    const original = randomizeCatRecipe('female');
    for (const bg of CAT_BADGE_BGS) {
      for (const eye of CAT_EYES) {
        const r = chooseCatSex({ ...original, badgeBg: bg.id, eyeId: eye.id }, 'male');
        expect(normalizeCatRecipe(JSON.parse(JSON.stringify(r)))).toMatchObject({
          bodyType: 'male', bodyTypeLocked: true, badgeBg: bg.id, eyeId: eye.id, breedId: original.breedId,
        });
      }
    }
  });

  it('round-trips all 3200 combinations and rejects cross-body garments', () => {
    for (const body of ['male', 'female'] as const) {
      const base = randomizeCatRecipe(body);
      expect(base.hatId).toBeNull();
      expect(base.glassesId).toBeNull();
      const other = body === 'female' ? 'male' : 'female';
      for (const { id } of wardrobe[body]) {
        const recipe = { ...base, wardrobeId: id };
        expect(normalizeCatRecipe({ ...recipe, bodyType: other })?.wardrobeId).toBeUndefined();
        const switched = switchRecipeBodyType(recipe, other);
        expect(switchRecipeBodyType(switched, body)).toEqual(recipe);
        for (const breed of CAT_BREEDS) {
          for (const eye of CAT_EYES) {
            const chosen = { ...recipe, breedId: breed.id, eyeId: eye.id };
            expect(normalizeCatRecipe(chosen)).toEqual(chosen);
          }
        }
      }
    }
  });

  it('keeps older saves usable and the legacy Ming choice in the Ming style', () => {
    const { wardrobeId: _, ...old } = defaultCatRecipeForAgent('tenant:t:chief');
    for (const { bodyType, id } of CAT_OUTFITS) {
      const r = { ...old, bodyType, outfitId: id };
      const choice = selectedGarment(r);
      expect(wardrobe[bodyType]).toContain(choice);
      if (id === 'male_hanfu_ming') expect(choice.id).toBe('ming');
    }
  });
});

describe('uniform wardrobe cameras', () => {
  it('uses one expanded field of view for compact and HD motion', async () => {
    const { default: framing } = await import('./framing.json');
    expect(framing.stand.span + framing.stand.headroom).toBe(1100);
    expect(framing.desk.span + framing.desk.headroom).toBe(996);
    const { framePixels, hdThreshold } = await import('./framing');
    expect(framePixels(128, false, false)).toBe(256);
    expect(framePixels(hdThreshold, false, false)).toBe(384);
    expect(framePixels(256, false, true)).toBe(1024);
    for (const {id} of [...wardrobe.male, ...wardrobe.female]) {
      for (const clip of ['idle_breathe', 'idle_stretch', 'idle_coffee',
        'working_typing', 'sleeping_nap', 'error_panic'] as const) {
        expect(stageMotionURL(id, clip, 'mp4')).toBeTruthy();
        if (!clip.startsWith('idle_')) expect(stageMotionURL(id, clip, 'webp')).toBeTruthy();
      }
    }
  });
});
