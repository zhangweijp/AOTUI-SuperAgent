import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import type { ChangePositionRoleKindInput, CreateRoleKindInput, OrganizationPosition, OrganizationRoleKind, PublishRoleKindInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';

const fieldStyle = 'apple-input block w-full px-3 py-2 text-sm';
const dialogStyle = 'm-auto w-[min(540px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35';
const encoder = new TextEncoder();
const validText = (text: string, limit: number) => Boolean(text.trim()) && !text.includes('\0') && encoder.encode(text).length <= limit;

export function RoleKindDialog({ tenantId, role, onClose }: {
  tenantId: string; role?: OrganizationRoleKind; onClose(): void;
}) {
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [originalTenantId] = useState(tenantId);
  const [original] = useState(role);
  const [name, setName] = useState(role?.name ?? '');
  const [instruction, setInstruction] = useState(role?.instruction ?? '');
  const [workLoop, setWorkLoop] = useState(role?.workLoop ?? '');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  type Save = { roleKindId: string; input: PublishRoleKindInput } | { input: CreateRoleKindInput };
  const save = useMutation({
    retry: false,
    mutationFn: async (intent: Save) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== originalTenantId || tenantId !== originalTenantId) throw new Error(t('roleKind.companySwitched'));
      if ('roleKindId' in intent && client?.publishRoleKindVersion) {
        return client.publishRoleKindVersion(tenantId, intent.roleKindId, intent.input, { signal });
      }
      if (!('roleKindId' in intent) && client?.createRoleKind) return client.createRoleKind(tenantId, intent.input, { signal });
      throw new Error(t('roleKind.notEditable'));
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      onClose();
    },
  });
  const retry = save.isError && (!(save.error instanceof ApiClientError) || save.error.status === 0 || save.error.status >= 500)
    ? save.variables : undefined;
  const stale = tenantId !== originalTenantId ||
    Boolean(original && (!role?.active || original.roleKindId !== role.roleKindId || original.revision !== role.revision));
  const valid = [validText(name, 200), validText(instruction, 16384), validText(workLoop, 16384)].every(Boolean);
  const changed = !original || original.name !== name.trim() || original.instruction !== instruction.trim() || original.workLoop !== workLoop.trim();
  const disabled = save.isPending || Boolean(retry) || stale;

  function submit() {
    if (retry && tenantId === originalTenantId) {
      save.mutate(retry);
      return;
    }
    if (disabled || !valid || !changed) return;
    const input = { operationKey: createOperationKey(), name: name.trim(), instruction: instruction.trim(), workLoop: workLoop.trim() };
    save.mutate(original ? { roleKindId: original.roleKindId, input: { ...input, expectedRevision: original.revision } } : { input });
  }

  return (
    <dialog ref={dialog} aria-labelledby={title} className={dialogStyle} style={{ background: 'var(--canvas-bg)' }}
      onCancel={event => { event.preventDefault(); if (!save.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <h2 id={title} className="font-display text-base font-semibold">
          {original ? t('roleKind.editTitle', { name: original.name, version: original.currentVersion }) : t('roleKind.createTitle')}
        </h2>
        <form className="space-y-3 text-sm" onSubmit={event => { event.preventDefault(); submit(); }}>
          <label className="block space-y-1">{t('roleKind.name')}
            <input name="roleName" className={fieldStyle} value={name} disabled={disabled} onChange={event => setName(event.currentTarget.value)} />
          </label>
          <label className="block space-y-1">{t('roleKind.instruction')}
            <textarea name="instruction" className={fieldStyle} rows={4} value={instruction} disabled={disabled} onChange={event => setInstruction(event.currentTarget.value)} />
          </label>
          <label className="block space-y-1">{t('roleKind.workLoop')}
            <textarea name="workLoop" className={fieldStyle} rows={6} value={workLoop} disabled={disabled} onChange={event => setWorkLoop(event.currentTarget.value)} />
          </label>
          {stale && !retry && <p role="alert">{t('roleKind.stale')}</p>}
          {save.isError && <p role="alert">{retry ? t('roleKind.publishUnconfirmed') : save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={save.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={save.isPending || (!retry && (stale || !valid || !changed))}>
              {save.isPending ? t('roleKind.publishing') : retry ? t('roleKind.retryDraft') : original ? t('roleKind.publishNew') : t('roleKind.create')}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}

export function ChangePositionRoleDialog({ tenantId, position, roles, onClose }: {
  tenantId: string; position: OrganizationPosition; roles: readonly OrganizationRoleKind[]; onClose(): void;
}) {
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [originalTenantId] = useState(tenantId);
  const [original] = useState(position);
  const [chosen, setChosen] = useState(position.roleKindId);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const current = roles.find(role => role.active && role.roleKindId === chosen);
  const stale = tenantId !== originalTenantId || !position.active ||
    position.positionId !== original.positionId || position.revision !== original.revision;
  const mutate = useMutation({
    retry: false,
    mutationFn: async (input: ChangePositionRoleKindInput) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== originalTenantId || tenantId !== originalTenantId || !client?.changePositionRoleKind) {
        throw new Error(t('roleKind.positionCannotUpdate'));
      }
      await client.changePositionRoleKind(tenantId, original.positionId, input, { signal });
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      onClose();
    },
  });
  const retry = mutate.isError && (!(mutate.error instanceof ApiClientError) || mutate.error.status === 0 || mutate.error.status >= 500)
    ? mutate.variables : undefined;
  const valid = Boolean(current && current.roleKindId !== original.roleKindId);
  const submit = () => {
    if (retry && tenantId === originalTenantId) mutate.mutate(retry);
    else if (valid && !stale) mutate.mutate({ operationKey: createOperationKey(), expectedRevision: original.revision, roleKindId: chosen });
  };
  return (
    <dialog ref={dialog} aria-labelledby={title} className={dialogStyle} style={{ background: 'var(--canvas-bg)' }}
      onCancel={event => { event.preventDefault(); if (!mutate.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <h2 id={title} className="font-display text-base font-semibold">{t('roleKind.changeTitle', { name: original.name })}</h2>
        <form className="space-y-3 text-sm" onSubmit={event => { event.preventDefault(); if (!mutate.isPending) submit(); }}>
          <label className="block space-y-1">{t('roleKind.roleLabel')}
            <select name="roleKindId" className={fieldStyle} value={chosen} disabled={mutate.isPending || Boolean(retry) || stale}
              onChange={event => setChosen(event.currentTarget.value)}>
              {roles.filter(role => role.active).map(role => <option key={role.roleKindId} value={role.roleKindId}>
                {t('roleKind.optionLabel', { name: role.name, version: role.currentVersion })}
              </option>)}
            </select>
          </label>
          {current && <p className="whitespace-pre-wrap break-words">{current.instruction}</p>}
          {stale && !retry && <p role="alert">{t('roleKind.positionStale')}</p>}
          {mutate.isError && <p role="alert">{retry ? t('roleKind.resultUnconfirmed') : mutate.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={mutate.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={mutate.isPending || (!retry && (stale || !valid))}>
              {retry ? t('common.retryOriginal') : t('roleKind.confirmChange')}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}
