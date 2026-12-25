import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { CatWardrobe } from '../../components/pixel-cat/CatWardrobe';
import { normalizeCatRecipe, randomizeCatRecipe } from '../../components/pixel-cat/deterministic';
import type { AddOrganizationEmployeeInput, CreateOrganizationUnitInput, ModelProfileSummary,
  OrganizationPosition, OrganizationRoleKind, OrganizationStaffingReceipt } from '../../contracts/api';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useCatAvatarStore } from '../../stores/avatar-store';
import { useUiStore } from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';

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
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const key = draftKey(tenantId, target);
  const [originalKey] = useState(key);
  const availableModels = modelProfiles.filter(model => model.status === 'valid');
  const availablePositions = target.kind === 'employee' ? positions.filter(row => row.active && row.unitId === target.unitId) : [];
  const staffRole = target.kind === 'unit' ? 'department_router' : 'executor';
  const [pending, setPending] = useState(() => loadDraft(key, target));
  const [catRecipe, setCatRecipe] = useState<CatAvatarRecipe>(() =>
    randomizeCatRecipe(undefined, staffRole),
  );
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
      if (useUiStore.getState().activeTenantId !== tenantId || key !== originalKey) throw new Error(t('v20.targetSwitched'));
      if (intent.kind === 'unit' && client?.createOrganizationUnit) return client.createOrganizationUnit(tenantId, intent.input, { signal });
      if (intent.kind === 'employee' && client?.addOrganizationEmployee) return client.addOrganizationEmployee(tenantId, intent.input, { signal });
      throw new Error(t('v20.cannotStaffNow'));
    },
    onError: (failure, intent) => {
      if (failure instanceof ApiClientError && failure.status === 400 &&
          loadDraft(originalKey, target)?.input.operationKey === intent.input.operationKey) {
        try {
          localStorage.removeItem(key);
          localStorage.removeItem(`human-console:v1:pending-v20-staffing-avatar:${intent.input.operationKey}`);
        } catch { return; }
        setPending(undefined);
      }
    },
    onSuccess: async (receipt, intent) => {
      let chosen = catRecipe;
      try {
        localStorage.removeItem(key);
        const avKey = `human-console:v1:pending-v20-staffing-avatar:${intent.input.operationKey}`;
        const raw = localStorage.getItem(avKey);
        localStorage.removeItem(avKey);
        if (raw) chosen = normalizeCatRecipe(JSON.parse(raw)) ?? catRecipe;
      } catch { /* Original-key replay can confirm this completed receipt. */ }
      if (receipt.employeeId) {
        useCatAvatarStore.getState().setRecipe(
          { tenantId, role: staffRole, employeeId: receipt.employeeId },
          chosen,
        );
      }
      await cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      onStaffed?.(receipt);
      onClose();
    },
  });

  const modelAvailable = availableModels.some(model => model.profileId === modelProfileId);
  const equipmentValid = validText(positionName, 200) && validText(positionBrief, 8192) &&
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
      apps: memory ? ['office', 'memory'] : ['office'] };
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
    try {
      localStorage.setItem(
        `human-console:v1:pending-v20-staffing-avatar:${intent.input.operationKey}`,
        JSON.stringify(catRecipe),
      );
    } catch {
      // Optional avatar preference does not block durable staffing intent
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
          {t(target.kind === 'unit' ? 'v20.staffingDialogUnit' : 'v20.staffingDialogEmployee')}{companyLocation && ` · ${companyLocation}`}
        </h2>
        {target.kind === 'unit' && <p className="text-xs">{t('v20.directUnitHint')}
          {chiefCoverage === undefined ? t('v20.chiefCoverageUnknown') : chiefCoverage
            ? t('v20.chiefCoverageEnabled') : t('v20.chiefCoverageDisabled')}</p>}
        <form className="space-y-3 text-sm" onSubmit={event => { event.preventDefault(); submit(); }}>
          {pending ? <p>{t('v20.pendingOriginal', { name: pending.input.name })}</p> : <>
            <CatWardrobe
              variant="inline"
              value={catRecipe}
              onChange={setCatRecipe}
              role={staffRole}
            />
            {target.kind === 'unit' && <>
              <label className="block space-y-1">{t('v20.unitName')}
                <input name="unitName" className={fieldStyle} value={unitName} onChange={event => setUnitName(event.currentTarget.value)} />
              </label>
              <label className="block space-y-1">{t('v20.charterBody')}
                <textarea name="charterBody" className={fieldStyle} rows={3} value={charterBody} onChange={event => setCharterBody(event.currentTarget.value)} />
              </label>
            </>}
            <label className="block space-y-1">{t(target.kind === 'unit' ? 'v20.firstHeadName' : 'v20.employeeName')}
              <input name="employeeName" className={fieldStyle} value={name} onChange={event => setName(event.currentTarget.value)} />
            </label>
            <label className="block space-y-1">{t('v20.model')}
              <select className={fieldStyle} value={modelProfileId} onChange={event => setModelProfileId(event.currentTarget.value)}>
                <option value="">{t('v20.selectModel')}</option>
                {modelProfileId && !modelAvailable && <option disabled value={modelProfileId}>{t('v20.modelUnavailable')}</option>}
                {availableModels.map(model => <option value={model.profileId} key={model.profileId}>{model.label}</option>)}
              </select>
            </label>
            {target.kind === 'employee' && <label className="block space-y-1">{t('v20.assignmentMode')}
              <select name="staffingMode" className={fieldStyle} value={newPosition ? 'new' : 'existing'} onChange={event => setNewPosition(event.currentTarget.value === 'new')}>
                <option value="new">{t('v20.newPosition')}</option>
                <option value="existing" disabled={!availablePositions.length}>{t('v20.existingPosition')}</option>
              </select>
            </label>}
            {target.kind === 'unit' || newPosition ? <>
              <label className="block space-y-1">{t('v20.positionName')}
                <input name="positionName" className={fieldStyle} value={positionName} onChange={event => setPositionName(event.currentTarget.value)} />
              </label>
              <label className="block space-y-1">{t('v20.positionBrief')}
                <textarea name="positionBrief" className={fieldStyle} rows={3} value={positionBrief} onChange={event => setPositionBrief(event.currentTarget.value)} />
              </label>
              <label className="block space-y-1">{t('v20.roleKind')}
                <select className={fieldStyle} value={roleKindId} onChange={event => setRoleKindId(event.currentTarget.value)}>
                  <option value="">{t('v20.defaultRoleKind')}</option>
                  {roles.filter(role => role.active).map(role => <option value={role.roleKindId} key={role.roleKindId}>{role.name}</option>)}
                </select>
              </label>
              <fieldset className="space-y-1">
                <legend>{t('v20.positionAppsLegend')}</legend>
                <p>{t('common.officeRequired')}</p>
                <label className="flex items-center gap-2"><input type="checkbox" checked={memory}
                  onChange={event => setMemory(event.currentTarget.checked)} /> Memory</label>
              </fieldset>
            </> : <label className="block space-y-1">{t('v20.existingPosition')}
              <select name="positionId" className={fieldStyle} value={positionId} onChange={event => setPositionId(event.currentTarget.value)}>
                <option value="">{t('v20.selectPosition')}</option>
                {availablePositions.map(row => <option value={row.positionId} key={row.positionId}>{row.name}</option>)}
              </select>
            </label>}
          </>}
          {storageError && <p role="alert">{t('v20.storageError')}</p>}
          {add.isError && <p role="alert">{add.error.message}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" disabled={add.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={add.isPending || key !== originalKey || (!pending && !valid)}>
              {add.isPending ? t('common.submitting') : pending ? t('common.retryOriginal') : t('common.confirm')}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}
