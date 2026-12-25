import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton } from '../../components/glass';
import type { AppRequest, AppRequestState, DecideAppRequestInput, EmployeeProfileSummary } from '../../contracts/api';
import { formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';

const APP_REQUEST_STATES: readonly AppRequestState[] = [
  'needs_reconfirmation',
  'pending_approval',
  'approved',
  'rejected',
  'superseded_by_transfer',
];
type Decision = { tenantId: string; requestId: string; input: DecideAppRequestInput };

export function AppRequestsPanel({ tenantId, employees }: {
  tenantId: string;
  employees: readonly Pick<EmployeeProfileSummary, 'employeeId' | 'displayName'>[];
}) {
  const { t } = useTranslation('organization');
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
        throw new Error(t('appRequests.cannotApprove'));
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
        <h3 id={heading} className="text-sm font-semibold">{t('appRequests.title')}</h3>
        <label className="flex items-center gap-2 text-sm">
          {t('appRequests.statusLabel')}
          <select value={filter} className="apple-input px-2 py-1" onChange={event => {
            setFilter(event.currentTarget.value as AppRequestState | 'all');
            setSelected(undefined);
          }}>
            <option value="all">{t('appRequests.all')}</option>
            {APP_REQUEST_STATES.map(state => <option key={state} value={state}>{t(`appRequests.states.${state}`)}</option>)}
          </select>
        </label>
      </header>
      {list.isPending && <p role="status" className="text-sm">{t('appRequests.loading')}</p>}
      {list.isError && <p role="alert" className="text-sm">{t('appRequests.loadError')} <GlassButton size="sm" variant="ghost"
        onClick={() => void list.refetch()}>{t('common.retry')}</GlassButton></p>}
      {decide.isError && <p role="alert" className="text-sm">{retry ? t('appRequests.retryUnconfirmed') : decide.error.message}</p>}
      {retry && <GlassButton size="sm" variant="subtle" onClick={() => decide.mutate(retry)}>{t('appRequests.checkOriginal')}</GlassButton>}
      {decide.isSuccess && <p role="status" className="text-sm">{t(`appRequests.states.${decide.data.state}`)}</p>}
      {list.isSuccess && list.data.length === 0 && <p className="text-sm">{t('appRequests.empty')}</p>}
      {list.isSuccess && list.data.length > 0 && <ul className="divide-y divide-current/15">
        {list.data.map(row => {
          const approverKind = row.decidedByKind ?? row.currentApproverKind;
          const approverId = row.decidedByEmployeeId ?? row.currentApproverEmployeeId;
          const approver = approverKind === 'human' ? t('common.owner') : approverId ? names.get(approverId) ?? approverId : null;
          return <li key={row.requestId} className="space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <div className="min-w-0 break-words">
                <p className="font-medium">{names.get(row.employeeId) ?? row.employeeId} · {row.appId === 'memory' ? 'Memory' : row.appId}</p>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  {t(`appRequests.states.${row.state}`)} · {formatUtcTime(row.updatedAt)}{approver && ` · ${t(row.decidedAt ? 'appRequests.decidedBy' : 'appRequests.approver')} ${approver}`}
                </p>
              </div>
              {canDecide(row) && selected?.requestId !== row.requestId && <GlassButton variant="subtle" size="sm"
                disabled={busy || list.isFetching} onClick={() => {
                  decide.reset();
                  setSelected({ requestId: row.requestId, revision: row.revision, reason: '' });
                }}>{t('appRequests.review')}</GlassButton>}
            </div>
            <p className="whitespace-pre-wrap break-words">{row.reason}</p>
            {row.decisionReason && <p className="whitespace-pre-wrap break-words">{t('appRequests.decisionReasonWithText', { text: row.decisionReason })}</p>}
            {selected?.requestId === row.requestId && canDecide(row) && <div className="space-y-2">
              <label className="block space-y-1">{t('appRequests.decisionReason')}
                <textarea className="apple-input w-full resize-y px-3 py-2" rows={2} value={selected.reason}
                  disabled={busy || selected.revision !== row.revision}
                  onChange={event => setSelected({ ...selected, reason: event.currentTarget.value })} />
              </label>
              {selected.revision !== row.revision && <p role="alert">{t('appRequests.updatedAlert')}</p>}
              {!validReason && <p role="alert">{t('appRequests.reasonTooLong')}</p>}
              <div className="flex flex-wrap gap-2">
                <GlassButton variant="prominent" size="sm" disabled={!canSubmit} onClick={() => submit('approve')}>{t('appRequests.approve')}</GlassButton>
                <GlassButton variant="subtle" size="sm" disabled={!canSubmit || !reason} onClick={() => submit('reject')}>{t('appRequests.reject')}</GlassButton>
                <GlassButton variant="ghost" size="sm" disabled={decide.isPending} onClick={() => setSelected(undefined)}>{t('common.cancel')}</GlassButton>
              </div>
            </div>}
          </li>;
        })}
      </ul>}
    </section>
  );
}
