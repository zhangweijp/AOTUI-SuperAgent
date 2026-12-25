import { useState, type ReactNode } from 'react';
import { GlassButton } from '../../components/glass';
import type { ModelProfileSummary, OrganizationEmployee, OrganizationPosition, OrganizationRoleKind,
  OrganizationSnapshot, OrganizationUnit } from '../../contracts/api';
import { DepartmentPolicy } from './DepartmentPolicy';
import { AppRequestsPanel } from './AppRequestsPanel';
import { OrganizationStaffingDialog, type OrganizationStaffingTarget } from './OrganizationStaffingDialog';
import { PositionEquipmentDialog } from './PositionEquipmentDialog';
import { ChangePositionRoleDialog, RoleKindDialog } from './RoleKindDialog';
import { UnitCharterDialog } from './UnitCharterDialog';
import { UnitHandoffDialog } from './UnitHandoffDialog';
import { useTranslation } from '../../i18n/react';

type OrganizationStructure = {
  staffingModels?: OrganizationSnapshot['tenant']['staffingModels'];
  delegation?: OrganizationSnapshot['delegation'];
  root: OrganizationUnit;
  units: OrganizationUnit[];
  positions: OrganizationPosition[];
  employees: OrganizationEmployee[];
  roles: OrganizationRoleKind[];
};

export function organizationStructure(snapshot: OrganizationSnapshot | undefined): OrganizationStructure | undefined {
  if (!snapshot?.supportsV20Organization || !snapshot.orgUnits || !snapshot.positions || !snapshot.employees || !snapshot.roleKinds) return;
  const root = snapshot.orgUnits.find(unit => unit.active && unit.parentId === null);
  if (!root) return;
  return { root, staffingModels: snapshot.tenant.staffingModels, delegation: snapshot.delegation, units: snapshot.orgUnits, positions: snapshot.positions, employees: snapshot.employees, roles: snapshot.roleKinds };
}

export function OrganizationTree({ structure, selectedUnitId, onSelectUnit, renderEmployee }: {
  structure: OrganizationStructure;
  selectedUnitId?: string;
  onSelectUnit(unit: OrganizationUnit): void;
  renderEmployee(employee: OrganizationEmployee): ReactNode;
}) {
  const { t } = useTranslation('organization');
  const branches = new Map<string, OrganizationUnit[]>();
  const staff = new Map<string, OrganizationEmployee[]>();
  for (const unit of structure.units) {
    if (unit.parentId === null) continue;
    const children = branches.get(unit.parentId) ?? [];
    children.push(unit);
    branches.set(unit.parentId, children);
  }
  for (const employee of structure.employees) {
    const members = staff.get(employee.unitId) ?? [];
    members.push(employee);
    staff.set(employee.unitId, members);
  }

  function branch(unit: OrganizationUnit, ancestors: ReadonlySet<string>): ReactNode {
    if (ancestors.has(unit.unitId)) return null;
    const visited = new Set(ancestors).add(unit.unitId);
    const members = staff.get(unit.unitId) ?? [];
    const children = branches.get(unit.unitId) ?? [];
    const selected = selectedUnitId === unit.unitId;
    return <li key={unit.unitId} data-unit-id={unit.unitId} className="space-y-1">
      <button type="button" aria-current={selected ? 'true' : undefined} title={unit.name}
        className="w-full truncate rounded-lg px-2.5 py-1.5 text-left text-[12px] font-semibold hover:bg-[var(--canvas-row-hover)]"
        style={{ backgroundColor: selected ? 'var(--canvas-row-selected)' : undefined }} onClick={() => onSelectUnit(unit)}>
        {unit.parentId === null ? t('common.companyRoot') : unit.name}
      </button>
      {members.length > 0 && <ul aria-label={t('v20.unitMembersAria', { name: unit.name })} className="space-y-0.5">
        {members.map(employee => <li key={employee.employeeId}>{renderEmployee(employee)}</li>)}
      </ul>}
      {children.length > 0 && <ul className="ml-2 space-y-2 border-l border-[var(--canvas-hairline)] pl-2">
        {children.map(child => branch(child, visited))}
      </ul>}
    </li>;
  }

  return <nav aria-label={t('v20.treeAria')}><ul>{branch(structure.root, new Set())}</ul></nav>;
}

type EditTarget =
  | { kind: 'staffing'; target: OrganizationStaffingTarget }
  | { kind: 'role'; roleKindId?: string }
  | { kind: 'position-role'; positionId: string }
  | { kind: 'position'; positionId: string; section: 'apps' | 'brief' }
  | { kind: 'charter' }
  | { kind: 'handoff' };

export function OrganizationUnitPanel({ tenantId, unit, structure, modelProfiles, canStaff, canChangeOrganization,
  canEditRoles, canEditBrief, canEditCharters, onSelectEmployee, onEditOverview }: {
  tenantId: string;
  unit: OrganizationUnit;
  structure: OrganizationStructure;
  modelProfiles: ModelProfileSummary[];
  canStaff: boolean;
  canChangeOrganization: boolean;
  canEditRoles: boolean;
  canEditBrief: boolean;
  canEditCharters: boolean;
  onSelectEmployee(employeeId: string): void;
  onEditOverview?(): void;
}) {
  const { t } = useTranslation('organization');
  const [edit, setEdit] = useState<EditTarget>();
  const close = () => setEdit(undefined);
  const root = unit.parentId === null;
  const head = structure.employees.find(employee => employee.active && employee.employeeId === unit.headEmployeeId);
  const roles = new Map(structure.roles.map(role => [role.roleKindId, role]));
  const positions = structure.positions.filter(position => position.unitId === unit.unitId);
  const editingPosition = edit && 'positionId' in edit ? positions.find(position => position.positionId === edit.positionId) : undefined;
  return <div className="mx-auto max-w-[740px] space-y-6">
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-[var(--text-secondary)]">{root ? t('v20.companyHead') : t('v20.unitHead')}</span>
        {head && <GlassButton size="sm" variant="ghost" onClick={() => onSelectEmployee(head.employeeId)}>{head.displayName}</GlassButton>}
      </div>
      {unit.active && unit.headReady===false && <p role="status">{t('v20.headPreparing', { issue: unit.recoveryIssue ?? '' })}</p>}
      {unit.active && unit.acceptingWork===false && <p role="status">{t('v20.pausedNewWork')}</p>}
      {unit.overview && <p className="whitespace-pre-wrap break-words text-sm">{unit.overview}</p>}
      {unit.charterBody && !root && <p className="whitespace-pre-wrap break-words text-sm">{unit.charterBody}</p>}
      <div className="flex flex-wrap gap-2">
        {canStaff && unit.active && unit.headReady!==false && unit.acceptingWork!==false && <>
          <GlassButton size="sm" variant="subtle" onClick={() => setEdit({
            kind: 'staffing', target: { kind: 'unit', parentUnitId: unit.unitId, parentName: unit.name },
          })}>{t('v20.newDepartment')}</GlassButton>
          <GlassButton size="sm" variant="subtle" onClick={() => setEdit({
            kind: 'staffing', target: { kind: 'employee', unitId: unit.unitId, unitName: unit.name },
          })}>{t('v20.addEmployee')}</GlassButton>
        </>}
        {canEditCharters && !root && unit.active && <GlassButton size="sm" variant="subtle"
          onClick={() => setEdit({ kind: 'charter' })}>{t('v20.unitCharter')}</GlassButton>}
        {onEditOverview && <GlassButton size="sm" variant="ghost" onClick={onEditOverview}>{t('v20.editOverview')}</GlassButton>}
        {canChangeOrganization && unit.active && <GlassButton size="sm" variant="subtle"
          onClick={() => setEdit({ kind: 'handoff' })}>{t('v20.headHandoff')}</GlassButton>}
      </div>
    </section>
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{t('v20.positionsTitle')}</h3>
      <ul className="apple-grouped-list-subtle divide-y divide-current/15">
        {positions.map(position => <li key={position.positionId} data-position-id={position.positionId} className="space-y-2 p-3 text-sm">
          <div>
            <p className="font-medium">{position.name}</p>
            <p className="text-[12px] text-[var(--text-secondary)]">{roles.get(position.roleKindId)?.name}
              {position.apps.length > 0 && ` · ${position.apps.map(app => app === 'office' ? 'Office' : app === 'memory' ? 'Memory' : app).join(t('common.listSeparator'))}`}
            </p>
          </div>
          {position.active && <div className="flex flex-wrap gap-1">
            {canEditRoles && <GlassButton size="sm" variant="ghost"
              onClick={() => setEdit({ kind: 'position-role', positionId: position.positionId })}>{t('v20.changeRoleKind')}</GlassButton>}
            {canEditBrief && <GlassButton size="sm" variant="ghost"
              onClick={() => setEdit({ kind: 'position', positionId: position.positionId, section: 'brief' })}>{t('v20.editPositionBrief')}</GlassButton>}
            {canChangeOrganization && <GlassButton size="sm" variant="ghost" onClick={() => setEdit({ kind: 'position', positionId: position.positionId, section: 'apps' })}>{t('v20.positionApps')}</GlassButton>}
          </div>}
        </li>)}
      </ul>
    </section>
    {root && <section className="space-y-2">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t('v20.sharedRoleKinds')}</h3>
        {canEditRoles && <GlassButton variant="subtle" size="sm" onClick={() => setEdit({ kind: 'role' })}>{t('v20.newRoleKind')}</GlassButton>}
      </header>
      <ul className="apple-grouped-list-subtle divide-y divide-current/15">
        {structure.roles.filter(role => role.active).map(role => <li key={role.roleKindId} className="flex items-center justify-between gap-2 p-3 text-sm">
          <p>{role.name} <span className="text-[12px] text-[var(--text-secondary)]">{t('common.versionLabel', { version: role.currentVersion })}</span></p>
          {canEditRoles && <GlassButton variant="ghost" size="sm"
            onClick={() => setEdit({ kind: 'role', roleKindId: role.roleKindId })}>{t('v20.editRoleKind')}</GlassButton>}
        </li>)}
      </ul>
    </section>}
    {root && canStaff && structure.delegation && <DepartmentPolicy
      key={[tenantId, structure.delegation.employeeId, structure.delegation.controlRevision].join('/')}
      tenantId={tenantId} settings={structure.delegation} units={structure.units} models={modelProfiles} rootId={structure.root.unitId} />}
    {root && canChangeOrganization && <AppRequestsPanel key={tenantId} tenantId={tenantId} employees={structure.employees} />}
    {edit?.kind === 'staffing' && <OrganizationStaffingDialog tenantId={tenantId} target={edit.target} positions={structure.positions}
      chiefCoverage={structure.delegation && !!structure.delegation.policy?.hireUnderParentIds?.includes(unit.unitId)}
      defaultProfileId={structure.staffingModels?.[edit.target.kind === 'unit' ? 'router' : 'executor']}
      roles={structure.roles} modelProfiles={modelProfiles} onStaffed={receipt => onSelectEmployee(receipt.employeeId)} onClose={close} />}
    {edit?.kind === 'role' && (edit.roleKindId === undefined || roles.has(edit.roleKindId)) &&
      <RoleKindDialog tenantId={tenantId} role={edit.roleKindId ? roles.get(edit.roleKindId) : undefined} onClose={close} />}
    {edit?.kind === 'position-role' && editingPosition && <ChangePositionRoleDialog tenantId={tenantId} position={editingPosition}
      roles={structure.roles} onClose={close} />}
    {edit?.kind === 'position' && editingPosition && <PositionEquipmentDialog tenantId={tenantId} section={edit.section}
      position={editingPosition} onClose={close} />}
    {edit?.kind === 'charter' && <UnitCharterDialog tenantId={tenantId} unitId={unit.unitId} name={unit.name} onClose={close} />}
    {edit?.kind === 'handoff' && canChangeOrganization && <UnitHandoffDialog tenantId={tenantId} unit={unit}
      units={structure.units} employees={structure.employees} onClose={close} />}
  </div>;
}
