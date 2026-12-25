import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  FileText,
  ShieldAlert,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  CleanupRole, DepartmentDecision,
  ExternalEffectsAssessment,
  TaskDetailResponse,
} from '../../contracts/api';
import { formatFullUtcTime, formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { Trans, useTranslation } from '../../i18n/react';
import { formatApiError } from '../../i18n/errors';
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, GlassSurface } from '../../components/glass';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import {
  DeliveryStageBadge,
  FailClosedBanner,
  SafeMarkdown,
  TaskStatusBadge,
} from '../../components/status/StatusBadges';
import { TaskReviewControls } from './TaskReviewControls';

/**
 * 右侧悬浮液态玻璃任务证据与 A03 §4 取消清理检查抽屉：
 * - 对子任务操作严格使用该子任务自身的 taskId 与 expectedTaskRevision；
 * - externalEffects 初始值严格为空（绝不默认勾选 settled）；
 * - 显式提示报告者 ≠ 确认者约束与人工核查不自动替代确认。
 */
export const TaskDetailDrawer: React.FC<{
  tenantId: string;
  taskId: string | null;
  onClose: () => void;
}> = ({ tenantId, taskId, onClose }) => {
  const { t } = useTranslation('tasks');
  const { client, getTenantSignal } = useAppRuntime();
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const dismissButton = useRef<HTMLButtonElement>(null);
  const isOpen = Boolean(taskId);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement;
    dismissButton.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [isOpen]);


  const detailQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'detail', taskId),
    enabled: Boolean(client && tenantId && taskId),
    queryFn: ({ signal }) =>
      client!.getTaskDetail(tenantId, taskId!, { signal: signal ?? getTenantSignal() }),
  });

  if (!taskId) return null;

  return (
    <div
      role="dialog"
      data-task-id={taskId}
      aria-modal="false"
      aria-label={t('drawer.ariaLabel')}
      className="task-evidence-drawer fixed z-50"
    >
      <GlassSurface variant="sheet" className="flex h-full w-full flex-col overflow-hidden">
        <header
          className="flex items-start justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <div className="min-w-0">
            <h2 className="font-display text-[16px] font-semibold tracking-[-0.02em] leading-snug">
              {detailQuery.data?.task.title ?? t('drawer.loading')}
            </h2>
            {detailQuery.data && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <TaskStatusBadge
                  status={detailQuery.data.task.status}
                  held={detailQuery.data.task.held}
                  cleanupStatus={detailQuery.data.task.cancellationCleanupStatus}
                />
                {detailQuery.data.task.deliveryStage && !detailQuery.data.task.held && (
                  <DeliveryStageBadge
                    stage={detailQuery.data.task.deliveryStage}
                    receipt={detailQuery.data.task.deliveryReceipt}
                  />
                )}
                <span
                  className="font-mono text-[11px] tabular-nums"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <span className="select-text break-all">{detailQuery.data.task.taskId}</span> · rev {detailQuery.data.task.revision} · req v{detailQuery.data.task.currentReqVersion}
                </span>
              </div>
            )}
            {detailQuery.data?.task.held === true && (
              <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {t('drawer.heldHint')}
              </p>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <GlassButton
              ref={dismissButton}
              variant="ghost"
              size="icon"
              pill={false}
              onClick={onClose}
              aria-label={t('drawer.closeAria')}
              title={t('drawer.closeTitle')}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </GlassButton>
          </div>
        </header>

        <div
          className="flex-1 overflow-y-auto px-5 py-4 space-y-5"
          style={{ overscrollBehavior: 'contain' }}
        >
          {detailQuery.isError && (
            <FailClosedBanner
              title={t('drawer.loadError')}
              error={{
                code: 'HOST_UNAVAILABLE',
                message: detailQuery.error instanceof Error ? detailQuery.error.message : t('drawer.readFailed'),
              }}
              onRetry={() => void detailQuery.refetch()}
            />
          )}

          {detailQuery.data && (
            <>
              {/* Responsibility & Parent link */}
              <div
                className="vercel-telemetry-rail grid grid-cols-2 divide-x text-[12.5px]"
                style={{ borderColor: 'var(--canvas-hairline)' }}
              >
                <div className="px-4 py-3" style={{ borderColor: 'var(--canvas-hairline)' }}>
                  <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t('drawer.assigneeLabel')}
                  </span>
                  <div className="mt-1 flex items-center gap-2 font-semibold">
                    {detailQuery.data.task.assignee.kind === 'agent' && (
                      <CatAvatar
                        tenantId={tenantId}
                        role={detailQuery.data.task.assignee.role}
                        employeeId={detailQuery.data.task.assignee.employeeId}
                        mode="icon"
                        size={22}
                      />
                    )}
                    <span className="truncate">{detailQuery.data.task.assignee.displayName}</span>
                  </div>
                </div>
                <div className="px-4 py-3" style={{ borderColor: 'var(--canvas-hairline)' }}>
                  <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t('drawer.reviewerLabel')}
                  </span>
                  <div className="mt-1 flex items-center gap-2 font-semibold">
                    {detailQuery.data.task.reviewer.kind === 'agent' && (
                      <CatAvatar
                        tenantId={tenantId}
                        role={detailQuery.data.task.reviewer.role}
                        employeeId={detailQuery.data.task.reviewer.employeeId}
                        mode="icon"
                        size={22}
                      />
                    )}
                    <span className="truncate">{detailQuery.data.task.reviewer.displayName}</span>
                  </div>
                </div>
                {detailQuery.data.parentSummary && (
                  <div
                    className="col-span-2 border-t px-4 py-2.5"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                      {t('drawer.parentLabel')}
                    </span>
                    <button
                      type="button"
                      onClick={() => openTaskDrawer(detailQuery.data!.parentSummary!.taskId)}
                      className="font-medium underline underline-offset-2 cursor-pointer"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {detailQuery.data.parentSummary.title}
                    </button>
                  </div>
                )}
              </div>

              {/* Child Tasks */}
              {detailQuery.data.children.length > 0 && (
                <section>
                  <h3 className="mb-2 text-[13px] font-semibold">
                    {t('drawer.childrenTitle', { count: detailQuery.data.children.length })}
                  </h3>
                  <div className="apple-grouped-list divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                    {detailQuery.data.children.map((ch) => (
                      <button
                        key={ch.taskId}
                        type="button"
                        onClick={() => openTaskDrawer(ch.taskId)}
                        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-[12.5px] transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
                        style={{ borderColor: 'var(--canvas-hairline)' }}
                      >
                        <span className="truncate font-medium">{ch.title}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          {ch.assignee.kind === 'agent' && (
                            <CatAvatar
                              tenantId={tenantId}
                              role={ch.assignee.role}
                              employeeId={ch.assignee.employeeId}
                              mode="icon"
                              size={20}
                            />
                          )}
                          <span style={{ color: 'var(--text-tertiary)' }}>{ch.assignee.displayName}</span>
                          <TaskStatusBadge status={ch.status} held={ch.held} cleanupStatus={ch.cancellationCleanupStatus} />
                          <ChevronRight className="h-3.5 w-3.5" style={{ color: 'var(--text-tertiary)' }} aria-hidden="true" />
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* A03 §4 Cancellation Cleanup Fallback Panel */}
              {detailQuery.data.cancellationRecord && (
                <CleanupFallbackPanel tenantId={tenantId} detail={detailQuery.data} />
              )}
              {detailQuery.data.canCancelPersonalTask && (
                <PersonalTaskCancellation key={taskId} tenantId={tenantId} detail={detailQuery.data} />
              )}

              {/* Versioned Requirements */}
              <section>
                <h3 className="mb-2 text-[13px] font-semibold">
                  {t('drawer.requirementsTitle', { count: detailQuery.data.requirements.length })}
                </h3>
                <div className="space-y-2.5">
                  {detailQuery.data.requirements.map((req) => (
                    <div key={req.reqVersion} className="apple-grouped-list-subtle p-3.5">
                      <div
                        className="mb-1.5 flex items-center justify-between text-[11.5px] tabular-nums"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                          v{req.reqVersion} · {req.author.displayName}
                        </span>
                        <span>{formatUtcTime(req.createdAt)}</span>
                      </div>
                      <SafeMarkdown content={req.briefMarkdown} />
                    </div>
                  ))}
                </div>
              </section>

              {/* Immutable Submissions */}
              <section>
                <h3 className="mb-2 text-[13px] font-semibold">
                  {t('drawer.submissionsTitle', { count: detailQuery.data.submissions.length })}
                </h3>
                {detailQuery.data.submissions.length === 0 ? (
                  <p className="text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t('drawer.noSubmissions')}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {detailQuery.data.submissions.map((sub) => (
                      <div key={sub.submissionId} className="apple-grouped-list-subtle p-3.5">
                        <div
                          className="mb-1.5 flex items-center justify-between text-[11.5px] tabular-nums"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          <span
                            className="inline-flex items-center gap-1 font-medium"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('drawer.submissionMeta', { sub: sub.subVersion, req: sub.reqVersion, name: sub.submitter.displayName })}
                          </span>
                          <span>{formatUtcTime(sub.createdAt)}</span>
                        </div>
                        {sub.resultMarkdown !== null ? (
                          <SafeMarkdown content={sub.resultMarkdown} />
                        ) : <p>{t('drawer.draftInChat')}</p>}
                        {sub.approvedUnit && <DepartmentExecution key={sub.submissionId} tenantId={tenantId} name={sub.approvedUnit}
                          approval={{ taskId, submissionId: sub.submissionId, reqVersion: sub.reqVersion }} />}
                        {detailQuery.data?.humanReview && detailQuery.data.task.latestSubmissionId === sub.submissionId && (
                          <TaskReviewControls tenantId={tenantId} draft={{
                            taskId,
                            taskRevision: detailQuery.data.task.revision,
                            reqVersion: sub.reqVersion,
                            submissionId: sub.submissionId,
                            submissionVersion: sub.subVersion,
                            status: 'pending_review',
                            canAccept: detailQuery.data.humanReview.canAccept,
                            isPlan: detailQuery.data.humanReview.isPlan,
                          }} />
                        )}
                        {sub.evidenceLinks.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {sub.evidenceLinks.map((lnk) => (
                              <span
                                key={lnk}
                                className="max-w-full break-all rounded-[6px] px-2 py-0.5 text-[11px] font-mono"
                                style={{
                                  backgroundColor: 'var(--state-ai-bg)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                {lnk}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Reviews & Changes */}
              {detailQuery.data.reviewsAndChanges.length > 0 && (
                <section>
                  <h3 className="mb-2 text-[13px] font-semibold">{t('drawer.reviewsTitle')}</h3>
                  <div className="apple-grouped-list divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                    {detailQuery.data.reviewsAndChanges.map((rec) => (
                      <div
                        key={rec.recordId}
                        className="px-3.5 py-2.5 text-[12.5px]"
                        style={{ borderColor: 'var(--canvas-hairline)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">
                            {rec.actor.displayName} ·{' '}
                            {t(rec.kind === 'accept'
                              ? 'drawer.reviewAccept'
                              : rec.kind === 'revise'
                                ? 'drawer.reviewRevise'
                                : rec.kind === 'reassign'
                                  ? 'drawer.reviewReassign'
                                  : 'drawer.reviewUpdate')}
                          </span>
                          <span
                            className="font-mono text-[11px] tabular-nums"
                            style={{ color: 'var(--text-tertiary)' }}
                          >
                            rev {rec.taskRevision} · {formatUtcTime(rec.createdAt)}
                          </span>
                        </div>
                        {rec.feedbackOrReason && (
                          <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>
                            {rec.feedbackOrReason}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </GlassSurface>
    </div>
  );
};

function PersonalTaskCancellation({ tenantId, detail }: { tenantId: string; detail: TaskDetailResponse }) {
  const { t } = useTranslation('tasks');
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const cancel = useMutation({
    mutationFn: () => client!.submitAuthorizedCleanupAction(tenantId, detail.task.taskId, {
      operationKey: createOperationKey(), expectedTaskRevision: detail.task.revision, action: 'cancel',
      reason: reason.trim(), externalEffects: 'unknown',
    }, { signal: getTenantSignal() }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'tasks') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'chief_messages') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'overview') });
    },
  });
  return (
    <details className="rounded-lg border border-[var(--canvas-hairline)] px-3 py-2 text-[12.5px]">
      <summary className="cursor-pointer">{t('drawer.cancelPersonal')}</summary>
      <form className="space-y-2 pt-2" onSubmit={(event) => { event.preventDefault(); cancel.mutate(); }}>
        <label className="block">
          {t('drawer.cancelReason')}
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={8192}
            className="mt-1 block w-full rounded-lg border border-[var(--canvas-hairline)] bg-transparent p-2" />
        </label>
        <p>{t('drawer.cancelHint')}</p>
        <GlassButton type="submit" size="sm" variant="glass" disabled={!client || !reason.trim() || cancel.isPending}>
          {t('drawer.confirmCancel')}
        </GlassButton>
        {cancel.isError && <p role="alert">{formatApiError(cancel.error)}</p>}
      </form>
    </details>
  );
}

const CleanupFallbackPanel: React.FC<{
  tenantId: string;
  detail: TaskDetailResponse;
}> = ({ tenantId, detail }) => {
  const { t } = useTranslation('tasks');
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const rec = detail.cancellationRecord!;
  const taskId = detail.task.taskId;
  const expectedTaskRevision = detail.task.revision;

  const [mode, setMode] = useState<'none' | 'verify' | 'confirm' | 'grant'>('none');
  const [verifyEffect, setVerifyEffect] = useState<ExternalEffectsAssessment | ''>('');
  const [verifyConclusion, setVerifyConclusion] = useState('');
  const [confirmEffect, setConfirmEffect] = useState<ExternalEffectsAssessment | ''>('');
  const [confirmReason, setConfirmReason] = useState('');
  const [grantRole, setGrantRole] = useState<CleanupRole>('confirm');
  const [grantReason, setGrantReason] = useState('');
  const [grantEvidence, setGrantEvidence] = useState('');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const refreshTask = () => {
    void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'tasks') });
    void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'overview') });
  };

  const verifyMutation = useMutation({
    mutationFn: () => {
      if (!client || !verifyEffect) throw new Error(t('drawer.verifyRequired'));
      return client.recordHumanVerification(
        tenantId,
        taskId,
        {
          operationKey: createOperationKey(),
          expectedTaskRevision,
          externalEffects: verifyEffect,
          conclusion: verifyConclusion.trim(),
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: () => {
      setVerifyEffect('');
      setVerifyConclusion('');
      setMode('none');
      setFeedback({ tone: 'ok', text: t('drawer.verifySuccess') });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: formatApiError(e, 'codes.INTERNAL_ERROR') }),
  });

  const confirmMutation = useMutation({
    mutationFn: () => {
      if (!client || !confirmEffect) throw new Error(t('drawer.confirmRequired'));
      const latestVerificationId = rec.humanVerifications.at(-1)?.verificationRecordId;
      const latestReportId = [...rec.entries].reverse().find((e) => e.phase === 'assignee_report')?.entryId;
      return client.submitAuthorizedCleanupAction(
        tenantId,
        taskId,
        {
          operationKey: createOperationKey(),
          expectedTaskRevision,
          action: 'reviewer_confirmation',
          externalEffects: confirmEffect,
          reason: confirmReason.trim(),
          verificationRecordId: latestVerificationId,
          reportEntryId: latestReportId,
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: () => {
      setConfirmEffect('');
      setConfirmReason('');
      setMode('none');
      setFeedback({ tone: 'ok', text: t('drawer.confirmSuccess') });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: formatApiError(e, 'codes.INTERNAL_ERROR') }),
  });

  const grantMutation = useMutation({
    mutationFn: () => {
      if (!client) throw new Error(t('drawer.backendDisconnected'));
      return client.grantCleanupRole(
        tenantId,
        taskId,
        {
          operationKey: createOperationKey(),
          expectedTaskRevision,
          role: grantRole,
          substituteActor: { kind: 'human_owner' },
          reason: grantReason.trim(),
          incapacityEvidence: grantEvidence.trim(),
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: () => {
      setGrantReason('');
      setGrantEvidence('');
      setMode('none');
      setFeedback({ tone: 'ok', text: t('drawer.grantSuccess') });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: formatApiError(e, 'codes.INTERNAL_ERROR') }),
  });

  const revokeMutation = useMutation({
    mutationFn: (grantId: string) => {
      if (!client) throw new Error(t('drawer.backendDisconnected'));
      return client.revokeCleanupRole(
        tenantId,
        taskId,
        grantId,
        {
          operationKey: createOperationKey(),
          expectedTaskRevision,
          reason: t('drawer.revokeReason'),
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: () => {
      setFeedback({ tone: 'ok', text: t('drawer.revokeSuccess') });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: formatApiError(e, 'codes.INTERNAL_ERROR') }),
  });

  return (
    <section
      className="rounded-[12px] border p-4 space-y-3"
      style={{
        backgroundColor: 'var(--state-warning-bg)',
        borderColor: 'rgba(255, 149, 0, 0.25)',
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div
          className="flex items-center gap-2 font-semibold text-[13px]"
          style={{ color: 'var(--state-warning)' }}
        >
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          {t('drawer.cleanupTitle', { rev: expectedTaskRevision })}
        </div>
        <span className="text-[11.5px] font-medium">
          {t(rec.ownCleanupConfirmed ? 'drawer.ownConfirmed' : 'drawer.pendingSettle')}
        </span>
      </div>

      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
        <Trans
          ns="tasks"
          i18nKey="drawer.cleanupSummary"
          values={{
            reason: rec.reason,
            report: rec.effectiveReportActor?.displayName ?? t('drawer.unassigned'),
            confirm: rec.effectiveConfirmActor?.displayName ?? t('drawer.unassigned'),
          }}
          components={{ strong: <strong /> }}
        />
      </p>

      {rec.humanActionEligibility.separationConstraintNote && (
        <p className="text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
          {rec.humanActionEligibility.separationConstraintNote}
        </p>
      )}

      {rec.humanVerifications.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-semibold">{t('drawer.verificationsTitle')}</div>
          {rec.humanVerifications.map((hv) => (
            <div
              key={hv.verificationRecordId}
              className="rounded-[10px] px-3 py-2 text-[12px]"
              style={{ backgroundColor: 'var(--canvas-surface-elevated)' }}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium">{t('drawer.externalEffects', { value: hv.externalEffects })}</span>
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                  {formatFullUtcTime(hv.createdAt)}
                </span>
              </div>
              <p className="mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                {hv.conclusion}
              </p>
            </div>
          ))}
        </div>
      )}

      {rec.activeGrants.filter((g) => g.active).length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-semibold">{t('drawer.activeGrantsTitle')}</div>
          {rec.activeGrants
            .filter((g) => g.active)
            .map((g) => (
              <div
                key={g.grantId}
                className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[12px]"
                style={{ backgroundColor: 'var(--canvas-surface-elevated)' }}
              >
                <span>
                  {g.role} → {g.substituteActor.displayName ?? g.substituteActor.kind} ({g.reason})
                </span>
                <button
                  type="button"
                  onClick={() => revokeMutation.mutate(g.grantId)}
                  className="text-[11.5px] font-medium hover:underline cursor-pointer"
                  style={{ color: 'var(--state-danger)' }}
                >
                  {t('drawer.revoke')}
                </button>
              </div>
            ))}
        </div>
      )}

      {detail.task.cancellationCleanupStatus === 'cleanup_pending' && (
        <div className="flex flex-wrap gap-2 pt-1">
          {rec.humanActionEligibility.canRecordVerification && (
            <GlassButton
              variant="subtle"
              size="sm"
              onClick={() => setMode(mode === 'verify' ? 'none' : 'verify')}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('drawer.recordVerification')}
            </GlassButton>
          )}
          {rec.humanActionEligibility.canSubmitCleanupAction.includes('reviewer_confirmation') && (
            <GlassButton
              variant="prominent"
              size="sm"
              onClick={() => setMode(mode === 'confirm' ? 'none' : 'confirm')}
            >
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {t('drawer.submitConfirm')}
            </GlassButton>
          )}
          {(rec.humanActionEligibility.canGrantReport || rec.humanActionEligibility.canGrantConfirm) && (
            <GlassButton
              variant="subtle"
              size="sm"
              onClick={() => setMode(mode === 'grant' ? 'none' : 'grant')}
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              {t('drawer.grantRole')}
            </GlassButton>
          )}
        </div>
      )}

      {feedback && (
        <p
          role="status"
          className="text-[12px] font-medium"
          style={{ color: feedback.tone === 'ok' ? 'var(--state-success)' : 'var(--state-danger)' }}
        >
          {feedback.text}
        </p>
      )}

      {mode === 'verify' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            verifyMutation.mutate();
          }}
          className="apple-grouped-list-subtle space-y-2.5 p-3"
        >
          <div className="text-[12px] font-semibold">{t('drawer.verifyFormTitle')}</div>
          <ExternalEffectsSelector value={verifyEffect} onChange={setVerifyEffect} name="verify-fx" />
          <textarea
            rows={2}
            required
            value={verifyConclusion}
            onChange={(e) => setVerifyConclusion(e.target.value)}
            placeholder={t('drawer.verifyPlaceholder')}
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <GlassButton
            type="submit"
            variant="prominent"
            size="sm"
            disabled={!verifyEffect || !verifyConclusion.trim() || verifyMutation.isPending}
          >
            {t(verifyMutation.isPending ? 'drawer.saving' : 'drawer.saveVerification')}
          </GlassButton>
        </form>
      )}

      {mode === 'confirm' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            confirmMutation.mutate();
          }}
          className="apple-grouped-list-subtle space-y-2.5 p-3"
        >
          <div className="text-[12px] font-semibold">{t('drawer.confirmFormTitle')}</div>
          <ExternalEffectsSelector value={confirmEffect} onChange={setConfirmEffect} name="confirm-fx" />
          <textarea
            rows={2}
            required
            value={confirmReason}
            onChange={(e) => setConfirmReason(e.target.value)}
            placeholder={t('drawer.confirmPlaceholder')}
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <GlassButton
            type="submit"
            variant="prominent"
            size="sm"
            disabled={!confirmEffect || !confirmReason.trim() || confirmMutation.isPending}
          >
            {t(confirmMutation.isPending ? 'drawer.submitting' : 'drawer.submitConfirmBtn')}
          </GlassButton>
        </form>
      )}

      {mode === 'grant' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            grantMutation.mutate();
          }}
          className="apple-grouped-list-subtle space-y-2.5 p-3"
        >
          <div className="text-[12px] font-semibold">{t('drawer.grantFormTitle')}</div>
          <div className="flex gap-3 text-[12px]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="grant-role"
                checked={grantRole === 'report'}
                onChange={() => setGrantRole('report')}
              />
              {t('drawer.roleReport')}
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="grant-role"
                checked={grantRole === 'confirm'}
                onChange={() => setGrantRole('confirm')}
              />
              {t('drawer.roleConfirm')}
            </label>
          </div>
          <input
            required
            value={grantEvidence}
            onChange={(e) => setGrantEvidence(e.target.value)}
            placeholder={t('drawer.grantEvidencePlaceholder')}
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <input
            required
            value={grantReason}
            onChange={(e) => setGrantReason(e.target.value)}
            placeholder={t('drawer.grantReasonPlaceholder')}
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <GlassButton
            type="submit"
            variant="prominent"
            size="sm"
            disabled={!grantReason.trim() || !grantEvidence.trim() || grantMutation.isPending}
          >
            {t(grantMutation.isPending ? 'drawer.granting' : 'drawer.confirmGrant')}
          </GlassButton>
        </form>
      )}
    </section>
  );
};

const ExternalEffectsSelector: React.FC<{
  value: ExternalEffectsAssessment | '';
  onChange: (v: ExternalEffectsAssessment) => void;
  name: string;
}> = ({ value, onChange, name }) => {
  const { t } = useTranslation('tasks');
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
        {t('drawer.fxLegend')}
      </legend>
      {(
        [
          ['none', t('drawer.fxNone')],
          ['settled', t('drawer.fxSettled')],
          ['unknown', t('drawer.fxUnknown')],
        ] as const
      ).map(([opt, label]) => (
        <label key={opt} className="flex items-start gap-2 text-[12px] cursor-pointer">
          <input
            type="radio"
            name={name}
            checked={value === opt}
            onChange={() => onChange(opt)}
            className="mt-0.5"
          />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
};

function DepartmentExecution({ tenantId, approval, name }: { tenantId: string; approval: DepartmentDecision; name: string }) {
  const { t } = useTranslation('tasks');
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const [key] = useState(() => createOperationKey());
  const execute = useMutation({
    retry: false,
    mutationFn: () => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== tenantId) throw new Error(t('drawer.companySwitched'));
      return client!.executeDepartmentDecision!(tenantId, approval, key, { signal });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') }),
  });
  if (!client?.executeDepartmentDecision) return null;
  return (
    <div className="mt-3 space-y-2 text-xs">
      <p>{t('drawer.deptHint')}</p>
      <GlassButton size="sm" disabled={execute.isPending || execute.data === 'ready'} onClick={() => execute.mutate()}>
        {t('drawer.deptExecuteBtn', { name })}
      </GlassButton>
      <p role="status">
        {execute.isError ? t('drawer.deptError') :
          execute.data === 'ready' ? t('drawer.deptReady') :
            execute.data === 'reserved' ? t('drawer.deptReserved') :
              execute.data === 'failed' ? t('drawer.deptFailed') : ''}
      </p>
    </div>
  );
}
