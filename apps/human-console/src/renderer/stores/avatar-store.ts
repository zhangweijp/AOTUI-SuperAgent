import { useMemo } from 'react';
import { create } from 'zustand';
import type {
  AgentAvatarIdentity,
  CatAvatarRecipe,
} from '../contracts/cat-avatar';
import { resolveAgentAvatarKey } from '../contracts/cat-avatar';
import {
  defaultCatRecipeForAgent,
  normalizeCatRecipe,
} from '../components/pixel-cat/deterministic';

export const CAT_AVATARS_STORAGE_KEY = 'human-console:v1:cat-avatars';

type RecipeMap = Record<string, CatAvatarRecipe>;

function readStoredRecipes(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): RecipeMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(CAT_AVATARS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: RecipeMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key !== 'string' || !key) continue;
      const normalized = normalizeCatRecipe(value);
      if (normalized) clean[key] = normalized;
    }
    return clean;
  } catch {
    return {};
  }
}

function writeStoredRecipes(
  map: RecipeMap,
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(CAT_AVATARS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 受限存储环境静默降级
  }
}

interface CatAvatarStoreState {
  recipes: RecipeMap;
  setRecipe: (identity: AgentAvatarIdentity, recipe: CatAvatarRecipe) => void;
  setRecipeByKey: (avatarKey: string, recipe: CatAvatarRecipe) => void;
  resetRecipe: (identity: AgentAvatarIdentity) => void;
  hydrateFromStorage: () => void;
}

export const useCatAvatarStore = create<CatAvatarStoreState>((set) => ({
  recipes: readStoredRecipes(),

  setRecipe: (identity, recipe) => {
    const key = resolveAgentAvatarKey(identity);
    const normalized = normalizeCatRecipe(recipe);
    if (!normalized) return;
    set((state) => {
      const next = { ...state.recipes, [key]: normalized };
      writeStoredRecipes(next);
      return { recipes: next };
    });
  },

  setRecipeByKey: (avatarKey, recipe) => {
    const normalized = normalizeCatRecipe(recipe);
    if (!avatarKey || !normalized) return;
    set((state) => {
      const next = { ...state.recipes, [avatarKey]: normalized };
      writeStoredRecipes(next);
      return { recipes: next };
    });
  },

  resetRecipe: (identity) => {
    const key = resolveAgentAvatarKey(identity);
    set((state) => {
      if (!(key in state.recipes)) return state;
      const next = { ...state.recipes };
      delete next[key];
      writeStoredRecipes(next);
      return { recipes: next };
    });
  },

  hydrateFromStorage: () => {
    set({ recipes: readStoredRecipes() });
  },
}));

export function resolveRecipeForIdentity(
  recipes: RecipeMap,
  identity: AgentAvatarIdentity,
): CatAvatarRecipe {
  const key = resolveAgentAvatarKey(identity);
  return recipes[key] ?? defaultCatRecipeForAgent(key, identity.role);
}

export function useAgentCatRecipe(identity: AgentAvatarIdentity): CatAvatarRecipe {
  const key = resolveAgentAvatarKey(identity);
  const saved = useCatAvatarStore((s) => s.recipes[key]);
  return useMemo(
    () => saved ?? defaultCatRecipeForAgent(key, identity.role),
    [saved, key, identity.role],
  );
}
