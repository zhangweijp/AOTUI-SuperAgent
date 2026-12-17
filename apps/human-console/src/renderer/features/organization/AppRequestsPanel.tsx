import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton } from '../../components/glass';
import type { AppRequest, AppRequestState, DecideAppRequestInput, EmployeeProfileSummary } from '../../contracts/api';
import { formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';

const stateNames: Record<AppRequestState, string> = {
  needs_reconfirmation: '待本人确认', pending_approval: '待审批', approved: '已批准',
  rejected: '已驳回', superseded_by_transfer: '已由调岗记录替代',
};
type Decision = { tenantId: string; requestId: string; input: DecideAppRequestInput };

export function AppRequestsPanel({ tenantId, employees }: {
  tenantId: string;
  employees: readonly Pick<EmployeeProfileSummary, 'employeeId' | 'displayName'>[];
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const heading = useId();
  const [filter, setFilter] = useState<AppRequestState | 'all'>('pending_approval');
  const [selected, setSelected] = useState<{ requestId: string; revision: number; reason: string }>();
  const names = new Map(employees.map(employee => [employee.employeeId, employee.displayName]));
  const list = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization', 'app-requests', filter),
    enabled: Boolean(client?.listAppRequests),
    queryFn: ({ signal }) => client!.listAppRequests!(tenantId, filter === 'all' ? {} : { state: filter }, { signal }),
  });
  const decide = useMutation({
    retry: false,
    mutationFn: async ({ tenantId: originalTenantId, requestId, input }: Decision) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (!client?.decideAppRequest || useUiStore.getState().activeTenantId !== originalTenantId || tenantId !== originalTenantId) {
        throw new Error('当前公司无法审批。');
      }
      return client.decideAppRequest(tenantId, requestId, input, { signal });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') }),
    onSuccess: () => setSelected(undefined),
  });
  const retry = decide.isError && (!(decide.error instanceof ApiClientError) || decide.error.status === 0 || decide.error.status >= 500)
    ? decide.variables : undefined;
  const busy = decide.isPending || Boolean(retry);
  const request = list.data?.find(row => row.requestId === selected?.requestId);
  const reason = selected?.reason.trim() ?? '';
  const validReason = !reason.includes('\0') && new TextEncoder().encode(reason).length <= 4096;
  const canDecide = (row: AppRequest) => Boolean(client?.decideAppRequest &&
    row.state === 'pending_approval' && row.currentApproverKind === 'human');
  const canSubmit = !busy && !list.isFetching && !list.isError && request && request.revision === selected?.revision &&
    canDecide(request) && validReason;

  function submit(decision: DecideAppRequestInput['decision']) {
    if (!canSubmit || !request || decision === 'reject' && !reason) return;
    decide.mutate({ tenantId, requestId: request.requestId, input: {
      operationKey: createOperationKey(), expectedRevision: request.revision, decision, ...(reason && { reason }),
    } });
  }

  if (!client?.listAppRequests) return null;
  return (
    <section aria-labelledby={heading} className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={heading} className="text-sm font-semibold">个人应用申请</h3>
        <label className="flex items-center gap-2 text-sm">
          申请状态
          <select value={filter} className="apple-input px-2 py-1" onChange={event => {
            setFilter(event.currentTarget.value as AppRequestState | 'all');
            setSelected(undefined);
          }}>
            <option value="all">全部</option>
            {Object.entries(stateNames).map(([state, name]) => <option key={state} value={state}>{name}</option>)}
          </select>
        </label>
      </header>
      {list.isPending && <p role="status" className="text-sm">正在读取申请…</p>}
      {list.isError && <p role="alert" className="text-sm">无法读取申请。 <GlassButton size="sm" variant="ghost"
        onClick={() => void list.refetch()}>重试</GlassButton></p>}
      {decide.isError && <p role="alert" className="text-sm">{retry ? '审批结果待核实。可以按原参数重试。' : decide.error.message}</p>}
      {retry && <GlassButton size="sm" variant="subtle" onClick={() => decide.mutate(retry)}>核查原操作</GlassButton>}
      {decide.isSuccess && <p role="status" className="text-sm">{stateNames[decide.data.state]}</p>}
      {list.isSuccess && list.data.length === 0 && <p className="text-sm">暂无符合条件的申请。</p>}
      {list.isSuccess && list.data.length > 0 && <ul className="divide-y divide-current/15">
        {list.data.map(row => {
          const approverKind = row.decidedByKind ?? row.currentApproverKind;
          const approverId = row.decidedByEmployeeId ?? row.currentApproverEmployeeId;
          const approver = approverKind === 'human' ? 'Owner' : approverId ? names.get(approverId) ?? approverId : null;
          return <li key={row.requestId} className="space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <div className="min-w-0 break-words">
                <p className="font-medium">{names.get(row.employeeId) ?? row.employeeId} · {row.appId === 'memory' ? 'Memory' : row.appId}</p>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  {stateNames[row.state]} · {formatUtcTime(row.updatedAt)}{approver && ` · ${row.decidedAt ? '决定人' : '审批人'} ${approver}`}
                </p>
              </div>
              {canDecide(row) && selected?.requestId !== row.requestId && <GlassButton variant="subtle" size="sm"
                disabled={busy || list.isFetching} onClick={() => {
                  decide.reset();
                  setSelected({ requestId: row.requestId, revision: row.revision, reason: '' });
                }}>审核申请</GlassButton>}
            </div>
            <p className="whitespace-pre-wrap break-words">{row.reason}</p>
            {row.decisionReason && <p className="whitespace-pre-wrap break-words">决定理由 {row.decisionReason}</p>}
            {selected?.requestId === row.requestId && canDecide(row) && <div className="space-y-2">
              <label className="block space-y-1">决定理由
                <textarea className="apple-input w-full resize-y px-3 py-2" rows={2} value={selected.reason}
                  disabled={busy || selected.revision !== row.revision}
                  onChange={event => setSelected({ ...selected, reason: event.currentTarget.value })} />
              </label>
              {selected.revision !== row.revision && <p role="alert">申请已更新。请返回列表并重新审核。</p>}
              {!validReason && <p role="alert">决定理由最多 4096 个 UTF-8 字节。</p>}
              <div className="flex flex-wrap gap-2">
                <GlassButton variant="prominent" size="sm" disabled={!canSubmit} onClick={() => submit('approve')}>批准</GlassButton>
                <GlassButton variant="subtle" size="sm" disabled={!canSubmit || !reason} onClick={() => submit('reject')}>驳回</GlassButton>
                <GlassButton variant="ghost" size="sm" disabled={decide.isPending} onClick={() => setSelected(undefined)}>取消</GlassButton>
              </div>
            </div>}
          </li>;
        })}
      </ul>}
    </section>
  );
}
