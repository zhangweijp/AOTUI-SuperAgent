import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import type { AddOrganizationEmployeeInput, CreateOrganizationUnitInput, ModelProfileSummary,
  OrganizationPosition, OrganizationRoleKind, OrganizationStaffingReceipt } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';

export type OrganizationStaffingTarget =
  | { kind: 'unit'; parentUnitId?: string; parentName?: string }
  | { kind: 'employee'; unitId: string; unitName: string };
type StaffingIntent =
  | { kind: 'unit'; input: CreateOrganizationUnitInput }
  | { kind: 'employee'; input: AddOrganizationEmployeeInput };
const fieldStyle = 'apple-input block w-full px-3 py-2 text-sm';
const encoder = new TextEncoder();
const validText = (value: string, max: number) => Boolean(value.trim()) && !value.includes('\0') && encoder.encode(value.trim()).length <= max;

function draftKey(tenantId: string, target: OrganizationStaffingTarget): string {
  return ['aotui:console:v20-staffing', tenantId, target.kind, target.kind === 'unit' ? target.parentUnitId ?? '' : target.unitId]
    .map(encodeURIComponent).join(':');
}

function loadDraft(key: string, target: OrganizationStaffingTarget): StaffingIntent | undefined {
  try {
    const serialized = localStorage.getItem(key);
    if (!serialized) return;
    const draft: StaffingIntent = JSON.parse(serialized);
    if (draft?.kind !== target.kind || typeof draft.input?.operationKey !== 'string' || !draft.input.operationKey ||
        typeof draft.input.modelProfileId !== 'string' || typeof draft.input.name !== 'string') return;
    if (draft.kind === 'unit' && target.kind === 'unit' && draft.input.parentUnitId === target.parentUnitId) return draft;
    if (draft.kind === 'employee' && target.kind === 'employee' &&
        ('positionId' in draft.input || draft.input.unitId === target.unitId)) return draft;
  } catch { /* An unreadable draft cannot select a different company or position. */ }
}

export function OrganizationStaffingDialog({ tenantId, chiefCoverage, target, positions, roles, modelProfiles, defaultProfileId, onClose, onStaffed }: {
  tenantId: string;
  chiefCoverage?: boolean;
  target: OrganizationStaffingTarget;
  positions: readonly OrganizationPosition[];
  roles: readonly OrganizationRoleKind[];
  modelProfiles: readonly ModelProfileSummary[];
  defaultProfileId?: string;
  onClose(): void;
  onStaffed?(receipt: OrganizationStaffingReceipt): void;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const key = draftKey(tenantId, target);
  const [originalKey] = useState(key);
  const availableModels = modelProfiles.filter(model => model.status === 'valid');
  const availablePositions = target.kind === 'employee' ? positions.filter(row => row.active && row.unitId === target.unitId) : [];
  const [pending, setPending] = useState(() => loadDraft(key, target));
  const [newPosition, setNewPosition] = useState(true);
  const [name, setName] = useState('');
  const [unitName, setUnitName] = useState('');
  const [charterBody, setCharterBody] = useState('');
  const [positionId, setPositionId] = useState('');
  const [positionName, setPositionName] = useState('');
  const [positionBrief, setPositionBrief] = useState('');
  const [roleKindId, setRoleKindId] = useState('');
  const [modelProfileId, setModelProfileId] = useState(defaultProfileId ?? (availableModels.length === 1 ? availableModels[0].profileId : ''));
  const [memory, setMemory] = useState(false);
  const [skillText, setSkillText] = useState('');
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const add = useMutation({
    retry: false,
    mutationFn: async (intent: StaffingIntent) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== tenantId || key !== originalKey) throw new Error('当前组织目标已切换。');
      if (intent.kind === 'unit' && client?.createOrganizationUnit) return client.createOrganizationUnit(tenantId, intent.input, { signal });
      if (intent.kind === 'employee' && client?.addOrganizationEmployee) return client.addOrganizationEmployee(tenantId, intent.input, { signal });
      throw new Error('当前公司暂不能增员。');
    },
    onError: (failure, intent) => {
      if (failure instanceof ApiClientError && failure.status === 400 &&
          loadDraft(originalKey, target)?.input.operationKey === intent.input.operationKey) {
        try { localStorage.removeItem(key); } catch { return; }
        setPending(undefined);
      }
    },
    onSuccess: async receipt => {
      try { localStorage.removeItem(key); } catch { /* Original-key replay can confirm this completed receipt. */ }
      await cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      onStaffed?.(receipt);
      onClose();
    },
  });

  const skills = [...new Set(skillText.split('\n').map(value => value.trim()).filter(Boolean))];
  const validSkills = skills.every(skill => validText(skill, 120) && !/[\x00-\x1f\x7f]/.test(skill));
  const modelAvailable = availableModels.some(model => model.profileId === modelProfileId);
  const equipmentValid = validText(positionName, 200) && validText(positionBrief, 8192) && validSkills &&
    (!roleKindId || roles.some(role => role.active && role.roleKindId === roleKindId));
  const valid = validText(name, 200) && modelAvailable && (target.kind === 'unit' ?
    validText(unitName, 240) && validText(charterBody, 16384) && equipmentValid :
    newPosition ? equipmentValid : availablePositions.some(row => row.positionId === positionId));

  function submit() {
    if (add.isPending || key !== originalKey) return;
    if (pending) {
      add.mutate(pending);
      return;
    }
    if (!valid) return;
    const person = { operationKey: createOperationKey(), modelProfileId };
    const equipment = { positionName: positionName.trim(), positionBrief: positionBrief.trim(), ...(roleKindId && { roleKindId }),
      apps: memory ? ['office', 'memory'] : ['office'], skills };
    const intent: StaffingIntent = target.kind === 'unit' ?
      { kind: 'unit', input: { ...person, ...equipment, name: unitName.trim(), charterBody: charterBody.trim(), headName: name.trim(),
        ...(target.parentUnitId && { parentUnitId: target.parentUnitId }) } } :
      { kind: 'employee', input: newPosition ? { ...person, ...equipment, unitId: target.unitId, name: name.trim() } :
        { ...person, positionId, name: name.trim() } };
    try {
      localStorage.setItem(key, JSON.stringify(intent));
      setStorageError(false);
    } catch {
      setStorageError(true);
      return;
    }
    setPending(intent);
    add.mutate(intent);
  }

  const companyLocation = target.kind === 'unit' ? target.parentName : target.unitName;
  return (
    <dialog ref={dialog} aria-labelledby={title} className="m-auto w-[min(540px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }} onCancel={event => { event.preventDefault(); if (!add.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <h2 id={title} className="font-display text-base font-semibold">
          {target.kind === 'unit' ? '新建部门' : '新增员工'}{companyLocation && ` · ${companyLocation}`}
        </h2>
        {target.kind === 'unit' && <p className="text-xs">由你本人直接设立，独立于内部提案。现有指定部门名单保持不变。
          {chiefCoverage === undefined ? '当前后台未提供自主增员能力。' : chiefCoverage
            ? '发布并接单后，Chief 可在原额度内为新部门增员。' : '现有授权不覆盖新部门增员。'}</p>}
        <form className="space-y-3 text-sm" onSubmit={event => { event.preventDefault(); submit(); }}>
          {pending ? <p>待确认的原操作 · {pending.input.name}</p> : <>
            {target.kind === 'unit' && <>
              <label className="block space-y-1">部门名称
                <input name="unitName" className={fieldStyle} value={unitName} onChange={event => setUnitName(event.currentTarget.value)} />
              </label>
              <label className="block space-y-1">部门权责
                <textarea name="charterBody" className={fieldStyle} rows={3} value={charterBody} onChange={event => setCharterBody(event.currentTarget.value)} />
              </label>
            </>}
            <label className="block space-y-1">{target.kind === 'unit' ? '首任负责人姓名' : '员工姓名'}
              <input name="employeeName" className={fieldStyle} value={name} onChange={event => setName(event.currentTarget.value)} />
            </label>
            <label className="block space-y-1">模型
              <select className={fieldStyle} value={modelProfileId} onChange={event => setModelProfileId(event.currentTarget.value)}>
                <option value="">选择模型配置</option>
                {modelProfileId && !modelAvailable && <option disabled value={modelProfileId}>原模型不可用，请重新选择</option>}
                {availableModels.map(model => <option value={model.profileId} key={model.profileId}>{model.label}</option>)}
              </select>
            </label>
            {target.kind === 'employee' && <label className="block space-y-1">任职方式
              <select name="staffingMode" className={fieldStyle} value={newPosition ? 'new' : 'existing'} onChange={event => setNewPosition(event.currentTarget.value === 'new')}>
                <option value="new">新建岗位</option>
                <option value="existing" disabled={!availablePositions.length}>使用已有岗位</option>
              </select>
            </label>}
            {target.kind === 'unit' || newPosition ? <>
              <label className="block space-y-1">岗位名称
                <input name="positionName" className={fieldStyle} value={positionName} onChange={event => setPositionName(event.currentTarget.value)} />
              </label>
              <label className="block space-y-1">岗位说明
                <textarea name="positionBrief" className={fieldStyle} rows={3} value={positionBrief} onChange={event => setPositionBrief(event.currentTarget.value)} />
              </label>
              <label className="block space-y-1">工作方式
                <select className={fieldStyle} value={roleKindId} onChange={event => setRoleKindId(event.currentTarget.value)}>
                  <option value="">使用默认方式</option>
                  {roles.filter(role => role.active).map(role => <option value={role.roleKindId} key={role.roleKindId}>{role.name}</option>)}
                </select>
              </label>
              <fieldset className="space-y-1">
                <legend>岗位应用</legend>
                <p>Office（必需）</p>
                <label className="flex items-center gap-2"><input type="checkbox" checked={memory}
                  onChange={event => setMemory(event.currentTarget.checked)} /> Memory</label>
              </fieldset>
              <label className="block space-y-1">技能包 ID，每行一个
                <textarea className={fieldStyle} rows={2} value={skillText} onChange={event => setSkillText(event.currentTarget.value)} />
              </label>
            </> : <label className="block space-y-1">已有岗位
              <select name="positionId" className={fieldStyle} value={positionId} onChange={event => setPositionId(event.currentTarget.value)}>
                <option value="">选择岗位</option>
                {availablePositions.map(row => <option value={row.positionId} key={row.positionId}>{row.name}</option>)}
              </select>
            </label>}
          </>}
          {storageError && <p role="alert">暂时无法保留原操作。请重试。</p>}
          {add.isError && <p role="alert">{add.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={add.isPending} onClick={onClose}>关闭</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={add.isPending || key !== originalKey || (!pending && !valid)}>
              {add.isPending ? '提交中…' : pending ? '按原参数重试' : '确认'}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}
