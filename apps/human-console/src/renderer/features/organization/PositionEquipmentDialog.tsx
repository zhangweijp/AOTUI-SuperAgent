import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import type { OrganizationPosition, PublishPositionBriefInput, UpdatePositionAppsInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';

type EquipmentUpdate = { kind: 'apps'; input: UpdatePositionAppsInput } |
  { kind: 'brief'; input: PublishPositionBriefInput };

export function PositionEquipmentDialog({ tenantId, position, section, onClose }: {
  tenantId: string;
  position: OrganizationPosition;
  section: EquipmentUpdate['kind'];
  onClose(): void;
}) {
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [originalTenantId] = useState(tenantId);
  const [original] = useState(position);
  const [memory, setMemory] = useState(position.apps.includes('memory'));
  const [brief, setBrief] = useState(position.brief);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const refresh = () => cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
  const save = useMutation({
    retry: false,
    mutationFn: async (update: EquipmentUpdate) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== originalTenantId || tenantId !== originalTenantId) throw new Error(t('equipment.companySwitched'));
      if (update.kind === 'apps' && client?.updatePositionApps) {
        await client.updatePositionApps(tenantId, original.positionId, update.input, { signal });
      } else if (update.kind === 'brief' && client?.publishPositionBrief) {
        await client.publishPositionBrief(tenantId, original.positionId, update.input, { signal });
      } else {
        throw new Error(t('equipment.cannotUpdate'));
      }
    },
    onSuccess: async () => { await refresh(); onClose(); },
  });
  const retry = save.isError && (!(save.error instanceof ApiClientError) || save.error.status === 0 || save.error.status >= 500)
    ? save.variables : undefined;
  const stale = position.positionId !== original.positionId || !position.active || position.revision !== original.revision;
  const supported = Boolean(section === 'apps' ? client?.updatePositionApps : client?.publishPositionBrief);
  const locked = save.isPending || Boolean(retry) || stale || !supported;
  const validBrief = Boolean(brief.trim()) && !brief.includes('\0') && new TextEncoder().encode(brief.trim()).length <= 8192;
  const updated = section === 'apps' ? memory !== original.apps.includes('memory') :
    validBrief && brief.trim() !== original.brief;

  function submit() {
    if (save.isPending || !supported || tenantId !== originalTenantId) return;
    if (retry) {
      save.mutate(retry);
      return;
    }
    if (stale || !updated) return;
    const scope = { operationKey: createOperationKey(), expectedRevision: original.revision };
    if (section === 'apps') {
      const apps = original.apps.filter(id => id !== 'memory');
      if (memory) apps.push('memory');
      save.mutate({ kind: 'apps', input: { ...scope, apps } });
    } else {
      save.mutate({ kind: 'brief', input: { ...scope, brief: brief.trim() } });
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={title} className="m-auto w-[min(460px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }} onCancel={event => { event.preventDefault(); if (!save.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <h2 id={title} className="font-display text-base font-semibold">{original.name} · {t(section === 'apps' ? 'equipment.sectionApps' : 'equipment.sectionBrief')}</h2>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); submit(); }}>
          {section === 'apps' ? (
            <fieldset className="space-y-2 text-sm" disabled={locked}>
              <legend className="mb-2">{t('equipment.appsLegend')}</legend>
              <p>{t('common.officeRequired')}</p>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={memory} onChange={event => setMemory(event.currentTarget.checked)} />
                Memory
              </label>
              {original.apps.filter(id => id !== 'office' && id !== 'memory').map(id => <p key={id}>{id}</p>)}
            </fieldset>
          ) : (
            <label className="block space-y-2 text-sm">
              <span>{t('equipment.briefLabel', { version: original.briefVersion })}</span>
              <textarea rows={6} className="apple-input w-full resize-y px-3 py-2" value={brief}
                disabled={locked} onChange={event => setBrief(event.currentTarget.value)} />
            </label>
          )}
          {stale && !retry && <p role="alert" className="text-sm">{t('equipment.stale')}</p>}
          {save.isError && <p role="alert" className="text-sm">{retry ? t('equipment.resultUnconfirmed') : save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={save.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={save.isPending || !supported ||
              (!retry && (stale || !updated))}>
              {save.isPending ? t('common.saving') : retry ? t('common.retryOriginal') : t('common.save')}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}
