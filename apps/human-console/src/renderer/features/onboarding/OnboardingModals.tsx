import React, { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, CheckCircle2, KeyRound, RefreshCw, ShieldCheck, X } from 'lucide-react';
import type {
  CompanyProvisioningResult,
  ModelProfileSummary,
  ProvisioningStage,
} from '../../contracts/api';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore, type PendingProvisioningDraft } from '../../stores/ui-preferences';
import { GlassButton, GlassSurface, SegmentedControl } from '../../components/glass';

// ============================================================================
// 1) 首启第一公里：配置模型与受保护密钥（显式 baseURL，保存后零明文回读）
// ============================================================================

export const ModelProfileModal: React.FC<{
  open: boolean;
  mandatory?: boolean;
  existingProfiles: ModelProfileSummary[];
  onClose: () => void;
}> = ({ open, mandatory = false, existingProfiles, onClose }) => {
  const { client } = useAppRuntime();
  const queryClient = useQueryClient();

  const [preset, setPreset] = useState<'openrouter' | 'openai'>('openrouter');
  const [label, setLabel] = useState('OpenRouter 工具模型');
  const [providerId, setProviderId] = useState('openrouter');
  const [modelId, setModelId] = useState('');
  const [baseURL, setBaseURL] = useState('https://openrouter.ai/api/v1');
  const [apiKey, setApiKey] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedExample, setCopiedExample] = useState(false);
  const saveKey = useRef<string | null>(null);

  const OPENROUTER_VERIFIED_EXAMPLE = 'nvidia/nemotron-3-ultra-550b-a55b:free';

  const resetSaveKey = () => {
    saveKey.current = null;
  };
  const discardCredential = () => {
    resetSaveKey();
    setApiKey('');
    setErrorMsg(null);
  };
  const closeForm = () => {
    discardCredential();
    onClose();
  };

  const mutation = useMutation({
    mutationFn: async (operationKey: string) => {
      if (!client) throw new Error('本地后台服务尚未连接。');
      return client.upsertModelProfile({
        operationKey,
        label: label.trim() || `${providerId.trim()} · ${modelId.trim()}`,
        providerId: providerId.trim(),
        modelId: modelId.trim(),
        baseURL: baseURL.trim(),
        apiKey: apiKey.trim(),
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
      closeForm();
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : '保存模型配置失败，请检查输入项。');
    },
  });

  if (!open) return null;

  const handlePresetChange = (next: 'openrouter' | 'openai') => {
    discardCredential();
    setPreset(next);
    if (next === 'openrouter') {
      setLabel('OpenRouter 工具模型');
      setProviderId('openrouter');
      setBaseURL('https://openrouter.ai/api/v1');
      setModelId('');
    } else {
      setLabel('OpenAI 官方模型');
      setProviderId('openai');
      setBaseURL('https://api.openai.com/v1');
      setModelId('');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="model-profile-dialog-title"
      className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-6"
    >
      <GlassSurface variant="sheet" className="w-full max-w-[548px] p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border"
              style={{
                backgroundColor: 'var(--cta-bg)',
                borderColor: 'var(--canvas-hairline-strong)',
                color: 'var(--cta-fg)',
              }}
            >
              <KeyRound className="h-[18px] w-[18px]" strokeWidth={1.85} aria-hidden="true" />
            </div>
            <div>
              <h2
                id="model-profile-dialog-title"
                className="font-display text-[17px] font-semibold tracking-[-0.02em]"
              >
                配置模型与本地凭证
              </h2>
              <p className="mt-0.5 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                密钥仅保存于本机受保护存储，不进日志、环境变量或 Agent 上下文。
              </p>
            </div>
          </div>
          {!mandatory && (
            <GlassButton
              variant="ghost"
              size="icon"
              pill={false}
              onClick={closeForm}
              aria-label="关闭模型配置弹窗"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </GlassButton>
          )}
        </div>

        <div className="mt-4">
          <SegmentedControl
            ariaLabel="模型服务预设"
            value={preset}
            onChange={handlePresetChange}
            options={[
              { id: 'openrouter', label: 'OpenRouter 预设' },
              { id: 'openai', label: 'OpenAI 官方预设' },
            ]}
          />
        </div>

        <form
          onChange={resetSaveKey}
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate(saveKey.current ??= createOperationKey());
          }}
          className="mt-4 space-y-3.5"
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="mp-provider" className="block text-[12px] font-medium mb-1">
                Provider ID
              </label>
              <input
                id="mp-provider"
                name="providerId"
                spellCheck={false}
                autoComplete="off"
                required
                value={providerId}
                onChange={(e) => {
                  discardCredential();
                  setProviderId(e.target.value);
                }}
                placeholder="openrouter"
                className="apple-input w-full px-3 py-2 text-[13px]"
              />
            </div>
            <div>
              <label htmlFor="mp-label" className="block text-[12px] font-medium mb-1">
                配置名称
              </label>
              <input
                id="mp-label"
                name="label"
                autoComplete="off"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="例如 OpenRouter 免费模型"
                className="apple-input w-full px-3 py-2 text-[13px]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="mp-model" className="block text-[12px] font-medium mb-1">
              模型标识（Model ID，需明确填写）
            </label>
            <input
              id="mp-model"
              name="modelId"
              spellCheck={false}
              autoComplete="off"
              required
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              placeholder={
                preset === 'openrouter'
                  ? `例如 ${OPENROUTER_VERIFIED_EXAMPLE}`
                  : '例如 gpt-5-mini'
              }
              className="apple-input w-full px-3 py-2 text-[13px] font-mono"
            />
            {preset === 'openrouter' && (
              <div
                className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span className="truncate">
                  已验证示例：<code className="font-mono select-all">{OPENROUTER_VERIFIED_EXAMPLE}</code>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(OPENROUTER_VERIFIED_EXAMPLE);
                      setCopiedExample(true);
                      setTimeout(() => setCopiedExample(false), 1600);
                    }}
                    className="font-medium hover:underline cursor-pointer"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {copiedExample ? '已复制' : '复制'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (modelId === OPENROUTER_VERIFIED_EXAMPLE) return;
                      resetSaveKey();
                      setModelId(OPENROUTER_VERIFIED_EXAMPLE);
                    }}
                    className="font-medium underline underline-offset-2 cursor-pointer"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    填入示例
                  </button>
                </div>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="mp-baseurl" className="block text-[12px] font-medium mb-1">
              接口地址（Base URL）
            </label>
            <input
              id="mp-baseurl"
              name="baseURL"
              type="url"
              spellCheck={false}
              autoComplete="off"
              required
              value={baseURL}
              onChange={(e) => {
                discardCredential();
                setBaseURL(e.target.value);
              }}
              placeholder="https://openrouter.ai/api/v1"
              className="apple-input w-full px-3 py-2 text-[13px] font-mono"
            />
          </div>

          <div>
            <label htmlFor="mp-apikey" className="block text-[12px] font-medium mb-1">
              API Key（更换 Provider 或接口地址后需重新填写）
            </label>
            <input
              id="mp-apikey"
              name="apiKey"
              type="password"
              spellCheck={false}
              autoComplete="off"
              required
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-or-v1-…"
              className="apple-input w-full px-3 py-2 text-[13px] font-mono"
            />
          </div>

          {existingProfiles.length > 0 && (
            <div
              className="rounded-[10px] px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--canvas-surface-grouped)',
                color: 'var(--text-secondary)',
              }}
            >
              已保存 {existingProfiles.length} 份模型配置：{existingProfiles.map((p) => p.label).join('、')}
            </div>
          )}

          {errorMsg && (
            <p role="alert" className="text-[12.5px]" style={{ color: 'var(--state-danger)' }}>
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-between pt-2">
            <span
              className="inline-flex items-center gap-1.5 text-[11.5px]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              仅写入本地回环存储
            </span>
            <div className="flex items-center gap-2">
              {!mandatory && (
                <GlassButton variant="ghost" onClick={closeForm}>
                  取消
                </GlassButton>
              )}
              <GlassButton
                type="submit"
                variant="prominent"
                disabled={mutation.isPending || !apiKey.trim() || !baseURL.trim() || !modelId.trim()}
              >
                {mutation.isPending ? '保存中…' : '保存配置'}
              </GlassButton>
            </div>
          </div>
        </form>
      </GlassSurface>
    </div>
  );
};

// ============================================================================
// 2) 幂等建司与三阶段续建弹窗（GAP-H08）
// ============================================================================

const PROVISIONING_STAGES: { id: ProvisioningStage; label: string }[] = [
  { id: 'tenant_allocated', label: '分配空间' },
  { id: 'host_agents_bound', label: '绑定员工与模型' },
  { id: 'office_ready', label: '初始化 Office' },
];

function stageRank(stage: ProvisioningStage | null): number {
  if (!stage) return -1;
  return PROVISIONING_STAGES.findIndex((s) => s.id === stage);
}

const ROLE_MODEL_CHOICES = [
  ['chief', '公司负责人'],
  ['router', '组织设计负责人'],
  ['executor', '通用执行专员'],
] as const;

export const CreateCompanyModal: React.FC<{
  open: boolean;
  mandatory?: boolean;
  modelProfiles: ModelProfileSummary[];
  supportsRoleModelProfileIds: boolean;
  onClose: () => void;
  onCompanyReady: (tenantId: string) => void;
}> = ({ open, mandatory = false, modelProfiles, supportsRoleModelProfileIds, onClose, onCompanyReady }) => {
  const { client } = useAppRuntime();
  const queryClient = useQueryClient();
  const pendingDraft = useUiStore((s) => s.pendingProvisioningDraft);
  const setPendingDraft = useUiStore((s) => s.setPendingProvisioningDraft);

  const validProfiles = modelProfiles.filter((p) => p.status === 'valid');

  const [name, setName] = useState(pendingDraft?.name ?? '星云财务复核工作室');
  const [overview, setOverview] = useState(
    pendingDraft?.overview ?? '专注票据核验、差额审计与标准化 SOP 交付。',
  );
  const [departmentName, setDepartmentName] = useState(pendingDraft?.departmentName ?? '');
  const [modelProfileId, setModelProfileId] = useState(
    pendingDraft?.modelProfileId ?? validProfiles[0]?.profileId ?? '',
  );
  const [roleModelProfileIds, setRoleModelProfileIds] = useState<NonNullable<PendingProvisioningDraft['roleModelProfileIds']>>({});
  const [chiefName, setChiefName] = useState(pendingDraft?.employeeNames.chief ?? 'Johnny');
  const [routerName, setRouterName] = useState(pendingDraft?.employeeNames.router ?? 'Sofia');
  const [executorName, setExecutorName] = useState(pendingDraft?.employeeNames.executor ?? 'Tom');

  const [provisioning, setProvisioning] = useState<CompanyProvisioningResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async (draft: PendingProvisioningDraft) => {
      if (!client) throw new Error('本地后台服务尚未连接。');
      return client.createCompany(draft);
    },
    onSuccess: (res) => {
      setProvisioning(res);
      setErrorMsg(res.error?.message ?? null);
      if (res.status === 'ready' && res.tenantId) {
        setPendingDraft(null);
        void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
        onCompanyReady(res.tenantId);
        onClose();
      }
    },
    onError: (err) => {
      const message = err instanceof Error ? err.message : '建司请求中断。';
      setErrorMsg(err instanceof ApiClientError && err.code === 'VALIDATION_ERROR'
        ? `${message} 已保留原操作。核查确认未建司后，可放弃草稿重新选择。`
        : `${message} 已保留原操作，可先核查进度再续建。`);
    },
  });

  const checkMutation = useMutation({
    mutationFn: async (operationKey: string) => {
      if (!client) throw new Error('本地后台尚未连接。');
      return client.getCompanyProvisioning(operationKey);
    },
    onSuccess: (res) => {
      setProvisioning(res);
      setErrorMsg(res.error?.message ?? null);
      if (res.status === 'ready' && res.tenantId) {
        setPendingDraft(null);
        void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
        onCompanyReady(res.tenantId);
        onClose();
      }
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : '核查进度失败。');
    },
  });

  if (!open) return null;

  const activeProfileId = pendingDraft?.modelProfileId ?? (modelProfileId || validProfiles[0]?.profileId || '');
  const roleProfiles = pendingDraft ? pendingDraft.roleModelProfileIds : roleModelProfileIds;
  const hasOverrides = Object.keys(roleProfiles ?? {}).length > 0;
  const unsupportedOverrides = hasOverrides && !supportsRoleModelProfileIds;
  const isBusy = createMutation.isPending || checkMutation.isPending;
  const isValidProfile = (id: string) => validProfiles.some((profile) => profile.profileId === id);
  const canSubmit = !unsupportedOverrides && (pendingDraft !== null ||
    (isValidProfile(activeProfileId) && Object.values(roleModelProfileIds).every((id) => id !== undefined && isValidProfile(id)) && Boolean(name.trim())));
  const modelOptions = (selected: string) => (
    <>
      {selected && !isValidProfile(selected) && (
        <option value={selected} disabled>{selected}（当前不可用）</option>
      )}
      {validProfiles.map((p) => (
        <option key={p.profileId} value={p.profileId}>{p.label}（{p.modelId}）</option>
      ))}
    </>
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy || !canSubmit) return;
    const draft: PendingProvisioningDraft = useUiStore.getState().pendingProvisioningDraft ?? {
      operationKey: createOperationKey(),
      name: name.trim(),
      overview: overview.trim(),
      modelProfileId: activeProfileId,
      ...(hasOverrides && { roleModelProfileIds: { ...roleModelProfileIds } }),
      departmentName: departmentName.trim() || undefined,
      employeeNames: {
        chief: chiefName.trim() || 'Johnny',
        router: routerName.trim() || 'Sofia',
        executor: executorName.trim() || 'Tom',
      },
    };
    setPendingDraft(draft);
    createMutation.mutate(draft);
  };

  const currentRank = stageRank(provisioning?.stage ?? null);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-company-dialog-title"
      className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-6"
    >
      <GlassSurface variant="sheet" className="w-full max-w-[540px] max-h-[calc(100dvh_-_3rem)] overflow-y-auto p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border"
              style={{
                backgroundColor: 'var(--cta-bg)',
                borderColor: 'var(--canvas-hairline-strong)',
                color: 'var(--cta-fg)',
              }}
            >
              <Building2 className="h-[18px] w-[18px]" strokeWidth={1.85} aria-hidden="true" />
            </div>
            <div>
              <h2
                id="create-company-dialog-title"
                className="font-display text-[17px] font-semibold tracking-[-0.02em]"
              >
                新建数字公司
              </h2>
              <p className="mt-0.5 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                一步初始化空间、首部门以及 Chief、部门主管与执行专员。
              </p>
            </div>
          </div>
          {!mandatory && (
            <GlassButton
              variant="ghost"
              size="icon"
              pill={false}
              onClick={onClose}
              aria-label="关闭新建公司弹窗"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </GlassButton>
          )}
        </div>

        {(provisioning || pendingDraft) && (
          <div
            className="mt-4 rounded-[12px] border p-3.5"
            style={{
              backgroundColor: 'var(--canvas-surface-grouped)',
              borderColor: 'var(--canvas-hairline)',
            }}
          >
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-medium">
                初始化进度 · <code className="tabular-nums">{(pendingDraft ?? provisioning)?.operationKey.slice(0, 12)}</code>
              </span>
              <span style={{ color: 'var(--text-secondary)' }}>
                {provisioning ? provisioning.status : '可原键续建'}
              </span>
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2">
              {PROVISIONING_STAGES.map((stage, idx) => {
                const done = idx <= currentRank;
                return (
                  <div
                    key={stage.id}
                    className="flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      backgroundColor: done ? 'var(--state-success-bg)' : 'var(--canvas-surface-elevated)',
                      color: done ? 'var(--state-success)' : 'var(--text-secondary)',
                    }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{stage.label}</span>
                  </div>
                );
              })}
            </div>
            {pendingDraft && (
              <div className="mt-3 flex items-center gap-2">
                <GlassButton
                  variant="subtle"
                  size="sm"
                  onClick={() => checkMutation.mutate(pendingDraft.operationKey)}
                  disabled={isBusy}
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  核查进度
                </GlassButton>
                <GlassButton
                  variant="prominent"
                  size="sm"
                  onClick={() => createMutation.mutate(pendingDraft)}
                  disabled={isBusy || unsupportedOverrides}
                >
                  安全续建
                </GlassButton>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setPendingDraft(null);
                    setRoleModelProfileIds({});
                    setProvisioning(null);
                    setErrorMsg(null);
                  }}
                  className="ml-auto text-[12px] hover:underline cursor-pointer"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  放弃草稿
                </button>
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="cc-name" className="block text-[12px] font-medium mb-1">
                公司名称
              </label>
              <input
                id="cc-name"
                required
                disabled={Boolean(pendingDraft)}
                value={pendingDraft?.name ?? name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如 北极星财税工作室"
                className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="cc-dept" className="block text-[12px] font-medium mb-1">
                自定义快速响应部名称（可选）
              </label>
              <input
                id="cc-dept"
                disabled={Boolean(pendingDraft)}
                value={pendingDraft ? pendingDraft.departmentName ?? '' : departmentName}
                onChange={(e) => setDepartmentName(e.target.value)}
                placeholder="快速响应部"
                className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60"
              />
            </div>
          </div>

          <div>
            <label htmlFor="cc-overview" className="block text-[12px] font-medium mb-1">
              简介与职责范围
            </label>
            <textarea
              id="cc-overview"
              rows={2}
              required
              disabled={Boolean(pendingDraft)}
              value={pendingDraft?.overview ?? overview}
              onChange={(e) => setOverview(e.target.value)}
              placeholder="简述这家数字公司的核心职责…"
              className="apple-input w-full resize-none px-3 py-2 text-[13px] disabled:opacity-60"
            />
          </div>

          <div>
            <label htmlFor="cc-profile" className="block text-[12px] font-medium mb-1">
              默认模型配置
            </label>
            <select
              id="cc-profile"
              required
              disabled={Boolean(pendingDraft)}
              value={activeProfileId}
              onChange={(e) => setModelProfileId(e.target.value)}
              className="apple-input w-full px-3 py-2 text-[13px] disabled:opacity-60"
            >
              {modelOptions(activeProfileId)}
            </select>
          </div>

          {(supportsRoleModelProfileIds || hasOverrides) && (
            <details open={(pendingDraft !== null || unsupportedOverrides) && hasOverrides}>
              <summary className="cursor-pointer text-[12px] font-medium">按岗位选模型（可选）</summary>
              <div className="mt-2 grid grid-cols-3 gap-2.5">
                {ROLE_MODEL_CHOICES.map(([slot, label]) => {
                  const selected = roleProfiles?.[slot] ?? '';
                  return (
                    <div key={slot} className="min-w-0">
                      <label htmlFor={`cc-model-${slot}`} className="block text-[12px] font-medium mb-1">
                        {label}
                      </label>
                      <select
                        id={`cc-model-${slot}`}
                        disabled={Boolean(pendingDraft) || !supportsRoleModelProfileIds}
                        value={selected}
                        onChange={(e) => {
                          const id = e.target.value;
                          setRoleModelProfileIds((current) => {
                            const next = { ...current };
                            if (id) next[slot] = id;
                            else delete next[slot];
                            return next;
                          });
                        }}
                        className="apple-input w-full px-3 py-1.5 text-[13px] disabled:opacity-60"
                      >
                        <option value="">使用默认模型</option>
                        {modelOptions(selected)}
                      </select>
                    </div>
                  );
                })}
              </div>
              {unsupportedOverrides && (
                <p role="status" className="mt-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                  当前后台不支持按岗位选模型。原选择已保留，可核查进度；续建需要兼容版本。
                </p>
              )}
            </details>
          )}

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label htmlFor="cc-chief" className="block text-[12px] font-medium mb-1">
                公司负责人
              </label>
              <input
                id="cc-chief"
                required
                disabled={Boolean(pendingDraft)}
                value={pendingDraft?.employeeNames.chief ?? chiefName}
                onChange={(e) => setChiefName(e.target.value)}
                className="apple-input w-full px-3 py-1.5 text-[13px] disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="cc-router" className="block text-[12px] font-medium mb-1">
                组织设计负责人
              </label>
              <input
                id="cc-router"
                required
                disabled={Boolean(pendingDraft)}
                value={pendingDraft?.employeeNames.router ?? routerName}
                onChange={(e) => setRouterName(e.target.value)}
                className="apple-input w-full px-3 py-1.5 text-[13px] disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="cc-exec" className="block text-[12px] font-medium mb-1">
                通用执行专员
              </label>
              <input
                id="cc-exec"
                required
                disabled={Boolean(pendingDraft)}
                value={pendingDraft?.employeeNames.executor ?? executorName}
                onChange={(e) => setExecutorName(e.target.value)}
                className="apple-input w-full px-3 py-1.5 text-[13px] disabled:opacity-60"
              />
            </div>
          </div>

          {errorMsg && (
            <p role="alert" className="text-[12.5px]" style={{ color: 'var(--state-danger)' }}>
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            {!mandatory && (
              <GlassButton variant="ghost" onClick={onClose}>
                取消
              </GlassButton>
            )}
            <GlassButton
              type="submit"
              variant="prominent"
              disabled={isBusy || !canSubmit}
            >
              {createMutation.isPending ? '创建中…' : pendingDraft ? '续建公司' : '创建公司'}
            </GlassButton>
          </div>
        </form>
      </GlassSurface>
    </div>
  );
};
