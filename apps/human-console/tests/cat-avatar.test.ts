import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveAgentAvatarKey,
  resolveCatActivityState,
  resolveCatStateFromRaw,
  type CatOutfitId,
} from '../src/renderer/contracts/cat-avatar';
import {
  CAT_BADGE_BGS,
  CAT_BREEDS,
  CAT_EYES,
  CAT_OUTFITS,
  outfitsForBodyType,
} from '../src/renderer/components/pixel-cat/catalog';
import {
  defaultCatRecipeForAgent,
  normalizeCatRecipe,
  randomizeCatRecipe,
  switchRecipeBodyType,
} from '../src/renderer/components/pixel-cat/deterministic';
import { selectedGarment, wardrobe } from '../src/renderer/contracts/wardrobe';
import { ATELIER_IDLE_SEQUENCE, resolvePrimaryClipForState } from '../src/renderer/components/wardrobe/clips';
import {
  CAT_AVATARS_STORAGE_KEY,
  resolveRecipeForIdentity,
  useCatAvatarStore,
} from '../src/renderer/stores/avatar-store';

// Verify the display-ready RGBA files independently of Vite URL resolution.
function decodeLook(filePath: string) {
  const buf = readFileSync(filePath);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error(`Invalid PNG: ${filePath}`);

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (bitDepth !== 8 || colorType !== 6) {
    throw new Error(`Unsupported PNG format (depth=${bitDepth}, colorType=${colorType}) in ${filePath}`);
  }

  const raw = inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const stride = width * bpp;
  expect(raw.length).toBe(height * (stride + 1));
  const recon = new Uint8Array(height * stride);

  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  let inOff = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inOff++];
    if (filter > 4) throw new Error("Invalid PNG filter");
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const xVal = raw[inOff++];
      const a = x >= bpp ? recon[rowStart + x - bpp] : 0;
      const b = y > 0 ? recon[rowStart - stride + x] : 0;
      const c = y > 0 && x >= bpp ? recon[rowStart - stride + x - bpp] : 0;
      let v = xVal;
      if (filter === 1) v = (xVal + a) & 0xff;
      else if (filter === 2) v = (xVal + b) & 0xff;
      else if (filter === 3) v = (xVal + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) v = (xVal + paeth(a, b, c)) & 0xff;
      recon[rowStart + x] = v;
    }
  }

  return { width, height, data: recon };
}

describe('cat-avatar 4-state resolution', () => {
  it('maps healthy Resident HotIdle to idle', () => {
    expect(
      resolveCatStateFromRaw({ primary: 'Resident', substate: 'HotIdle' }, 'none'),
    ).toBe('idle');
    expect(resolveCatActivityState(null)).toBe('idle');
  });

  it('keeps automatic sleep, queueing and background cleanup idle, reserving sleep for a user stop', () => {
    for (const primary of ['Dormant', 'Closing', 'Activating'] as const) {
      expect(resolveCatStateFromRaw({ primary }, 'none')).toBe('idle');
      expect(resolveCatStateFromRaw({ primary }, 'admin_paused')).toBe('sleeping');
    }
    expect(resolveCatStateFromRaw({ primary: 'Resident', substate: 'WaitingPermit' }, 'waiting_permit')).toBe('idle');
    for (const reason of ['waiting_worker_capacity', 'provider_retrying', 'app_unavailable_retrying', 'revocation_converging'] as const) {
      expect(resolveCatStateFromRaw({ primary: 'Dormant' }, reason)).toBe('idle');
    }
    expect(resolveCatStateFromRaw({ primary: 'Resident', substate: 'Running' })).toBe('working');
  });

  it('keeps errors distinct from a deliberate stop, including when the old instance failed to close', () => {
    expect(resolveCatStateFromRaw({ primary: 'ResourceBlocked' })).toBe('error');
    expect(resolveCatStateFromRaw({ primary: 'ResourceBlocked' }, 'admin_paused')).toBe('sleeping');
    expect(resolveCatStateFromRaw({ primary: 'OfflineUnknown' })).toBe('error');
    for (const reason of ['provider_auth_or_config_error', 'context_blocked', 'recovery_blocked', 'resource_blocked', 'offline_unknown'] as const) {
      expect(resolveCatStateFromRaw({ primary: 'Resident', substate: 'HotIdle' }, reason)).toBe('error');
    }
  });
});

describe('cat-avatar wardrobe and migration', () => {
  it('unifies Chief avatar key by tenantId across sidebar, chat, profile, and organization', () => {
    const a = resolveAgentAvatarKey({ tenantId: 'ten-1', role: 'chief' });
    const b = resolveAgentAvatarKey({ tenantId: 'ten-1', role: 'chief', employeeId: 'emp-chief' });
    const c = resolveAgentAvatarKey({ tenantId: 'ten-1' });
    expect(a).toBe('tenant:ten-1:chief');
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('keeps distinct keys per employee within the same tenant', () => {
    const r1 = resolveAgentAvatarKey({ tenantId: 'ten-1', role: 'department_router', employeeId: 'emp-2' });
    const e1 = resolveAgentAvatarKey({ tenantId: 'ten-1', role: 'executor', employeeId: 'emp-3' });
    expect(r1).toBe('tenant:ten-1:employee:emp-2');
    expect(e1).toBe('tenant:ten-1:employee:emp-3');
    expect(r1).not.toBe(e1);
  });

  it('keeps 16 breeds, 10 eyes, 10 badge backgrounds and both sets of five legacy IDs', () => {
    expect(CAT_BREEDS).toHaveLength(16);
    expect(CAT_EYES).toHaveLength(10);
    expect(CAT_OUTFITS).toHaveLength(10);
    expect(outfitsForBodyType('male')).toHaveLength(5);
    expect(outfitsForBodyType('female')).toHaveLength(5);
    expect(CAT_BADGE_BGS).toHaveLength(10);
  });

  it('maps every old outfit to its original successor and gives explicit choices precedence', () => {
    const expected = ['fr-court', 'sc-highland', 'han', 'ming', 'tang',
      'it-florence', 'no-hardanger', 'uz-bukhara', 'gr-peplos', 'ma-caftan'];
    for (const [i, { id, bodyType }] of CAT_OUTFITS.entries()) {
      const saved = { version: 2, bodyType, outfitId: id, breedId: 'calico_lucky', eyeId: 'violet' };
      const recipe = normalizeCatRecipe(saved)!;
      expect(recipe).toMatchObject(saved);
      expect(selectedGarment(recipe).id).toBe(expected[i]);
      const override = wardrobe[bodyType][1].id;
      expect(selectedGarment(normalizeCatRecipe({ ...saved, wardrobeId: override })!).id).toBe(override);
    }
  });

  it('generates deterministic v2 recipes and switches bodyType smoothly while preserving breed/accessories', () => {
    const r1 = defaultCatRecipeForAgent('tenant:ten-1:employee:emp-10', 'executor');
    const r2 = defaultCatRecipeForAgent('tenant:ten-1:employee:emp-10', 'executor');
    expect(r1).toEqual(r2);
    expect(r1.version).toBe(2);

    const toggled = switchRecipeBodyType(r1, r1.bodyType === 'male' ? 'female' : 'male');
    expect(toggled.bodyType).not.toBe(r1.bodyType);
    expect(toggled.breedId).toBe(r1.breedId);
    expect(toggled.eyeId).toBe(r1.eyeId);
    expect(toggled.hatId).toBe(r1.hatId);
    expect(toggled.glassesId).toBe(r1.glassesId);
    expect(outfitsForBodyType(toggled.bodyType).some((o) => o.id === toggled.outfitId)).toBe(true);
  });

  it('migrates all 8 legacy v1 topIds losslessly to v2 while stripping neckId', () => {
    const cases: readonly [
      { bodyType: 'male' | 'female'; topId: string },
      CatOutfitId,
    ][] = [
      [{ bodyType: 'male', topId: 'male_vest' }, 'male_01_suit'],
      [{ bodyType: 'male', topId: 'male_jacket' }, 'male_01_suit'],
      [{ bodyType: 'male', topId: 'male_hoodie' }, 'male_02_hoodie'],
      [{ bodyType: 'male', topId: 'male_cardigan' }, 'male_03_cardigan'],
      [{ bodyType: 'female', topId: 'female_blazer' }, 'female_01_blazer'],
      [{ bodyType: 'female', topId: 'female_blouse' }, 'female_01_blazer'],
      [{ bodyType: 'female', topId: 'female_cardigan' }, 'female_02_cardigan'],
      [{ bodyType: 'female', topId: 'female_sweater' }, 'female_03_sweater'],
    ];

    for (const [{ bodyType, topId }, expectedOutfit] of cases) {
      const migrated = normalizeCatRecipe({
        version: 1,
        bodyType,
        breedId: 'ragdoll_seal',
        eyeId: 'sapphire',
        topId,
        topColor: 'navy',
        bottomId: bodyType === 'male' ? 'male_slacks' : 'female_pleated',
        bottomColor: 'charcoal',
        hatId: 'beret',
        hatColor: 'plum',
        glassesId: 'gold_round',
        neckId: 'scarf',
        neckColor: 'crimson',
        badgeBg: 'peach_milk',
      });
      expect(migrated).toEqual({
        version: 2,
        bodyType,
        outfitId: expectedOutfit,
        breedId: 'ragdoll_seal',
        eyeId: 'sapphire',
        hatId: 'beret',
        hatColor: 'plum',
        glassesId: 'gold_round',
        badgeBg: 'peach_milk',
      });
      expect(migrated && 'neckId' in migrated).toBe(false);
      expect(migrated && 'outfitColor' in migrated).toBe(false);
      expect(migrated && 'bottomColor' in migrated).toBe(false);
    }
  });

  it('enforces R5 bodyType <-> outfitId gender invariant on malformed or cross-gender stored recipes', () => {
    const random = randomizeCatRecipe('female', 'chief');
    expect(normalizeCatRecipe(random)).toEqual(random);
    expect(normalizeCatRecipe({ version: 3 })).toBeNull();
    expect(normalizeCatRecipe(null)).toBeNull();

    // Cross-gender v2 dirty data falls back to matching bodyType default
    const crossV2Male = normalizeCatRecipe({
      version: 2,
      bodyType: 'male',
      outfitId: 'female_02_cardigan',
      breedId: 'tuxedo_cow',
    });
    expect(crossV2Male?.bodyType).toBe('male');
    expect(crossV2Male?.outfitId).toBe('male_01_suit');

    const crossV2Female = normalizeCatRecipe({
      version: 2,
      bodyType: 'female',
      outfitId: 'male_02_hoodie',
      breedId: 'calico_lucky',
    });
    expect(crossV2Female?.bodyType).toBe('female');
    expect(crossV2Female?.outfitId).toBe('female_01_blazer');

    // Cross-gender v1 dirty data + retired accessories (headphones / mic_headset) normalize cleanly
    const crossV1 = normalizeCatRecipe({
      version: 1,
      bodyType: 'male',
      topId: 'female_blazer',
      breedId: 'unknown_breed',
      hatId: 'headphones',
      glassesId: 'mic_headset',
    });
    expect(crossV1?.bodyType).toBe('male');
    expect(crossV1?.outfitId).toBe('male_01_suit');
    expect(crossV1?.breedId).toBe(CAT_BREEDS[0].id);
    expect(crossV1?.hatId).toBeNull();
    expect(crossV1?.glassesId).toBeNull();
  });

  it('keeps all supported legacy accessory choices on read and body switch', () => {
    const base = randomizeCatRecipe('male');
    for (const hatId of ['crown', 'beret', 'beanie', 'wizard', 'cap', 'guanmao']) {
      for (const glassesId of ['geek_square', 'gold_round', 'half_rim', 'shades', 'monocle', 'star_blush']) {
        const saved = { ...base, hatId, glassesId, hatColor: 'plum' as const };
        expect(normalizeCatRecipe(saved)).toEqual(saved);
        expect(switchRecipeBodyType(saved, 'female')).toMatchObject({ hatId, glassesId, hatColor: 'plum' });
      }
    }
    expect(normalizeCatRecipe({ ...base, glassesId: 'bandaid', hatColor: 'invalid' })).toEqual(base);
  });

  it('selects the four production poses and preserves the six-part idle cadence', () => {
    expect((['idle', 'working', 'sleeping', 'error'] as const).map(resolvePrimaryClipForState))
      .toEqual(['idle_breathe', 'working_typing', 'sleeping_nap', 'error_panic']);
    expect(ATELIER_IDLE_SEQUENCE).toEqual([
      'idle_breathe', 'idle_breathe', 'idle_stretch', 'idle_breathe', 'idle_breathe', 'idle_coffee',
    ]);
  });

  it('ships 20 distinct transparent fallback looks with visible artwork', () => {
    const looks = new Set<string>();
    for (const { id } of [...wardrobe.male, ...wardrobe.female]) {
      const { width, height, data } = decodeLook(resolve(import.meta.dirname, '../src/renderer/assets/wardrobe', id, 'look.png'));
      expect([width, height], id).toEqual([168, 240]);
      const alpha = data.filter((_, i) => i % 4 === 3);
      expect(alpha.filter(a => a === 0).length, id).toBeGreaterThan(2500);
      expect(alpha.filter(a => a > 200).length, id).toBeGreaterThan(2500);
      looks.add(Buffer.from(data).toString('base64'));
    }
    expect(looks.size).toBe(20);
  });
});

describe('cat-avatar store persistence & SSR safety', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists, reloads, auto-migrates legacy v1 storage, resets, and handles malformed JSON safely', () => {
    const bag = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => bag.set(k, v),
      removeItem: (k: string) => bag.delete(k),
    });

    const identity = { tenantId: 'ten-persist', role: 'executor' as const, employeeId: 'emp-9' };
    const custom = randomizeCatRecipe('female', 'executor');
    useCatAvatarStore.getState().setRecipe(identity, custom);
    expect(JSON.parse(bag.get(CAT_AVATARS_STORAGE_KEY)!)[resolveAgentAvatarKey(identity)]).toEqual(custom);
    expect(resolveRecipeForIdentity(useCatAvatarStore.getState().recipes, identity)).toEqual(custom);

    // Legacy v1 recipe stored in localStorage auto-upgrades to v2 on hydrate
    bag.set(
      CAT_AVATARS_STORAGE_KEY,
      JSON.stringify({
        'tenant:ten-legacy:chief': {
          version: 1,
          bodyType: 'male',
          breedId: 'british_blue',
          eyeId: 'amber',
          topId: 'male_hoodie',
          topColor: 'sage',
          bottomId: 'male_cargo',
          bottomColor: 'caramel',
          hatId: 'crown',
          hatColor: 'crimson',
          glassesId: 'geek_square',
          neckId: 'lanyard',
          neckColor: 'indigo',
          badgeBg: 'sky_mist',
        },
      }),
    );
    useCatAvatarStore.getState().hydrateFromStorage();
    expect(useCatAvatarStore.getState().recipes['tenant:ten-legacy:chief']).toEqual({
      version: 2,
      bodyType: 'male',
      outfitId: 'male_02_hoodie',
      breedId: 'british_blue',
      eyeId: 'amber',
      hatId: 'crown',
      hatColor: 'crimson',
      glassesId: 'geek_square',
      badgeBg: 'sky_mist',
    });

    // Corrupt storage falls back cleanly without throwing
    bag.set(CAT_AVATARS_STORAGE_KEY, '{not-valid-json');
    useCatAvatarStore.getState().hydrateFromStorage();
    expect(useCatAvatarStore.getState().recipes).toEqual({});

    // Valid manual entry reloads properly
    useCatAvatarStore.getState().setRecipeByKey('tenant:ten-persist:chief', custom);
    useCatAvatarStore.getState().hydrateFromStorage();
    expect(useCatAvatarStore.getState().recipes['tenant:ten-persist:chief']).toEqual(custom);

    useCatAvatarStore.getState().resetRecipe({ tenantId: 'ten-persist', role: 'chief' });
    expect(useCatAvatarStore.getState().recipes['tenant:ten-persist:chief']).toBeUndefined();
  });
});
