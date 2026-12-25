import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton } from '../../components/glass';
import type { DelegationSettings, ModelProfileSummary, OrganizationUnit, StaffingPolicy } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';

export function DepartmentPolicy({
  tenantId,
  settings,
  units,
  models,
  rootId,
}: {
  tenantId: string;
  settings: DelegationSettings;
  units: OrganizationUnit[];
  models: ModelProfileSummary[];
  rootId: string;
}) {
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const { policy } = settings;
  const save = useMutation({
    retry: false,
    mutationFn: (next: StaffingPolicy | null) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== tenantId) throw new Error(t('policy.companySwitched'));
      return client!.configureStaffingPolicy!(tenantId, { ...settings, policy: next }, createOperationKey(), {
        signal,
      });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') }),
  });
  if (!client?.configureStaffingPolicy) return null;
  const style = 'apple-input w-full px-2 py-1.5';
  return (
    <details className="rounded-lg border border-[var(--canvas-hairline)] p-3 text-sm">
      <summary className="cursor-pointer font-medium">{t(policy ? 'policy.summaryConfigured' : 'policy.summaryUnset')}</summary>
      <form
        className="mt-3 space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          save.mutate({
            unitIds: data.getAll('unit').map(String),
            createUnitParentIds: data.has('create') ? [rootId] : [],
            hireUnderParentIds: data.has('hire') ? [rootId] : [],
            modelProfileId: String(data.get('model')),
            apps: data.has('memory') ? ['office', 'memory'] : ['office'],
            maxActive: Number(data.get('active')),
            maxCreatesPerDay: Number(data.get('daily')),
          });
        }}
      >
        <fieldset disabled={save.isPending} className="space-y-2">
          <label className="block">
            <input type="checkbox" name="create" defaultChecked={policy?.createUnitParentIds?.includes(rootId)} />{' '}
            {t('policy.allowCreateUnits')}
          </label>
          <label className="block">
            <input type="checkbox" name="hire" defaultChecked={policy?.hireUnderParentIds?.includes(rootId)} />{' '}
            {t('policy.allowHireDirect')}
          </label>
          <p className="text-xs">{t('policy.hint')}</p>
          <div className="flex flex-wrap gap-3">
            {units
              .filter((unit) => unit.active)
              .map((unit) => (
                <label key={unit.unitId}>
                  <input
                    type="checkbox"
                    name="unit"
                    value={unit.unitId}
                    defaultChecked={policy?.unitIds.includes(unit.unitId)}
                  />{' '}
                  {unit.name}
                </label>
              ))}
          </div>
          <label className="block">
            {t('policy.modelLabel')}
            <select className={style} name="model" required defaultValue={policy?.modelProfileId ?? ''}>
              <option value="">{t('policy.selectModel')}</option>
              {models
                .filter((row) => row.status === 'valid')
                .map((row) => (
                  <option key={row.profileId} value={row.profileId}>
                    {row.label}
                  </option>
                ))}
            </select>
          </label>
          <label className="block">
            <input name="memory" type="checkbox" defaultChecked={policy?.apps.includes('memory')} /> {t('policy.allowMemory')}
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label>
              {t('policy.maxActive')}
              <input name="active" className={style} type="number" min="1" required defaultValue={policy?.maxActive} />
            </label>
            <label>
              {t('policy.maxDaily')}
              <input
                name="daily"
                className={style}
                type="number"
                min="1"
                max="32"
                required
                defaultValue={policy?.maxCreatesPerDay}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <GlassButton type="submit" size="sm">
              {t('policy.save')}
            </GlassButton>
            {policy && (
              <GlassButton type="button" variant="subtle" size="sm" onClick={() => save.mutate(null)}>
                {t('policy.revoke')}
              </GlassButton>
            )}
          </div>
        </fieldset>
        {save.isError && <p role="alert">{t('policy.saveError')}</p>}
      </form>
    </details>
  );
}
