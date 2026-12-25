import { WorkspaceHeader } from '../../components/workbench/WorkspaceHeader';
import { activeMembers, defaultFor, roleModels } from '../../stores/role-models';
import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { isStaffingPositionBrief, type EditOrganizationTextInput, type EmployeeProfileSummary, type ModelProfileSummary } from '../../contracts/api';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';
import {
  deriveAgentPanelStatus,
  formatRoleLabel,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import { useCatAvatarStore } from '../../stores/avatar-store';
import { readExecutorTransferDraft, readRouterHandoffDraft, useUiStore, type PendingStaffingDraft } from '../../stores/ui-preferences';
import { GlassButton, GlassSurface, GlassToolbar } from '../../components/glass';
import { AgentProfilePanel } from '../../components/agent/AgentProfileModal';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import { CatWardrobe } from '../../components/pixel-cat/CatWardrobe';
import { normalizeCatRecipe, randomizeCatRecipe } from '../../components/pixel-cat/deterministic';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  FailClosedBanner,
  AgentStatusMark,
} from '../../components/status/StatusBadges';

import { TEAM_MANAGEMENT_ENABLED } from './team-access';
import { CompanyKnowledgeDialog } from './CompanyKnowledgeDialog';
import { ExecutorTransferDialog } from './ExecutorTransferDialog';
import { RouterHandoffDialog } from './RouterHandoffDialog';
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
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const selectedEmployeeId = useUiStore((s) => s.selectedEmployeeId);
  const selectEmployee = useUiStore((s) => s.selectEmployee);
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const setActiveTab = useUiStore((s) => s.setActiveTab);

  const [query, setQuery] = useState('');
  const [selectedUnit, setSelectedUnit] = useState<{ tenantId: string; unitId: string }>();
  const [editor, setEditor] = useState<OrganizationDraft | null>(null);
  const [staffingTarget, setStaffingTarget] = useState<StaffingTarget | null>(null);
  const [knowledgeTenant, setKnowledgeTenant] = useState<string | null>(null);
  const [transferTarget, setTransferTarget] = useState<{ tenantId: string; employeeId: string } | null>(null);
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
  const models = currentCompany && roleModels(currentCompany);
  if (structure && models?.fast) structure.staffingModels = {
    router: defaultFor(models, 'department_router'), executor: models.fast,
  };
  const matches = snapshot ? activeMembers(snapshot).filter(p =>
    [p.displayName, p.departmentName, formatRoleLabel(p.role)].some(v => v?.toLowerCase().includes(query.trim().toLowerCase()))) : [];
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
  const chiefId = orgQuery.data?.chief?.employeeId;
  const activeEmployeeSummary: EmployeeProfileSummary | undefined = activeEmployeeId
    ? (structure?.employees.find((person) => person.employeeId === activeEmployeeId) ??
      [
        orgQuery.data?.chief,
        ...departments.flatMap((dept) => [dept.router, ...dept.executors, ...dept.inactiveMembers]),
        ...(orgQuery.data?.unassignedOrInactiveEmployees ?? []),
      ].find((person): person is EmployeeProfileSummary => Boolean(person && person.employeeId === activeEmployeeId)))
    : undefined;
  const embeddedSubtitle: string | null | undefined = !activeEmployeeSummary
    ? undefined
    : activeEmployeeSummary.role === 'chief'
      ? null
      : member
        ? [member.positionName, member.unitName].filter(Boolean).join(' · ') || null
        : undefined;
  const currentEditorRevision = editor?.rename && !canRename ? undefined : editor?.target?.entity_type === 'department'
    ? orgQuery.isSuccess ? (structure?.units.find(unit => unit.unitId === editor.target?.id) ??
      orgQuery.data.departments.find(dept => dept.departmentId === editor.target?.id))?.revision : undefined
    : editableCompany?.revision;

  return (
    <div className="workspace-page">
      <WorkspaceHeader title={t('page.title')} query={query} onSearch={setQuery}/>
      <div className="workspace-split">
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

            {editableCompany && (
              <GlassButton
                variant="ghost"
                size="sm"
                className="titlebar-no-drag"
                disabled={otherCompanyDraft}
                title={otherCompanyDraft ? t('page.editCompanyLockedTitle') : undefined}
                onClick={() => openEditor({ ...editableCompany, text: editableCompany.overview })}
              >
                {t('page.editCompany')}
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
              onClick={() => setStaffingTarget({ kind: 'department', tenantId })}>{t('page.newDepartment')}</GlassButton>
          )}
          {supportsCompanyKnowledge && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm" disabled={Boolean(editor || addingHere)}
              onClick={() => setKnowledgeTenant(tenantId)}>{t('page.companyKnowledge')}</GlassButton>
          )}
          {transferDraft && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm" disabled={Boolean(editor || addingHere)}
              onClick={() => setTransferTarget({ tenantId, employeeId: transferDraft.employeeId })}>{t('page.confirmLastTransfer')}</GlassButton>
          )}
          {routerHandoffDraft && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm"
              disabled={Boolean(editor || addingHere || transferHere)}
              onClick={() => setRouterHandoffTarget({ tenantId, departmentId: routerHandoffDraft.departmentId })}>
              {t('page.checkLastRouterHandoff')}
            </GlassButton>
          )}
          {!v20 && canManageTeam && pendingHere && !addingHere && (
            <GlassButton className="ml-2.5" variant="subtle" size="sm" disabled={Boolean(editor)}
              onClick={() => setStaffingTarget(pendingHere.kind === 'department' ? { kind: 'department', tenantId } : {
                kind: 'executor', tenantId, departmentId: pendingHere.departmentId,
                departmentName: departments.find(dept => dept.departmentId === pendingHere.departmentId)?.name ?? pendingHere.departmentId,
              })}>{t('page.confirmLastAddition')}</GlassButton>
          )}
          {orgQuery.isError && (
            <FailClosedBanner
              title={t('page.orgUnavailable')}
              error={{
                code: 'HOST_UNAVAILABLE',
                message: orgQuery.error instanceof Error ? orgQuery.error.message : t('page.readFailed'),
              }}
              onRetry={() => void orgQuery.refetch()}
            />
          )}

          {query.trim() ? <div>
            {!matches.length && <p className="text-[13px] p-3">{t('page.noMatches')}</p>}
            {matches.map(employee => <EmployeeListButton key={employee.employeeId} tenantId={tenantId}
              employee={employee} selected={employee.employeeId === activeEmployeeId}
              onClick={() => selectMember(employee.employeeId)}/>)}
          </div> : <>
          {structure && <OrganizationTree structure={structure} selectedUnitId={activeUnit?.unitId}
            onSelectUnit={unit => setSelectedUnit({ tenantId, unitId: unit.unitId })}
            renderEmployee={person => <EmployeeListButton tenantId={tenantId} employee={person} description={person.positionName}
              selected={!activeUnit && activeEmployeeId === person.employeeId}
              onClick={() => selectMember(person.employeeId)} />} />}
          {v20 && orgQuery.isSuccess && !structure && <FailClosedBanner title={t('page.orgUnavailable')}
            error={{ code: 'HOST_UNAVAILABLE', message: t('page.orgRecordUnverified') }} onRetry={() => void orgQuery.refetch()} />}
          {!v20 && orgQuery.data?.chief && (
            <div>
              <div
                className="px-2.5 pb-1 text-[11px] font-medium"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {t('page.companyHead')}
              </div>
              <EmployeeListButton
                tenantId={tenantId}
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
                    <GlassButton variant="ghost" size="icon" aria-label={t('page.renameDepartment')} title={t('page.renameDepartment')}
                      disabled={otherCompanyDraft} onClick={() => openEditor({
                        tenantId, name: dept.name, text: '', revision: dept.revision!, rename: true,
                        target: { entity_type: 'department', id: dept.departmentId },
                      })}><Pencil className="h-3 w-3" aria-hidden="true" /></GlassButton>
                  )}
                  {canManageTeam && typeof dept.overview === 'string' && validRevision(dept.revision) && (
                    <GlassButton variant="ghost" size="sm" disabled={otherCompanyDraft} onClick={() => openEditor({
                      tenantId, name: dept.name, text: dept.overview!, revision: dept.revision!,
                      target: { entity_type: 'department', id: dept.departmentId },
                    })}>{t('page.editDepartmentOverview')}</GlassButton>
                  )}
                </div>
              </div>
              {dept.overview && <p className="line-clamp-2 px-2.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>{dept.overview}</p>}
              <div className="space-y-0.5">
                {dept.router && (
                  <EmployeeListButton
                    tenantId={tenantId}
                    employee={dept.router}
                    selected={activeEmployeeId === dept.router.employeeId}
                    onClick={() => selectEmployee(dept.router!.employeeId)}
                  />
                )}
                {dept.executors.map((ex) => (
                  <EmployeeListButton
                    key={ex.employeeId}
                    tenantId={tenantId}
                    employee={ex}
                    selected={activeEmployeeId === ex.employeeId}
                    onClick={() => selectEmployee(ex.employeeId)}
                  />
                ))}
                {canManageTeam && dept.canAddExecutor === true && !pending && (
                  <GlassButton className="ml-2.5" variant="ghost" size="sm" disabled={Boolean(editor)}
                    onClick={() => setStaffingTarget({ kind: 'executor', tenantId, departmentId: dept.departmentId, departmentName: dept.name })}>
                    {t('page.addExecutor')}
                  </GlassButton>
                )}
                {supportsRouterHandoff && !routerHandoffDraft && dept.router?.employmentStatus === 'active' && chiefId &&
                  dept.executors.some(item => item.employmentStatus === 'active') && (
                    <GlassButton className="ml-2.5" variant="ghost" size="sm"
                      disabled={Boolean(editor || addingHere || transferHere)}
                      onClick={() => setRouterHandoffTarget({ tenantId, departmentId: dept.departmentId })}>
                      {t('page.routerHandoff')}
                    </GlassButton>
                  )}
                {dept.inactiveMembers.map((inact) => (
                  <EmployeeListButton
                    key={inact.employeeId}
                    tenantId={tenantId}
                    employee={inact}
                    selected={activeEmployeeId === inact.employeeId}
                    onClick={() => selectEmployee(inact.employeeId)}
                  />
                ))}
              </div>
            </div>
          ))}
          </>}
        </div>
      </aside>

      {/* Right: Unit Panel or Embedded Agent Profile */}
      <section className="flex flex-1 flex-col min-w-0 min-h-0">
        {activeUnit && structure ? (
          <>
            <GlassToolbar bordered title={activeUnit.name} />
            <div className="flex-1 overflow-y-auto px-[var(--shell-inset)] pb-24 pt-4">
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
            </div>
          </>
        ) : !activeEmployeeId ? (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('page.emptySelection')}
          </div>
        ) : (
          <div className="flex-1 min-h-0 min-w-0">
            <AgentProfilePanel
              tenantId={tenantId}
              employeeId={activeEmployeeId}
              mode="embedded"
              fallbackName={activeEmployeeSummary?.displayName}
              fallbackRole={activeEmployeeSummary?.role}
              subtitle={embeddedSubtitle}
              onOpenTask={(taskId) => openTaskDrawer(taskId)}
              onConfigureModels={() => setActiveTab('models')}
            />
          </div>
        )}
      </section>
      </div>
      {supportsTransfer && transferHere && (
        <ExecutorTransferDialog key={tenantId + ':' + transferHere.employeeId} target={transferHere} departments={departments}
          currentEmployeeRevision={undefined}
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
          defaultProfileId={models ? defaultFor(models, addingHere.kind === 'department' ? 'department_router' : 'executor') || undefined : undefined}
          target={addingHere} modelProfiles={modelProfiles} supportsPositionBrief={supportsPositionBrief}
          supportsMemoryOptOut={supportsMemoryOptOut}
          pending={pendingHere && matchesStaffing(pendingHere, addingHere) ? pendingHere : null}
          canStart={addingHere.kind === 'department' ? canCreateDepartment :
            canManageTeam && departments.some(dept => dept.departmentId === addingHere.departmentId && dept.canAddExecutor === true)}
          onClose={() => setStaffingTarget(null)} />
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
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const staffRole = target.kind === 'department' ? 'department_router' : 'executor';
  const [name, setName] = useState(pending?.name ?? '');
  const [routerName, setRouterName] = useState(pending?.kind === 'department' ? pending.routerName : '');
  const [model, setModel] = useState(pending?.modelProfileId ?? defaultProfileId ?? '');
  const [positionBrief, setPositionBrief] = useState(pending?.positionBrief ?? '');
  const [memoryEnabled, setMemoryEnabled] = useState(pending?.memoryEnabled !== false);
  const [error, setError] = useState<string | null>(null);
  const [catRecipe, setCatRecipe] = useState<CatAvatarRecipe>(() =>
    randomizeCatRecipe(undefined, staffRole),
  );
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
      if (!client || useUiStore.getState().activeTenantId !== draft.tenantId) throw new Error(t('staffing.switchBackCompany'));
      const opts = { signal: getTenantSignal() };
      return draft.kind === 'department' ? client.createDepartment(draft.tenantId, draft, opts) : client.addExecutor(draft.tenantId, draft, opts);
    },
    onSuccess: (result, draft) => {
      let chosen = catRecipe;
      try {
        const raw = localStorage.getItem(`human-console:v1:pending-staffing-avatar:${draft.operationKey}`);
        localStorage.removeItem(`human-console:v1:pending-staffing-avatar:${draft.operationKey}`);
        if (raw) chosen = normalizeCatRecipe(JSON.parse(raw)) ?? catRecipe;
      } catch {
        // Ignore storage errors
      }
      if (result.employeeId) {
        useCatAvatarStore.getState().setRecipe(
          {
            tenantId: draft.tenantId,
            role: draft.kind === 'department' ? 'department_router' : 'executor',
            employeeId: result.employeeId,
          },
          chosen,
        );
      }
      const ui = useUiStore.getState();
      if (ui.pendingStaffingDraft?.operationKey === draft.operationKey && !ui.setPendingStaffingDraft(null)) {
        setError(t('staffing.unconfirmedClear'));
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
        try {
          localStorage.removeItem(`human-console:v1:pending-staffing-avatar:${draft.operationKey}`);
        } catch {
          // Ignore
        }
        setError(cause.message);
      } else {
        setError(cause instanceof ApiClientError && cause.code === 'PROVISIONING_CONFLICT'
          ? cause.message : t('staffing.unconfirmedResult'));
      }
    },
  });
  const canSave = !!client && !add.isPending && validBrief && !optionsUnavailable &&
    (Boolean(pending) || canStart && validNames && usableModel);
  const formStatus = error ?? (optionsUnavailable ? t('staffing.optionsUnavailable') :
    !validBrief ? t('staffing.invalidBrief') :
    pending ? t('staffing.retryPreserved') :
    !canStart ? t('staffing.cannotAddNow') :
    availableProfiles.length === 0 ? t('staffing.configureModelFirst') : null);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="staffing-title"
      className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-6">
      <GlassSurface variant="sheet" className="max-h-[90vh] w-full max-w-[480px] overflow-y-auto p-6">
        <h2 id="staffing-title" className="font-display text-[17px] font-semibold">{isDepartment ? t('staffing.newDepartment') : t('staffing.addExecutor')}</h2>
        <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
          {target.kind === 'executor' ? target.departmentName : t('staffing.newUnitHeadHint')}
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
            setError(t('staffing.localRetrySaveFailed'));
            return;
          }
          if (!saved) {
            try {
              localStorage.setItem(
                `human-console:v1:pending-staffing-avatar:${draft.operationKey}`,
                JSON.stringify(catRecipe),
              );
            } catch {
              // Ignore
            }
          }
          setError(null);
          add.mutate(draft);
        }}>
          {!pending && (
            <CatWardrobe
              variant="inline"
              value={catRecipe}
              onChange={setCatRecipe}
              role={staffRole}
            />
          )}
          <div>
            <label htmlFor="staffing-name" className="mb-1 block text-[12px] font-medium">{isDepartment ? t('staffing.departmentName') : t('staffing.employeeName')}</label>
            <input id="staffing-name" required autoComplete="off" value={pending?.name ?? name}
              disabled={Boolean(pending) || !canStart} onChange={event => setName(event.currentTarget.value)}
              className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60" />
          </div>
          {isDepartment && (
            <div>
              <label htmlFor="staffing-router-name" className="mb-1 block text-[12px] font-medium">{t('staffing.routerName')}</label>
              <input id="staffing-router-name" required autoComplete="off"
                value={pending?.kind === 'department' ? pending.routerName : routerName}
                disabled={Boolean(pending) || !canStart} onChange={event => setRouterName(event.currentTarget.value)}
                className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60" />
            </div>
          )}
          <div>
            <label htmlFor="staffing-model" className="mb-1 block text-[12px] font-medium">{t('staffing.modelProfile')}</label>
            <select id="staffing-model" required value={selectedModel}
              disabled={Boolean(pending) || !canStart} onChange={event => setModel(event.currentTarget.value)}
              className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60">
              <option value="" disabled>{t('common.selectExistingModel')}</option>
              {selectedModel && !usableModel && <option value={selectedModel} disabled>{t('common.modelOptionUnavailable', { id: selectedModel })}</option>}
              {availableProfiles.map(profile =>
                <option key={profile.profileId} value={profile.profileId}>{t('common.modelOptionLabel', { label: profile.label, modelId: profile.modelId })}</option>)}
            </select>
          </div>
          {(Boolean(trimmedBrief) || supportsPositionBrief && !pending) && (
            <div>
              <label htmlFor="staffing-position-brief" className="mb-1 block text-[12px] font-medium">{t('staffing.positionBriefOptional')}</label>
              <textarea id="staffing-position-brief" rows={3} aria-describedby="staffing-position-hint" aria-invalid={!validBrief}
                className="apple-input w-full resize-y px-3 py-2 text-[13px] disabled:opacity-60"
                value={selectedBrief} disabled={Boolean(pending) || !canStart || !supportsPositionBrief}
                onChange={event => setPositionBrief(event.currentTarget.value)} />
              <p id="staffing-position-hint" className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {t('staffing.positionBriefHint')}
              </p>
            </div>
          )}
          {(!includeMemory || supportsMemoryOptOut && !pending) && (
            <label className="flex items-center gap-2 text-[12px]">
              <input id="staffing-memory" type="checkbox" checked={includeMemory}
                disabled={Boolean(pending) || !canStart || !supportsMemoryOptOut}
                onChange={event => setMemoryEnabled(event.currentTarget.checked)} />
              {t('staffing.installMemory')}
            </label>
          )}
          {formStatus && (
            <p role={error || !validBrief ? 'alert' : 'status'} className="text-[12px]"
              style={{ color: error || !validBrief ? 'var(--state-danger)' : 'var(--text-secondary)' }}>
              {formStatus}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton variant="ghost" onClick={onClose} disabled={add.isPending}>{t('common.close')}</GlassButton>
            <GlassButton type="submit" variant="prominent" disabled={!canSave}>
              {add.isPending ? t('common.submitting') : pending ? t('common.retryOriginal') : isDepartment ? t('staffing.createDepartment') : t('staffing.addEmployee')}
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
  const { t } = useTranslation('organization');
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
        throw new Error(t('textEditor.switchBackCompany'));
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
      setError(cause instanceof Error ? cause.message : t('textEditor.saveUnconfirmed'));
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
  const label = draft.rename
    ? (isDepartment ? t('textEditor.departmentName') : t('textEditor.employeeName'))
    : (isDepartment ? t('textEditor.departmentOverview') : draft.target ? t('textEditor.employeeProfile') : t('textEditor.companyProfile'));

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="company-editor-title"
      className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-6">
      <GlassSurface variant="sheet" className="w-full max-w-[480px] p-6">
        <h2 id="company-editor-title" className="font-display text-[17px] font-semibold">{t(draft.rename ? 'textEditor.titleCorrect' : 'textEditor.titleEdit', { label })}</h2>
        <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>{draft.name}
          {draft.target?.entity_type === 'employee' && t('textEditor.noPermissionChange')}</p>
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
              <label htmlFor="company-editor-name" className="mb-1 block text-[12px] font-medium">{draft.rename ? label : t('textEditor.companyName')}</label>
              <input id="company-editor-name" required value={name} autoComplete="off"
                disabled={locked || refreshRequired || !available} onChange={(event) => setName(event.currentTarget.value)}
                className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60" />
            </div>
          )}
          {!draft.rename && (
            <div>
              <label htmlFor="company-editor-overview" className="mb-1 block text-[12px] font-medium">{draft.target ? label : t('textEditor.companyOverview')}</label>
              <textarea id="company-editor-overview" rows={4} value={body}
                disabled={locked || refreshRequired || !available} onChange={(event) => setBody(event.currentTarget.value)}
                className="apple-input w-full resize-y px-3 py-2 text-[13px] disabled:opacity-60" />
            </div>
          )}
          {refreshRequired ? (
            <p role="alert" className="text-[12px]" style={{ color: 'var(--state-danger)' }}>
              {t('textEditor.conflictMessage')}
            </p>
          ) : !available ? (
            <p role="status" className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {t('textEditor.unavailableMessage')}
            </p>
          ) : error || !isNameValid && name.length > 0 ? (
            <p role="alert" className="text-[12px]" style={{ color: 'var(--state-danger)' }}>
              {error ?? t('textEditor.invalidName')}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>{t('common.close')}</GlassButton>
            {refreshRequired ? (
              <GlassButton type="button" variant="prominent" onClick={() => {
                void refresh().then(onClose);
              }}>{t('textEditor.reload')}</GlassButton>
            ) : (
              <GlassButton type="submit" variant="prominent" disabled={!canSave}>
                {save.isPending ? t('common.saving') : locked ? t('common.retryOriginal') : t('common.save')}
              </GlassButton>
            )}
          </div>
        </form>
      </GlassSurface>
    </div>
  );
}

const EmployeeListButton: React.FC<{
  tenantId: string;
  employee: EmployeeProfileSummary;
  description?: string;
  selected: boolean;
  onClick: () => void;
}> = ({ tenantId, employee, description, selected, onClick }) => {
  const { t } = useTranslation('organization');
  const status = deriveAgentPanelStatus(employee.activity);

  return (
    <button
      type="button"
      data-employee-id={employee.employeeId}
      aria-current={selected ? 'true' : undefined}
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
      style={{
        backgroundColor: selected ? 'var(--canvas-surface-elevated)' : 'transparent',
      }}
    >
      <CatAvatar
        tenantId={tenantId}
        role={employee.role}
        employeeId={employee.employeeId}
        activity={employee.activity}
        mode="icon"
        size={30}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px] font-medium">
          <span className="truncate">{employee.displayName}</span>
          {employee.employmentStatus !== 'active' && (
            <span className="text-[11px]" style={{ color: 'var(--state-danger)' }}>
              {t(employee.employmentStatus === 'revoked' ? 'page.revoked' : 'page.inactive')}
            </span>
          )}
        </div>
        <div className="truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
          {description ?? formatRoleLabel(employee.role)}
        </div>
      </div>
      {employee.employmentStatus === 'active' && <AgentStatusMark status={status} />}
    </button>
  );
};
