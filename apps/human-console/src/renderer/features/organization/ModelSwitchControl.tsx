import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton } from '../../components/glass';
import type { EmployeeInspectorResponse, ModelProfileSummary, RequestModelSwitchInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { positiveRevision, versionedModelOptions } from './model-cutover';

export function ModelSwitchControl({ tenantId, employee, modelProfiles, disabled }: {
  tenantId: string;
  employee: EmployeeInspectorResponse['profile'];
  modelProfiles: ModelProfileSummary[];
  disabled: boolean;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const { modelSwitch: state, modelProfile: current } = employee;
  const version = state && JSON.stringify([state.controlRevision, state.switchRevision, state.currentProfileId, state.currentProfileRevision]);
  const [selection, setSelection] = useState<{ version: typeof version; value: string }>();
  const [notice, setNotice] = useState<{ version: typeof version; text: string }>();
  const sending = useRef(false);
  const mutation = useMutation({
    retry: false,
    mutationFn: ({ input, signal }: { input: RequestModelSwitchInput; signal: AbortSignal; version: typeof version }) =>
      client!.requestModelSwitch!(tenantId, employee.employeeId, input, { signal }),
    onSuccess: () => setSelection(undefined),
    onError: (error, attempt) => {
      if (!attempt.signal.aborted) setNotice({ version: attempt.version,
        text: error instanceof ApiClientError && error.status >= 400 && error.status < 500
          ? error.message : '暂未核对换模结果，请查看刷新后的档案。' });
    },
    onSettled: async (_receipt, _error, { signal }) => {
      try {
        if (!signal.aborted && useUiStore.getState().activeTenantId === tenantId)
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') }),
            queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'], exact: true }),
          ]);
      } finally {
        sending.current = false;
      }
    },
  });

  if (!client?.requestModelSwitch || employee.employmentStatus !== 'active' || !state || !current ||
      state.currentProfileId !== current.profileId || state.currentProfileRevision !== current.configurationRevision ||
      !positiveRevision(state.controlRevision) || !positiveRevision(state.currentProfileRevision) ||
      !Number.isSafeInteger(state.switchRevision) || state.switchRevision < 0 ||
      !['available', 'pending', 'blocked', 'applied'].includes(state.status)) return null;

  const options = versionedModelOptions(modelProfiles, state.currentProfileId);
  const choice = selection?.version === version && options.find(option => option.value === selection?.value);
  const pending = state.status === 'pending' || state.status === 'blocked';
  const target = modelProfiles.find(profile => profile.profileId === state.targetProfileId)?.label ?? state.targetProfileId;
  const locked = disabled || mutation.isPending;

  function submit(modelProfileId: string, expectedProfileRevision: number) {
    const signal = getTenantSignal();
    if (!state || locked || sending.current || useUiStore.getState().activeTenantId !== tenantId || signal.aborted) return;
    sending.current = true;
    setNotice(undefined);
    mutation.mutate({ signal, version, input: { operationKey: createOperationKey(), expectedControlRevision: state.controlRevision,
      expectedSwitchRevision: state.switchRevision, currentProfileId: state.currentProfileId,
      currentProfileRevision: state.currentProfileRevision, modelProfileId, expectedProfileRevision } });
  }

  return (
    <div className="mt-2 space-y-1">
      {state.status === 'pending' && <p role="status" className="text-xs">等待下次业务请求：{target}</p>}
      {state.status === 'blocked' && <p role="alert" className="text-xs">{target && target + '：'}{state.reason ?? '暂不能切换到目标模型。'}</p>}
      {options.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="下轮目标模型" className="apple-input h-7 min-w-0 max-w-full flex-[1_1_9rem] px-2 text-[12px]"
            style={{ backgroundColor: 'var(--canvas-surface)' }}
            disabled={locked} value={choice ? choice.value : ''}
            onChange={event => { setSelection({ version, value: event.currentTarget.value }); setNotice(undefined); }}>
            <option value="" disabled>选择下轮模型</option>
            {options.map(profile => <option key={profile.value} value={profile.value}>{profile.label}（{profile.modelId}）</option>)}
          </select>
          <GlassButton variant="subtle" size="sm" disabled={locked || !choice}
            onClick={() => choice && submit(choice.profileId, choice.configurationRevision)}>下轮切换</GlassButton>
        </div>
      )}
      {pending && (
        <GlassButton variant="ghost" size="sm" disabled={locked}
          onClick={() => submit(state.currentProfileId, state.currentProfileRevision)}>继续当前模型</GlassButton>
      )}
      {notice && notice.version === version && <p role="alert" className="text-xs">{notice.text}</p>}
    </div>
  );
}
