import type { TaskDetailResponse } from '../../contracts/api';

export type ExecutorTransferTarget = {
  tenantId: string;
  employeeId: string;
  source?: { departmentId: string; routerId: string; chiefId: string; employeeName: string; employeeRevision: number };
};

export function approvedTransferResult(
  detail: TaskDetailResponse,
  source: NonNullable<ExecutorTransferTarget['source']>,
  employeeId: string,
  departmentId: string,
) {
  const row = detail.task;
  if (row.status !== 'accepted' || row.level !== 'root' || row.parentId !== null || row.internalOnly !== true ||
      row.assignee.employeeId !== source.routerId || row.reviewer.employeeId !== source.chiefId ||
      !Number.isSafeInteger(row.revision) || row.revision < 1) return;
  const accepted = detail.reviewsAndChanges.find(change => change.kind === 'accept' &&
    change.actor.employeeId === source.chiefId && change.taskRevision === row.revision && change.reqVersion === row.currentReqVersion);
  const submission = detail.submissions.find(item => accepted && item.submissionId === row.latestSubmissionId &&
    item.subVersion === accepted.subVersion && item.reqVersion === row.currentReqVersion && item.submitter.employeeId === source.routerId);
  if (submission?.evidenceLinks.includes('office://employees/' + encodeURIComponent(employeeId)) &&
      submission.evidenceLinks.includes('office://departments/' + encodeURIComponent(departmentId))) return submission;
}
