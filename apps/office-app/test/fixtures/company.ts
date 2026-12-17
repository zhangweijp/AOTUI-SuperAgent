import type { ProvisionTenantInput } from '../../src/contracts.js';

type Employee = ProvisionTenantInput['employees']['companyHead'];

export function initialCompany(
  tenant: ProvisionTenantInput['tenant'],
  companyHead: Employee,
  orgDesignHead: Employee,
  generalExecutor: Employee,
  options: { operationKey?: string; designUnitId?: string; rapidUnitId?: string; designName?: string; designOverview?: string } = {},
): ProvisionTenantInput {
  return {
    operationKey: options.operationKey ?? 'provision',
    tenant,
    units: {
      root: { unitId: 'root' },
      orgDesign: { unitId: options.designUnitId ?? 'design', name: options.designName, overview: options.designOverview },
      rapidResponse: { unitId: options.rapidUnitId ?? 'rapid' },
    },
    roleKinds: {
      chiefRouter: { roleKindId: 'chief-role' },
      departmentRouter: { roleKindId: 'router-role' },
      executor: { roleKindId: 'executor-role' },
    },
    positions: {
      companyHead: { positionId: 'head-position' },
      orgDesignHead: { positionId: 'design-position' },
      generalExecutor: { positionId: 'rapid-position' },
    },
    employees: { companyHead, orgDesignHead, generalExecutor },
  };
}
