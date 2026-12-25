import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton } from '../../components/glass';
import type { ChiefMessageItem, HumanTaskReviewInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import { formatApiError } from '../../i18n/errors';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';

type DraftReview = NonNullable<ChiefMessageItem['draftReview']>;

export function TaskReviewControls({ tenantId, draft }: { tenantId: string; draft: DraftReview }) {
  const { t } = useTranslation('tasks');
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'chief_messages') });
    void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'tasks') });
    void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'overview') });
  };

  const review = useMutation({
    mutationFn: (input: HumanTaskReviewInput) => client!.reviewHumanTask(
      tenantId, draft.taskId, input, { signal: getTenantSignal() },
    ),
    onSettled: refresh,
  });

  const submit = (decision: HumanTaskReviewInput['decision']) => {
    if (!client || review.isPending || review.isSuccess) return;
    review.mutate({
      operationKey: createOperationKey(),
      expectedTaskRevision: draft.taskRevision,
      expectedReqVersion: draft.reqVersion,
      submissionId: draft.submissionId,
      decision,
      ...(decision === 'revise' && { feedback: feedback.trim() }),
    });
  };

  const retry = review.isError && review.variables && (
    !(review.error instanceof ApiClientError) || review.error.status >= 500
  ) ? review.variables : undefined;
  const revisionConflict = review.error instanceof ApiClientError && review.error.status === 409;
  const busy = !client || review.isPending || review.isSuccess || Boolean(retry);

  return (
    <div className="mt-3 space-y-2.5 border-t border-[var(--canvas-hairline)] pt-3 text-[12px]">
      <p className="font-medium">
        {t(draft.isPlan ? 'review.planHeading' : 'review.workHeading')} · {t('review.version', { version: draft.submissionVersion })}
      </p>
      {!draft.canAccept && <p>{t('review.childrenRequired')}</p>}
      {revising && (
        <label className="block">
          {t('review.feedbackLabel')}
          <textarea
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-[var(--canvas-hairline)] bg-transparent p-2"
            rows={3}
            maxLength={8192}
            disabled={busy}
          />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {revising ? (
          <>
            <GlassButton size="sm" variant="glass" type="button" disabled={busy || !feedback.trim()} onClick={() => submit('revise')}>
              {t('review.submitRevision')}
            </GlassButton>
            <GlassButton size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setRevising(false)}>
              {t('review.back')}
            </GlassButton>
          </>
        ) : (
          <>
            <GlassButton size="sm" variant="glass" type="button" disabled={busy || !draft.canAccept} onClick={() => submit('accept')}>
              {t(draft.isPlan ? 'review.approvePlan' : 'review.acceptWork')}
            </GlassButton>
            <GlassButton size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setRevising(true)}>
              {t('review.revise')}
            </GlassButton>
          </>
        )}
        {retry && (
          <GlassButton size="sm" variant="glass" type="button" disabled={!client || review.isPending} onClick={() => review.mutate(retry)}>
            {t('review.checkOriginal')}
          </GlassButton>
        )}
      </div>
      {review.isError && (
        <p role="alert">
          {retry
            ? t('review.unconfirmed')
            : revisionConflict
              ? t('review.revisionConflict')
              : formatApiError(review.error)}
        </p>
      )}
      {review.isSuccess && (
        <p role="status">
          {t(review.variables?.decision === 'accept'
            ? (draft.isPlan ? 'review.planApproved' : 'review.workAccepted')
            : 'review.revisionSent')}
        </p>
      )}
    </div>
  );
}
