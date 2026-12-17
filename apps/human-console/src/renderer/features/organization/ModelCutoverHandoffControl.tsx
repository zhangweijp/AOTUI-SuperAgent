import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import {
  MODEL_HANDOFF_EXCERPT_MAX_BYTES,
  type EmployeeInspectorResponse, type EmployeeModelCutover, type IsolatedModelValidation,
  type ModelHandoffExcerpt, type ModelHandoffPreview, type ModelHandoffSource, type PreviewModelHandoffInput,
} from '../../contracts/api';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { positiveRevision } from './model-cutover';

const statusText: Record<IsolatedModelValidation['status'], string> = {
  queued: '交接已排队，尚未确认发送。',
  'sent-unconfirmed': '无法确认新模型是否收到或回应。只可核对状态，不会重发。',
  answered: '已收到只读建议。员工仍暂停，建议未写入 Office。',
  'not-sent': '只读交接未发送。',
  rejected: '未收到可接纳的只读建议。不会重发。',
};
const unknownStatus = '尚未确认交接结果。只可核对状态，不会重发。';
const attempts = new Set<string>();

type PreparedHandoff = { input: PreviewModelHandoffInput; preview: ModelHandoffPreview };
type Handoff = Pick<PreviewModelHandoffInput, 'task' | 'evidence'>;

export function ModelCutoverHandoffControl({ tenantId, inspector, cutover, disabled }: {
  tenantId: string;
  inspector: EmployeeInspectorResponse;
  cutover: EmployeeModelCutover;
  disabled: boolean;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const { employeeId, agentId } = inspector.profile;
  const { modelProfileId, controlRevision, targetProfileRevision, handoff } = cutover;
  const attemptKey = JSON.stringify([tenantId, employeeId, agentId, modelProfileId, controlRevision]);
  const attempted = attempts.has(attemptKey);
  const status = handoff?.status && Object.hasOwn(statusText, handoff.status) ? handoff.status : null;
  const available = cutover.canHandoff === true && positiveRevision(targetProfileRevision) && !handoff && !attempted &&
    Boolean(client?.readModelHandoffSource && client.previewModelHandoff && client.submitModelHandoff);
  const [openedAt, setOpenedAt] = useState<number>();
  const [sending, setSending] = useState(false);
  const [queued, setQueued] = useState(false);
  const [refusal, setRefusal] = useState('');
  const tasks = [...new Map([...inspector.tasks.asAssignee, ...inspector.tasks.asReviewer]
    .filter(task => !task.held && task.status !== 'accepted' && task.status !== 'cancelled')
    .map(task => [task.taskId, task])).values()];

  const refresh = () => queryClient.invalidateQueries({
    queryKey: tenantQueryKey(tenantId, 'organization', 'employee', employeeId), exact: true,
  });

  async function send({ input, preview }: PreparedHandoff) {
    const signal = getTenantSignal();
    if (!client?.submitModelHandoff || !available || attempts.has(attemptKey) || disabled || signal.aborted ||
        useUiStore.getState().activeTenantId !== tenantId || openedAt !== targetProfileRevision ||
        input.expectedControlRevision !== controlRevision || input.modelProfileId !== modelProfileId ||
        input.expectedProfileRevision !== targetProfileRevision || !tasks.some(task => task.taskId === input.task.taskId)) return;
    attempts.add(attemptKey);
    setSending(true);
    setOpenedAt(undefined);
    setRefusal('');
    try {
      const result = await client.submitModelHandoff(tenantId, employeeId, { ...input, approval: preview.approval },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (result.agentId !== agentId) throw new Error();
      setQueued(true);
    } catch (cause) {
      if (cause instanceof ApiClientError && [400, 403, 404, 409, 422].includes(cause.status)) {
        attempts.delete(attemptKey);
        setRefusal('后台未接受此次交接：' + cause.message);
      }
    } finally {
      setSending(false);
      if (!signal.aborted) void refresh();
    }
  }

  if (!available && !attempted && !handoff && openedAt === undefined && !refusal) return null;
  return <div className="space-y-1">
    {available && <GlassButton variant="ghost" size="sm" disabled={disabled} onClick={() => {
      setRefusal('');
      setOpenedAt(targetProfileRevision);
    }}>只读交接一项任务</GlassButton>}
    {refusal && <p role="alert" className="text-xs">{refusal}</p>}
    {(attempted || handoff) && <>
      <p role="status" className="text-xs">{status ? statusText[status] :
        sending ? '正在核对交接排队回执…' : queued ? statusText.queued : unknownStatus}</p>
      {status === 'answered' && typeof handoff?.text === 'string' && (
        <p className="whitespace-pre-wrap break-words text-sm">{handoff.text}</p>
      )}
      <GlassButton variant="ghost" size="sm" disabled={disabled || sending} onClick={() => void refresh()}>
        刷新只读交接状态
      </GlassButton>
    </>}
    {openedAt !== undefined && client?.readModelHandoffSource && client.previewModelHandoff &&
      <HandoffDialog tasks={tasks} current={available && openedAt === targetProfileRevision} disabled={disabled}
        read={async (taskId, signal) => client.readModelHandoffSource!(tenantId, employeeId, taskId, { signal })}
        prepare={async (selection, signal) => {
          const input = { ...selection, operationKey: createOperationKey(), expectedControlRevision: controlRevision,
            modelProfileId, expectedProfileRevision: openedAt };
          return { input, preview: await client.previewModelHandoff!(tenantId, employeeId, input, { signal }) };
        }}
        close={() => setOpenedAt(undefined)} send={choice => void send(choice)} tenantId={tenantId} />}
  </div>;
}

function handoffExcerpt(source: ModelHandoffSource['evidence'][number], excerpt: string): ModelHandoffExcerpt {
  const { taskId, revision, reqVersion } = source;
  return { taskId, revision, reqVersion, excerpt };
}

function HandoffDialog({ tenantId, tasks, current, disabled, read, prepare, close, send }: {
  tenantId: string;
  tasks: { taskId: string; title: string }[];
  current: boolean;
  disabled: boolean;
  read: (taskId: string, signal: AbortSignal) => Promise<ModelHandoffSource>;
  prepare: (selection: Handoff, signal: AbortSignal) => Promise<PreparedHandoff>;
  close: () => void;
  send: (approved: PreparedHandoff) => void;
}) {
  const { getTenantSignal } = useAppRuntime();
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [taskId, setTaskId] = useState('');
  const [source, setSource] = useState<ModelHandoffSource>();
  const [excerpt, setExcerpt] = useState('');
  const [evidenceId, setEvidenceId] = useState('');
  const [evidenceExcerpt, setEvidenceExcerpt] = useState('');
  const [prepared, setPrepared] = useState<PreparedHandoff>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const selectedTask = tasks.find(task => task.taskId === taskId);
  const evidence = source?.evidence.find(material => material.taskId === evidenceId);
  const locked = disabled || !current || busy;
  const canPreview = Boolean(!locked && selectedTask && source && excerpt && (!evidenceId || evidence && evidenceExcerpt));

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { request.current?.abort(); element?.close(); };
  }, []);

  async function run<T>(action: (signal: AbortSignal) => Promise<T>, accept: (result: T) => void, failure: string) {
    const tenantSignal = getTenantSignal();
    if (disabled || !current || request.current || tenantSignal.aborted || useUiStore.getState().activeTenantId !== tenantId) return;
    const controller = new AbortController();
    request.current = controller;
    setNotice('');
    setBusy(true);
    try {
      const result = await action(AbortSignal.any([tenantSignal, controller.signal, AbortSignal.timeout(15000)]));
      if (!controller.signal.aborted && !tenantSignal.aborted) accept(result);
    } catch (cause) {
      if (!controller.signal.aborted && !tenantSignal.aborted) {
        setNotice(cause instanceof ApiClientError ? cause.message : failure);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted && !tenantSignal.aborted) setBusy(false);
    }
  }

  function selectTask(next: string) {
    setTaskId(next);
    setSource(undefined);
    setExcerpt('');
    setEvidenceId('');
    setEvidenceExcerpt('');
    setNotice('');
    if (next) void run(signal => read(next, signal), setSource, '未能读取当前任务来源。');
  }

  function preview() {
    if (!canPreview || !source) return;
    const selection = { task: handoffExcerpt(source, excerpt),
      ...(evidence && { evidence: handoffExcerpt(evidence, evidenceExcerpt) }) };
    void run(signal => prepare(selection, signal), setPrepared, '预览未确认，尚未发送。');
  }

  const target = prepared?.preview.target;
  const budget = prepared?.preview.budget;
  return <dialog ref={dialog} aria-labelledby="model-handoff-title"
    className="m-auto w-[min(680px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
    style={{ background: 'var(--canvas-bg)' }}
    onCancel={event => { event.preventDefault(); close(); }}>
    <GlassSurface variant="sheet" className="space-y-4 p-5">
      <h2 id="model-handoff-title" className="font-display text-[17px] font-semibold">只读交接一项任务</h2>
      <p className="text-sm">只为当前任务向新模型请求一次建议。不会恢复员工工作或发送旧会话、私聊、Memory，也不会启用工具或修改 Office。原文不会自动脱敏，请仅选可向该收件方披露的片段。</p>
      {(!current || taskId && !selectedTask) && <p role="alert" className="text-sm">员工、目标模型版本或任务资格已变化。请关闭后重新读取。</p>}
      {notice && <p role="alert" className="whitespace-pre-wrap break-words text-sm">{notice}</p>}
      {busy && <p role="status" className="text-sm">正在从本机后台读取，尚未发送。</p>}
      {prepared && target && budget ? <>
        <dl className="space-y-1 break-all text-sm">
          <div><dt className="inline font-semibold">服务商：</dt><dd className="inline">{target.providerId}</dd></div>
          <div><dt className="inline font-semibold">模型：</dt><dd className="inline">{target.modelId}</dd></div>
          <div><dt className="inline font-semibold">接口：</dt><dd className="inline">{target.baseURL}</dd></div>
          <div><dt className="inline font-semibold">模型配置：</dt><dd className="inline">{target.profileId} · 版本 {target.configurationRevision}</dd></div>
          <div><dt className="inline font-semibold">上下文预算：</dt><dd className="inline">估算输入 {budget.estimated} / 上限 {budget.inputLimit} tokens，输出预留 {budget.outputReserved}，上下文上限 {budget.contextWindow}。</dd></div>
        </dl>
        <p className="text-sm">下面是本次完整出站文字，不会裁剪。请核对收件方和两段文字后再确认。</p>
        <section aria-label="系统指令" className="space-y-1">
          <h3 className="text-sm font-semibold">系统指令</h3>
          <pre className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">{prepared.preview.system}</pre>
        </section>
        <section aria-label="任务交接正文" className="space-y-1">
          <h3 className="text-sm font-semibold">任务交接正文</h3>
          <pre className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">{prepared.preview.content}</pre>
        </section>
      </> : <>
        <label className="block text-sm">交接任务
          <select className="apple-input mt-1 block w-full p-2" disabled={locked} value={taskId}
            onChange={event => selectTask(event.currentTarget.value)}>
            <option value="">选择一项正在负责执行或验收的任务</option>
            {tasks.map(task => <option key={task.taskId} value={task.taskId}>{task.title}（{task.taskId}）</option>)}
          </select>
        </label>
        {!tasks.length && <p className="text-sm">当前没有可选任务。</p>}
        {taskId && selectedTask && !source && !busy && current &&
          <GlassButton variant="ghost" disabled={locked} onClick={() => selectTask(taskId)}>重新读取来源</GlassButton>}
        {source && selectedTask && <>
          <ExcerptSelection label="任务要求原文" source={source} excerpt={excerpt}
            disabled={locked} select={setExcerpt} button="选用任务摘录" />
          {source.evidence.length > 0 && <label className="block text-sm">关联任务材料（可选）
            <select className="apple-input mt-1 block w-full p-2" disabled={locked} value={evidenceId}
              onChange={event => { setEvidenceId(event.currentTarget.value); setEvidenceExcerpt(''); }}>
              <option value="">不附材料</option>
              {source.evidence.map(item => <option key={item.taskId} value={item.taskId}>{item.taskId}</option>)}
            </select>
          </label>}
          {evidence && <ExcerptSelection key={evidence.taskId} label="材料要求原文" source={evidence}
            excerpt={evidenceExcerpt} disabled={locked} select={setEvidenceExcerpt} button="选用材料摘录" />}
        </>}
      </>}
      <div className="flex flex-wrap justify-end gap-2">
        <GlassButton variant="ghost" onClick={close}>关闭</GlassButton>
        {prepared ? <>
          <GlassButton variant="ghost" onClick={() => setPrepared(undefined)}>返回修改</GlassButton>
          <GlassButton variant="prominent" disabled={locked || !selectedTask} onClick={() => send(prepared)}>
            确认发送这份只读交接
          </GlassButton>
        </> : <GlassButton variant="prominent" disabled={!canPreview} onClick={preview}>生成出站预览</GlassButton>}
      </div>
    </GlassSurface>
  </dialog>;
}

function ExcerptSelection({ label, source, excerpt, disabled, select, button }: {
  label: string;
  source: ModelHandoffSource['evidence'][number];
  excerpt: string;
  disabled: boolean;
  select: (excerpt: string) => void;
  button: string;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [invalid, setInvalid] = useState(false);

  function useSelection() {
    const { selectionStart: start, selectionEnd: end } = field.current!;
    // The textarea displays CRLF as LF; map offsets back to the original text.
    const offset = (index: number) => {
      let raw = 0;
      for (let i = 0; i < index; i++, raw++) if (source.brief.startsWith('\r\n', raw)) raw++;
      return raw;
    };
    const text = source.brief.slice(offset(start), offset(end));
    const valid = Boolean(text.trim()) && !/[\uD800-\uDFFF]/u.test(text) && !text.includes('\0') &&
      new TextEncoder().encode(text).byteLength <= MODEL_HANDOFF_EXCERPT_MAX_BYTES;
    setInvalid(!valid);
    select(valid ? text : '');
  }

  return <div className="space-y-1">
    <label className="block text-sm">{label} · 任务版本 {source.revision} / 要求版本 {source.reqVersion}
      <textarea ref={field} aria-label={label} className="apple-input mt-1 block w-full p-2" readOnly
        autoComplete="off" spellCheck={false} rows={4} value={source.brief} />
    </label>
    <p className="text-xs">在原文中选中一段连续文字，再点下方按钮。每段最多 4,096 UTF-8 字节。</p>
    <GlassButton variant="ghost" size="sm" disabled={disabled} onClick={useSelection}>{button}</GlassButton>
    {invalid && <p role="alert" className="text-sm">请选择符合上限的非空原文片段。未采用此段。</p>}
    {excerpt && <pre aria-label="已选摘录" className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">{excerpt}</pre>}
  </div>;
}
