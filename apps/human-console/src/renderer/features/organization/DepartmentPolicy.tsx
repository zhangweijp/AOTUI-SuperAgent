import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton } from '../../components/glass';
import type { DelegationSettings, ModelProfileSummary, OrganizationUnit, StaffingPolicy } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';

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
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const { policy } = settings;
  const save = useMutation({
    retry: false,
    mutationFn: (next: StaffingPolicy | null) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== tenantId) throw new Error('公司已切换');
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
      <summary className="cursor-pointer font-medium">Chief 建部与增员授权 · {policy ? '已配置' : '未授权'}</summary>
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
            按获批提案设立公司直属部门
          </label>
          <label className="block">
            <input type="checkbox" name="hire" defaultChecked={policy?.hireUnderParentIds?.includes(rootId)} />{' '}
            为所有已发布、接单中的直属专业部增员，含今后新建的部门
          </label>
          <p className="text-xs">也可单独指定现有部门。建部权限与增员权限分别生效。</p>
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
            新成员使用的模型
            <select className={style} name="model" required defaultValue={policy?.modelProfileId ?? ''}>
              <option value="">选择可用模型</option>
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
            <input name="memory" type="checkbox" defaultChecked={policy?.apps.includes('memory')} /> 除 Office
            外允许使用个人记忆
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label>
              在岗上限
              <input name="active" className={style} type="number" min="1" required defaultValue={policy?.maxActive} />
            </label>
            <label>
              每日新增上限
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
              保存授权
            </GlassButton>
            {policy && (
              <GlassButton type="button" variant="subtle" size="sm" onClick={() => save.mutate(null)}>
                撤销授权
              </GlassButton>
            )}
          </div>
        </fieldset>
        {save.isError && <p role="alert">未确认保存。请检查授权范围、额度和最新配置。</p>}
      </form>
    </details>
  );
}
