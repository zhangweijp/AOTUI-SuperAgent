import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import type { EmployeeModelCutover, IsolatedModelValidation } from '../../contracts/api';
import { createOperationKey } from '../../services/local-api-client';
import { markModelValidationAttempt, modelValidationAttempted, useUiStore } from '../../stores/ui-preferences';
import { positiveRevision, validModelValidationContent } from './model-cutover';

const statusText: Record<IsolatedModelValidation['status'], string> = {
  queued: '验证已排队，尚未确认发送。',
  'sent-unconfirmed': '无法确认目标是否收到或回应。不会自动重试。',
  answered: '已收到隔离验证回复。员工仍未恢复工作。',
  'not-sent': '隔离验证未发送。',
  rejected: '隔离验证未成功。不会自动重试。',
};

export function ModelCutoverValidationControl({ tenantId, employeeId, agentId, cutover, disabled }: {
  tenantId: string;
  employeeId: string;
  agentId: string;
  cutover: EmployeeModelCutover;
  disabled: boolean;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const { modelProfileId, controlRevision, targetProfileRevision, validation } = cutover;
  const scope = { tenantId, employeeId, agentId };
  const [attempted, setAttempted] = useState(() => modelValidationAttempted(scope, modelProfileId, controlRevision));
  const [editingRevision, setEditingRevision] = useState<number | null>(null);
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const modal = useRef<HTMLDialogElement>(null);
  const visible = editingRevision !== null;
  const status = validation?.status && Object.hasOwn(statusText, validation.status) ? validation.status : null;
  const canValidate = cutover.canValidate === true && validation === undefined && !attempted && !sending &&
    positiveRevision(targetProfileRevision);
  const isCurrent = canValidate && editingRevision === targetProfileRevision;
  const validContent = validModelValidationContent(content);

  useEffect(() => {
    const dialog = modal.current;
    if (visible) dialog?.showModal();
    return () => dialog?.close();
  }, [visible]);

  function clearEditor() {
    setEditingRevision(null);
    setContent('');
  }

  const refresh = () => queryClient.invalidateQueries({
    queryKey: tenantQueryKey(tenantId, 'organization', 'employee', employeeId), exact:true,
  });

  async function submit() {
    const signal = getTenantSignal();
    if (!client?.validateModelCutover || !isCurrent || editingRevision === null ||
        disabled || signal.aborted || useUiStore.getState().activeTenantId !== tenantId ||
        !validContent) return;
    const input = { operationKey:createOperationKey(), expectedControlRevision:controlRevision,
      modelProfileId, expectedProfileRevision:editingRevision, content };
    if (!markModelValidationAttempt(scope, modelProfileId, controlRevision)) {
      setNotice('无法保留核对所需的状态，未发送。');
      return;
    }
    setAttempted(true);
    setSending(true);
    setNotice('');
    clearEditor();
    try {
      const result = await client.validateModelCutover(tenantId, employeeId, input, { signal });
      if (result.agentId !== agentId) throw new Error();
      setNotice('已核对排队回执，请读取实际验证状态。');
    } catch {
      setNotice('尚未确认结果。只能读取状态，不会重发输入。');
    } finally {
      setSending(false);
      if (!signal.aborted) void refresh();
    }
  }

  if (!canValidate && !attempted && !status && !visible) return null;
  return <div className="space-y-1">
    {canValidate && <GlassButton variant="ghost" size="sm" disabled={disabled} onClick={() => {
      setNotice('');
      setEditingRevision(targetProfileRevision ?? null);
    }}>隔离验证新模型</GlassButton>}
    {(attempted || status) && <>
      <p role="status" className="text-xs">{status ? statusText[status] :
        (sending ? '正在核对排队回执…' : notice || '尚未确认结果。只能读取状态，不会重发输入。')}</p>
      {status === 'answered' && typeof validation?.text === 'string' && (
        <p className="whitespace-pre-wrap break-words text-sm">{validation.text}</p>
      )}
      <GlassButton variant="ghost" size="sm" disabled={disabled || sending} onClick={() => void refresh()}>
        刷新隔离验证状态
      </GlassButton>
    </>}
    {visible && <dialog ref={modal} aria-labelledby="model-validation-title"
      className="m-auto w-[min(450px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background:'var(--canvas-bg)' }}
      onCancel={event => { event.preventDefault(); clearEditor(); }}>
      <GlassSurface variant="sheet" className="space-y-3.5 p-5">
        <h2 id="model-validation-title" className="font-display text-[17px] font-semibold">隔离验证新模型</h2>
        <p className="text-sm">只向当前目标模型发送下方文字一次，不带原会话、Office、Memory 或工具，也不会恢复工作。一旦尝试发送，就不能用此入口恢复原会话。请勿输入密钥或私密资料。</p>
        <label htmlFor="isolated-model-validation" className="mb-1 block text-sm">测试文字（最多 2,048 字节）</label>
        <textarea id="isolated-model-validation" className="apple-input w-full px-3 py-2 text-sm"
          autoComplete="off" spellCheck={false} rows={4} maxLength={2048} value={content}
          disabled={disabled || !isCurrent} onChange={event => setContent(event.currentTarget.value)} />
        {(notice || !isCurrent || (content.length > 0 && !validContent)) && (
          <p role="alert" className="text-sm">{!isCurrent ? '待验证的员工或模型版本已变化。请关闭后重新读取。' :
            notice || '请输入不超过 2,048 字节的非空文字。'}</p>
        )}
        <div className="flex justify-end gap-2">
          <GlassButton variant="ghost" onClick={clearEditor}>关闭</GlassButton>
          <GlassButton variant="prominent" disabled={disabled || !isCurrent || !validContent}
            onClick={() => void submit()}>确认发送这段文字</GlassButton>
        </div>
      </GlassSurface>
    </dialog>}
  </div>;
}
