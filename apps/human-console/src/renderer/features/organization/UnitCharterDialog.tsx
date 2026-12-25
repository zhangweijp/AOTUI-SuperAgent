import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import type { UnitCharterAction, UnitCharterDetail } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useTranslation } from '../../i18n/react';

const fieldStyle = 'w-full rounded-md border border-current/20 bg-transparent px-2 py-1.5 text-sm';

export function UnitCharterDialog({ tenantId, unitId, name, onClose }: {
  tenantId: string; unitId: string; name: string; onClose(): void;
}) {
  const { t } = useTranslation('organization');
  const element = useRef<HTMLDialogElement>(null);
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const [edit, setEdit] = useState<{ detail: UnitCharterDetail; body: string; name: string }>();
  const [reason, setReason] = useState('');
  useEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const query = useQuery({ queryKey: tenantQueryKey(tenantId, 'organization', 'charter', unitId), enabled: Boolean(client),
    queryFn: ({ signal }) => client!.readUnitCharter(tenantId, unitId, { signal }) });
  const detail = query.data, proposal = detail?.proposal;
  const mutate = useMutation({
    mutationFn: (action: UnitCharterAction) => client!.changeUnitCharter(tenantId, unitId, action, { signal: getTenantSignal() }),
    onSettled: () => cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') }),
    onSuccess: () => { setEdit(undefined); setReason(''); },
  });
  const unknown = mutate.isError && (!(mutate.error instanceof ApiClientError) || mutate.error.status >= 500);
  const retry = unknown ? mutate.variables : undefined;
  const disabled = !client || query.isFetching || query.isError || mutate.isPending || Boolean(retry);

  function submitDraft() {
    if (disabled || !edit?.body.trim()) return;
    const candidate = { operationKey: createOperationKey(), body: edit.body.trim(),
      ...(edit.name.trim() && { proposedName: edit.name.trim() }) };
    const original = edit.detail.proposal;
    mutate.mutate(original ? { kind: 'revise', ...candidate, proposalId: original.id, expectedRevision: original.revision } :
      { kind: 'propose', ...candidate, expectedCharterVersion: edit.detail.charterVersion });
  }

  function decide(decision: 'approve' | 'reject') {
    if (disabled || !proposal?.canDecide || !proposal.impact) return;
    mutate.mutate({ kind: 'decide', operationKey: createOperationKey(), proposalId: proposal.id,
      expectedRevision: proposal.revision, expectedImpact: proposal.impact.token, decision, reason: reason.trim() });
  }

  return (
    <dialog ref={element} aria-labelledby="unit-charter-title" className="m-auto w-[min(680px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }} onCancel={event => { event.preventDefault(); if (!mutate.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <header className="flex items-center justify-between gap-2">
          <h2 id="unit-charter-title" className="font-display text-base font-semibold">{t('charter.title', { name })}</h2>
          <GlassButton variant="ghost" size="sm" disabled={mutate.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
        </header>
        {query.isError && <p role="alert">{t('charter.loadError')}<GlassButton size="sm" variant="ghost" onClick={() => void query.refetch()}>{t('common.retry')}</GlassButton></p>}
        {query.isPending && <p role="status">{t('charter.loading')}</p>}
        {mutate.isError && <p role="alert">{retry ? t('charter.retryUnconfirmed') : mutate.error.message}</p>}
        {retry && <GlassButton size="sm" variant="subtle" disabled={mutate.isPending} onClick={() => mutate.mutate(retry)}>{t('charter.checkOriginal')}</GlassButton>}
        {mutate.isSuccess && <p role="status">{mutate.data.state === 'published' ? t('charter.published', { version: mutate.data.publishedVersion ?? '' }) :
          t(({ pending_review: 'charter.statePending', rejected: 'charter.stateRejected', withdrawn: 'charter.stateWithdrawn' } as const)[mutate.data.state])}</p>}
        {detail && <>
          <section className="space-y-1">
            <h3 className="text-sm font-semibold">{t('charter.officialVersion', { version: detail.charterVersion })}</h3>
            <p className="whitespace-pre-wrap break-words text-sm">{detail.body}</p>
          </section>
          {proposal && <section className="space-y-2 border-t border-current/15 pt-3">
            <h3 className="text-sm font-semibold">{t('charter.proposalDraft', { version: proposal.candidateVersion })}</h3>
            {proposal.proposedName && <p className="text-sm">{t('charter.proposedName', { name: proposal.proposedName })}</p>}
            <p className="whitespace-pre-wrap break-words text-sm">{proposal.body}</p>
            {proposal.reviews.length > 0 && <ul className="space-y-1 text-sm">
              {proposal.reviews.map((review, i) => <li key={i}>{t('charter.reviewLine', { version: review.candidate_version, verdict: t(`charter.verdicts.${review.verdict}`) })}
                {review.comment && <span className="block whitespace-pre-wrap">{review.comment}</span>}</li>)}
            </ul>}
            {proposal.canDecide && proposal.impact && <div className="space-y-2">
              <p className="text-sm">{t('charter.impactSummary', { positions: proposal.impact.positions, openTasks: proposal.impact.openTasks })}</p>
              {proposal.impact.handoffPending && <p className="text-sm">{t('charter.handoffPending')}</p>}
              <label className="block text-sm">{t('charter.decisionBasis')}
                <textarea className={fieldStyle} value={reason} onChange={event => setReason(event.target.value)} disabled={disabled} rows={2} maxLength={8192} />
              </label>
              <div className="flex flex-wrap gap-2">
                <GlassButton size="sm" variant="prominent" disabled={disabled || Boolean(edit) || proposal.impact.handoffPending ||
                  (proposal.reviewVerdict !== 'approve' && !reason.trim())} onClick={() => decide('approve')}>{t('charter.approvePublish')}</GlassButton>
                <GlassButton size="sm" variant="subtle" disabled={disabled || Boolean(edit) || !reason.trim()} onClick={() => decide('reject')}>{t('charter.reject')}</GlassButton>
              </div>
            </div>}
          </section>}
          {!edit && (detail.canPropose || proposal?.canRevise) && <div className="flex gap-2">
            <GlassButton size="sm" variant="subtle" disabled={disabled} onClick={() => setEdit({ detail,
              body: proposal?.body ?? detail.body, name: proposal?.proposedName ?? '' })}>{t(proposal ? 'charter.editProposal' : 'charter.proposeRevision')}</GlassButton>
            {proposal?.canRevise && <GlassButton size="sm" variant="ghost" disabled={disabled} onClick={() => mutate.mutate({
              kind: 'withdraw', operationKey: createOperationKey(), proposalId: proposal.id, expectedRevision: proposal.revision,
            })}>{t('charter.withdraw')}</GlassButton>}
          </div>}
          {edit && <div className="space-y-2 border-t border-current/15 pt-3">
            <label className="block text-sm">{t('charter.charterBody')}
              <textarea className={fieldStyle} value={edit.body} onChange={event => setEdit({ ...edit, body: event.target.value })} disabled={disabled} rows={8} maxLength={16384} />
            </label>
            <label className="block text-sm">{t('charter.proposedNewName')}
              <input className={fieldStyle} value={edit.name} onChange={event => setEdit({ ...edit, name: event.target.value })} disabled={disabled} maxLength={200} />
            </label>
            <div className="flex gap-2">
              <GlassButton size="sm" variant="prominent" disabled={disabled || !edit.body.trim()} onClick={submitDraft}>{t('charter.submitReview')}</GlassButton>
              <GlassButton size="sm" variant="ghost" disabled={mutate.isPending || Boolean(retry)} onClick={() => setEdit(undefined)}>{t('common.back')}</GlassButton>
            </div>
          </div>}
        </>}
      </GlassSurface>
    </dialog>
  );
}
