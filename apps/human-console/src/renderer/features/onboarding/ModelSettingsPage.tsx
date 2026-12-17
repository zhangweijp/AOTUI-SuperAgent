import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, ChevronRight, Eye, EyeOff, ExternalLink, Plus, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import type { DiscoverModelsResponse, ModelProfileSummary, ModelProvider, UpsertModelProfileInput } from '../../contracts/api';
import { GlassButton, GlassToolbar } from '../../components/glass';
import { readSetupModels, rememberSetupModels, useUiStore } from '../../stores/ui-preferences';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { apiKeyFailure } from './apiKey';
import { firstWorkspace, draftModelId, parameterNames, protocolNames, providerOptions, resolveTemplate, settingsError, usableEndpoint } from './model-settings';
import { WelcomeFaces } from '../../components/status/AgentFace';
import './model-settings.css';

const field = 'apple-input w-full min-w-0 px-3 py-2 text-[13px]';
const hint = 'text-[12px] leading-relaxed text-[var(--text-secondary)]';
const labelStyle = 'block text-[12px] font-medium mb-1';
const bootstrap = ['system', 'bootstrap-status'];
const providerKeyPages: Readonly<Record<string, string | undefined>> = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://platform.claude.com/settings/keys',
  google: 'https://aistudio.google.com/app/api-keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  xai: 'https://console.x.ai/team/default/api-keys',
};

function ProfileEditor({ providers, profile, initial, repairing, back, saving, setSaving, onSaved }: {
  providers: ModelProvider[];
  profile?: ModelProfileSummary;
  repairing: boolean;
  initial: boolean;
  back?: () => void;
  saving: boolean;
  setSaving: (value: boolean) => void;
  onSaved: (id: string) => void;
}) {
  const { client } = useAppRuntime();
  const queries = useQueryClient();
  const selectable = providers.filter(p => p.routes.length);
  const [provider, setProvider] = useState(selectable[0]);
  const [route, setRoute] = useState(provider.routes[0]);
  const [params, setParams] = useState<Record<string,string>>({});
  const [url, setURL] = useState('');
  const baseURL = profile?.baseURL ?? (route.url ? resolveTemplate(route.url,params) : url.trim());
  const [providerSearch, setProviderSearch] = useState<string | null>(null);
  const matches = selectable.filter(p => (p.name + ' ' + p.id).toLowerCase().includes(providerSearch?.toLowerCase().trim() ?? ''));
  const offline = useQuery({
    queryKey:['system','model-catalog',route.id],
    enabled:Boolean(!profile && client && route.count),
    queryFn:({signal}) => client!.getCatalogModels(route.id,{signal}),
    retry:false, staleTime:Infinity,
  });
  const builtins = offline.data?.models ?? [];
  const [label, setLabel] = useState(profile?.label ?? '');
  const [model, setModel] = useState(profile?.modelId ?? '');
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const [listing, setListing] = useState<DiscoverModelsResponse>();
  const [filter, setFilter] = useState('');
  const selected = builtins.find(item => item.id === model);
  const models = listing ? listing.modelIds.map(id => ({id, name:id})) : builtins;
  const candidates = models.filter(item => (item.id + ' ' + item.name).toLowerCase().includes(filter.trim().toLowerCase()));
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const saveKey = useRef<string | null>(null);
  const apiKey = key.trim();
  const modelId = profile?.modelId ?? draftModelId(route.id, model, route.protocol);
  const activeProvider = selectable.find(p=>p.routes.some(r=>r.id === (profile?.providerId ?? route.id)));
  const available = Boolean(activeProvider);
  const keyPage = activeProvider && providerKeyPages[activeProvider.id];
  const invalidKey = apiKeyFailure(key);
  const endpointOK = !/[{}]/.test(baseURL) && usableEndpoint(baseURL.trim());
  const keep = !repairing && profile?.status === 'valid' && !key ? profile.configurationRevision : undefined;
  const canDiscover = Boolean(!route.offlineOnly && client && available && endpointOK && apiKey && !invalidKey);
  const canSave = Boolean(client && (profile || available) && endpointOK && modelId &&
    (keep ? label.trim() && label.trim() !== profile?.label : apiKey && !invalidKey));

  useEffect(() => () => request.current?.abort(), []);
  function resetListing() {
    request.current?.abort();
    setListing(undefined);
    setFilter('');
    setNotice('');
    setLoading(false);
    setVisible(false);
  }
  function changeEndpoint(url: string) {
    resetListing();
    setURL(url);
    setKey('');
    setModel('');
  }

  function selectProvider(next: ModelProvider, nextRoute = next.routes[0]) {
    setProvider(next);
    setRoute(nextRoute);
    setProviderSearch(null);
    setParams({});
    changeEndpoint('');
    setLabel('');
  }

  async function discover() {
    if (!client || !canDiscover || loading) return;
    resetListing();
    setLoading(true);
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await client.discoverModels({
        operationKey: createOperationKey(), providerId: route.id, baseURL: baseURL.trim(), apiKey,
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (result.modelIds.length) setListing(result);
      else setNotice(result.truncated ? '已读取的部分列表中没有可选模型。' : '服务商没有返回可选模型。');
    } catch (err) {
      if (!controller.signal.aborted) setNotice(settingsError(err, true));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!client || saving || !canSave) return;
    const metadata = {
      operationKey: saveKey.current ??= createOperationKey(),
      providerId: profile?.providerId ?? route.id, modelId, baseURL: baseURL.trim(),
      label: label.trim() || profile?.label || (provider.name + ' · ' + modelId).slice(0, 120),
    };
    const input: UpsertModelProfileInput = keep && profile
      ? { ...metadata, profileId: profile.profileId, expectedRevision: keep, expectedLabel: profile.label, keepCredential: true }
      : { ...metadata, apiKey, ...(profile && { profileId: profile.profileId,
        ...(profile.configurationRevision && {expectedRevision: profile.configurationRevision, expectedLabel: profile.label}) }) };
    setSaving(true);
    setVisible(false);
    request.current?.abort();
    setLoading(false);
    try {
      const result = await client.upsertModelProfile(input);
      if (!result?.profile?.profileId || result.profile.status !== 'valid') throw new Error();
      setKey('');
      await queries.invalidateQueries({ queryKey: bootstrap });
      if (profile) void queries.invalidateQueries({ queryKey: ['tenant'] });
      if (repairing && profile?.configurationRevision && result.profile.configurationRevision === profile.configurationRevision) {
        setError('密钥没有变化，请填写新的密钥。');
        return;
      }
      onSaved(result.profile.profileId);
    } catch (err) {
      setError(settingsError(err));
      if (profile) void queries.invalidateQueries({ queryKey: bootstrap });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} onChange={() => { saveKey.current = null; setError(''); }}>
      <fieldset disabled={saving} className="min-w-0">
        {profile ? (
          <div className="rounded-[var(--radius-row)] bg-[var(--canvas-surface)] p-3 break-all">
            <p className="text-[13px] font-medium">{activeProvider?.name ?? profile.providerId} · {profile.modelId}</p>
            <p className={hint}>{baseURL}</p>
            {!available && (
              <p className={hint}>当前运行时不支持此服务商的协议。仍可维护配置，使用前请更新运行时。</p>
            )}
            <p className={hint}>更换密钥将影响所有使用这份配置的任务。待处理的请求可能会恢复并产生费用。</p>
          </div>
        ) : (
          <div>
            <div className="flex items-center justify-between">
              <label className={labelStyle} htmlFor="mp-provider">模型服务商</label>
              {selectable.length > 10 && <button type="button" className="text-[12px] text-[var(--text-secondary)] cursor-pointer"
                onClick={() => setProviderSearch(providerSearch === null ? '' : null)}>
                {providerSearch === null ? '搜索服务商' : '收起搜索'}
              </button>}
            </div>
            {providerSearch !== null && <div className="mb-2">
              <input id="mp-provider-search" className={field} type="search" aria-label="搜索服务商" autoFocus
                placeholder="搜索名称，例如 Kimi、千问、Azure" value={providerSearch}
                onChange={e => setProviderSearch(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') setProviderSearch(null);
                  if (e.key === 'Enter') { e.preventDefault(); if (matches.length === 1) selectProvider(matches[0]); }
                }} />
              <div className="mt-1 max-h-32 overflow-auto">
                {matches.map(p => <button key={p.id} type="button" className="block w-full rounded-md p-2 text-left text-[13px] hover:bg-[var(--sidebar-item-hover)] cursor-pointer"
                  onClick={() => selectProvider(p)}>{p.name}</button>)}
                {!matches.length && <p className={hint}>未找到可用预设，可选择自定义接口。</p>}
              </div>
            </div>}
            <div className="relative">
              <SlidersHorizontal aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--state-ai-dot)]" />
              <select id="mp-provider" className={field + ' pl-9'} value={provider.id} onChange={e => {
              const next = selectable.find(p => p.id === e.target.value);
              if (next) selectProvider(next);
            }}>
              {!available && <option disabled value={provider.id}>服务商已不可用，请重新选择</option>}
              {selectable.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              {providers.some(p => p.unavailable) && <optgroup label="暂不可用">
                {providers.filter(p => p.unavailable).map(p => <option disabled key={p.id} value={p.id}>{p.name} · {p.unavailable}</option>)}
              </optgroup>}
              </select>
            </div>
            {provider.routes.length > 1 && <div className="mt-3">
              <label className={labelStyle} htmlFor="mp-protocol">接口协议</label>
              <select id="mp-protocol" value={route.id} className={field}
                onChange={e => selectProvider(provider,provider.routes.find(r => r.id === e.target.value))}>
                {provider.routes.map(r => <option key={r.id} value={r.id}>{protocolNames[r.protocol]}</option>)}
              </select>
            </div>}
            {Array.from(route.url.matchAll(/\{(\w+)\}/g), ([,key]) => <div className="mt-3" key={key}>
              <label className={labelStyle} htmlFor={'mp-' + key}>{parameterNames[key]}</label>
              <input className={field} id={'mp-' + key} value={params[key] ?? ''} required autoComplete="off"
                pattern="[A-Za-z0-9_\-]{1,128}" onChange={e => {
                  changeEndpoint('');
                  setParams({...params,[key]:e.target.value.trim()});
                }} />
            </div>)}
            {route.note && <p className={'mt-1 ' + hint}>{route.note}</p>}
            {route.url ? <p className={'mt-1 break-all ' + hint}>{baseURL}</p> : (
              <div className="mt-3">
                <label className={labelStyle} htmlFor="mp-baseurl">接口根地址（Base URL）</label>
                <input id="mp-baseurl" className={field} type="url" aria-invalid={Boolean(baseURL && !endpointOK)} autoComplete="off" spellCheck={false}
                  required value={baseURL} onChange={e => changeEndpoint(e.target.value)} placeholder="https://example.com/v1" />
                <p className={'mt-1 ' + hint}>请使用可信的 HTTPS 地址或本机回环地址。</p>
                {baseURL && !endpointOK && <p role="alert" className="text-[12px] text-[var(--text-primary)]">
                  请检查根地址，去掉 /chat/completions、/models、查询参数或凭证。
                </p>}
              </div>
            )}
          </div>
        )}

        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <label className={labelStyle} htmlFor="mp-apikey">API Key{!repairing && profile?.status === 'valid' && profile.configurationRevision ? '（留空保留原密钥）' : ''}</label>
            {keyPage && <a href={keyPage} target="_blank" rel="noreferrer"
              className="text-link inline-flex items-center gap-1 text-[12px]"
              onClick={event => {
                if (!window.humanConsoleBridge?.openExternal) return;
                event.preventDefault();
                void window.humanConsoleBridge.openExternal(keyPage);
              }}>
              获取密钥 <ExternalLink aria-hidden="true" className="size-3" />
            </a>}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <input id="mp-apikey" name="apiKey" className={field + ' pr-10'} type={visible ? 'text' : 'password'} spellCheck={false}
                autoComplete="new-password" value={key} maxLength={32768} aria-invalid={!!invalidKey}
                onChange={e => { resetListing(); setKey(e.target.value); }}
                placeholder={profile ? '输入新密钥' : '从服务商控制台粘贴密钥'} />
              {key && <GlassButton className="absolute right-1 top-1/2 -translate-y-1/2" variant="ghost" size="icon"
                aria-label={visible ? '隐藏输入的密钥' : '显示输入的密钥'} onClick={() => setVisible(!visible)}>
                {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </GlassButton>}
            </div>
            {!profile && !route.offlineOnly && <GlassButton variant="subtle" disabled={!canDiscover || loading} onClick={discover}>
              {loading ? '读取中…' : notice ? '重试获取' : '获取模型'}
            </GlassButton>}
          </div>
          {invalidKey && <p role="alert" className="mt-1 text-[12px] text-[var(--text-primary)]">请只粘贴密钥值，去掉引号、变量名和空格。</p>}
          {!profile && !route.offlineOnly && <p className={'mt-1 ' + hint}>获取列表时会把密钥发给所选服务商。也可手填支持工具调用的对话模型 ID。</p>}
        </div>

        {!profile && <div>
          {models.length > 0 && <div className="mb-2">
            <div className="flex justify-between">
              <label className={labelStyle} htmlFor={listing ? 'mp-list' : 'mp-catalog'}>
                {listing ? listing.truncated ? '部分在线模型' : '在线模型' : '内置模型'}（{models.length}）
              </label>
              {listing && builtins.length > 0 && <button type="button" className={hint} onClick={resetListing}>返回内置目录</button>}
            </div>
            {models.length > 12 && <input type="search" onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} className={field + ' mb-2'} value={filter}
              aria-label="筛选候选模型" placeholder="输入关键词筛选模型" onChange={e => { e.stopPropagation(); setFilter(e.target.value); }} />}
            <select id={listing ? 'mp-list' : 'mp-catalog'} className={field} value={candidates.some(item => item.id === model) ? model : ''}
              onChange={e => setModel(e.target.value)}>
              <option value="">{candidates.length ? '选择模型或在下方手动填写' : '没有匹配项，请手动填写'}</option>
              {candidates.map(({id,name}) => <option key={id} value={id}>{name && name !== id ? name + ' · ' + id : id}</option>)}
            </select>
            {!listing && <p className={'mt-1 ' + hint}>内置目录仅供参考，可用模型取决于账号权限。</p>}
            {selected && <p id="mp-capabilities" className={'mt-1 ' + hint}>
              上下文 {selected.contextWindow.toLocaleString()} · 最大输出 {selected.maxTokens.toLocaleString()} tokens
              {selected.reasoning && ' · 推理'}{selected.input.includes('image') && ' · 图片输入'}
            </p>}
          </div>}
          {offline.isError && !listing && <p className={hint}>内置目录暂不可用，可手动填写模型 ID。</p>}
          {notice && <p role="status" className={'mb-2 ' + hint}>{notice}可手动填写模型 ID。</p>}
          <label className={labelStyle} htmlFor="mp-model">模型 ID</label>
          <input id="mp-model" className={field} required value={model} onChange={e => setModel(e.target.value)}
            autoComplete="off" spellCheck={false} aria-invalid={Boolean(model && !modelId)} placeholder={builtins.length ? '例如 ' + builtins[0].id : '填写支持工具调用的模型 ID'} />
          {model && !modelId && <p role="alert" className="mt-1 text-[12px] text-[var(--text-primary)]">请填写有效的模型 ID，去掉地址和多余路径。</p>}
          {route.protocol === 'google' && modelId && model.trim() !== modelId && <p className={hint}>将保存为 {modelId}</p>}
        </div>}

        <div>
          <label className={labelStyle} htmlFor="mp-label">配置名称{!profile && '（可选）'}</label>
          <input id="mp-label" className={field} value={label} onChange={e => setLabel(e.target.value)}
            autoComplete="off" placeholder="默认使用服务商和模型 ID" />
        </div>
        {error && <p role="alert" className="text-[12px] text-[var(--text-primary)]">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <p className={'flex items-center gap-2 flex-1 ' + hint}>
            <ShieldCheck className="size-4 shrink-0" />密钥仅保存在本机。{!profile && '保存时不会发送对话。'}
          </p>
          {back && <GlassButton variant="ghost" onClick={back}>返回</GlassButton>}
          <GlassButton type="submit" variant="prominent" disabled={!canSave}>
            {saving ? '保存中…' : repairing ? '更新密钥并重试' : initial ? '保存并继续' : '保存配置'}
          </GlassButton>
        </div>
      </fieldset>
    </form>
  );
}

export function WelcomePage({ saved, legacyProfilePreserved, onConfigure }: {
  saved: boolean;
  legacyProfilePreserved?: boolean;
  onConfigure: () => void;
}) {
  return (
    <>
      <GlassToolbar title="新对话" />
      <section aria-labelledby="welcome-heading" className="welcome-stage">
        <WelcomeFaces />
        <h1 id="welcome-heading" className="font-display">欢迎使用 SuperAgent</h1>
        <p>点击左侧的「模型配置」，{saved ? '继续设置并开始对话。' : '连接一个默认模型即可开始。'}</p>
        <GlassButton className="mt-4" variant="prominent" onClick={onConfigure}>
          配置模型 <ArrowRight className="size-4" aria-hidden="true" />
        </GlassButton>
        {legacyProfilePreserved && (
          <p role="note">新版使用独立空间。原有对话、任务和模型配置已保留，可在旧版中查看。</p>
        )}
      </section>
    </>
  );
}

type ModelPageProps = {
  initial: boolean;
  profiles: ModelProfileSummary[];
  repairProfile?: ModelProfileSummary;
  supported?: string[];
  directory?: ModelProvider[];
  supportsRoles: boolean;
  unfinished: boolean;
  onReady: (tenantId: string) => void;
  onReturn?: () => void;
};

export function ModelSettingsPage({ initial, profiles, repairProfile, supported, directory, supportsRoles, unfinished, onReady, onReturn }: ModelPageProps) {
  const { client } = useAppRuntime();
  const queries = useQueryClient();
  const draft = useUiStore(s => s.pendingProvisioningDraft);
  const setDraft = useUiStore(s => s.setPendingProvisioningDraft);
  const valid = profiles.filter(p => p.status === 'valid');
  const [view, setView] = useState<'list' | 'new' | ModelProfileSummary>(() => repairProfile ?? (profiles.length || draft ? 'list' : 'new'));
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState(() => readSetupModels(valid.map(p => p.profileId)));
  const { planning, execution, split } = choices;
  const current = choices.selected || valid[0]?.profileId;

  function updateChoices(change: Partial<typeof choices>) {
    const next = { ...choices, selected: current, ...change };
    setChoices(next);
    rememberSetupModels(next);
  }
  const isValid = (id: string) => valid.some(profile => profile.profileId === id);
  const canStart = current && isValid(current) && (!split || (supportsRoles &&
    (!planning || isValid(planning)) && (!execution || isValid(execution))));
  const displayName = (p: ModelProfileSummary) => p.label.endsWith(p.modelId) ? p.label : p.label + ' · ' + p.modelId;
  const repairing = !!repairProfile && typeof view !== 'string' && view.profileId === repairProfile.profileId;
  const firstSave = initial && valid.length === 0 && view === 'new';

  async function begin() {
    if (!client || starting || (!draft && (!canStart || unfinished))) return;
    setStarting(true);
    setError('');
    try {
      const pending = useUiStore.getState().pendingProvisioningDraft;
      const request = pending ?? {
        ...firstWorkspace(createOperationKey(), current, split ? planning : '', split ? execution : ''),
        initialSetup: true as const,
      };
      // Persist the exact intent before sending. Never issue a new operation on an ambiguous retry.
      setDraft(request);
      const { initialSetup: _localOnly, ...input } = request;
      const prior = pending ? await client.getCompanyProvisioning(input.operationKey).catch(err => {
        if (err instanceof ApiClientError && err.code === 'NOT_FOUND') return null;
        throw err;
      }) : null;
      if (prior?.status !== 'ready' && input.roleModelProfileIds && !supportsRoles) {
        setError('当前版本无法恢复单独的模型选择，请更新本地服务后重试。');
        return;
      }
      const result = prior?.status === 'ready' ? prior : await client.createCompany(input);
      if (result.status !== 'ready' || !result.tenantId) throw Error('not ready');
      await queries.invalidateQueries({ queryKey: bootstrap }, { throwOnError: true });
      rememberSetupModels(null);
      setDraft(null);
      onReady(result.tenantId);
    } catch {
      setError('暂时无法开始对话，请检查本地服务和模型配置后重试。已保留你的选择。');
    } finally {
      setStarting(false);
    }
  }

  return (
    <>
      <GlassToolbar title="模型配置" right={onReturn &&
        <GlassButton variant="ghost" disabled={saving} onClick={onReturn}><ArrowLeft className="size-4" />返回</GlassButton>} />
      <div className="model-scroll flex-1 min-h-0 overflow-y-auto" key={typeof view === 'string' ? view : view.profileId}>
        <section aria-labelledby="model-page-title" className="model-page">
          <h1 className="font-display text-[22px] tracking-[-0.025em] font-semibold" id="model-page-title">
            {view === 'list' ? initial && valid.length ? '选择默认模型' : '已保存的模型'
              : view === 'new' ? firstSave ? '设置默认模型' : '添加模型' : repairing ? '修复模型配置' : '编辑模型配置'}
          </h1>
          <p className="mt-2 mb-5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
            {view !== 'list' ? firstSave ? '请选择支持工具调用的对话模型。它将默认用于所有任务。'
              : view === 'new' ? '新增配置不会更改当前使用的模型。' : repairing ? '请检查服务商权限并更新密钥。保存后可回到原对话查看处理进度。' : '可以修改配置名称或更换密钥。'
              : !valid.length ? '本机密钥不可用，请更新密钥或添加模型。'
              : initial ? '你可以直接开始对话，也可以为思考和执行分别选择模型。'
              : '点击配置可修改名称或更新密钥。在「团队」中可以切换使用的模型。'}
          </p>
          {view === 'list' ? (
            <>
              {initial && (
                <div className="mb-8">
                  {draft || unfinished ? <p role="status" className={hint}>
                    {starting ? '正在准备 SuperAgent…' : draft ? '上次设置还未完成。点击「继续设置」即可恢复。' : '上次准备尚未完成，请在原设备继续设置，避免重复创建。'}
                  </p> : valid.length > 0 && <>
                    <label className={labelStyle} htmlFor="default-model">默认模型</label>
                    <select id="default-model" className={field} value={current} disabled={starting}
                      onChange={e => updateChoices({ selected: e.target.value })}>
                      {valid.map(p => <option key={p.profileId} value={p.profileId}>{displayName(p)}</option>)}
                    </select>
                    {(supportsRoles || split) && <div className="mt-5">
                      <button type="button" className="flex items-center gap-1 cursor-pointer text-[13px] font-medium"
                        aria-expanded={split} aria-controls="model-choices" disabled={starting}
                        onClick={() => updateChoices({ split: !split })}>
                        <ChevronRight aria-hidden="true" className={`size-4 transition-transform ${split ? 'rotate-90' : ''}`} />
                        分别设置思考与执行模型（可选）
                      </button>
                      <div id="model-choices" hidden={!split}>
                        <div className="model-role-fields mt-4 grid gap-4">
                        {([['planning', '思考与规划'], ['execution', '执行']] as const)
                          .map(([id, label]) => <div key={id}>
                            <label className={labelStyle} htmlFor={id + '-model'}>{label}</label>
                            <select className={field} id={id + '-model'} value={choices[id]} disabled={starting}
                              onChange={e => updateChoices({ [id]: e.target.value })}>
                              <option value="">使用默认模型</option>
                              {valid.map(p => <option key={p.profileId} value={p.profileId}>{p.label}</option>)}
                            </select>
                          </div>)}
                        </div>
                        <p className={hint + ' mt-2'}>可在下方添加其他模型。收起后，两项都使用默认模型。</p>
                      </div>
                    </div>}
                  </>}
                  {error && <p role="alert" className="mt-4 text-[var(--text-primary)]">{error}</p>}
                  {(valid.length > 0 || draft) && <div className="mt-6 flex justify-end">
                    <GlassButton variant="prominent" onClick={begin} disabled={starting || (!draft && (!canStart || unfinished))}>
                      {starting ? '正在准备…' : draft ? '继续设置' : split ? '开始对话' : '直接开始'}<ArrowRight className="size-4" />
                    </GlassButton>
                  </div>}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                <h2 className="font-medium">{initial ? '已保存的模型' : '模型列表'}</h2>
                <GlassButton variant="subtle" disabled={starting} onClick={() => setView('new')}><Plus className="size-4" />添加模型</GlassButton>
              </div>
              <ul className="space-y-2">
                {profiles.map(p => <li key={p.profileId}>
                  <button type="button" disabled={starting} onClick={() => setView(p)}
                    className="model-list-item flex w-full cursor-pointer flex-wrap items-center gap-3 rounded-[var(--radius-row)] px-3 py-3 text-left">
                    <span className="flex-1 min-w-0">
                      <strong className="block truncate font-medium">{p.label}</strong>
                      <span className={hint + ' block truncate'}>{p.providerId} · {p.modelId}</span>
                    </span>
                    {p.status === 'valid' && <Check aria-hidden="true" className="size-4 text-[var(--state-success-dot)]" />}
                    <span className={hint}>{p.status === 'valid' ? '本机已保存密钥' : '需更新密钥'}</span>
                    <ChevronRight className="size-4" aria-hidden="true" />
                  </button>
                </li>)}
              </ul>
            </>
          ) : (
            <ProfileEditor providers={providerOptions(directory, supported)} profile={view === 'new' ? undefined : view}
              initial={firstSave} repairing={repairing} saving={saving} setSaving={setSaving}
              back={profiles.length ? () => {
                if (repairing) useUiStore.getState().setActiveTab('chief');
                else setView('list');
              } : undefined}
              onSaved={id => {
                const ui = useUiStore.getState();
                if (repairing && ui.repairProfileId === id) {
                  ui.setActiveTab('chief');
                  return;
                }
                if (initial) updateChoices({ selected: current && isValid(current) ? current : id });
                setView('list');
              }} />
          )}
        </section>
      </div>
    </>
  );
}
