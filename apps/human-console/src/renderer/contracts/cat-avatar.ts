import type {
  AgentActivitySummary,
  BlockingReason,
  EmployeeRole,
  HostRuntimeStatus,
} from './api';
import { deriveAgentPanelStatus } from './status-mapping';
import { tNs } from '../i18n';

export type CatBodyType = 'male' | 'female';

export type CatActivityState = 'idle' | 'sleeping' | 'working' | 'error';

export type CatBreedId =
  | 'ginger_tabby'
  | 'british_blue'
  | 'british_bicolor'
  | 'american_silver_tabby'
  | 'ragdoll_seal'
  | 'ragdoll_blue'
  | 'siamese_seal'
  | 'golden_shaded'
  | 'silver_shaded'
  | 'tuxedo_cow'
  | 'calico_lucky'
  | 'midnight_black'
  | 'white_odd_eye'
  | 'dragon_li'
  | 'cream_british'
  | 'lilac_sakura';

export type CatEyeId =
  | 'emerald'
  | 'amber'
  | 'sapphire'
  | 'honey'
  | 'violet'
  | 'crimson'
  | 'aqua'
  | 'odd_blue_gold'
  | 'odd_green_violet'
  | 'odd_aqua_amber';

export type CatGarmentColorId =
  | 'navy'
  | 'cream'
  | 'charcoal'
  | 'crimson'
  | 'sage'
  | 'indigo'
  | 'caramel'
  | 'plum'
  | 'sakura'
  | 'teal';

export type CatBadgeBgId =
  | 'warm_cream'
  | 'sky_mist'
  | 'mint_dew'
  | 'blush_petal'
  | 'lavender_haze'
  | 'butter_sun'
  | 'sage_soft'
  | 'peach_milk'
  | 'slate_fog'
  | 'amber_glow';

export type CatOutfitId =
  | 'male_01_suit'
  | 'male_02_hoodie'
  | 'male_03_cardigan'
  | 'male_hanfu_ming'
  | 'male_cyber_tech'
  | 'female_01_blazer'
  | 'female_02_cardigan'
  | 'female_03_sweater'
  | 'female_hanfu_mamian'
  | 'female_trench_cape';

export interface CatAvatarRecipe {
  version: 2;
  bodyType: CatBodyType;
  /** User explicitly selected a sex. Missing on older or fully random recipes. */
  bodyTypeLocked?: true;
  outfitId: CatOutfitId;
  wardrobeId?: import('./wardrobe').WardrobeId;
  breedId: CatBreedId;
  eyeId: CatEyeId;
  /** Legacy accessory preferences survive round trips through the current wardrobe. */
  hatId: string | null;
  hatColor: CatGarmentColorId;
  glassesId: string | null;
  badgeBg: CatBadgeBgId;
}

export interface AgentAvatarIdentity {
  tenantId?: string | null;
  role?: EmployeeRole | null;
  employeeId?: string | null;
}

export function resolveCatActivityState(
  activity?: Pick<AgentActivitySummary, 'hostStatus' | 'blockingReason'> | null,
): CatActivityState {
  return deriveAgentPanelStatus(activity).catState;
}

export function resolveCatStateFromRaw(
  hostStatus?: HostRuntimeStatus | null,
  blockingReason: BlockingReason = 'none',
): CatActivityState {
  return resolveCatActivityState({ hostStatus: hostStatus ?? { primary: 'Dormant' }, blockingReason });
}

export function formatCatActivityLabel(state: CatActivityState): string {
  switch (state) {
    case 'idle':
      return tNs('wardrobe', 'activity.idle');
    case 'working':
      return tNs('wardrobe', 'activity.working');
    case 'sleeping':
      return tNs('wardrobe', 'activity.sleeping');
    case 'error':
      return tNs('wardrobe', 'activity.error');
  }
}

export function resolveAgentAvatarKey(identity: AgentAvatarIdentity): string {
  const tenant = identity.tenantId?.trim();
  const employee = identity.employeeId?.trim();
  if (identity.role === 'chief') {
    if (tenant) return `tenant:${tenant}:chief`;
    if (employee) return `employee:${employee}:chief`;
    return 'default:chief';
  }
  if (tenant && employee) {
    return `tenant:${tenant}:employee:${employee}`;
  }
  if (employee) {
    return `employee:${employee}`;
  }
  if (tenant) {
    return `tenant:${tenant}:chief`;
  }
  return `role:${identity.role ?? 'executor'}`;
}
