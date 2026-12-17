import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight, ChevronUp, CircleDashed, Clock3, MinusCircle } from 'lucide-react';
import type { AgentActivitySummary, ChiefRootTaskAnchor, TaskTreeItem } from '../../contracts/api';
import { describeBlockingReason, describeDeliveryStage, describeHostStatus, formatRoleLabel, formatTaskStatusLabel } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { AgentFace } from '../status/AgentFace';
import { StatusPill } from '../status/StatusBadges';

export function useWorkspaceTeam(tenantId: string, enabled: boolean) {
  const { client } = useAppRuntime();
  const org = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization'),
    enabled: !!client && enabled,
    queryFn: ({ signal }) => client!.getOrganization(tenantId, { signal }),
  });
  const host = useQuery({
    queryKey: tenantQueryKey(tenantId, 'governance_host'),
    enabled: !!client && enabled,
    queryFn: ({ signal }) => client!.getGovernanceSnapshot(tenantId, { signal }),
  });
  const chief = org.isError ? undefined : org.data?.chief;
  const grants = !host.isError && host.data?.hostOnline && chief
    ? host.data.agents.find(a => a.agentId === chief.agentId)?.appGrants
    : undefined;
  return { grants, model: chief?.modelProfile };
}

function activityLabel(agent: AgentActivitySummary) {
  if (agent.blockingReason === 'waiting_permit') return '等待运行许可';
  if (agent.blockingReason !== 'none') return describeBlockingReason(agent.blockingReason, agent.blockingDetail).overviewLabel;
  return describeHostStatus(agent.hostStatus, agent.pendingAttentionCount).overviewLabel;
}

export function AgentProfile({ team, chief, model, pulse, onTeam }: {
  team: ReturnType<typeof useWorkspaceTeam>; chief?: AgentActivitySummary | null;
  model?: string; pulse: AgentActivitySummary[]; onTeam: () => void;
}) {
  const members = pulse.filter(a => a.role !== 'chief' && a.employmentStatus === 'active');
  const active = team.grants?.filter(g => g.status === 'active' && g.installationEnabled !== false);
  const idle = chief?.hostStatus.primary === 'Resident' && chief.hostStatus.substate === 'HotIdle';
  const status = chief && (chief.blockingReason !== 'none' ? describeBlockingReason(chief.blockingReason, chief.blockingDetail)
    : describeHostStatus(chief.hostStatus, chief.pendingAttentionCount));
  return <section className="conversation-detail-group agent-profile" aria-label="SuperAgent 资料">
    <AgentFace role="chief" size={50} />
    <h2>SuperAgent</h2>
    <p>Chief · 公司负责人</p>
    {chief && status && <StatusPill tone={idle && chief.blockingReason === 'none' ? 'info' : status.tone} label={activityLabel(chief)} />}
    <p className="agent-bio">负责拆解目标、协调团队和验收成果，向你交付最终结果。</p>
    <div className="agent-fact"><span>绑定模型</span>
      <span className="truncate font-mono" title={team.model?.modelId || model}>{model || '未获取'}</span>
    </div>
    <div className="agent-fact"><span>应用权限</span>
      {active?.length ? <span className="grant-label truncate" title={active.map(g => g.appName).join('、')}>
        {active.length === 1 ? active[0].appName : active.length + ' 个应用'} 授权有效
      </span> : <span>{active ? '无有效授权' : '未获取'}</span>}
    </div>
    {!!members.length && <>
      <h3>协作团队脉搏</h3>
      {members.slice(0, 3).map(a => <button className="pulse-member" type="button" key={a.employeeId} onClick={onTeam}
        title={a.blockingDetail || '查看团队'}>
        <AgentFace role={a.role} identity={a.employeeId} />
        <span className="min-w-0"><span className="block truncate">{a.displayName} · {formatRoleLabel(a.role)}</span>
          <span className="block truncate text-[11px] text-[var(--text-secondary)]">{activityLabel(a)}</span>
        </span>
      </button>)}
      {members.length > 3 && <button className="text-link mt-2 text-xs" onClick={onTeam}>查看全部成员</button>}
    </>}
  </section>;
}

export function Stage({ anchor }: { anchor: ChiefRootTaskAnchor }) {
  const info = describeDeliveryStage(anchor.deliveryStage, anchor.deliveryReceipt);
  return <StatusPill tone={info.tone} label={info.overviewLabel} />;
}

function Step({ task, pulse, onOpen }: {
  task: TaskTreeItem; pulse: AgentActivitySummary[]; onOpen: (id: string) => void;
}) {
  const actor = pulse.find(a => a.employeeId === task.assignee.employeeId &&
    a.associatedTasks.some(t => t.taskId === task.taskId && t.relation === 'assignee'));
  const assigned = task.status === 'assigned' && !task.held;
  const waiting = assigned && actor?.blockingReason === 'waiting_permit';
  const status = actor && assigned ? activityLabel(actor) : formatTaskStatusLabel(task.status, task.held);
  const Icon = waiting ? Clock3 : task.status === 'accepted' ? CheckCircle2 : task.status === 'cancelled' ? MinusCircle : CircleDashed;
  return <button type="button" className="progress-step" onClick={() => onOpen(task.taskId)}>
    <Icon size={15} className="shrink-0" style={{ color: waiting ? 'var(--state-warning-dot)' : task.status === 'accepted' ? 'var(--state-success-dot)' : 'var(--state-info-dot)' }} />
    <span className="min-w-0 truncate" title={task.title}>{task.assignee.displayName}
      {task.assignee.role && '（' + formatRoleLabel(task.assignee.role) + '）'} · {task.title}</span>
    <span className="step-state">{status}</span>
  </button>;
}

export function ProgressCard({ anchor, root, pulse, onOpen }: {
  anchor: ChiefRootTaskAnchor; root?: TaskTreeItem; pulse: AgentActivitySummary[]; onOpen: (id: string) => void;
}) {
  const [open, setOpen] = useState(true);
  return <div className="progress-row">
    <AgentFace role="chief" size={28} />
    <section className="conversation-bubble task-progress">
      <button type="button" className="progress-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong className="min-w-0 truncate">{anchor.title}</strong><Stage anchor={anchor} />
        <ChevronUp size={16} className={open ? 'ml-auto' : 'ml-auto rotate-180'} />
      </button>
      {open && <>
        {root && <Step task={root} pulse={pulse} onOpen={onOpen} />}
        {root?.children?.slice(0, 4).map(child => <Step key={child.taskId} task={child} pulse={pulse} onOpen={onOpen} />)}
        {!root && <p className="progress-step">{anchor.assigneeName} · 子任务已验收 {anchor.childCounts.accepted} / {anchor.childCounts.total}</p>}
        <button className="text-link ml-auto mt-2 inline-flex items-center text-[12px]" type="button"
          onClick={() => onOpen(anchor.rootTaskId)}>查看完整证据链<ChevronRight size={13} /></button>
      </>}
    </section>
  </div>;
}
