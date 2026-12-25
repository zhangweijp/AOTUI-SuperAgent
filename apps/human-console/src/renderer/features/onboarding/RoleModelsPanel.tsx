import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, BrainCircuit, ChevronDown, Zap } from 'lucide-react';
import type { CompanySummary, ModelProfileSummary, WorkspaceLauncherSummary } from '../../contracts/api';
import { useTranslation } from '../../i18n/react';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { activeMembers, defaultFor, isManual, rememberBinding, roleModels, saveDefaults, switchInput } from '../../stores/role-models';
import { GlassButton } from '../../components/glass';

const display = (model: ModelProfileSummary) => model.modelName || model.modelId || model.label;

export function RoleModelsPanel({ company, summary, profiles, openLibrary }: {
  company: CompanySummary; summary?: WorkspaceLauncherSummary; profiles: ModelProfileSummary[]; openLibrary: () => void;
}) {
  const { t } = useTranslation('settings');
  const { client, getTenantSignal } = useAppRuntime();
  const cache = useQueryClient();
  const tenant = company.tenantId;
  const org = useQuery({
    queryKey: tenantQueryKey(tenant, 'organization'), enabled: !!client,
    queryFn: ({ signal }) => client!.getOrganization(tenant, { signal }),
  });
  const initial = roleModels(company, summary);
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [report, setReport] = useState('');
  const members = org.data ? activeMembers(org.data) : [];
  const available = profiles.filter(p => p.status === 'valid' && p.configurationRevision);
  const find = (id: string) => available.find(p => p.profileId === id);
  const valid = find(draft.fast) && (!draft.thinking || find(draft.thinking));
  async function apply() {
    if (!client || !valid || lock.current || !org.isSuccess) return;
    const signal = getTenantSignal();
    if (signal.aborted) return;
    lock.current = true;
    setBusy(true);
    setReport('');
    const skipped: string[] = [], failed: string[] = [], pending: string[] = [];
    try {
      saveDefaults(tenant, draft);
      for (const person of members) {
        if (signal.aborted) break;
        const id = person.employeeId;
        try {
          const { profile } = await client.getEmployeeInspector(tenant, id, { signal });
          if (signal.aborted) break;
          const state = profile.modelSwitch;
          const target = find(defaultFor(draft, profile.role))!;
          const previous = defaultFor(initial, profile.role);
          if (profile.employmentStatus !== 'active' || profile.agentId !== person.agentId) continue;
          if (!state || !client.requestModelSwitch) {
            if (profile.modelProfile?.profileId !== target.profileId) failed.push(person.displayName);
            continue;
          }
          if (isManual(tenant, id, state, previous)) {
            skipped.push(person.displayName);
            continue;
          }
          if (state.status === 'blocked') { failed.push(person.displayName); continue; }
          const selected = state.targetProfileId ?? state.currentProfileId;
          // Remember the prior inherited binding even if a request fails, so it can be retried.
          rememberBinding(tenant, id, { profileId: selected, revision: state.switchRevision, manual: false });
          if (selected === target.profileId) {
            if (state.status === 'pending') pending.push(person.displayName);
            continue;
          }
          const result = await client.requestModelSwitch(tenant, id, switchInput(state, target), { signal });
          rememberBinding(tenant, id, { profileId: result.modelProfileId, revision: state.switchRevision + 1, manual: false });
          if (result.status === 'pending') pending.push(person.displayName);
        } catch { failed.push(person.displayName); }
      }
      if (!signal.aborted) setReport([
        t('defaults.saved'),
        skipped.length && t('defaults.kept', { names: skipped.join(', ') }),
        pending.length && t('defaults.pending', { names: pending.join(', ') }),
        failed.length && t('defaults.failed', { names: failed.join(', ') }),
      ].filter(Boolean).join(' '));
    } catch { setReport(t('defaults.storageError')); }
    finally {
      lock.current = false;
      setBusy(false);
      void cache.invalidateQueries({ queryKey: tenantQueryKey(tenant, 'organization') });
      void cache.invalidateQueries({ queryKey: ['system','bootstrap-status'] });
    }
  }
  return <div className="role-models">
    <div className="defaults-title">
      <h2>{t('defaults.models')}</h2>
      <button type="button" onClick={openLibrary}>{t('defaults.library')} <ArrowUpRight size={14}/></button>
    </div>
    <div className="defaults-group">
      {(['fast', 'thinking'] as const).map(slot => {
        const fast = slot === 'fast';
        const Icon = fast ? Zap : BrainCircuit;
        return <label key={slot} className="model-slot">
          <span className={'model-symbol ' + slot}><Icon size={19}/></span>
          <span className="min-w-0 flex-1">
            <strong>{t('defaults.' + slot)}</strong>
            <span className="status-badge ml-2">{t(fast ? 'defaults.required' : 'defaults.optional')}</span>
            <small>{t('defaults.' + slot + 'Help')}</small>
          </span>
          <span className="slot-select"><select value={draft[slot]} required={fast} disabled={busy}
            aria-label={t('defaults.' + slot)} title={find(draft[slot])?.modelId}
            onChange={event => { setReport(''); setDraft({ ...draft, [slot]: event.target.value }); }}>
            <option value="" disabled={fast}>{t(fast ? 'defaults.choose' : 'defaults.fallback')}</option>
            {draft[slot] && !find(draft[slot]) && <option value={draft[slot]} disabled>{t('defaults.unavailable')}</option>}
            {available.map(p => <option key={p.profileId} value={p.profileId}>{display(p)} · {p.label}</option>)}
          </select><ChevronDown size={15}/></span>
        </label>;
      })}
    </div>
    <div className="mt-4 flex gap-4 items-center justify-between">
      <p role="status">{report || t('defaults.hint')}</p>
      {org.isError ? <GlassButton onClick={() => void org.refetch()}>{t('defaults.retry')}</GlassButton> :
        <GlassButton variant="prominent" disabled={busy || !valid || !org.isSuccess} onClick={() => void apply()}>
          {t(busy ? 'defaults.applying' : 'defaults.apply')}
        </GlassButton>}
    </div>
  </div>;
}
