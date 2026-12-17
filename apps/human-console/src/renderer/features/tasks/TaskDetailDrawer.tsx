import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  FileText,
  Quote,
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
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, GlassSurface } from '../../components/glass';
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
  const { client, getTenantSignal } = useAppRuntime();
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const stageQuoteForChief = useUiStore((s) => s.stageQuoteForChief);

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
      aria-label="任务证据链详情"
      className="fixed bottom-4 right-4 top-4 z-30 w-[540px] max-w-[calc(100vw-280px)]"
    >
      <GlassSurface variant="sheet" className="flex h-full w-full flex-col overflow-hidden">
        <header
          className="flex items-start justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <div className="min-w-0">
            <h2 className="font-display text-[16px] font-semibold tracking-[-0.02em] leading-snug">
              {detailQuery.data?.task.title ?? '加载任务详情…'}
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
                  rev {detailQuery.data.task.revision} · req v{detailQuery.data.task.currentReqVersion}
                </span>
              </div>
            )}
            {detailQuery.data?.task.held === true && (
              <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                只暂缓此任务的提交、审核和新派工，其他工作与沟通不受影响。
              </p>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            {detailQuery.data && (
              <GlassButton
                variant="glass"
                size="sm"
                onClick={() => {
                  const t = detailQuery.data!.task;
                  stageQuoteForChief(tenantId, {
                    sourceKind: 'task',
                    sourceTaskId: t.taskId,
                    sourceLabel: `任务 ${t.title} (rev ${t.revision})`,
                    excerpt: `状态 ${t.status}，负责人 ${t.assignee.displayName}，验收人 ${t.reviewer.displayName}`,
                    capturedAt: new Date().toISOString(),
                  });
                }}
                aria-label="引用此任务给 Chief"
                title="引用给 Chief"
              >
                <Quote className="h-3 w-3" aria-hidden="true" />
                引用给 Chief
              </GlassButton>
            )}
            <GlassButton
              variant="ghost"
              size="icon"
              pill={false}
              onClick={onClose}
              aria-label="关闭任务抽屉"
              title="关闭"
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
              title="无法读取任务详情"
              error={{
                code: 'HOST_UNAVAILABLE',
                message: detailQuery.error instanceof Error ? detailQuery.error.message : '读取失败',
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
                    执行负责人
                  </span>
                  <div className="mt-0.5 font-semibold">{detailQuery.data.task.assignee.displayName}</div>
                </div>
                <div className="px-4 py-3" style={{ borderColor: 'var(--canvas-hairline)' }}>
                  <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    验收审核人
                  </span>
                  <div className="mt-0.5 font-semibold">{detailQuery.data.task.reviewer.displayName}</div>
                </div>
                {detailQuery.data.parentSummary && (
                  <div
                    className="col-span-2 border-t px-4 py-2.5"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                      所属根任务：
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
                    子任务（{detailQuery.data.children.length}）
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
                  需求版本（{detailQuery.data.requirements.length}）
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
                  成果提交（{detailQuery.data.submissions.length}）
                </h3>
                {detailQuery.data.submissions.length === 0 ? (
                  <p className="text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    尚无成果提交。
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
                            提交 v{sub.subVersion}（要求 v{sub.reqVersion}）· {sub.submitter.displayName}
                          </span>
                          <span>{formatUtcTime(sub.createdAt)}</span>
                        </div>
                        {sub.resultMarkdown !== null ? (
                          <SafeMarkdown content={sub.resultMarkdown} />
                        ) : <p>稿件在原私聊中送审。</p>}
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
                                className="rounded-[6px] border px-2 py-0.5 text-[11px] font-mono"
                                style={{
                                  backgroundColor: 'var(--canvas-surface-elevated)',
                                  borderColor: 'var(--canvas-hairline)',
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
                  <h3 className="mb-2 text-[13px] font-semibold">审核与变更轨迹</h3>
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
                            {rec.kind === 'accept'
                              ? '验收通过'
                              : rec.kind === 'revise'
                                ? '退回修订'
                                : rec.kind === 'reassign'
                                  ? '改派责任人'
                                  : '更新需求'}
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
      <summary className="cursor-pointer">取消亲办任务</summary>
      <form className="space-y-2 pt-2" onSubmit={(event) => { event.preventDefault(); cancel.mutate(); }}>
        <label className="block">
          取消原因
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={8192}
            className="mt-1 block w-full rounded-lg border border-[var(--canvas-hairline)] bg-transparent p-2" />
        </label>
        <p>取消后保留交付和审核记录，外部影响待核查。</p>
        <GlassButton type="submit" size="sm" variant="glass" disabled={!client || !reason.trim() || cancel.isPending}>
          确认取消
        </GlassButton>
        {cancel.isError && <p role="alert">{cancel.error.message}</p>}
      </form>
    </details>
  );
}

// ============================================================================
// A03 §4 取消清理兜底控制面板
// ============================================================================

const CleanupFallbackPanel: React.FC<{
  tenantId: string;
  detail: TaskDetailResponse;
}> = ({ tenantId, detail }) => {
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
      if (!client || !verifyEffect) throw new Error('必须明确选择外部效果核查结论。');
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
      setFeedback({
        tone: 'ok',
        text: '已登记人工核查依据（核查记录不自动结清，仍需独立确认者提交确认）。',
      });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '录入失败' }),
  });

  const confirmMutation = useMutation({
    mutationFn: () => {
      if (!client || !confirmEffect) throw new Error('必须明确选择外部效果结论。');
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
      setFeedback({ tone: 'ok', text: '已提交独立核查确认。' });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '提交确认失败' }),
  });

  const grantMutation = useMutation({
    mutationFn: () => {
      if (!client) throw new Error('后台未连接');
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
      setFeedback({ tone: 'ok', text: '已追加 cleanup-only 替代授权记录。' });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '授权失败' }),
  });

  const revokeMutation = useMutation({
    mutationFn: (grantId: string) => {
      if (!client) throw new Error('后台未连接');
      return client.revokeCleanupRole(
        tenantId,
        taskId,
        grantId,
        {
          operationKey: createOperationKey(),
          expectedTaskRevision,
          reason: '管理员显式撤销该清理替代授权',
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: () => {
      setFeedback({ tone: 'ok', text: '已撤销替代授权并推进任务版本。' });
      refreshTask();
    },
    onError: (e) => setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '撤销失败' }),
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
          取消清理与人工核查（rev {expectedTaskRevision}）
        </div>
        <span className="text-[11.5px] font-medium">
          {rec.ownCleanupConfirmed ? '自身已确认' : '待结算'}
        </span>
      </div>

      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
        原因：{rec.reason}。报告主体：<strong>{rec.effectiveReportActor?.displayName ?? '未指定'}</strong>
        ；确认主体：<strong>{rec.effectiveConfirmActor?.displayName ?? '未指定'}</strong>。
      </p>

      {rec.humanActionEligibility.separationConstraintNote && (
        <p className="text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
          {rec.humanActionEligibility.separationConstraintNote}
        </p>
      )}

      {rec.humanVerifications.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-semibold">已登记的人工核查依据</div>
          {rec.humanVerifications.map((hv) => (
            <div
              key={hv.verificationRecordId}
              className="rounded-[10px] px-3 py-2 text-[12px]"
              style={{ backgroundColor: 'var(--canvas-surface-elevated)' }}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium">外部效果：{hv.externalEffects}</span>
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
          <div className="text-[11.5px] font-semibold">生效中的替代授权</div>
          {rec.activeGrants
            .filter((g) => g.active)
            .map((g) => (
              <div
                key={g.grantId}
                className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[12px]"
                style={{ backgroundColor: 'var(--canvas-surface-elevated)' }}
              >
                <span>
                  {g.role} → {g.substituteActor.displayName ?? g.substituteActor.kind}（{g.reason}）
                </span>
                <button
                  type="button"
                  onClick={() => revokeMutation.mutate(g.grantId)}
                  className="text-[11.5px] font-medium hover:underline cursor-pointer"
                  style={{ color: 'var(--state-danger)' }}
                >
                  撤销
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
              登记核查依据
            </GlassButton>
          )}
          {rec.humanActionEligibility.canSubmitCleanupAction.includes('reviewer_confirmation') && (
            <GlassButton
              variant="prominent"
              size="sm"
              onClick={() => setMode(mode === 'confirm' ? 'none' : 'confirm')}
            >
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
              提交独立确认
            </GlassButton>
          )}
          {(rec.humanActionEligibility.canGrantReport || rec.humanActionEligibility.canGrantConfirm) && (
            <GlassButton
              variant="subtle"
              size="sm"
              onClick={() => setMode(mode === 'grant' ? 'none' : 'grant')}
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              授予替代职责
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
          <div className="text-[12px] font-semibold">登记人工核查依据（不自动结清）</div>
          <ExternalEffectsSelector value={verifyEffect} onChange={setVerifyEffect} name="verify-fx" />
          <textarea
            rows={2}
            required
            value={verifyConclusion}
            onChange={(e) => setVerifyConclusion(e.target.value)}
            placeholder="写明核查渠道、流水号或外部回执结论…"
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <GlassButton
            type="submit"
            variant="prominent"
            size="sm"
            disabled={!verifyEffect || !verifyConclusion.trim() || verifyMutation.isPending}
          >
            {verifyMutation.isPending ? '保存中…' : '保存核查依据'}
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
          <div className="text-[12px] font-semibold">提交独立清理确认（校验报告者 ≠ 确认者）</div>
          <ExternalEffectsSelector value={confirmEffect} onChange={setConfirmEffect} name="confirm-fx" />
          <textarea
            rows={2}
            required
            value={confirmReason}
            onChange={(e) => setConfirmReason(e.target.value)}
            placeholder="说明核查确认依据…"
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <GlassButton
            type="submit"
            variant="prominent"
            size="sm"
            disabled={!confirmEffect || !confirmReason.trim() || confirmMutation.isPending}
          >
            {confirmMutation.isPending ? '提交中…' : '提交确认'}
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
          <div className="text-[12px] font-semibold">授予限定 cleanup-only 替代职责</div>
          <div className="flex gap-3 text-[12px]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="grant-role"
                checked={grantRole === 'report'}
                onChange={() => setGrantRole('report')}
              />
              report（替代停止报告）
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="grant-role"
                checked={grantRole === 'confirm'}
                onChange={() => setGrantRole('confirm')}
              />
              confirm（替代核查确认）
            </label>
          </div>
          <input
            required
            value={grantEvidence}
            onChange={(e) => setGrantEvidence(e.target.value)}
            placeholder="原责任人失能/离任/撤权依据…"
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <input
            required
            value={grantReason}
            onChange={(e) => setGrantReason(e.target.value)}
            placeholder="本次限定授权说明…"
            className="apple-input w-full px-2.5 py-1.5 text-[12.5px]"
          />
          <GlassButton
            type="submit"
            variant="prominent"
            size="sm"
            disabled={!grantReason.trim() || !grantEvidence.trim() || grantMutation.isPending}
          >
            {grantMutation.isPending ? '授予中…' : '确认授予'}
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
}> = ({ value, onChange, name }) => (
  <fieldset className="space-y-1.5">
    <legend className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
      外部副作用判断（必须显式选择，不默认 settled）：
    </legend>
    {(
      [
        ['none', 'none — 确认未启动任何外部操作'],
        ['settled', 'settled — 有依据确认已启动外部操作均已终结'],
        ['unknown', 'unknown — 至少一项外部状态无法确认（保持待清理）'],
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

function DepartmentExecution({ tenantId, approval, name }: { tenantId: string; approval: DepartmentDecision; name: string }) {
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const [key] = useState(() => createOperationKey());
  const execute = useMutation({
    retry: false,
    mutationFn: () => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== tenantId) throw new Error('公司已切换');
      return client!.executeDepartmentDecision!(tenantId, approval, key, { signal });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') }),
  });
  if (!client?.executeDepartmentDecision) return null;
  return <div className="mt-3 space-y-2 text-xs">
    <p>按 Chief 已批准的原稿代办，沿用原授权和额度。已办理时只查回原结果。</p>
    <GlassButton size="sm" disabled={execute.isPending || execute.data === 'ready'} onClick={() => execute.mutate()}>
      代办设立「{name}」
    </GlassButton>
    <p role="status">{execute.isError ? '代办未确认。请核对原审批和团队授权，重试沿用原操作。' :
      execute.data === 'ready' ? '部门已发布。' : execute.data === 'reserved' ? '已预留，尚未发布。' :
        execute.data === 'failed' ? '发布失败，请核对授权和任命。' : ''}</p>
  </div>;
}
