import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, MessageCircle, Pencil } from 'lucide-react';
import { isStaffingPositionBrief, type EditOrganizationTextInput, type EmployeeProfileSummary, type ModelProfileSummary,
  type SetInitialEmployeeModelInput } from '../../contracts/api';
import {
  describeBlockingReason,
  describeHostStatus,
  formatRoleLabel,
  formatUtcTime,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { readExecutorTransferDraft, readRouterHandoffDraft, useUiStore, type PendingStaffingDraft } from '../../stores/ui-preferences';
import { GlassButton, GlassSurface, GlassToolbar, SegmentedControl } from '../../components/glass';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  AvatarMonogram,
  BlockingReasonBadge,
  FailClosedBanner,
  getToneDotColor,
  HostStatusBadge,
  TaskStatusBadge,
} from '../../components/status/StatusBadges';

import { TEAM_MANAGEMENT_ENABLED } from './team-access';
import { CompanyKnowledgeDialog } from './CompanyKnowledgeDialog';
import { ModelCutoverControl } from './ModelCutoverControl';
import { ModelSwitchControl } from './ModelSwitchControl';
import { versionedModelOptions } from './model-cutover';
import { ExecutorTransferDialog } from './ExecutorTransferDialog';
import { RouterHandoffDialog } from './RouterHandoffDialog';
import { PositionTransferDialog } from './PositionTransferDialog';
import type { ExecutorTransferTarget } from './executor-transfer-plan';
import { PositionBriefEditor, type PositionBriefTarget } from './PositionBriefEditor';
import { OrganizationTree, OrganizationUnitPanel, organizationStructure } from './OrganizationV20';

type OrganizationDraft = {
  tenantId: string;
  name: string;
  text: string;
  revision: number;
} & ({ rename?: false; target?: EditOrganizationTextInput['target'] } |
  { rename: true; target: EditOrganizationTextInput['target'] });

const validRevision = (value?: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

type InitialModelTarget = {
  tenantId: string;
  employeeId: string;
  agentId: string;
  employeeName: string;
  controlRevision: number;
  currentModelProfileId?: string;
};

type StaffingTarget = { tenantId: string } & (
  { kind: 'executor'; departmentId: string; departmentName: string } | { kind: 'department' }
);

function matchesStaffing(draft: PendingStaffingDraft, target: StaffingTarget) {
  return draft.tenantId === target.tenantId && (draft.kind === 'department' && target.kind === 'department' ||
    draft.kind === 'executor' && target.kind === 'executor' && draft.departmentId === target.departmentId);
}

const validStaffingName = (value: string) =>
  Boolean(value) && !value.includes('\0') && new TextEncoder().encode(value).byteLength <= 200;

export const OrganizationPage: React.FC<{ tenantId: string; modelProfiles: ModelProfileSummary[] }> = ({ tenantId, modelProfiles }) => {
  const { client, getTenantSignal } = useAppRuntime();
  const selectedEmployeeId = useUiStore((s) => s.selectedEmployeeId);
  const selectEmployee = useUiStore((s) => s.selectEmployee);
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const selectConversation = useUiStore((s) => s.selectConversation);
  const setActiveTab = useUiStore((s) => s.setActiveTab);

  const [inspectorTab, setInspectorTab] = useState<'profile' | 'tasks' | 'chat'>('profile');
  const [selectedUnit, setSelectedUnit] = useState<{ tenantId: string; unitId: string }>();
  const [editor, setEditor] = useState<OrganizationDraft | null>(null);
  const [modelTarget, setModelTarget] = useState<InitialModelTarget | null>(null);
  const [positionTarget, setPositionTarget] = useState<PositionBriefTarget | null>(null);
  const [staffingTarget, setStaffingTarget] = useState<StaffingTarget | null>(null);
  const [knowledgeTenant, setKnowledgeTenant] = useState<string | null>(null);
  const [transferTarget, setTransferTarget] = useState<ExecutorTransferTarget | null>(null);
  const [routerHandoffTarget, setRouterHandoffTarget] = useState<{ tenantId: string; departmentId: string } | null>(null);
  const pending = useUiStore((s) => s.pendingStaffingDraft);
  const pendingHere = pending?.tenantId === tenantId ? pending : null;
  const addingHere = staffingTarget?.tenantId === tenantId ? staffingTarget : null;
  const openEditor = (draft: OrganizationDraft) => setEditor((previous) => previous ?? draft);

  const orgQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization'),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.getOrganization(tenantId, { signal: signal ?? getTenantSignal() }),
  });

  const currentCompany = orgQuery.isSuccess ? orgQuery.data.tenant : null;
  const revision = currentCompany?.revision;
  const ready = Boolean(client && currentCompany?.tenantId === tenantId && currentCompany.status === 'active');
  const canManageTeam = TEAM_MANAGEMENT_ENABLED && ready;
  const snapshot = orgQuery.data;
  const v20 = snapshot?.supportsV20Organization === true;
  const structure = organizationStructure(snapshot);
  const canChangeOrganization = canManageTeam && snapshot?.supportsOrganizationChanges === true;
  const activeUnit = selectedUnit?.tenantId === tenantId && structure
    ? structure.units.find(unit => unit.unitId === selectedUnit.unitId) : undefined;
  const selectMember = (employeeId: string) => {
    setSelectedUnit(undefined);
    selectEmployee(employeeId);
  };
  const departments = orgQuery.data?.departments ?? [];
  const canCreateDepartment = canManageTeam && orgQuery.data?.canCreateDepartment === true;
  const supportsPositionBrief = canManageTeam && orgQuery.data?.supportsStaffingPositionBrief === true;
  const supportsMemoryOptOut = canManageTeam && orgQuery.data?.supportsStaffingMemoryOptOut === true;
  const canRename = canManageTeam && orgQuery.data?.canRenameOrganization === true;
  const supportsCompanyKnowledge = canManageTeam && orgQuery.data?.supportsCompanyKnowledgeRelease === true;
  const supportsTransfer = !v20 && canManageTeam && orgQuery.data?.supportsExecutorTransfer === true;
  const supportsRouterHandoff = !v20 && canManageTeam && orgQuery.data?.supportsRouterHandoff === true &&
    Boolean(client?.readRouterHandoff && client.confirmRouterHandoff);
  const routerHandoffHere = routerHandoffTarget?.tenantId === tenantId ? routerHandoffTarget : null;
  const routerHandoffDraft = supportsRouterHandoff && !routerHandoffHere ? readRouterHandoffDraft(tenantId) : null;
  const transferHere = transferTarget?.tenantId === tenantId ? transferTarget : null;
  const transferDraft = supportsTransfer && !transferHere ? readExecutorTransferDraft(tenantId) : null;
  const editableCompany = canManageTeam && currentCompany &&
    validRevision(revision) ? { ...currentCompany, revision } : null;
  const otherCompanyDraft = Boolean(editor && editor.tenantId !== tenantId);
  const activeEmployeeId = selectedEmployeeId ?? orgQuery.data?.chief?.employeeId ?? null;
  const member = structure?.employees.find(person => person.employeeId === activeEmployeeId);
  const supervisor = structure?.employees.find(person => person.employeeId === member?.directSupervisorId);
  const transferEmployee = canChangeOrganization && transferHere
    ? structure?.employees.find(person => person.employeeId === transferHere.employeeId) : undefined;

  const inspectorQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization', 'employee', activeEmployeeId),
    enabled: Boolean(client && tenantId && activeEmployeeId && !activeUnit),
    queryFn: ({ signal }) =>
      client!.getEmployeeInspector(tenantId, activeEmployeeId!, {
        signal: signal ?? getTenantSignal(),
      }),
  });

  const employee = inspectorQuery.isSuccess ? inspectorQuery.data.profile : null;
  const modelControlRevision = employee?.initialModelControlRevision;
  const modelOptions = versionedModelOptions(modelProfiles, employee?.modelProfile?.profileId);
  const canEditInitialModel = ready && employee?.employeeId === activeEmployeeId && employee?.employmentStatus === 'active' &&
    validRevision(modelControlRevision) && modelOptions.length > 0;
  const editableEmployee = canManageTeam && employee?.employmentStatus === 'active' && validRevision(employee?.profileRevision)
    ? { ...employee, revision: employee.profileRevision } : null;
  const employeeDepartment = departments.find(dept => dept.departmentId === employee?.departmentId);
  const sourceRouter = employeeDepartment?.router;
  const chiefId = orgQuery.data?.chief?.employeeId;
  const transferAvailable = supportsTransfer && !transferDraft && employee?.employeeId === activeEmployeeId &&
    employee?.role === 'executor' && employee.employmentStatus === 'active' && !employee.positionBrief &&
    validRevision(employee.profileRevision) && employeeDepartment && sourceRouter?.employmentStatus === 'active' &&
    chiefId && departments.some(dept => dept.departmentId !== employeeDepartment.departmentId && dept.router?.employmentStatus === 'active');
  const canEditPosition = !v20 && canManageTeam && Boolean(client?.editPositionBrief) && editableEmployee?.employeeId === activeEmployeeId &&
    employee?.canEditPositionBrief === true;
  const currentEditorRevision = editor?.rename && !canRename ? undefined : editor?.target?.entity_type === 'department'
    ? orgQuery.isSuccess ? (structure?.units.find(unit => unit.unitId === editor.target?.id) ??
      orgQuery.data.departments.find(dept => dept.departmentId === editor.target?.id))?.revision : undefined
    : editor?.target?.entity_type === 'employee'
      ? editableEmployee?.employeeId === editor.target.id ? editableEmployee.revision : undefined
      : editableCompany?.revision;

  return (
    <div className="flex h-full min-h-0">
      {/* Left: Grouped Organization Roster */}
      <aside
        className="workbench-index team-index flex shrink-0 flex-col overflow-y-auto"
        style={{ borderColor: 'var(--canvas-hairline)' }}
      >
        <div
          className="titlebar-drag px-4 pt-3.5 pb-3"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-[17px] font-semibold tracking-[-0.02em]">团队</h1>
            {editableCompany && (
              <GlassButton
                variant="ghost"
                size="sm"
                className="titlebar-no-drag"
                disabled={otherCompanyDraft}
                title={otherCompanyDraft ? '请切回原公司处理尚未结束的编辑。' : undefined}
                onClick={() => openEditor({ ...editableCompany, text: editableCompany.overview })}
              >
                编辑公司资料
              </GlassButton>
            )}
          </div>
          {currentCompany && (
            <div className="mt-1 text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              <p className="truncate">{currentCompany.name}</p>
              {currentCompany.overview && <p className="line-clamp-2">{currentCompany.overview}</p>}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
          {!v20 && canCreateDepartment && !pending && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm" disabled={Boolean(editor)}
              onClick={() => setStaffingTarget({ kind: 'department', tenantId })}>新建部门</GlassButton>
          )}
          {supportsCompanyKnowledge && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm" disabled={Boolean(editor || addingHere || modelTarget)}
              onClick={() => setKnowledgeTenant(tenantId)}>公司知识</GlassButton>
          )}
          {transferDraft && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm" disabled={Boolean(editor || addingHere || modelTarget)}
              onClick={() => setTransferTarget({ tenantId, employeeId: transferDraft.employeeId })}>确认上次调岗</GlassButton>
          )}
          {routerHandoffDraft && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm"
              disabled={Boolean(editor || addingHere || modelTarget || transferHere || positionTarget)}
              onClick={() => setRouterHandoffTarget({ tenantId, departmentId: routerHandoffDraft.departmentId })}>
              核对上次主管交接
            </GlassButton>
          )}
          {!v20 && canManageTeam && pendingHere && !addingHere && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm" disabled={Boolean(editor)}
              onClick={() => setStaffingTarget(pendingHere.kind === 'department' ? { kind: 'department', tenantId } : {
                kind: 'executor', tenantId, departmentId: pendingHere.departmentId,
                departmentName: departments.find(dept => dept.departmentId === pendingHere.departmentId)?.name ?? pendingHere.departmentId,
              })}>确认上次新增</GlassButton>
          )}
          {orgQuery.isError && (
            <FailClosedBanner
              title="组织架构不可用"
              error={{
                code: 'HOST_UNAVAILABLE',
                message: orgQuery.error instanceof Error ? orgQuery.error.message : '读取失败',
              }}
              onRetry={() => void orgQuery.refetch()}
            />
          )}

          {structure && <OrganizationTree structure={structure} selectedUnitId={activeUnit?.unitId}
            onSelectUnit={unit => setSelectedUnit({ tenantId, unitId: unit.unitId })}
            renderEmployee={person => <EmployeeListButton employee={person} description={person.positionName}
              selected={!activeUnit && activeEmployeeId === person.employeeId}
              onClick={() => selectMember(person.employeeId)} />} />}
          {v20 && orgQuery.isSuccess && !structure && <FailClosedBanner title="组织架构不可用"
            error={{ code: 'HOST_UNAVAILABLE', message: '当前组织记录待核实。' }} onRetry={() => void orgQuery.refetch()} />}
          {!v20 && orgQuery.data?.chief && (
            <div>
              <div
                className="px-2.5 pb-1 text-[11px] font-medium"
                style={{ color: 'var(--text-tertiary)' }}
              >
                公司负责人
              </div>
              <EmployeeListButton
                employee={orgQuery.data.chief}
                selected={activeEmployeeId === orgQuery.data.chief.employeeId}
                onClick={() => selectEmployee(orgQuery.data!.chief!.employeeId)}
              />
            </div>
          )}

          {!v20 && departments.map((dept) => (
            <div key={dept.departmentId} className="space-y-1">
              <div className="flex items-center justify-between gap-1 px-2.5 pb-0.5 text-[11px] font-medium"
                style={{ color: 'var(--text-tertiary)' }}>
                <span className="min-w-0 truncate" title={dept.name}>{dept.name}</span>
                <div className="flex shrink-0 items-center">
                  {canRename && validRevision(dept.revision) && (
                    <GlassButton variant="ghost" size="icon" aria-label="更正部门名称" title="更正部门名称"
                      disabled={otherCompanyDraft} onClick={() => openEditor({
                        tenantId, name: dept.name, text: '', revision: dept.revision!, rename: true,
                        target: { entity_type: 'department', id: dept.departmentId },
                      })}><Pencil className="h-3 w-3" aria-hidden="true" /></GlassButton>
                  )}
                  {canManageTeam && typeof dept.overview === 'string' && validRevision(dept.revision) && (
                    <GlassButton variant="ghost" size="sm" disabled={otherCompanyDraft} onClick={() => openEditor({
                      tenantId, name: dept.name, text: dept.overview!, revision: dept.revision!,
                      target: { entity_type: 'department', id: dept.departmentId },
                    })}>编辑部门简介</GlassButton>
                  )}
                </div>
              </div>
              {dept.overview && <p className="line-clamp-2 px-2.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>{dept.overview}</p>}
              <div className="space-y-0.5">
                {dept.router && (
                  <EmployeeListButton
                    employee={dept.router}
                    selected={activeEmployeeId === dept.router.employeeId}
                    onClick={() => selectEmployee(dept.router!.employeeId)}
                  />
                )}
                {dept.executors.map((ex) => (
                  <EmployeeListButton
                    key={ex.employeeId}
                    employee={ex}
                    selected={activeEmployeeId === ex.employeeId}
                    onClick={() => selectEmployee(ex.employeeId)}
                  />
                ))}
                {canManageTeam && dept.canAddExecutor === true && !pending && (
                  <GlassButton className="ml-2.5" variant="ghost" size="sm" disabled={Boolean(editor)}
                    onClick={() => setStaffingTarget({ kind: 'executor', tenantId, departmentId: dept.departmentId, departmentName: dept.name })}>
                    新增执行员工
                  </GlassButton>
                )}
                {supportsRouterHandoff && !routerHandoffDraft && dept.router?.employmentStatus === 'active' && chiefId &&
                  dept.executors.some(item => item.employmentStatus === 'active') && (
                    <GlassButton className="ml-2.5" variant="ghost" size="sm"
                      disabled={Boolean(editor || addingHere || modelTarget || transferHere || positionTarget)}
                      onClick={() => setRouterHandoffTarget({ tenantId, departmentId: dept.departmentId })}>
                      主管交接
                    </GlassButton>
                  )}
                {dept.inactiveMembers.map((inact) => (
                  <EmployeeListButton
                    key={inact.employeeId}
                    employee={inact}
                    selected={activeEmployeeId === inact.employeeId}
                    onClick={() => selectEmployee(inact.employeeId)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </aside>

      {/* Right: Employee Inspector */}
      <section className="flex flex-1 flex-col min-w-0 min-h-0">
        {activeUnit && <GlassToolbar bordered title={activeUnit.name} />}

        <div className={`flex-1 overflow-y-auto px-[var(--shell-inset)] pb-24 ${activeUnit ? 'pt-4' : ''}`}>
          {activeUnit && structure ? (
            <OrganizationUnitPanel key={tenantId + ':' + activeUnit.unitId} tenantId={tenantId} unit={activeUnit} structure={structure}
              modelProfiles={modelProfiles} canStaff={canCreateDepartment}
              canChangeOrganization={canChangeOrganization}
              canEditRoles={canManageTeam && snapshot?.supportsRoleKinds === true}
              canEditBrief={canManageTeam && snapshot?.supportsPositionBrief === true}
              canEditCharters={canManageTeam && snapshot?.supportsUnitCharters === true}
              onEditOverview={canManageTeam && !editor && activeUnit.active && activeUnit.parentId !== null ? () => openEditor({
                tenantId, name: activeUnit.name, text: activeUnit.overview, revision: activeUnit.revision,
                target: { entity_type: 'department', id: activeUnit.unitId },
              }) : undefined}
              onSelectEmployee={selectMember} />
          ) : !activeEmployeeId ? (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
              从左侧选择成员查看运行状态、任务与会话。
            </div>
          ) : inspectorQuery.isError ? (
            <FailClosedBanner
              title="无法读取成员详情"
              error={{
                code: 'HOST_UNAVAILABLE',
                message:
                  inspectorQuery.error instanceof Error ? inspectorQuery.error.message : '读取失败',
              }}
              onRetry={() => void inspectorQuery.refetch()}
            />
          ) : !inspectorQuery.data ? (
            <div className="py-12 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
              正在读取成员档案…
            </div>
          ) : (
            <div className="mx-auto max-w-[740px]">
              <header className="titlebar-drag sticky top-0 z-10 flex items-center gap-4 bg-[var(--canvas-surface)] py-4">
                <AvatarMonogram
                  name={inspectorQuery.data.profile.displayName}
                  tone={inspectorQuery.data.profile.role === 'chief' ? 'accent' : 'neutral'}
                  size="lg"
                />
                <div className="titlebar-no-drag min-w-0 flex-1 break-words">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="font-display text-[21px] font-semibold tracking-[-0.025em]">
                      {inspectorQuery.data.profile.displayName}
                    </h2>
                    {canRename && editableEmployee && (
                      <GlassButton variant="ghost" size="icon" aria-label="更正员工姓名" title="更正员工姓名"
                        disabled={otherCompanyDraft} onClick={() => openEditor({
                          tenantId, name: editableEmployee.displayName, text: '', revision: editableEmployee.revision, rename: true,
                          target: { entity_type: 'employee', id: editableEmployee.employeeId },
                        })}><Pencil className="h-3.5 w-3.5" aria-hidden="true" /></GlassButton>
                    )}
                    {transferAvailable && employee && employeeDepartment && sourceRouter && chiefId &&
                      validRevision(employee.profileRevision) && (
                        <GlassButton variant="subtle" size="sm" disabled={Boolean(editor || addingHere || modelTarget)}
                          onClick={() => setTransferTarget({ tenantId, employeeId: employee.employeeId,
                            source: { departmentId: employeeDepartment.departmentId, routerId: sourceRouter.employeeId,
                              chiefId, employeeName: employee.displayName, employeeRevision: employee.profileRevision! } })}>
                          调到另一部门
                        </GlassButton>
                    )}
                    <HostStatusBadge
                      status={inspectorQuery.data.profile.activity.hostStatus}
                      pendingAttentionCount={
                        inspectorQuery.data.profile.activity.pendingAttentionCount
                      }
                      emphasis="subtle"
                    />
                    <BlockingReasonBadge
                      reason={inspectorQuery.data.profile.activity.blockingReason}
                      blockingDetail={inspectorQuery.data.profile.activity.blockingDetail}
                      nextRetryAt={inspectorQuery.data.profile.activity.nextRetryAt}
                    />
                  </div>
                  <p className="mt-0.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                    {member ? `${member.roleKindName} · ${member.positionName} · ${member.unitName}` : formatRoleLabel(inspectorQuery.data.profile.role)}
                    {!member && inspectorQuery.data.profile.departmentName
                      ? ` · ${inspectorQuery.data.profile.departmentName}`
                      : ''}
                  </p>
                </div>
                <SegmentedControl
                  className="titlebar-no-drag shrink-0"
                  ariaLabel="员工主页视图"
                  size="sm"
                  value={inspectorTab}
                  onChange={setInspectorTab}
                  options={[
                    { id: 'profile', label: '档案' },
                    { id: 'tasks', label: '任务' },
                    { id: 'chat', label: '会话' },
                  ]}
                />
              </header>

              {inspectorTab === 'profile' && (
                <div className="apple-grouped-list-subtle divide-y divide-[var(--canvas-hairline)] text-[13px]">
                  {member && <div className="p-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                      {supervisor && <span>直属上级 {supervisor.displayName}</span>}
                      {member.managedUnitIds.length > 0 && <span>负责单元 {
                        structure?.units.filter(unit => member.managedUnitIds.includes(unit.unitId)).map(unit => unit.name).join('、')
                      }</span>}
                      <GlassButton variant="ghost" size="sm" onClick={() => setSelectedUnit({ tenantId, unitId: member.unitId })}>
                        查看所在单元
                      </GlassButton>
                      {canChangeOrganization && client?.transferEmployeePosition && member.active && (
                        <GlassButton variant="subtle" size="sm" onClick={() => setTransferTarget({ tenantId, employeeId: member.employeeId })}>
                          调岗
                        </GlassButton>
                      )}
                    </div>
                  </div>}
                  <div className="p-4">
                    <div className="text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                      运行态详情
                    </div>
                    <div className="mt-1 font-semibold">
                      {
                        describeHostStatus(
                          inspectorQuery.data.profile.activity.hostStatus,
                          inspectorQuery.data.profile.activity.pendingAttentionCount,
                        ).inspectorLabel
                      }
                    </div>
                    <p className="mt-1 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                      {
                        inspectorQuery.data.profile.modelCutover?.status === 'awaiting_source_approval'
                          ? '模型正在隔离，暂不能恢复普通工作。可在下方查看当前状态。'
                          : describeBlockingReason(
                              inspectorQuery.data.profile.activity.blockingReason,
                              inspectorQuery.data.profile.activity.blockingDetail,
                            ).inspectorDetail
                      }
                    </p>
                    {inspectorQuery.data.profile.activity.blockingDetail && (
                      <p className="mt-1 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                        {inspectorQuery.data.profile.activity.blockingDetail}
                      </p>
                    )}
                  </div>

                  <div
                    className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4 break-words p-4 text-[12.5px]"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <div>
                      <span style={{ color: 'var(--text-tertiary)' }}>绑定模型</span>
                      <div className="mt-0.5 font-medium">
                        {inspectorQuery.data.profile.modelProfile
                          ? `${inspectorQuery.data.profile.modelProfile.label}（${inspectorQuery.data.profile.modelProfile.modelId}）`
                          : '未绑定有效模型'}
                      </div>
                      {canEditInitialModel && employee && validRevision(modelControlRevision) && (
                        <GlassButton variant="ghost" size="sm" className="mt-1"
                          disabled={Boolean(editor || addingHere)} onClick={() => setModelTarget({
                            tenantId, employeeId: employee.employeeId, agentId: employee.agentId, employeeName: employee.displayName,
                            controlRevision: modelControlRevision, currentModelProfileId: employee.modelProfile?.profileId,
                          })}>首次调用前更换模型</GlassButton>
                      )}
                      {employee?.employeeId === activeEmployeeId && (
                        <ModelSwitchControl key={JSON.stringify(['model-switch', tenantId, employee.employeeId, employee.agentId])}
                          tenantId={tenantId} employee={employee} modelProfiles={modelProfiles}
                          disabled={!ready || inspectorQuery.isFetching || Boolean(editor || addingHere || modelTarget)} />
                      )}
                      {employee?.employeeId === activeEmployeeId && inspectorQuery.data && (
                        <ModelCutoverControl key={JSON.stringify([tenantId, employee.employeeId, employee.agentId])}
                          tenantId={tenantId} inspector={inspectorQuery.data} modelProfiles={modelProfiles}
                          disabled={!ready || inspectorQuery.isFetching || Boolean(editor || addingHere || modelTarget)} />
                      )}
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-tertiary)' }}>在职与授权</span>
                      <div className="mt-0.5 font-medium">
                        {inspectorQuery.data.profile.employmentStatus === 'active'
                          ? '在职有效'
                          : inspectorQuery.data.profile.employmentStatus === 'revoked'
                            ? '已撤权'
                            : '已离任'}
                      </div>
                    </div>
                  </div>

                  {employee?.employeeId === activeEmployeeId && (canEditPosition || (v20 ? Boolean(employee.positionBrief) : isStaffingPositionBrief(employee.positionBrief))) && (
                    <div className="p-4">
                      <div className="flex items-center justify-between gap-2 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                        <span>岗位说明（系统指令）</span>
                        {canEditPosition && editableEmployee && (
                          <GlassButton variant="ghost" size="sm"
                            disabled={inspectorQuery.isFetching || Boolean(editor || modelTarget || addingHere || positionTarget)}
                            onClick={() => setPositionTarget({ tenantId, employeeId: editableEmployee.employeeId,
                              agentId: editableEmployee.agentId, employeeName: editableEmployee.displayName,
                              revision: editableEmployee.revision, brief: employee.positionBrief ?? '' })}>编辑岗位说明</GlassButton>
                        )}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {employee.positionBrief || '尚无补充说明。'}
                      </p>
                    </div>
                  )}

                  {(editableEmployee || inspectorQuery.data.profile.bioOrInstructionsSummary) && (
                    <div className="p-4" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                        <span>员工资料</span>
                        {editableEmployee && (
                          <GlassButton variant="ghost" size="sm" disabled={otherCompanyDraft} onClick={() => openEditor({
                            tenantId, name: editableEmployee.displayName, text: editableEmployee.bioOrInstructionsSummary ?? '',
                            revision: editableEmployee.revision, target: { entity_type: 'employee', id: editableEmployee.employeeId },
                          })}>编辑员工资料</GlassButton>
                        )}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {inspectorQuery.data.profile.bioOrInstructionsSummary || '尚无资料。'}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'tasks' && (
                <div className="space-y-5">
                  {(
                    [
                      ['负责执行', inspectorQuery.data.tasks.asAssignee],
                      ['负责验收', inspectorQuery.data.tasks.asReviewer],
                      ['待处理取消清理', inspectorQuery.data.tasks.cleanupResponsibilities],
                    ] as const
                  ).map(([groupTitle, list]) => (
                    <div key={groupTitle}>
                      <h3 className="mb-2 text-[13px] font-semibold">
                        {groupTitle}（{list.length}）
                      </h3>
                      {list.length === 0 ? (
                        <p className="text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                          暂无记录
                        </p>
                      ) : (
                        <div className="apple-grouped-list divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                          {list.map((tk) => (
                            <button
                              key={tk.taskId}
                              type="button"
                              onClick={() => {
                                setActiveTab('tasks');
                                openTaskDrawer(tk.taskId);
                              }}
                              className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[13px] transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
                              style={{ borderColor: 'var(--canvas-hairline)' }}
                            >
                              <span className="truncate font-medium">{tk.title}</span>
                              <div className="flex items-center gap-2 shrink-0">
                                <TaskStatusBadge
                                  status={tk.status}
                                  cleanupStatus={tk.cancellationCleanupStatus}
                                />
                                <ChevronRight
                                  className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
                                  style={{ color: 'var(--text-tertiary)' }}
                                  aria-hidden="true"
                                />
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {inspectorTab === 'chat' && (
                <div>
                  <h3 className="mb-2 text-[13px] font-semibold">
                    最近活跃私聊（只读 · {inspectorQuery.data.recentConversations.length}）
                  </h3>
                  {inspectorQuery.data.recentConversations.length === 0 ? (
                    <p className="text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                      暂无相关私聊记录
                    </p>
                  ) : (
                    <div className="apple-grouped-list divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      {inspectorQuery.data.recentConversations.map((c) => (
                        <button
                          key={c.conversationId}
                          type="button"
                          onClick={() => {
                            selectConversation(c.conversationId);
                            setActiveTab('conversations');
                          }}
                          className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
                          style={{ borderColor: 'var(--canvas-hairline)' }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[13px] font-medium">
                              <MessageCircle
                                className="h-3.5 w-3.5 shrink-0"
                                style={{ color: 'var(--text-secondary)' }}
                                aria-hidden="true"
                              />
                              <span className="truncate">
                                {c.participants.map((p) => p.displayName).join(' · ')}
                              </span>
                            </div>
                            <p
                              className="mt-0.5 truncate text-[12px]"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {c.latestMessagePreview ?? '暂无消息'}
                            </p>
                          </div>
                          <span
                            className="text-[11.5px] tabular-nums shrink-0"
                            style={{ color: 'var(--text-tertiary)' }}
                          >
                            {formatUtcTime(c.latestActivityAt)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
      {transferEmployee && structure && (
        <PositionTransferDialog key={tenantId + ':' + transferEmployee.employeeId}
          tenantId={tenantId} employee={transferEmployee} units={structure.units} positions={structure.positions}
          employees={structure.employees} onClose={() => setTransferTarget(null)} />
      )}
      {supportsTransfer && transferHere && (
        <ExecutorTransferDialog key={tenantId + ':' + transferHere.employeeId} target={transferHere} departments={departments}
          currentEmployeeRevision={employee?.employeeId === transferHere.employeeId ? employee.profileRevision : undefined}
          onClose={() => setTransferTarget(null)} />
      )}
      {supportsRouterHandoff && routerHandoffHere && (
        <RouterHandoffDialog key={JSON.stringify([tenantId, routerHandoffHere.departmentId])}
          tenantId={tenantId} departmentId={routerHandoffHere.departmentId}
          department={departments.find(dept => dept.departmentId === routerHandoffHere.departmentId)}
          chiefId={chiefId} onClose={() => setRouterHandoffTarget(null)} />
      )}
      {supportsCompanyKnowledge && knowledgeTenant === tenantId && (
        <CompanyKnowledgeDialog key={tenantId} tenantId={tenantId} companyName={currentCompany?.name ?? ''}
          onClose={() => setKnowledgeTenant(null)} />
      )}
      {canManageTeam && addingHere && (
        <StaffingDialog key={addingHere.tenantId + ':' + (addingHere.kind === 'executor' ? addingHere.departmentId : 'new-department')}
          defaultProfileId={currentCompany?.staffingModels?.[addingHere.kind === 'department' ? 'router' : 'executor']}
          target={addingHere} modelProfiles={modelProfiles} supportsPositionBrief={supportsPositionBrief}
          supportsMemoryOptOut={supportsMemoryOptOut}
          pending={pendingHere && matchesStaffing(pendingHere, addingHere) ? pendingHere : null}
          canStart={addingHere.kind === 'department' ? canCreateDepartment :
            canManageTeam && departments.some(dept => dept.departmentId === addingHere.departmentId && dept.canAddExecutor === true)}
          onClose={() => setStaffingTarget(null)} />
      )}
      {modelTarget && (
        <InitialModelEditor target={modelTarget} modelProfiles={modelProfiles}
          visible={modelTarget.tenantId === tenantId && modelTarget.employeeId === activeEmployeeId}
          currentControlRevision={employee?.employeeId === modelTarget.employeeId ? modelControlRevision : undefined}
          onClose={() => setModelTarget(current => current === modelTarget ? null : current)} />
      )}
      {canManageTeam && positionTarget && (
        <PositionBriefEditor target={positionTarget}
          visible={positionTarget.tenantId === tenantId && positionTarget.employeeId === activeEmployeeId}
          currentRevision={canEditPosition && editableEmployee && positionTarget.agentId === editableEmployee.agentId
            ? editableEmployee.revision : undefined}
          onClose={() => setPositionTarget(null)} />
      )}
      {canManageTeam && editor && (
        <OrganizationTextEditor
          draft={editor}
          visible={editor.tenantId === tenantId}
          currentRevision={currentEditorRevision}
          onClose={() => setEditor(null)}
        />
      )}
    </div>
  );
};

function InitialModelEditor({ target, modelProfiles, visible, currentControlRevision, onClose }: {
  target: InitialModelTarget;
  modelProfiles: ModelProfileSummary[];
  visible: boolean;
  currentControlRevision?: number;
  onClose: () => void;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const attempt = useRef<SetInitialEmployeeModelInput | null>(null);
  const options = versionedModelOptions(modelProfiles, target.currentModelProfileId);
  const chosen = options.find(profile => profile.value === selection);
  const refresh = () => queryClient.invalidateQueries({
    queryKey: tenantQueryKey(target.tenantId, 'organization', 'employee', target.employeeId), exact: true,
  });
  const save = useMutation({
    mutationFn: async (input: SetInitialEmployeeModelInput) => {
      if (!client || useUiStore.getState().activeTenantId !== target.tenantId) throw new Error('请回到原员工档案。');
      const result = await client.setInitialEmployeeModel(target.tenantId, target.employeeId, input, { signal: getTenantSignal() });
      if (result.agentId !== target.agentId) throw new Error('模型绑定结果未确认。请按原参数重试。');
      return result;
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    onError: cause => {
      if (cause instanceof ApiClientError && cause.status >= 400 && cause.status < 500) {
        if (cause.code === 'VALIDATION_ERROR') {
          attempt.current = null;
          void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'], exact: true });
        } else setConflict(true);
      }
      setError(cause instanceof Error ? cause.message : '模型绑定结果未确认。请按原参数重试。');
    },
  });

  if (!visible) return null;
  const locked = attempt.current !== null;
  const stale = conflict || (!locked && currentControlRevision !== target.controlRevision);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="initial-model-title" className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-6">
      <GlassSurface variant="sheet" className="w-full max-w-[420px] p-6">
        <h2 id="initial-model-title" className="font-display text-[17px] font-semibold">首次调用前更换模型</h2>
        <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>{target.employeeName} · 保存后保持暂停，不会自动开始运行。</p>
        <form className="mt-4 space-y-3.5" onSubmit={event => {
          event.preventDefault();
          if (!client || stale || save.isPending || useUiStore.getState().activeTenantId !== target.tenantId) return;
          if (!attempt.current && chosen) attempt.current = { operationKey: createOperationKey(), expectedControlRevision: target.controlRevision,
            modelProfileId: chosen.profileId, expectedProfileRevision: chosen.configurationRevision };
          if (!attempt.current) return;
          setError(null);
          save.mutate(attempt.current);
        }}>
          <div>
            <label htmlFor="initial-model-profile" className="mb-1 block text-[12px] font-medium">目标模型配置</label>
            <select id="initial-model-profile" className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60"
              value={selection} onChange={event => setSelection(event.currentTarget.value)} disabled={locked || stale || save.isPending}>
              <option value="" disabled>选择现有模型</option>
              {selection && !chosen && <option value={selection} disabled>原配置已变更或不可用</option>}
              {options.map(profile => <option key={profile.value} value={profile.value}>{profile.label}（{profile.modelId}）</option>)}
            </select>
          </div>
          {(stale || error || !!selection && !chosen && !locked) && (
            <p role="alert" className="text-[12px]" style={{ color: 'var(--state-danger)' }}>
              {stale ? '员工或模型配置已变更，请重新读取后再选择。' : error ?? '所选模型配置已变更，请重新选择。'}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton variant="ghost" onClick={onClose} disabled={save.isPending}>关闭</GlassButton>
            {stale ? (
              <GlassButton variant="prominent" onClick={() => void Promise.all([
                refresh(), queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'], exact: true }),
              ]).then(onClose)}>重新读取员工</GlassButton>
            ) : (
              <GlassButton type="submit" variant="prominent" disabled={!client || save.isPending || !locked && !chosen}>
                {save.isPending ? '保存中…' : locked ? '按原参数重试' : '保存模型'}
              </GlassButton>
            )}
          </div>
        </form>
      </GlassSurface>
    </div>
  );
}

function StaffingDialog({ target, modelProfiles, defaultProfileId, pending, canStart, supportsPositionBrief, supportsMemoryOptOut, onClose }: {
  target: StaffingTarget;
  defaultProfileId?: string;
  modelProfiles: ModelProfileSummary[];
  pending: PendingStaffingDraft | null;
  canStart: boolean;
  supportsPositionBrief: boolean;
  supportsMemoryOptOut: boolean;
  onClose: () => void;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const [name, setName] = useState(pending?.name ?? '');
  const [routerName, setRouterName] = useState(pending?.kind === 'department' ? pending.routerName : '');
  const [model, setModel] = useState(pending?.modelProfileId ?? defaultProfileId ?? '');
  const [positionBrief, setPositionBrief] = useState(pending?.positionBrief ?? '');
  const [memoryEnabled, setMemoryEnabled] = useState(pending?.memoryEnabled !== false);
  const [error, setError] = useState<string | null>(null);
  const availableProfiles = modelProfiles.filter(profile => profile.status === 'valid');
  const selectedModel = pending?.modelProfileId ?? model;
  const trimName = name.trim();
  const selectedBrief = pending ? pending.positionBrief ?? '' : positionBrief;
  const trimmedBrief = selectedBrief.trim();
  const validBrief = trimmedBrief === '' || isStaffingPositionBrief(trimmedBrief);
  const includeMemory = pending ? pending.memoryEnabled !== false : memoryEnabled;
  const optionsUnavailable = Boolean(trimmedBrief && !supportsPositionBrief || !includeMemory && !supportsMemoryOptOut);
  const usableModel = availableProfiles.some(profile => profile.profileId === selectedModel);
  const isDepartment = target.kind === 'department';
  const validNames = validStaffingName(trimName) && (!isDepartment || validStaffingName(routerName.trim()));
  const add = useMutation({
    mutationFn: (draft: PendingStaffingDraft) => {
      if (!client || useUiStore.getState().activeTenantId !== draft.tenantId) throw new Error('请切回原公司。');
      const opts = { signal: getTenantSignal() };
      return draft.kind === 'department' ? client.createDepartment(draft.tenantId, draft, opts) : client.addExecutor(draft.tenantId, draft, opts);
    },
    onSuccess: (_result, draft) => {
      const ui = useUiStore.getState();
      if (ui.pendingStaffingDraft?.operationKey === draft.operationKey && !ui.setPendingStaffingDraft(null)) {
        setError('已完成新增，但未能清除本机重试记录。再次提交不会重复新增。');
      } else {
        onClose();
      }
      for (const resource of ['organization', 'governance_host', 'overview'] as const) {
        void queryClient.invalidateQueries({ queryKey: tenantQueryKey(draft.tenantId, resource) });
      }
    },
    onError: (cause, draft) => {
      const ui = useUiStore.getState();
      if (cause instanceof ApiClientError && cause.code === 'VALIDATION_ERROR' &&
          ui.pendingStaffingDraft?.operationKey === draft.operationKey && ui.setPendingStaffingDraft(null)) {
        setError(cause.message);
      } else {
        setError(cause instanceof ApiClientError && cause.code === 'PROVISIONING_CONFLICT'
          ? cause.message : '新增结果未确认。请按原参数重试。');
      }
    },
  });
  const canSave = !!client && !add.isPending && validBrief && !optionsUnavailable &&
    (Boolean(pending) || canStart && validNames && usableModel);
  const formStatus = error ?? (optionsUnavailable ? '当前后台未确认支持所选入职设置，原参数不会改动。' :
    !validBrief ? '岗位说明最多 2,048 个 UTF-8 字节，且不能含空字符。' :
    pending ? '已保留原参数，可安全重试。' :
    !canStart ? '当前不可新增，请重新读取团队。' :
    availableProfiles.length === 0 ? '请先配置可用模型。' : null);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="staffing-title"
      className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-6">
      <GlassSurface variant="sheet" className="max-h-[90vh] w-full max-w-[420px] overflow-y-auto p-6">
        <h2 id="staffing-title" className="font-display text-[17px] font-semibold">{isDepartment ? '新建部门' : '新增执行员工'}</h2>
        <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
          {target.kind === 'executor' ? target.departmentName : '同时新建一名部门主管。'}
        </p>
        <form className="mt-4 space-y-3.5" onSubmit={(event) => {
          event.preventDefault();
          const ui = useUiStore.getState();
          if (!canSave || ui.activeTenantId !== target.tenantId) return;
          const saved = ui.pendingStaffingDraft;
          if (saved && !matchesStaffing(saved, target)) return;
          const base = { tenantId: target.tenantId, name: trimName, modelProfileId: selectedModel,
            ...(trimmedBrief && { positionBrief: trimmedBrief }), ...(!includeMemory && { memoryEnabled: false as const }) };
          const draft: PendingStaffingDraft = saved ?? (target.kind === 'department'
            ? { ...base, kind: 'department', routerName: routerName.trim(), operationKey: createOperationKey() }
            : { ...base, kind: 'executor', departmentId: target.departmentId, operationKey: createOperationKey() });
          if (!saved && !ui.setPendingStaffingDraft(draft)) {
            setError('本机无法保留重试记录，尚未提交。');
            return;
          }
          setError(null);
          add.mutate(draft);
        }}>
          <div>
            <label htmlFor="staffing-name" className="mb-1 block text-[12px] font-medium">{isDepartment ? '部门名称' : '员工姓名'}</label>
            <input id="staffing-name" required autoComplete="off" value={pending?.name ?? name}
              disabled={Boolean(pending) || !canStart} onChange={event => setName(event.currentTarget.value)}
              className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60" />
          </div>
          {isDepartment && (
            <div>
              <label htmlFor="staffing-router-name" className="mb-1 block text-[12px] font-medium">主管姓名</label>
              <input id="staffing-router-name" required autoComplete="off"
                value={pending?.kind === 'department' ? pending.routerName : routerName}
                disabled={Boolean(pending) || !canStart} onChange={event => setRouterName(event.currentTarget.value)}
                className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60" />
            </div>
          )}
          <div>
            <label htmlFor="staffing-model" className="mb-1 block text-[12px] font-medium">模型配置</label>
            <select id="staffing-model" required value={selectedModel}
              disabled={Boolean(pending) || !canStart} onChange={event => setModel(event.currentTarget.value)}
              className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60">
              <option value="" disabled>选择现有模型</option>
              {selectedModel && !usableModel && <option value={selectedModel} disabled>{selectedModel}（当前不可用）</option>}
              {availableProfiles.map(profile =>
                <option key={profile.profileId} value={profile.profileId}>{profile.label}（{profile.modelId}）</option>)}
            </select>
          </div>
          {(Boolean(trimmedBrief) || supportsPositionBrief && !pending) && (
            <div>
              <label htmlFor="staffing-position-brief" className="mb-1 block text-[12px] font-medium">岗位说明（选填）</label>
              <textarea id="staffing-position-brief" rows={3} aria-describedby="staffing-position-hint" aria-invalid={!validBrief}
                className="apple-input w-full resize-y px-3 py-2 text-[13px] disabled:opacity-60"
                value={selectedBrief} disabled={Boolean(pending) || !canStart || !supportsPositionBrief}
                onChange={event => setPositionBrief(event.currentTarget.value)} />
              <p id="staffing-position-hint" className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                仅在新增时设置，用于说明工作职责，不授予权限。请勿填写密钥或机密资料。
              </p>
            </div>
          )}
          {(!includeMemory || supportsMemoryOptOut && !pending) && (
            <label className="flex items-center gap-2 text-[12px]">
              <input id="staffing-memory" type="checkbox" checked={includeMemory}
                disabled={Boolean(pending) || !canStart || !supportsMemoryOptOut}
                onChange={event => setMemoryEnabled(event.currentTarget.checked)} />
              安装个人记忆（Memory，默认开启）
            </label>
          )}
          {formStatus && (
            <p role={error || !validBrief ? 'alert' : 'status'} className="text-[12px]"
              style={{ color: error || !validBrief ? 'var(--state-danger)' : 'var(--text-secondary)' }}>
              {formStatus}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton variant="ghost" onClick={onClose} disabled={add.isPending}>关闭</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={!canSave}>
              {add.isPending ? '提交中…' : pending ? '按原参数重试' : isDepartment ? '创建部门' : '新增员工'}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </div>
  );
}

function OrganizationTextEditor({
  draft,
  visible,
  currentRevision,
  onClose,
}: {
  draft: OrganizationDraft;
  visible: boolean;
  currentRevision?: number;
  onClose: () => void;
}) {
  const { client } = useAppRuntime();
  const queryClient = useQueryClient();
  const [name, setName] = useState(draft.name);
  const [body, setBody] = useState(draft.text);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const attempt = useRef<{ operationKey: string; expectedRevision: number; name: string; text: string } | null>(null);

  const refresh = () => Promise.all([
    ...(!draft.target ? [queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] })] : []),
    ...(draft.rename ? ['organization', 'overview', 'tasks', 'conversations', 'governance_host'] as const : ['organization', 'overview'] as const)
      .map(resource => queryClient.invalidateQueries({ queryKey: tenantQueryKey(draft.tenantId, resource) })),
  ]);
  const save = useMutation({
    mutationFn: async ({ operationKey, expectedRevision, name, text }: NonNullable<typeof attempt.current>) => {
      if (!client || useUiStore.getState().activeTenantId !== draft.tenantId) {
        throw new Error('请切回正在编辑的公司。');
      }
      if (draft.rename) return client.renameOrganization(draft.tenantId, { operationKey, expectedRevision, target: draft.target, name });
      if (draft.target) return client.editOrganizationText(draft.tenantId, { operationKey, expectedRevision, target: draft.target, text });
      return client.editCompany(draft.tenantId, { operationKey, expectedRevision, name, overview: text });
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    onError: (cause) => {
      if (cause instanceof ApiClientError) {
        if (cause.code === 'REVISION_CONFLICT' || cause.code === 'IDEMPOTENCY_CONFLICT') setConflict(true);
        if (cause.code === 'VALIDATION_ERROR') attempt.current = null;
      }
      setError(cause instanceof Error ? cause.message : '保存结果未确认。可按原参数重新提交。');
    },
  });

  if (!visible) return null;

  const available = currentRevision !== undefined && Boolean(client);
  const locked = attempt.current !== null;
  const refreshRequired = conflict || (available && !locked && currentRevision !== draft.revision);
  const trimmedName = name.trim();
  const nameBytes = draft.rename ? new TextEncoder().encode(name) : null;
  const isNameValid = !draft.rename || Boolean(trimmedName) && !/[\u0000-\u001f\u007f]/u.test(name) &&
    new TextEncoder().encode(trimmedName).byteLength <= 200 && new TextDecoder('utf-8', { ignoreBOM: true }).decode(nameBytes!) === name;
  const changed = draft.rename ? trimmedName !== draft.name : draft.target ? body !== draft.text : trimmedName !== draft.name || body !== draft.text;
  const canSave = available && !refreshRequired && (locked || changed && isNameValid && Boolean(draft.target || trimmedName)) && !save.isPending;
  const isDepartment = draft.target?.entity_type === 'department';
  const label = draft.rename ? isDepartment ? '部门名称' : '员工姓名' : isDepartment ? '部门简介' : draft.target ? '员工资料' : '公司资料';

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="company-editor-title"
      className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-6">
      <GlassSurface variant="sheet" className="w-full max-w-[480px] p-6">
        <h2 id="company-editor-title" className="font-display text-[17px] font-semibold">{draft.rename ? '更正' : '编辑'}{label}</h2>
        <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>{draft.name}
          {draft.target?.entity_type === 'employee' && ' · 不改变系统指令或权限'}</p>
        <form className="mt-4 space-y-3.5" onSubmit={(event) => {
          event.preventDefault();
          if (!canSave) return;
          setError(null);
          save.mutate(attempt.current ??= {
            operationKey: createOperationKey(), expectedRevision: draft.revision, name: trimmedName, text: body,
          });
        }}>
          {(!draft.target || draft.rename) && (
            <div>
              <label htmlFor="company-editor-name" className="mb-1 block text-[12px] font-medium">{draft.rename ? label : '公司名称'}</label>
              <input id="company-editor-name" required value={name} autoComplete="off"
                disabled={locked || refreshRequired || !available} onChange={(event) => setName(event.currentTarget.value)}
                className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60" />
            </div>
          )}
          {!draft.rename && (
            <div>
              <label htmlFor="company-editor-overview" className="mb-1 block text-[12px] font-medium">{draft.target ? label : '公司简介'}</label>
              <textarea id="company-editor-overview" rows={4} value={body}
                disabled={locked || refreshRequired || !available} onChange={(event) => setBody(event.currentTarget.value)}
                className="apple-input w-full resize-y px-3 py-2 text-[13px] disabled:opacity-60" />
            </div>
          )}
          {refreshRequired ? (
            <p role="alert" className="text-[12px]" style={{ color: 'var(--state-danger)' }}>
              资料已变更。请重新读取，再决定要改哪里。
            </p>
          ) : !available ? (
            <p role="status" className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              当前资料不可读，已保留输入，暂不能保存。
            </p>
          ) : error || !isNameValid && name.length > 0 ? (
            <p role="alert" className="text-[12px]" style={{ color: 'var(--state-danger)' }}>
              {error ?? '请填写有效名称，最多 200 个 UTF-8 字节。'}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>关闭</GlassButton>
            {refreshRequired ? (
              <GlassButton type="button" variant="prominent" onClick={() => {
                void refresh().then(onClose);
              }}>重新读取资料</GlassButton>
            ) : (
              <GlassButton type="submit" variant="prominent" disabled={!canSave}>
                {save.isPending ? '保存中…' : locked ? '按原参数重试' : '保存'}
              </GlassButton>
            )}
          </div>
        </form>
      </GlassSurface>
    </div>
  );
}

const EmployeeListButton: React.FC<{
  employee: EmployeeProfileSummary;
  description?: string;
  selected: boolean;
  onClick: () => void;
}> = ({ employee, description, selected, onClick }) => {
  const tone =
    employee.activity.blockingReason !== 'none'
      ? describeBlockingReason(employee.activity.blockingReason, employee.activity.blockingDetail)
          .tone
      : describeHostStatus(employee.activity.hostStatus).tone;
  const dotColor = getToneDotColor(tone);

  return (
    <button
      type="button"
      data-employee-id={employee.employeeId}
      aria-current={selected ? 'true' : undefined}
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
      style={{
        backgroundColor: selected ? 'var(--canvas-row-selected)' : 'transparent',
      }}
    >
      <AvatarMonogram
        name={employee.displayName}
        tone={employee.role === 'chief' ? 'accent' : 'neutral'}
        size="sm"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px] font-medium">
          <span className="truncate">{employee.displayName}</span>
          {employee.employmentStatus !== 'active' && (
            <span className="text-[11px]" style={{ color: 'var(--state-danger)' }}>
              {employee.employmentStatus === 'revoked' ? '已撤权' : '离任'}
            </span>
          )}
        </div>
        <div className="truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
          {description ?? formatRoleLabel(employee.role)}
        </div>
      </div>
      <span
        className="h-2 w-2 rounded-full shrink-0"
        style={{ backgroundColor: dotColor }}
        title={describeHostStatus(employee.activity.hostStatus).overviewLabel}
        aria-hidden="true"
      />
    </button>
  );
};
