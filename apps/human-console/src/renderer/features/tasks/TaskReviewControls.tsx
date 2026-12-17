import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton } from '../../components/glass';
import type { ChiefMessageItem, HumanTaskReviewInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';

type DraftReview = NonNullable<ChiefMessageItem['draftReview']>;

export function TaskReviewControls({ tenantId, draft }: { tenantId: string; draft: DraftReview }) {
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
      <p className="font-medium">{draft.isPlan ? '审阅方案' : '验收成果'} · 第 {draft.submissionVersion} 稿</p>
      {!draft.canAccept && <p>全部子任务结清后可接受此稿。</p>}
      {revising && (
        <label className="block">
          退修意见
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
              提交退修
            </GlassButton>
            <GlassButton size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setRevising(false)}>
              返回
            </GlassButton>
          </>
        ) : (
          <>
            <GlassButton size="sm" variant="glass" type="button" disabled={busy || !draft.canAccept} onClick={() => submit('accept')}>
              {draft.isPlan ? '批准方案与计划' : '接受此稿'}
            </GlassButton>
            <GlassButton size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setRevising(true)}>
              退修
            </GlassButton>
          </>
        )}
        {retry && (
          <GlassButton size="sm" variant="glass" type="button" disabled={!client || review.isPending} onClick={() => review.mutate(retry)}>
            核查原决定
          </GlassButton>
        )}
      </div>
      {review.isError && (
        <p role="alert">
          {retry ? '暂未确认决定是否生效。可按原请求核查。' :
            revisionConflict ? '稿件或任务状态已变化，请查看刷新后的记录。' : review.error.message}
        </p>
      )}
      {review.isSuccess && <p role="status">{review.variables?.decision === 'accept' ? (draft.isPlan ? '已批准方案与计划。' : '已接受此稿。') : '已将退修意见发送到原私聊。'}</p>}
    </div>
  );
}
