import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanySummary, EmployeeModelSwitch } from '../contracts/api';
import { defaultFor, isManual, rememberBinding, roleModels, saveDefaults } from './role-models';

const company: CompanySummary = {
  tenantId: 'alpha', name: 'Luna', createdAt: '', status: 'active', overview: '',
  staffingModels: { executor: 'fast', router: 'plan' },
};
const state: EmployeeModelSwitch = {
  controlRevision: 1, currentProfileId: 'fast', currentProfileRevision: 1, switchRevision: 0, status: 'available',
};

describe('role model preferences', () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => map.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses fast for execution, falls back for planning and isolates workspaces', () => {
    expect(defaultFor(roleModels(company), 'chief')).toBe('plan');
    expect(defaultFor(roleModels(company), 'department_router')).toBe('plan');
    expect(defaultFor(roleModels(company), 'executor')).toBe('fast');
    saveDefaults('alpha', { fast: 'new', thinking: '' });
    expect(defaultFor(roleModels(company), 'chief')).toBe('new');
    expect(defaultFor(roleModels(company), 'department_router')).toBe('new');
    expect(roleModels({ ...company, tenantId: 'beta' }).fast).toBe('fast');
    expect(() => saveDefaults('alpha', { fast: '', thinking: 'plan' })).toThrow();
  });

  it('keeps an explicit selection even when it happens to match the role default', () => {
    expect(isManual('alpha', 'one', state, 'fast')).toBe(false);
    rememberBinding('alpha', 'one', { manual: true, profileId: 'fast', revision: 0 });
    expect(isManual('alpha', 'one', state, 'fast')).toBe(true);
    expect(isManual('alpha', 'two', state, 'fast')).toBe(false);
    expect(isManual('beta', 'one', state, 'fast')).toBe(false);
    rememberBinding('alpha', 'one', { manual: false, profileId: 'fast', revision: 0 });
    expect(isManual('alpha', 'one', state, 'fast')).toBe(false);
  });

  it('protects existing overrides, pending changes and external changes', () => {
    expect(isManual('alpha', 'one', state, 'other')).toBe(true);
    const pending = { ...state, status: 'pending' as const, targetProfileId: 'plan', switchRevision: 1 };
    expect(isManual('alpha', 'one', pending, 'fast')).toBe(true);
    rememberBinding('alpha', 'one', { manual: false, profileId: 'plan', revision: 1 });
    expect(isManual('alpha', 'one', pending, 'fast')).toBe(false);
    expect(isManual('alpha', 'one', { ...pending, switchRevision: 2 }, 'plan')).toBe(true);
  });
});
