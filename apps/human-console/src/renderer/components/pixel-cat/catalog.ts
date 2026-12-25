import type {
  CatBadgeBgId,
  CatBodyType,
  CatBreedId,
  CatEyeId,
  CatOutfitId,
} from '../../contracts/cat-avatar';
import { tNs } from '../../i18n';

export type RgbTuple = readonly [number, number, number];
export interface CatBreedDef {
  readonly id: CatBreedId;
  readonly name: string;
  readonly tag: string;
  readonly defaultEye: CatEyeId;
  readonly defaultBadgeBg: CatBadgeBgId;
}

export interface CatEyeDef {
  readonly id: CatEyeId;
  readonly name: string;
  readonly swatchLeft: string;
  readonly swatchRight: string;
}

export interface CatOutfitDef {
  readonly id: CatOutfitId;
  readonly bodyType: CatBodyType;
}

export interface CatBadgeBgDef {
  readonly id: CatBadgeBgId;
  readonly name: string;
  readonly hex: string;
  readonly rgb: RgbTuple;
}

// Preserve order for deterministic defaults and cross-body legacy outfit mapping.
export const CAT_OUTFITS: readonly CatOutfitDef[] = [
  { id: 'male_01_suit', bodyType: 'male' },
  { id: 'male_02_hoodie', bodyType: 'male' },
  { id: 'male_03_cardigan', bodyType: 'male' },
  { id: 'male_hanfu_ming', bodyType: 'male' },
  { id: 'male_cyber_tech', bodyType: 'male' },
  { id: 'female_01_blazer', bodyType: 'female' },
  { id: 'female_02_cardigan', bodyType: 'female' },
  { id: 'female_03_sweater', bodyType: 'female' },
  { id: 'female_hanfu_mamian', bodyType: 'female' },
  { id: 'female_trench_cape', bodyType: 'female' },
];

export const CAT_BREEDS: readonly CatBreedDef[] = [
  {
    id: 'ginger_tabby',
    get name() { return tNs('wardrobe', 'breeds.ginger_tabby.name'); },
    get tag() { return tNs('wardrobe', 'breeds.ginger_tabby.tag'); },
    defaultEye: 'emerald',
    defaultBadgeBg: 'warm_cream',
  },
  {
    id: 'british_blue',
    get name() { return tNs('wardrobe', 'breeds.british_blue.name'); },
    get tag() { return tNs('wardrobe', 'breeds.british_blue.tag'); },
    defaultEye: 'amber',
    defaultBadgeBg: 'sky_mist',
  },
  {
    id: 'british_bicolor',
    get name() { return tNs('wardrobe', 'breeds.british_bicolor.name'); },
    get tag() { return tNs('wardrobe', 'breeds.british_bicolor.tag'); },
    defaultEye: 'amber',
    defaultBadgeBg: 'sky_mist',
  },
  {
    id: 'american_silver_tabby',
    get name() { return tNs('wardrobe', 'breeds.american_silver_tabby.name'); },
    get tag() { return tNs('wardrobe', 'breeds.american_silver_tabby.tag'); },
    defaultEye: 'emerald',
    defaultBadgeBg: 'slate_fog',
  },
  {
    id: 'ragdoll_seal',
    get name() { return tNs('wardrobe', 'breeds.ragdoll_seal.name'); },
    get tag() { return tNs('wardrobe', 'breeds.ragdoll_seal.tag'); },
    defaultEye: 'sapphire',
    defaultBadgeBg: 'peach_milk',
  },
  {
    id: 'ragdoll_blue',
    get name() { return tNs('wardrobe', 'breeds.ragdoll_blue.name'); },
    get tag() { return tNs('wardrobe', 'breeds.ragdoll_blue.tag'); },
    defaultEye: 'sapphire',
    defaultBadgeBg: 'sky_mist',
  },
  {
    id: 'siamese_seal',
    get name() { return tNs('wardrobe', 'breeds.siamese_seal.name'); },
    get tag() { return tNs('wardrobe', 'breeds.siamese_seal.tag'); },
    defaultEye: 'sapphire',
    defaultBadgeBg: 'blush_petal',
  },
  {
    id: 'golden_shaded',
    get name() { return tNs('wardrobe', 'breeds.golden_shaded.name'); },
    get tag() { return tNs('wardrobe', 'breeds.golden_shaded.tag'); },
    defaultEye: 'emerald',
    defaultBadgeBg: 'butter_sun',
  },
  {
    id: 'silver_shaded',
    get name() { return tNs('wardrobe', 'breeds.silver_shaded.name'); },
    get tag() { return tNs('wardrobe', 'breeds.silver_shaded.tag'); },
    defaultEye: 'emerald',
    defaultBadgeBg: 'mint_dew',
  },
  {
    id: 'tuxedo_cow',
    get name() { return tNs('wardrobe', 'breeds.tuxedo_cow.name'); },
    get tag() { return tNs('wardrobe', 'breeds.tuxedo_cow.tag'); },
    defaultEye: 'emerald',
    defaultBadgeBg: 'slate_fog',
  },
  {
    id: 'calico_lucky',
    get name() { return tNs('wardrobe', 'breeds.calico_lucky.name'); },
    get tag() { return tNs('wardrobe', 'breeds.calico_lucky.tag'); },
    defaultEye: 'honey',
    defaultBadgeBg: 'warm_cream',
  },
  {
    id: 'midnight_black',
    get name() { return tNs('wardrobe', 'breeds.midnight_black.name'); },
    get tag() { return tNs('wardrobe', 'breeds.midnight_black.tag'); },
    defaultEye: 'amber',
    defaultBadgeBg: 'mint_dew',
  },
  {
    id: 'white_odd_eye',
    get name() { return tNs('wardrobe', 'breeds.white_odd_eye.name'); },
    get tag() { return tNs('wardrobe', 'breeds.white_odd_eye.tag'); },
    defaultEye: 'odd_blue_gold',
    defaultBadgeBg: 'lavender_haze',
  },
  {
    id: 'dragon_li',
    get name() { return tNs('wardrobe', 'breeds.dragon_li.name'); },
    get tag() { return tNs('wardrobe', 'breeds.dragon_li.tag'); },
    defaultEye: 'emerald',
    defaultBadgeBg: 'sage_soft',
  },
  {
    id: 'cream_british',
    get name() { return tNs('wardrobe', 'breeds.cream_british.name'); },
    get tag() { return tNs('wardrobe', 'breeds.cream_british.tag'); },
    defaultEye: 'honey',
    defaultBadgeBg: 'butter_sun',
  },
  {
    id: 'lilac_sakura',
    get name() { return tNs('wardrobe', 'breeds.lilac_sakura.name'); },
    get tag() { return tNs('wardrobe', 'breeds.lilac_sakura.tag'); },
    defaultEye: 'violet',
    defaultBadgeBg: 'lavender_haze',
  },
];

export const CAT_EYES: readonly CatEyeDef[] = [
  { id: 'emerald', get name() { return tNs('wardrobe', 'eyes.emerald'); }, swatchLeft: '#46a85c', swatchRight: '#46a85c' },
  { id: 'amber', get name() { return tNs('wardrobe', 'eyes.amber'); }, swatchLeft: '#e8a832', swatchRight: '#e8a832' },
  { id: 'sapphire', get name() { return tNs('wardrobe', 'eyes.sapphire'); }, swatchLeft: '#4c98e8', swatchRight: '#4c98e8' },
  { id: 'honey', get name() { return tNs('wardrobe', 'eyes.honey'); }, swatchLeft: '#c48636', swatchRight: '#c48636' },
  { id: 'violet', get name() { return tNs('wardrobe', 'eyes.violet'); }, swatchLeft: '#966ce0', swatchRight: '#966ce0' },
  { id: 'crimson', get name() { return tNs('wardrobe', 'eyes.crimson'); }, swatchLeft: '#d8546e', swatchRight: '#d8546e' },
  { id: 'aqua', get name() { return tNs('wardrobe', 'eyes.aqua'); }, swatchLeft: '#40c4c8', swatchRight: '#40c4c8' },
  { id: 'odd_blue_gold', get name() { return tNs('wardrobe', 'eyes.odd_blue_gold'); }, swatchLeft: '#4c98e8', swatchRight: '#e8a832' },
  { id: 'odd_green_violet', get name() { return tNs('wardrobe', 'eyes.odd_green_violet'); }, swatchLeft: '#46a85c', swatchRight: '#966ce0' },
  { id: 'odd_aqua_amber', get name() { return tNs('wardrobe', 'eyes.odd_aqua_amber'); }, swatchLeft: '#40c4c8', swatchRight: '#ec9c34' },
];

export const CAT_BADGE_BGS: readonly CatBadgeBgDef[] = [
  { id: 'warm_cream', get name() { return tNs('wardrobe', 'badgeBgs.warm_cream'); }, hex: '#fdf0dc', rgb: [253, 240, 220] },
  { id: 'sky_mist', get name() { return tNs('wardrobe', 'badgeBgs.sky_mist'); }, hex: '#e2ecfb', rgb: [226, 236, 251] },
  { id: 'mint_dew', get name() { return tNs('wardrobe', 'badgeBgs.mint_dew'); }, hex: '#dbf3ec', rgb: [219, 243, 236] },
  { id: 'blush_petal', get name() { return tNs('wardrobe', 'badgeBgs.blush_petal'); }, hex: '#fae5ea', rgb: [250, 229, 234] },
  { id: 'lavender_haze', get name() { return tNs('wardrobe', 'badgeBgs.lavender_haze'); }, hex: '#ece6fa', rgb: [236, 230, 250] },
  { id: 'butter_sun', get name() { return tNs('wardrobe', 'badgeBgs.butter_sun'); }, hex: '#fcf4d6', rgb: [252, 244, 214] },
  { id: 'sage_soft', get name() { return tNs('wardrobe', 'badgeBgs.sage_soft'); }, hex: '#e3f0e2', rgb: [227, 240, 226] },
  { id: 'peach_milk', get name() { return tNs('wardrobe', 'badgeBgs.peach_milk'); }, hex: '#fce9df', rgb: [252, 233, 223] },
  { id: 'slate_fog', get name() { return tNs('wardrobe', 'badgeBgs.slate_fog'); }, hex: '#e7ebf0', rgb: [231, 235, 240] },
  { id: 'amber_glow', get name() { return tNs('wardrobe', 'badgeBgs.amber_glow'); }, hex: '#fbe7c6', rgb: [251, 231, 198] },
];

export function getBreedById(id: CatBreedId): CatBreedDef {
  return CAT_BREEDS.find((b) => b.id === id) ?? CAT_BREEDS[0];
}

export function getEyeById(id: CatEyeId): CatEyeDef {
  return CAT_EYES.find((e) => e.id === id) ?? CAT_EYES[0];
}

export function getBadgeBgById(id: CatBadgeBgId): CatBadgeBgDef {
  return CAT_BADGE_BGS.find((b) => b.id === id) ?? CAT_BADGE_BGS[0];
}

export function outfitsForBodyType(bodyType: CatBodyType): readonly CatOutfitDef[] {
  return CAT_OUTFITS.filter((o) => o.bodyType === bodyType);
}
