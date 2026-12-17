import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import type { ChangePositionRoleKindInput, CreateRoleKindInput, OrganizationPosition, OrganizationRoleKind, PublishRoleKindInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';

const fieldStyle = 'apple-input block w-full px-3 py-2 text-sm';
const dialogStyle = 'm-auto w-[min(540px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35';
const encoder = new TextEncoder();
const validText = (text: string, limit: number) => Boolean(text.trim()) && !text.includes('\0') && encoder.encode(text).length <= limit;

export function RoleKindDialog({ tenantId, role, onClose }: {
  tenantId: string; role?: OrganizationRoleKind; onClose(): void;
}) {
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
      if (useUiStore.getState().activeTenantId !== originalTenantId || tenantId !== originalTenantId) throw new Error('当前公司已切换。');
      if ('roleKindId' in intent && client?.publishRoleKindVersion) {
        return client.publishRoleKindVersion(tenantId, intent.roleKindId, intent.input, { signal });
      }
      if (!('roleKindId' in intent) && client?.createRoleKind) return client.createRoleKind(tenantId, intent.input, { signal });
      throw new Error('工作方式暂不可编辑。');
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
          {original ? `${original.name} · 工作方式第 ${original.currentVersion} 版` : '新建工作方式'}
        </h2>
        <form className="space-y-3 text-sm" onSubmit={event => { event.preventDefault(); submit(); }}>
          <label className="block space-y-1">名称
            <input name="roleName" className={fieldStyle} value={name} disabled={disabled} onChange={event => setName(event.currentTarget.value)} />
          </label>
          <label className="block space-y-1">角色指令
            <textarea name="instruction" className={fieldStyle} rows={4} value={instruction} disabled={disabled} onChange={event => setInstruction(event.currentTarget.value)} />
          </label>
          <label className="block space-y-1">工作循环
            <textarea name="workLoop" className={fieldStyle} rows={6} value={workLoop} disabled={disabled} onChange={event => setWorkLoop(event.currentTarget.value)} />
          </label>
          {stale && !retry && <p role="alert">工作方式已更新。请重新打开查看当前版本。</p>}
          {save.isError && <p role="alert">{retry ? '发布结果待核实。可以按原稿重试。' : save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={save.isPending} onClick={onClose}>关闭</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={save.isPending || (!retry && (stale || !valid || !changed))}>
              {save.isPending ? '发布中…' : retry ? '按原稿重试' : original ? '发布新版' : '创建'}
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
        throw new Error('当前岗位无法更新。');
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
        <h2 id={title} className="font-display text-base font-semibold">{original.name} · 改选工作方式</h2>
        <form className="space-y-3 text-sm" onSubmit={event => { event.preventDefault(); if (!mutate.isPending) submit(); }}>
          <label className="block space-y-1">工作方式
            <select name="roleKindId" className={fieldStyle} value={chosen} disabled={mutate.isPending || Boolean(retry) || stale}
              onChange={event => setChosen(event.currentTarget.value)}>
              {roles.filter(role => role.active).map(role => <option key={role.roleKindId} value={role.roleKindId}>
                {role.name} · 第 {role.currentVersion} 版
              </option>)}
            </select>
          </label>
          {current && <p className="whitespace-pre-wrap break-words">{current.instruction}</p>}
          {stale && !retry && <p role="alert">岗位已更新。请重新打开查看当前版本。</p>}
          {mutate.isError && <p role="alert">{retry ? '结果待核实。可以按原参数重试。' : mutate.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={mutate.isPending} onClick={onClose}>关闭</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={mutate.isPending || (!retry && (stale || !valid))}>
              {retry ? '按原参数重试' : '确认改选'}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}
