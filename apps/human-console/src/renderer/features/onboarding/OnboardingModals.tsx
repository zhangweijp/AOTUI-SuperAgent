import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, Brain, CheckCircle2, Circle, X, Zap } from 'lucide-react';
import type { ModelProfileSummary, ProvisioningStage } from '../../contracts/api';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore, type PendingProvisioningDraft } from '../../stores/ui-preferences';
import { GlassButton } from '../../components/glass';
import { AgentFace } from '../../components/status/AgentFace';
import { newSuperAgent } from './model-settings';
import './create-agent.css';

const stages: { id: ProvisioningStage; label: string }[] = [
  { id: 'tenant_allocated', label: '准备空间' },
  { id: 'host_agents_bound', label: '绑定模型' },
  { id: 'office_ready', label: '准备对话' },
];

interface Props {
  open: boolean;
  modelProfiles: ModelProfileSummary[];
  supportsRoleModelProfileIds: boolean;
  onClose: () => void;
  onManageModels: () => void;
  onCompanyReady: (tenantId: string) => void;
}

export function CreateCompanyModal({
  open, modelProfiles, supportsRoleModelProfileIds, onClose, onCompanyReady, onManageModels,
}: Props) {
  const { client } = useAppRuntime();
  const queries = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useUiStore(s => s.pendingProvisioningDraft);
  const setPending = useUiStore(s => s.setPendingProvisioningDraft);
  const [nickname, setNickname] = useState('');
  const [execution, setExecution] = useState('');
  const [planning, setPlanning] = useState('');

  useEffect(() => {
    const el = dialog.current;
    if (open) el?.showModal();
    return () => el?.close();
  }, [open]);

  const request = useMutation({
    mutationFn: async ({ draft, check }: { draft: PendingProvisioningDraft; check: boolean }) => {
      if (!client) throw new Error('本地服务尚未连接。');
      const result = check
        ? await client.getCompanyProvisioning(draft.operationKey)
        : await client.createCompany(draft);
      if (result.status === 'ready' && result.tenantId) {
        // Make the new Agent selectable before switching the active conversation.
        await queries.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] }, { throwOnError: true });
      }
      return result;
    },
    onSuccess: result => {
      if (result.status !== 'ready' || !result.tenantId) return;
      setPending(null);
      onCompanyReady(result.tenantId);
      onClose();
    },
  });

  if (!open) return null;

  const profiles = modelProfiles.filter(p => p.status === 'valid');
  const valid = (id: string) => profiles.some(p => p.profileId === id);
  const name = nickname.trim();
  const tooLong = new TextEncoder().encode(name).length > 200;
  const canCreate = name && !tooLong && valid(execution) &&
    (!planning || (supportsRoleModelProfileIds && valid(planning)));
  const busy = request.isPending;
  const overrides = pending?.roleModelProfileIds;
  const incompatible = !!overrides && Object.keys(overrides).length > 0 && !supportsRoleModelProfileIds;
  const rank = stages.findIndex(s => s.id === request.data?.stage);
  const message = request.error instanceof ApiClientError && request.error.code === 'NOT_FOUND'
    ? '没有查到创建记录。可以按原设置重试，或放弃草稿后重新填写。'
    : request.error ? '未能确认创建结果。已保留原设置，请核查进度后继续。'
    : request.data?.error?.message;
  const options = (selected: string) => <>
    {selected && !valid(selected) && <option value={selected} disabled>原配置不可用，请重新选择</option>}
    {profiles.map(p => <option key={p.profileId} value={p.profileId}>
      {p.label.endsWith(p.modelId) ? p.label : p.label + ' · ' + p.modelId}
    </option>)}
  </>;

  return (
    <dialog ref={dialog} className="glass-sheet create-agent" aria-labelledby="new-agent-heading"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <header>
        <AgentFace role="chief" size={42} />
        <h2 id="new-agent-heading">{pending ? '继续创建 SuperAgent' : '新建 SuperAgent'}</h2>
        <GlassButton variant="ghost" size="icon" disabled={busy} onClick={onClose} aria-label="关闭">
          <X size={16} />
        </GlassButton>
      </header>

      {pending ? <>
        <section className="agent-setup-group" aria-live="polite">
          <strong className="break-words">{pending.name}</strong>
          <p>{busy ? request.variables.check ? '正在核查进度…' : '正在准备 SuperAgent…'
            : '已保存本次设置。继续创建会沿用原设置。'}</p>
          <div className="flex flex-wrap justify-between gap-2">
            {stages.map(({ id, label }, i) => {
              const Icon = i <= rank ? CheckCircle2 : Circle;
              return <span key={id} className="inline-flex items-center gap-1.5 text-[12px]">
                <Icon aria-hidden size={14} className={i <= rank ? 'text-[var(--state-success-dot)]' : 'text-[var(--text-tertiary)]'} />
                {label}
              </span>;
            })}
          </div>
          {incompatible && <p>请更新本地服务后继续创建。已保存的模型分工不会丢失。</p>}
          {message && <p role="alert">{message}</p>}
        </section>
        <footer>
          <GlassButton variant="ghost" disabled={busy} onClick={() => {
            setPending(null);
            request.reset();
          }}>放弃草稿</GlassButton>
          <GlassButton className="ml-auto" disabled={busy} onClick={() => request.mutate({ draft: pending, check: true })}>核查进度</GlassButton>
          <GlassButton variant="prominent" disabled={busy || incompatible}
            onClick={() => request.mutate({ draft: pending, check: false })}>继续创建</GlassButton>
        </footer>
      </> : (
        <form onSubmit={event => {
          event.preventDefault();
          if (busy || !canCreate || useUiStore.getState().pendingProvisioningDraft) return;
          const draft = newSuperAgent(createOperationKey(), name, execution, planning);
          setPending(draft);
          request.mutate({ draft, check: false });
        }}>
          <div className="agent-nickname">
            <label htmlFor="cc-name">Agent 昵称</label>
            <input className="apple-input" id="cc-name" autoComplete="off" required placeholder="给你的 SuperAgent 起个名字"
              value={nickname} onChange={e => setNickname(e.target.value)} aria-invalid={tooLong} />
            {tooLong && <p role="alert">昵称过长，请缩短后再试。</p>}
          </div>
          <div className="agent-setup-group">
            <div>
              <label htmlFor="cc-profile"><Zap aria-hidden size={15} />执行模型 <small>必选</small></label>
              <p id="execution-hint">处理日常任务，建议选择响应快、成本低的模型。</p>
              <select id="cc-profile" className="apple-input" required aria-describedby="execution-hint"
                disabled={!profiles.length} value={execution} onChange={e => setExecution(e.target.value)}>
                <option value="" disabled>{profiles.length ? '选择执行模型' : '请先添加可用模型'}</option>
                {options(execution)}
              </select>
            </div>
            <div>
              <label htmlFor="cc-planning"><Brain aria-hidden size={15} />规划模型 <small>选填</small></label>
              <p id="planning-hint">{supportsRoleModelProfileIds
                ? '负责理解目标、拆解任务和审核结果，建议选择推理能力强的模型。'
                : '当前服务只支持一个模型，规划与执行共用执行模型。'}</p>
              <select id="cc-planning" className="apple-input" aria-describedby="planning-hint"
                disabled={!profiles.length || !supportsRoleModelProfileIds} value={planning} onChange={e => setPlanning(e.target.value)}>
                <option value="">使用执行模型</option>
                {options(planning)}
              </select>
            </div>
          </div>
          <footer>
            <button type="button" className="text-link mr-auto inline-flex items-center gap-1 text-[12px]" onClick={onManageModels}>
              添加或管理模型 <ArrowUpRight size={13} />
            </button>
            <GlassButton variant="ghost" onClick={onClose}>取消</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={!canCreate || busy}>创建并对话 <ArrowRight size={14} /></GlassButton>
          </footer>
        </form>
      )}
    </dialog>
  );
}
