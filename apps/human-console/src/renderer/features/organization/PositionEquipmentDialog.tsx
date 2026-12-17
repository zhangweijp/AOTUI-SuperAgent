import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import type { OrganizationPosition, PublishPositionBriefInput, UpdatePositionAppsInput, UpdatePositionSkillsInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';

type EquipmentUpdate = { kind: 'apps'; input: UpdatePositionAppsInput } | { kind: 'skills'; input: UpdatePositionSkillsInput } |
  { kind: 'brief'; input: PublishPositionBriefInput };
const sectionNames = { apps: '岗位应用', skills: '岗位技能', brief: '岗位说明' };

export function PositionEquipmentDialog({ tenantId, position, section, onClose }: {
  tenantId: string;
  position: OrganizationPosition;
  section: EquipmentUpdate['kind'];
  onClose(): void;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [originalTenantId] = useState(tenantId);
  const [original] = useState(position);
  const [memory, setMemory] = useState(position.apps.includes('memory'));
  const [skills, setSkills] = useState(position.skills.join('\n'));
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
      if (useUiStore.getState().activeTenantId !== originalTenantId || tenantId !== originalTenantId) throw new Error('当前公司已切换。');
      if (update.kind === 'apps' && client?.updatePositionApps) {
        await client.updatePositionApps(tenantId, original.positionId, update.input, { signal });
      } else if (update.kind === 'skills' && client?.updatePositionSkills) {
        await client.updatePositionSkills(tenantId, original.positionId, update.input, { signal });
      } else if (update.kind === 'brief' && client?.publishPositionBrief) {
        await client.publishPositionBrief(tenantId, original.positionId, update.input, { signal });
      } else {
        throw new Error('当前后台无法更新岗位配备。');
      }
    },
    onSuccess: async () => { await refresh(); onClose(); },
  });
  const retry = save.isError && (!(save.error instanceof ApiClientError) || save.error.status === 0 || save.error.status >= 500)
    ? save.variables : undefined;
  const stale = position.positionId !== original.positionId || !position.active || position.revision !== original.revision;
  const supported = Boolean(section === 'apps' ? client?.updatePositionApps :
    section === 'skills' ? client?.updatePositionSkills : client?.publishPositionBrief);
  const locked = save.isPending || Boolean(retry) || stale || !supported;
  const draftSkills = [...new Set(skills.split('\n').map(line => line.trim()).filter(Boolean))].sort();
  const validSkills = draftSkills.every(id => !/[\x00-\x1f\x7f]/.test(id) && new TextEncoder().encode(id).length <= 120);
  const validBrief = Boolean(brief.trim()) && !brief.includes('\0') && new TextEncoder().encode(brief.trim()).length <= 8192;
  const updated = section === 'apps' ? memory !== original.apps.includes('memory') : section === 'skills' ?
    validSkills && JSON.stringify(draftSkills) !== JSON.stringify([...original.skills].sort()) :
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
    } else if (section === 'skills') {
      save.mutate({ kind: 'skills', input: { ...scope, skills: draftSkills } });
    } else {
      save.mutate({ kind: 'brief', input: { ...scope, brief: brief.trim() } });
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={title} className="m-auto w-[min(460px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }} onCancel={event => { event.preventDefault(); if (!save.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <h2 id={title} className="font-display text-base font-semibold">{original.name} · {sectionNames[section]}</h2>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); submit(); }}>
          {section === 'apps' ? (
            <fieldset className="space-y-2 text-sm" disabled={locked}>
              <legend className="mb-2">每位任职员工的岗位配备</legend>
              <p>Office（必需）</p>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={memory} onChange={event => setMemory(event.currentTarget.checked)} />
                Memory
              </label>
              {original.apps.filter(id => id !== 'office' && id !== 'memory').map(id => <p key={id}>{id}</p>)}
            </fieldset>
          ) : section === 'skills' ? (
            <label className="block space-y-2 text-sm">
              <span>技能包 ID，每行一个</span>
              <textarea rows={5} className="apple-input w-full resize-y px-3 py-2" value={skills} spellCheck={false}
                disabled={locked} onChange={event => setSkills(event.currentTarget.value)} />
            </label>
          ) : (
            <label className="block space-y-2 text-sm">
              <span>说明正文 · 当前第 {original.briefVersion} 版</span>
              <textarea rows={6} className="apple-input w-full resize-y px-3 py-2" value={brief}
                disabled={locked} onChange={event => setBrief(event.currentTarget.value)} />
            </label>
          )}
          {section === 'skills' && !validSkills && <p role="alert" className="text-sm">请核对技能包 ID。每项最多 120 个 UTF-8 字节。</p>}
          {stale && !retry && <p role="alert" className="text-sm">岗位已更新。关闭后重新打开可读取当前版本。</p>}
          {save.isError && <p role="alert" className="text-sm">{retry ? '结果待核实。可以按原参数重试。' : save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={save.isPending} onClick={onClose}>关闭</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={save.isPending || !supported ||
              (!retry && (stale || !updated))}>
              {save.isPending ? '保存中…' : retry ? '按原参数重试' : '保存'}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}
