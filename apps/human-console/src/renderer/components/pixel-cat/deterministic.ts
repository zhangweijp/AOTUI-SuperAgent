import { selectedGarment, wardrobe, type WardrobeId } from '../../contracts/wardrobe';
import type { EmployeeRole } from '../../contracts/api';
import type {
  CatAvatarRecipe,
  CatBodyType,
  CatGarmentColorId,
  CatOutfitId,
} from '../../contracts/cat-avatar';
import {
  CAT_BADGE_BGS,
  CAT_BREEDS,
  CAT_EYES,
  outfitsForBodyType,
} from './catalog';

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function makeRng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function pick<T>(list: readonly T[], rng: () => number): T {
  return list[Math.floor(rng() * list.length) % list.length];
}

// Validate retired fields without discarding saved choices from older consoles.
const legacyHats = ['crown', 'beret', 'beanie', 'wizard', 'cap', 'guanmao'];
const legacyGlasses = ['geek_square', 'gold_round', 'half_rim', 'shades', 'monocle', 'star_blush'];
const legacyHatColors: CatGarmentColorId[] = [
  'navy', 'cream', 'charcoal', 'crimson', 'sage', 'indigo', 'caramel', 'plum', 'sakura', 'teal',
];

const V1_TOP_TO_V3_OUTFIT: Readonly<Record<string, CatOutfitId>> = {
  male_vest: 'male_01_suit',
  male_jacket: 'male_01_suit',
  male_hoodie: 'male_02_hoodie',
  male_cardigan: 'male_03_cardigan',
  female_blazer: 'female_01_blazer',
  female_blouse: 'female_01_blazer',
  female_cardigan: 'female_02_cardigan',
  female_sweater: 'female_03_sweater',
};

/**
 * 根据全局身份键 + 角色岗位确定性生成默认猫设，
 * 未自定义的成员在刷新后沿用相同搭配。
 */
export function defaultCatRecipeForAgent(
  avatarKey: string,
  role?: EmployeeRole | null,
): CatAvatarRecipe {
  const seed = fnv1a32(`${avatarKey}::${role ?? 'executor'}`);
  const rng = makeRng(seed);

  const bodyType: CatBodyType = rng() < 0.5 ? 'female' : 'male';
  const breed = pick(CAT_BREEDS, rng);
  const outfits = outfitsForBodyType(bodyType);

  const outfitId = pick(outfits, rng).id;
  const garment = pick<{id: WardrobeId}>(wardrobe[bodyType], rng);

  return {
    version: 2,
    bodyType,
    outfitId,
    wardrobeId: garment.id,
    breedId: breed.id,
    eyeId: rng() < 0.75 ? breed.defaultEye : pick(CAT_EYES, rng).id,
    hatId: null,
    hatColor: 'crimson',
    glassesId: null,
    badgeBg: breed.defaultBadgeBg,
  };
}

export function randomizeCatRecipe(
  preferredBodyType?: CatBodyType,
  _role?: EmployeeRole | null,
): CatAvatarRecipe {
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const rng = makeRng(fnv1a32(nonce));
  const bodyType: CatBodyType = preferredBodyType ?? (rng() < 0.5 ? 'female' : 'male');
  const breed = pick(CAT_BREEDS, rng);
  const outfit = pick(outfitsForBodyType(bodyType), rng);

  return {
    version: 2,
    bodyType,
    ...(preferredBodyType ? { bodyTypeLocked: true as const } : {}),
    outfitId: outfit.id,
    breedId: breed.id,
    eyeId: pick(CAT_EYES, rng).id,
    wardrobeId: pick<{id: WardrobeId}>(wardrobe[bodyType], rng).id,
    hatId: null,
    hatColor: 'crimson',
    glassesId: null,
    badgeBg: pick(CAT_BADGE_BGS, rng).id,
  };
}

export function rerollCat(recipe: CatAvatarRecipe): CatAvatarRecipe {
  return randomizeCatRecipe(recipe.bodyTypeLocked ? recipe.bodyType : undefined);
}

export function chooseCatSex(recipe: CatAvatarRecipe, sex: CatBodyType | null): CatAvatarRecipe {
  if (sex) return { ...switchRecipeBodyType(recipe, sex), bodyTypeLocked: true };
  const { bodyTypeLocked: _, ...unlocked } = recipe;
  return unlocked;
}

/** 切换公母时按套装位置映射，保留品种和瞳色 */
export function switchRecipeBodyType(
  recipe: CatAvatarRecipe,
  nextBodyType: CatBodyType,
): CatAvatarRecipe {
  if (recipe.bodyType === nextBodyType) return recipe;
  const prevOutfits = outfitsForBodyType(recipe.bodyType);
  const nextOutfits = outfitsForBodyType(nextBodyType);
  const idx = Math.max(0, prevOutfits.findIndex((o) => o.id === recipe.outfitId));

  const selected = selectedGarment(recipe);
  const position = wardrobe[recipe.bodyType].findIndex(o => o.id === selected.id);
  return {
    ...recipe,
    wardrobeId: wardrobe[nextBodyType][position].id,
    bodyType: nextBodyType,
    outfitId: nextOutfits[idx % nextOutfits.length].id,
  };
}

/**
 * 归一化并校验本地存储配方：
 * - 接受 v1、v2 配方，保留旧版穿搭字段供兼容读取。
 * - 强制保证 `bodyType ↔ outfitId` 性别归属不变量（R5），跨性别脏数据回退至对应体型首套整装。
 */
export function normalizeCatRecipe(raw: unknown): CatAvatarRecipe | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const ver = r.version;
  if (ver !== 1 && ver !== 2) return null;

  const bodyType: CatBodyType =
    r.bodyType === 'male' ? 'male' : r.bodyType === 'female' ? 'female' : 'female';
  const breed = CAT_BREEDS.find((b) => b.id === r.breedId) ?? CAT_BREEDS[0];
  const eye =
    CAT_EYES.find((e) => e.id === r.eyeId) ??
    CAT_EYES.find((e) => e.id === breed.defaultEye) ??
    CAT_EYES[0];

  const validOutfits = outfitsForBodyType(bodyType);
  let candidateOutfitId: unknown = r.outfitId;
  if (ver === 1 && typeof r.topId === 'string') {
    candidateOutfitId = V1_TOP_TO_V3_OUTFIT[r.topId];
  }
  const garment = wardrobe[bodyType].find(o => o.id === r.wardrobeId);
  const matchedOutfit = validOutfits.find((o) => o.id === candidateOutfitId) ?? validOutfits[0];

  const hatColor = legacyHatColors.find(color => color === r.hatColor) ?? 'crimson';
  const hatId =
    typeof r.hatId === 'string' && legacyHats.includes(r.hatId) ? r.hatId : null;
  const glassesId =
    typeof r.glassesId === 'string' && legacyGlasses.includes(r.glassesId)
      ? r.glassesId
      : null;
  const badgeBg = CAT_BADGE_BGS.some((b) => b.id === r.badgeBg)
    ? (r.badgeBg as CatAvatarRecipe['badgeBg'])
    : breed.defaultBadgeBg;

  return {
    version: 2,
    bodyType,
    ...(r.bodyTypeLocked === true && r.bodyType === bodyType ? { bodyTypeLocked: true as const } : {}),
    outfitId: matchedOutfit.id,
    ...(garment ? { wardrobeId: garment.id } : {}),
    breedId: breed.id,
    eyeId: eye.id,
    hatId,
    hatColor,
    glassesId,
    badgeBg,
  };
}
