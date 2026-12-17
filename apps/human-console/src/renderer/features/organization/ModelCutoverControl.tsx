import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import type { EmployeeInspectorResponse, EmployeeModelCutover, ModelProfileSummary } from '../../contracts/api';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  clearModelCutoverDraft, readModelCutoverDraft, saveModelCutoverDraft, useUiStore,
  type PendingModelCutover,
} from '../../stores/ui-preferences';

import { matchesModelCutoverReceipt, positiveRevision, versionedModelOptions } from './model-cutover';
import { ModelCutoverValidationControl } from './ModelCutoverValidationControl';
import { ModelCutoverHandoffControl } from './ModelCutoverHandoffControl';

export function ModelCutoverControl({ tenantId, inspector, modelProfiles, disabled }: {
  tenantId: string;
  inspector: EmployeeInspectorResponse;
  modelProfiles: ModelProfileSummary[];
  disabled: boolean;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const { employeeId, agentId, displayName, employmentStatus, modelCutover } = inspector.profile;
  const scope = { tenantId, employeeId, agentId };
  const [pending, setPending] = useState(() => readModelCutoverDraft(scope));
  const [editor, setEditor] = useState<EmployeeModelCutover | 'retry' | null>(null);
  const [selection, setSelection] = useState('');
  const [notice, setNotice] = useState('');
  const [refusal, setRefusal] = useState(false);
  const [checking, setChecking] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const compatible = inspector.supportsModelCutover === true && !!client?.stageModelCutover && !!client.restoreModelCutover &&
    employmentStatus === 'active';
  const state = compatible && modelCutover && positiveRevision(modelCutover.controlRevision) && modelCutover.modelProfileId
    ? modelCutover : null;
  const snapshot = editor !== 'retry' ? editor : null;
  const restoring = pending?.kind === 'restore' || !pending && snapshot?.status === 'awaiting_source_approval';
  const options = versionedModelOptions(modelProfiles, snapshot?.modelProfileId ?? state?.modelProfileId);
  const choice = options.find(option => option.value === selection);
  const stale = !pending && snapshot &&
    (state?.controlRevision !== snapshot.controlRevision || state?.modelProfileId !== snapshot.modelProfileId ||
     state.status !== snapshot.status || restoring && state.canRestore !== true);
  const visible = editor !== null;

  useEffect(() => {
    const dialog = modal.current;
    if (visible) dialog?.showModal();
    return () => dialog?.close();
  }, [visible]);

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') }),
    queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'governance_host') }),
  ]);
  const mutation = useMutation({
    retry: false,
    mutationFn: async (draft: PendingModelCutover) => {
      const signal = getTenantSignal();
      if (!compatible || !client || draft.tenantId !== useUiStore.getState().activeTenantId || signal.aborted)
        throw new Error('未能确认当前后台或原公司，尚未重试。');
      const result = draft.kind === 'stage'
        ? await client.stageModelCutover!(draft.tenantId, draft.employeeId, draft.input, { signal })
        : await client.restoreModelCutover!(draft.tenantId, draft.employeeId, draft.input, { signal });
      if (!matchesModelCutoverReceipt(draft, result)) throw new Error('模型切换结果未确认。');
      return result;
    },
    onSuccess: (result, draft) => {
      if (clearModelCutoverDraft(draft)) setPending(null);
      setEditor(null);
      setNotice(result.status === 'restored' ? '已核对恢复原会话和原模型的回执。该操作不会自动运行；当前状态请看刷新后的档案。' :
        '已核对隔离换模的回执。该操作不会启动新模型；当前状态请看刷新后的档案。');
      void refresh();
    },
    onError: cause => {
      const outdated = cause instanceof ApiClientError && cause.status === 409 && cause.code === 'REVISION_CONFLICT';
      setRefusal(outdated);
      setNotice(outdated ? '后台明确拒绝了过期的员工或模型版本。本次未执行。' :
        '未确认结果。只能按原员工、原配置和原参数重试。');
      void refresh();
    },
  });

  function open(next: EmployeeModelCutover | 'retry') {
    setEditor(next);
    setSelection('');
    setNotice('');
    setRefusal(false);
  }

  function submit() {
    if (!compatible || disabled || mutation.isPending || checking || useUiStore.getState().activeTenantId !== tenantId) return;
    const original = readModelCutoverDraft(scope);
    if (original) {
      setPending(original);
      if (original.input.operationKey !== pending?.input.operationKey) return;
      setNotice('');
      setRefusal(false);
      mutation.mutate(original);
      return;
    }
    if (pending || !snapshot || stale) return;
    const intent = { operationKey: createOperationKey(), expectedControlRevision: snapshot.controlRevision };
    const identity = { ...scope, fromProfileId: snapshot.modelProfileId };
    const draft: PendingModelCutover | null = restoring
      ? { ...identity, kind:'restore', input:intent, originalModelProfileId:snapshot.originalModelProfileId }
      : choice ? { ...identity, kind:'stage', input:{ ...intent, modelProfileId:choice.profileId,
        expectedProfileRevision:choice.configurationRevision } } : null;
    if (!draft) return;
    if (!saveModelCutoverDraft(draft)) {
      setNotice('无法保留安全重试所需的原参数，尚未提交。');
      return;
    }
    setPending(draft);
    setNotice('');
    mutation.mutate(draft);
  }

  async function rereadAfterRefusal() {
    if (!refusal || !pending || !compatible || !client || checking || mutation.isPending) return;
    const signal = getTenantSignal();
    if (useUiStore.getState().activeTenantId !== tenantId || signal.aborted) return;
    setChecking(true);
    try {
      const current = await client.getEmployeeInspector(tenantId, employeeId, { signal });
      if (!signal.aborted && useUiStore.getState().activeTenantId === tenantId && current.supportsModelCutover === true &&
          current.profile.employeeId === employeeId && current.profile.agentId === agentId && clearModelCutoverDraft(pending)) {
        setPending(null);
        setEditor(null);
        setRefusal(false);
        setNotice('已核对原员工。请按当前状态重新选择，不会自动提交。');
        void queryClient.invalidateQueries({ queryKey: ['system','bootstrap-status'], exact:true });
        void refresh();
      } else setNotice('尚未确认当前后台与原员工，已保留原操作。');
    } catch {
      setNotice('暂时无法核对原员工，已保留原操作。');
    } finally {
      setChecking(false);
    }
  }

  const title = restoring ? '恢复原模型与会话' : '准备隔离换模';
  const originalLabel = (id?: string) => modelProfiles.find(profile=>profile.profileId===id)?.label ?? id;
  const close = () => { if (!mutation.isPending && !checking) setEditor(null); };
  if (!state && !pending && !visible && !notice) return null;
  return (
    <div className="mt-1 space-y-1">
      {state?.status === 'awaiting_source_approval' && <p className="text-xs">新模型未接管工作，不能读取原会话、Office 或 Memory。</p>}
      {pending ? (
        <GlassButton variant="ghost" size="sm" disabled={disabled} onClick={() => open('retry')}>核对上次换模操作</GlassButton>
      ) : state?.status === 'available' && options.length > 0 ? (
        <GlassButton variant="ghost" size="sm" disabled={disabled} onClick={() => open(state)}>准备隔离换模</GlassButton>
      ) : state?.status === 'awaiting_source_approval' && state.canRestore === true && (
        <GlassButton variant="ghost" size="sm" disabled={disabled} onClick={() => open(state)}>恢复原模型与会话</GlassButton>
      )}
      {state?.status === 'awaiting_source_approval' && client?.validateModelCutover && (
        <ModelCutoverValidationControl key={JSON.stringify([state.modelProfileId, state.controlRevision])}
          tenantId={tenantId} employeeId={employeeId} agentId={agentId} cutover={state}
          disabled={disabled || !!pending || visible} />
      )}
      {state?.status === 'awaiting_source_approval' &&
        <ModelCutoverHandoffControl key={JSON.stringify([state.modelProfileId, state.controlRevision])}
          tenantId={tenantId} inspector={inspector} cutover={state}
          disabled={disabled || !!pending || visible} />}
      {!visible && notice && <p role="status" className="text-xs">{notice}</p>}
      {visible && (
        <dialog ref={modal} aria-labelledby="model-cutover-title"
          className="m-auto w-[min(450px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
          style={{ background:'var(--canvas-bg)' }}
          onCancel={event => { event.preventDefault(); close(); }}>
          <GlassSurface variant="sheet" className="space-y-3.5 p-5">
            <h2 id="model-cutover-title" className="font-display text-[17px] font-semibold">{title}</h2>
            <p className="text-sm">{displayName}。{restoring ?
              '仅恢复此前的原会话和原模型配置。恢复后仍暂停，不会自动开始运行。' :
              '原会话将归档。新模型不会收到旧会话、Office 或 Memory；员工保持暂停，不会自动开始运行。'}</p>
            {restoring && (pending?.kind === 'restore' ? pending.originalModelProfileId : snapshot?.originalModelProfileId) && (
              <p className="text-sm">原配置：{originalLabel(pending?.kind === 'restore' ? pending.originalModelProfileId : snapshot?.originalModelProfileId)}</p>
            )}
            {pending ? (
              <p className="text-sm">已保存首次操作{pending.kind === 'stage' ? '，目标：' + originalLabel(pending.input.modelProfileId) : ''}。只能核对原参数。</p>
            ) : !restoring && (
              <div>
                <label htmlFor="model-cutover-profile" className="mb-1 block text-sm">目标模型配置</label>
                <select id="model-cutover-profile" className="apple-input w-full px-3 py-2 text-sm"
                  disabled={!compatible || disabled || !!stale || mutation.isPending} value={selection}
                  onChange={event => setSelection(event.currentTarget.value)}>
                  <option value="" disabled>选择现有模型</option>
                  {selection && !choice && <option value={selection} disabled>原配置已变更或不可用</option>}
                  {options.map(profile => <option key={profile.value} value={profile.value}>{profile.label}（{profile.modelId}）</option>)}
                </select>
              </div>
            )}
            {(!compatible || stale || notice) && <p role="alert" className="text-sm">{!compatible ?
              '当前后台未确认支持此操作，原参数保留，不会提交。' : stale ?
              '员工或可恢复状态已变更。请关闭并核对当前状态。' : notice}</p>}
            <div className="flex justify-end gap-2">
              <GlassButton variant="ghost" onClick={close} disabled={mutation.isPending || checking}>关闭</GlassButton>
              {refusal && pending ? (
                <GlassButton variant="prominent" disabled={!compatible || checking} onClick={() => void rereadAfterRefusal()}>
                  重新读取后重做
                </GlassButton>
              ) : (
                <GlassButton variant="prominent" disabled={!compatible || disabled || !!stale || mutation.isPending ||
                  !pending && !restoring && !choice} onClick={submit}>
                  {mutation.isPending ? '确认中…' : pending ? '按原参数重试' : restoring ? '确认恢复原模型与会话' : '确认准备隔离换模'}
                </GlassButton>
              )}
            </div>
          </GlassSurface>
        </dialog>
      )}
    </div>
  );
}
