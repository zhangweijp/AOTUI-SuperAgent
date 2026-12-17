export const scriptedCompanyNames = { companyHead: 'Chief', orgDesignHead: 'Router', generalExecutor: 'Executor' };

export async function createReviewDepartment(request, { operationKey, name, headName, modelProfileId, apps }) {
  return request('organization/departments', {
    operationKey, name, headName, modelProfileId, charterBody: 'Review the authorized synthetic records.',
    positionName: 'Review lead', positionBrief: 'Review the evidence and independently verify the result.',
    ...(apps && { apps }),
  });
}

export async function addReviewer(request, { operationKey, unitId, name, modelProfileId, apps }) {
  return request('organization/employees', {
    operationKey, unitId, name, modelProfileId, positionName: 'Evidence reviewer',
    positionBrief: 'Verify the approved records and state the evidence for each conclusion.',
    ...(apps && { apps }),
  });
}
