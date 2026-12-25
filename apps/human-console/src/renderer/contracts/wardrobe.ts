import type { CatAvatarRecipe, CatBodyType, CatOutfitId } from './cat-avatar';
import { tNs } from '../i18n';

function garmentEntry<T extends string>(id: T): {
  readonly id: T;
  readonly name: string;
  readonly style: string;
} {
  return {
    id,
    get name() {
      return tNs('wardrobe', `garments.${id}.name`);
    },
    get style() {
      return tNs('wardrobe', `garments.${id}.style`);
    },
  };
}

export const wardrobe = {
  male: [
    garmentEntry('han'),
    garmentEntry('jin'),
    garmentEntry('tang'),
    garmentEntry('ming'),
    garmentEntry('sc-highland'),
    garmentEntry('ir-safavid'),
    garmentEntry('rome-toga'),
    garmentEntry('fr-court'),
    garmentEntry('pe-uncu'),
    garmentEntry('ng-agbada'),
  ],
  female: [
    garmentEntry('gr-peplos'),
    garmentEntry('ottoman-entari'),
    garmentEntry('eg-linen'),
    garmentEntry('in-nivi'),
    garmentEntry('mx-tehuana'),
    garmentEntry('no-hardanger'),
    garmentEntry('ma-caftan'),
    garmentEntry('ua-poltava'),
    garmentEntry('it-florence'),
    garmentEntry('uz-bukhara'),
  ],
} as const;

export type WardrobeId = (typeof wardrobe)[CatBodyType][number]['id'];

// Keep the v1/v2 outfit IDs readable by older clients. A legacy choice
// resolves consistently without rewriting stored preferences before the user saves.
const legacy: Record<CatOutfitId, WardrobeId> = {
  male_01_suit: 'fr-court', male_02_hoodie: 'sc-highland', male_03_cardigan: 'han',
  male_hanfu_ming: 'ming', male_cyber_tech: 'tang',
  female_01_blazer: 'it-florence', female_02_cardigan: 'no-hardanger',
  female_03_sweater: 'uz-bukhara', female_hanfu_mamian: 'gr-peplos', female_trench_cape: 'ma-caftan',
};

export function selectedGarment(recipe: CatAvatarRecipe) {
  const choices = wardrobe[recipe.bodyType];
  return choices.find(o => o.id === recipe.wardrobeId)
    ?? choices.find(o => o.id === legacy[recipe.outfitId]) ?? choices[0];
}
