import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { isStaffingPositionBrief, STAFFING_POSITION_BRIEF_MAX_BYTES, type EditPositionBriefInput } from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';

export type PositionBriefTarget = {
  tenantId: string;
  employeeId: string;
  agentId: string;
  employeeName: string;
  revision: number;
  brief: string;
};

export function PositionBriefEditor({ target, visible, currentRevision, onClose }: {
  target: PositionBriefTarget;
  visible: boolean;
  currentRevision?: number;
  onClose: () => void;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const attempt = useRef<EditPositionBriefInput | null>(null);
  const [brief, setBrief] = useState(target.brief);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    const modal = dialog.current;
    if (visible) modal?.showModal();
    return () => modal?.close();
  }, [visible]);

  const refresh = () => queryClient.invalidateQueries({
    queryKey: tenantQueryKey(target.tenantId, 'organization', 'employee', target.employeeId), exact: true,
  });
  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      const signal = getTenantSignal();
      if (!client?.editPositionBrief || !attempt.current || useUiStore.getState().activeTenantId !== target.tenantId ||
          currentRevision === undefined || signal.aborted) throw new Error('当前原员工不可用。');
      return client.editPositionBrief(target.tenantId, target.employeeId, attempt.current, { signal });
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    onError: cause => {
      if (cause instanceof ApiClientError && cause.status === 409 &&
          (cause.code === 'REVISION_CONFLICT' || cause.code === 'IDEMPOTENCY_CONFLICT')) {
        setConflict(true);
        return;
      }
      setError(cause instanceof ApiClientError && cause.status === 409 && cause.code === 'CONFLICT'
        ? '本次未保存。请等待该员工自然完成当前运行并释放 Office 资源，再按原参数重试；无需暂停。'
        : '保存结果未确认。原参数只保留在这个窗口，可按原参数重试。');
    },
  });

  if (!visible) return null;
  const value = brief.trim();
  const clearing = value === '' && target.brief !== '';
  const valid = value === '' || isStaffingPositionBrief(value);
  const locked = attempt.current !== null;
  const unavailable = currentRevision === undefined;
  const stale = conflict || !locked && !unavailable && currentRevision !== target.revision;
  const canSave = !stale && !unavailable && !save.isPending &&
    (locked || valid && value !== target.brief && (!clearing || confirmClear));
  const notice = stale ? '员工档案已变更，本次不能保存。请重新读取后再决定。'
    : unavailable ? '当前无法确认原员工。请连接兼容后台后重试。' : error ||
      (valid ? '' : `岗位补充说明最多 ${STAFFING_POSITION_BRIEF_MAX_BYTES} 个 UTF-8 字节，不能有空字符。`);

  return (
    <dialog ref={dialog} aria-labelledby="position-brief-title"
      className="m-auto w-[min(480px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }}
      onCancel={event => { event.preventDefault(); if (!save.isPending && !locked) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-3.5 p-5">
        <h2 id="position-brief-title" className="font-display text-[17px] font-semibold">编辑岗位说明</h2>
        <p className="text-sm">{target.employeeName}。岗位补充说明会进入系统指令。仅在员工自然释放工作资源后生效，无需暂停，不改角色、权限或普通资料。</p>
        <form className="space-y-3.5" onSubmit={event => {
          event.preventDefault();
          if (!canSave || useUiStore.getState().activeTenantId !== target.tenantId) return;
          attempt.current ??= { operationKey: createOperationKey(), expectedRevision: target.revision, positionBrief: value };
          setError('');
          save.mutate();
        }}>
          <label className="block text-[12px] font-medium" htmlFor="position-brief-value">岗位补充说明</label>
          <textarea id="position-brief-value" rows={5} value={brief} autoComplete="off" spellCheck={false}
            className="apple-input w-full resize-y px-3 py-2 text-[13px] disabled:opacity-60"
            disabled={locked || unavailable || stale || save.isPending} onChange={event => {
              setBrief(event.currentTarget.value);
              setConfirmClear(false);
            }} />
          {clearing && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={confirmClear} disabled={locked || unavailable || stale || save.isPending}
                onChange={event => setConfirmClear(event.currentTarget.checked)} />
              确认清除岗位补充说明（不重置员工或权限）
            </label>
          )}
          {notice && <p role="alert" className="text-sm">{notice}</p>}
          <div className="flex justify-end gap-2">
            <GlassButton type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>
              {locked && !stale ? '放弃本页重试' : '关闭'}
            </GlassButton>
            {stale ? (
              <GlassButton type="button" variant="prominent" onClick={() => void refresh().then(onClose)}>重新读取员工</GlassButton>
            ) : (
              <GlassButton type="submit" variant="prominent" disabled={!canSave}>
                {save.isPending ? '保存中…' : locked ? '按原参数重试' : clearing ? '清除岗位说明' : '保存岗位说明'}
              </GlassButton>
            )}
          </div>
        </form>
      </GlassSurface>
    </dialog>
  );
}
