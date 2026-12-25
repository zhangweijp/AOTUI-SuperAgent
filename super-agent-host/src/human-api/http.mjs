import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { runWithOfficeLocale } from '@aotui/office-app/service';
import { localizedApiError, parseAcceptLanguage, runWithLocale, setDefaultLocale, tHost } from '../i18n/index.mjs';

const statusCodes = {
  MODEL_LIST_AUTH:422, MODEL_LIST_LIMIT:429, MODEL_LIST_UNAVAILABLE:502, MODEL_LIST_UNSUPPORTED:422, VALIDATION_ERROR:400, FORBIDDEN:403, NOT_FOUND:404, CONFLICT:409, REVISION_CONFLICT:409,
  IDEMPOTENCY_CONFLICT:409, OPERATION_KEY_CONFLICT:409, PROVISIONING_CONFLICT:409, CLEANUP_SEPARATION_VIOLATION:409,
  CLEANUP_EVIDENCE_REQUIRED:409, HOST_UNAVAILABLE:503, STORAGE_UNAVAILABLE:503, CREDENTIAL_UNAVAILABLE:503 };
const domainErrors = { HOST_INVALID_INPUT:'VALIDATION_ERROR', INVALID_INPUT:'VALIDATION_ERROR', INVALID_ORGANIZATION:'VALIDATION_ERROR',
  HOST_CONFLICT:'CONFLICT', MODEL_SWITCH_UNVERIFIED:'CONFLICT', INSTALLATION_UNAVAILABLE:'FORBIDDEN', HOST_FORBIDDEN:'FORBIDDEN', HOST_NOT_FOUND:'NOT_FOUND', HOST_STORAGE_UNAVAILABLE:'STORAGE_UNAVAILABLE',
  HOST_SEALED:'HOST_UNAVAILABLE', OFFICE_WORKER_FAILED:'STORAGE_UNAVAILABLE', OFFICE_CLOSED:'HOST_UNAVAILABLE',
  HOST_RESTRICTION_UNVERIFIED:'HOST_UNAVAILABLE',
  OFFICE_STORAGE_BUSY:'STORAGE_UNAVAILABLE', OFFICE_STORAGE_ERROR:'STORAGE_UNAVAILABLE',
  CLEANUP_SEPARATION:'CLEANUP_SEPARATION_VIOLATION', CLEANUP_REPORT_REQUIRED:'CLEANUP_EVIDENCE_REQUIRED',
  CLEANUP_GRANT_EXISTS:'CONFLICT', CLEANUP_ACTION_UNAVAILABLE:'CONFLICT', TASK_ACTION_UNAVAILABLE:'CONFLICT',
  INVALID_OBSERVATION:'VALIDATION_ERROR', ALREADY_DELIVERED:'CONFLICT', TASK_CLOSED:'CONFLICT',
  INVALID_CURSOR:'VALIDATION_ERROR', INSUFFICIENT_PERMISSION:'FORBIDDEN', OFFICE_WORKER_EXITED:'STORAGE_UNAVAILABLE',
  RESOURCE_DRAIN_UNCONFIRMED:'CONFLICT',
  OFFICE_POSITION_UNAVAILABLE:'CONFLICT', OFFICE_SCHEMA_VERSION:'CONFLICT', OFFICE_SPACE_IDENTITY:'CONFLICT',
  OFFICE_SPACE_INVALID:'CONFLICT', TENANT_ALREADY_EXISTS:'CONFLICT', AGENT_ALREADY_BOUND:'CONFLICT',
  HOST_SCHEMA_MISMATCH:'CONFLICT', HOST_SPACE_IDENTITY:'CONFLICT' };
export function apiError(code, message, messageKey, messageParams) {
  const err = Object.assign(new Error(message), { code });
  if (messageKey) err.messageKey = messageKey;
  if (messageParams) err.messageParams = messageParams;
  return err;
}

async function readBody(req, action) {
  const type = req.headers['content-type'] ?? '';
  const multipart = action === 'chiefSend' && /^multipart\/form-data;/i.test(type);
  if (!multipart && !type.toLowerCase().startsWith('application/json')) throw localizedApiError('VALIDATION_ERROR', 'http.expectedJson');
  const maxBytes = multipart ? 32 * 1024 * 1024 + 256 * 1024 : 256 * 1024;
  const chunks = []; let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw localizedApiError('VALIDATION_ERROR', multipart ? 'http.filesTooLarge' : 'http.bodyTooLarge');
    chunks.push(chunk);
  }
  let value;
  if (multipart) {
    let form;
    try {
      form = await new Response(Buffer.concat(chunks),{headers:{'content-type':type}}).formData();
      value = JSON.parse(form.get('message'));
      value.files = form.getAll('file');
    } catch { throw localizedApiError('VALIDATION_ERROR', 'http.invalidFileMessage'); }
    if (value.files.reduce((size,file) => size + file.size,0) > 32 * 1024 * 1024)
      throw localizedApiError('VALIDATION_ERROR', 'http.filesTooLarge');
  } else {
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw localizedApiError('VALIDATION_ERROR', 'http.invalidJson'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.operationKey !== 'string' || value.operationKey.trim() !== value.operationKey || !value.operationKey.length || /[\x00-\x1f\x7f]/.test(value.operationKey) || value.operationKey.length > 200) {
    throw localizedApiError('VALIDATION_ERROR', 'http.missingOperationKey');
  }
  return value;
}

const routes = [
  ['GET','system/web-settings','webSettings'],['POST','system/web-settings','updateWebSettings'],
  ['GET','system/runtime-settings','getRuntimeSettings'],['POST','system/runtime-settings','saveRuntimeSettings'],
  ['GET','system/bootstrap-status','bootstrap'], ['POST','system/model-profiles','modelProfile'],
  ['POST','system/model-profiles/:profileId/delete','deleteModelProfile'],
  ['GET','system/model-catalog/:routeId','catalogModels'],
  ['POST','system/model-profiles/discover','discoverModels'],
  ['POST','companies','createCompany'], ['GET','companies/provisioning/:operationKey','provisioning'],
  ['GET','tenants/:tenantId/slack','slackStatus'], ['POST','tenants/:tenantId/slack','slackChange'],
  ['GET','tenants/:tenantId/telegram','telegramStatus'], ['POST','tenants/:tenantId/telegram','telegramChange'],
  ['GET','tenants/:tenantId/feishu','feishuStatus'], ['POST','tenants/:tenantId/feishu','feishuChange'],
  ['GET','tenants/:tenantId/overview','overview'], ['GET','tenants/:tenantId/chief/messages','chiefList'],
  ['POST','tenants/:tenantId/chief/messages','chiefSend'], ['GET','tenants/:tenantId/conversations','conversations'],
  ['GET','tenants/:tenantId/conversations/:conversationId/audit-messages','auditMessages'],
  ['GET','tenants/:tenantId/tasks','tasks'], ['GET','tenants/:tenantId/tasks/:taskId','task'],
  ['POST','tenants/:tenantId/tasks/:taskId/review','reviewHumanTask'],
  ['POST','tenants/:tenantId/tasks/:taskId/cleanup-grants','grantCleanup'],
  ['POST','tenants/:tenantId/tasks/:taskId/cleanup-grants/:grantId/revoke','revokeCleanup'],
  ['POST','tenants/:tenantId/tasks/:taskId/human-verifications','verifyCleanup'],
  ['POST','tenants/:tenantId/tasks/:taskId/cleanup-actions','actCleanup'],
  ['GET','tenants/:tenantId/organization','organization'], ['GET','tenants/:tenantId/organization/employees/:employeeId','employee'],
  ['GET','tenants/:tenantId/organization/employees/:employeeId/activities','employeeActivities'],
  ['GET','tenants/:tenantId/organization/employees/:employeeId/schedule','employeeSchedule'],
  ['GET','tenants/:tenantId/organization/units/:unitId/charter','readUnitCharter'],
  ['POST','tenants/:tenantId/organization/units/:unitId/charter','changeUnitCharter'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/initial-model','setInitialEmployeeModel'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/model-switch','requestModelSwitch'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/personality','setAgentPersonality'],
  ['POST','tenants/:tenantId/organization/role-kinds','createRoleKind'],
  ['POST','tenants/:tenantId/organization/role-kinds/:roleKindId','publishRoleKindVersion'],
  ['POST','tenants/:tenantId/organization/role-kinds/:roleKindId/deactivate','deactivateRoleKind'],
  ['POST','tenants/:tenantId/organization/positions/:positionId/role-kind','changePositionRoleKind'],
  ['POST','tenants/:tenantId/organization/positions/:positionId/brief','publishPositionBrief'],
  ['POST','tenants/:tenantId/organization/positions/:positionId/apps','updatePositionApps'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/position-transfer','transferEmployeePosition'],
  ['GET','tenants/:tenantId/organization/employees/:employeeId/staffing-authorization','readStaffingPolicy'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/staffing-authorization','configureStaffingPolicy'],
  ['GET','tenants/:tenantId/organization/staffing-results','listStaffingResults'],
  ['GET','tenants/:tenantId/organization/staffing-results/:operationId','readStaffingResult'],
  ['POST','tenants/:tenantId/organization/staffing-results/:operationId/resume','resumeStaffing'],
  ['GET','tenants/:tenantId/organization/unit-handoffs','listUnitHandoffs'],
  ['POST','tenants/:tenantId/organization/unit-handoffs','initiateUnitHandoff'],
  ['GET','tenants/:tenantId/organization/unit-handoffs/:handoffId','readUnitHandoff'],
  ['POST','tenants/:tenantId/organization/unit-handoffs/:handoffId/apply','applyUnitHandoff'],
  ['POST','tenants/:tenantId/organization/unit-handoffs/:handoffId/cancel','cancelUnitHandoff'],
  ['GET','tenants/:tenantId/organization/app-requests','listAppRequests'],
  ['POST','tenants/:tenantId/organization/app-requests/:requestId/decision','decideAppRequest'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/model-cutover','stageModelCutover'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/model-cutover/restore','restoreModelCutover'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/model-cutover/validate','validateModelCutover'],
  ['GET','tenants/:tenantId/organization/employees/:employeeId/model-cutover/handoff/source/:taskId','modelHandoffSource'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/model-cutover/handoff/preview','previewModelHandoff'],
  ['POST','tenants/:tenantId/organization/employees/:employeeId/model-cutover/handoff','submitModelHandoff'],
  ['GET','tenants/:tenantId/organization/published-knowledge','listOwnerPublishedKnowledge'],
  ['GET','tenants/:tenantId/organization/published-knowledge/:knowledgeId','readOwnerPublishedKnowledge'],
  ['POST','tenants/:tenantId/organization/published-knowledge/:knowledgeId/company-release','publishCompanyKnowledge'],
  ['POST','tenants/:tenantId/organization/company','editCompany'], ['POST','tenants/:tenantId/organization/text','editOrganizationText'],
  ['POST','tenants/:tenantId/organization/names','renameOrganization'],
  ['POST','tenants/:tenantId/organization/employees','addExecutor'], ['POST','tenants/:tenantId/organization/departments','createDepartment'],
  ['GET','tenants/:tenantId/governance/host','governance'], ['POST','tenants/:tenantId/governance/host/actions','control'],
  ['GET','tenants/:tenantId/governance/watchdog','watchdog'], ['GET','tenants/:tenantId/events','events'],
].map(([method, path, action]) => ({ method, parts:path.split('/'), action }));

function match(method, pathname) {
  if (!pathname.startsWith('/api/v1/')) throw localizedApiError('NOT_FOUND', 'http.routeNotFound');
  let parts;
  try { parts = pathname.slice(8).split('/').map(decodeURIComponent); } catch { throw localizedApiError('VALIDATION_ERROR', 'http.invalidPath'); }
  for (const { method: verb, parts: template, action } of routes) {
    if (verb !== method || parts.length !== template.length) continue;
    const params = {};
    if (template.every((part, i) => {
      if (!part.startsWith(':')) return part === parts[i];
      if (!parts[i] || parts[i].length > 200 || /[\/\\\x00-\x1f]/.test(parts[i])) return false;
      params[part.slice(1)] = parts[i]; return true;
    })) return { action, params };
  }
  throw localizedApiError('NOT_FOUND', 'http.routeNotFound');
}

export async function listenHumanApi({ api, events, port = 0, allowedOrigins = [] }) {
  const token = randomBytes(32).toString('hex');
  const privateToken = Buffer.from(token);
  const trustedOrigins = new Set(['null', ...allowedOrigins]);
  const server = createServer(async (req, res) => {
    const requestedLocale = parseAcceptLanguage(req.headers['accept-language']);
    await runWithLocale(requestedLocale ?? undefined, () => runWithOfficeLocale(requestedLocale ?? undefined, async () => {
      try {
        const bind = server.address();
        if (!bind || req.headers.host !== `127.0.0.1:${bind.port}`) throw localizedApiError('FORBIDDEN', 'http.invalidHost');
        const origin = req.headers.origin;
        if (origin) {
          if (!trustedOrigins.has(origin)) throw localizedApiError('FORBIDDEN', 'http.untrustedOrigin');
          res.setHeader('access-control-allow-origin', origin); res.setHeader('vary','Origin');
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { 'access-control-allow-methods':'GET, POST, OPTIONS', 'access-control-allow-headers':'Content-Type, X-AOTUI-Local-Token, Last-Event-ID, Accept-Language' }); res.end(); return;
        }
        const supplied = Buffer.from(String(req.headers['x-aotui-local-token'] ?? ''));
        if (supplied.length !== privateToken.length || !timingSafeEqual(supplied, privateToken)) throw localizedApiError('FORBIDDEN', 'http.sessionRequired');
        if (requestedLocale) setDefaultLocale(requestedLocale);
        const url = new URL(req.url, 'http://127.0.0.1');
        const { action, params } = match(req.method, url.pathname);
        if (params.tenantId) await api.authorizeTenant(params.tenantId);
        if (action === 'events') { events.subscribe(params.tenantId, req.headers['last-event-id'], res); return; }
        const body = req.method === 'POST' ? await readBody(req, action) : undefined;
        const result = await api[action](params, Object.fromEntries(url.searchParams), body);
        const status = action === 'createCompany' && result.status !== 'ready' ? 202 : 200;
        res.writeHead(status, { 'content-type':'application/json; charset=utf-8','cache-control':'no-store' }); res.end(JSON.stringify(result));
      } catch (error) {
        const publicCode = error?.publicCode ?? error?.code;
        const code = Object.hasOwn(statusCodes,publicCode) ? publicCode : domainErrors[publicCode] ?? 'INTERNAL_ERROR';
        const message = code === 'INTERNAL_ERROR' ? tHost('http.internalError') : error.message;
        const payload = {
          code: code === 'OPERATION_KEY_CONFLICT' ? 'IDEMPOTENCY_CONFLICT' : code,
          message,
          ...(code !== 'INTERNAL_ERROR' && typeof error?.messageKey === 'string' ? { messageKey: error.messageKey } : {}),
          ...(code !== 'INTERNAL_ERROR' && error?.messageParams && typeof error.messageParams === 'object' ? { messageParams: error.messageParams } : {}),
        };
        if (!res.headersSent) res.writeHead(statusCodes[code] ?? 500, { 'content-type':'application/json; charset=utf-8','cache-control':'no-store' });
        res.end(JSON.stringify({ error: payload }));
      }
    }));
  });
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(port,'127.0.0.1',resolve); });
  const apiUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  return { apiUrl, token, close: async () => { events.close(); await new Promise((resolve,reject) => server.close(error => error ? reject(error) : resolve())); } };
}
