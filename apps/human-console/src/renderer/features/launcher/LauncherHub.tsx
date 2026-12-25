import React, { useState } from 'react';
import { ArrowRight, Check, Plus, Shirt, Dices, ArrowLeft, UserRound } from 'lucide-react';
import type { CompanySummary, WorkspaceLauncherSummary } from '../../contracts/api';
import { SidebarGlass, useSidebarGlass } from '../../components/glass/SidebarGlass';
import { AgentProfileModal } from '../../components/agent/AgentProfileModal';
import { deriveAgentPanelStatus } from '../../components/agent/agent-status';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import { useAgentCatRecipe, useCatAvatarStore } from '../../stores/avatar-store';
import { useUiStore } from '../../stores/ui-preferences';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';
import { CatWardrobe } from '../../components/pixel-cat/CatWardrobe';
import { rerollCat } from '../../components/pixel-cat/deterministic';
import { useTranslation } from '../../i18n/react';
import { CompanionStage } from './CompanionStage';
import { AgentStatusPill } from '../../components/status/StatusBadges';

export interface LauncherHubProps {
  companies: CompanySummary[];
  launcherSummaries?: Record<string, WorkspaceLauncherSummary>;
  renderTools: (recipe: CatAvatarRecipe) => React.ReactNode;
  onEnterWorkspace: (tenantId: string) => void;
  onCreateNew: () => void;
  onConfigureModels?: (recipe: CatAvatarRecipe) => void;
}

export const LauncherHub: React.FC<LauncherHubProps> = ({
  companies,
  launcherSummaries,
  renderTools,
  onEnterWorkspace,
  onCreateNew,
  onConfigureModels,
}) => {
  const { t } = useTranslation('launcher');
  const { t: tCommon } = useTranslation('common');
  const glass = useSidebarGlass();
  const [chosen, setChosen] = useState<string | undefined>();
  const active = companies.find(c => c.tenantId === chosen) ?? companies[0];
  const agent = launcherSummaries?.[active?.tenantId];
  const recipe = useAgentCatRecipe({ tenantId: active?.tenantId, role: 'chief', employeeId: agent?.chiefEmployeeId });
  const save = useCatAvatarStore(s => s.setRecipe);
  const [draft, setDraft] = useState<{ tenant: string; recipe: CatAvatarRecipe } | null>(null);
  const [profileTenantId, setProfileTenantId] = useState<string | null>(null);
  const step = (delta: number) => {
    const i = (companies.indexOf(active) + delta + companies.length) % companies.length;
    setChosen(companies[i].tenantId);
    document.getElementById('partner-' + i)?.scrollIntoView({ block: 'nearest' });
  };

  if (!active) return <button className="launcher-cta-primary" onClick={onCreateNew}>{t('hub.createNew')}</button>;

  if (draft && draft.tenant === active.tenantId) {
    return (
      <div className="launcher-gallery is-editing">
        <section className="roster-editor">
          <header className="titlebar-drag">
            <button type="button" className="launcher-cta-ghost" onClick={() => setDraft(null)}>
              <ArrowLeft size={16}/>{tCommon('actions.back')}
            </button>
          </header>
          <div className="roster-choices">
            <CatWardrobe variant="panel" value={draft.recipe} onChange={next => setDraft({ ...draft, recipe: next })} />
          </div>
          <footer>
            <button type="button" className="launcher-cta-secondary" onClick={() => setDraft({ ...draft, recipe: rerollCat(draft.recipe) })}>
              <Dices size={16}/>{t('hub.randomRoll')}
            </button>
            <button type="button" className="launcher-cta-primary" onClick={() => {
              save({ tenantId: active.tenantId, role: 'chief', employeeId: agent?.chiefEmployeeId }, draft.recipe);
              setDraft(null);
            }}><Check size={16}/>{t('hub.saveAppearance')}</button>
          </footer>
        </section>
        <CompanionStage recipe={draft.recipe} name={active.name}/>
      </div>
    );
  }

  return (
    <div className="launcher-gallery">
      <aside className="partner-panel glass-sidebar" aria-label="SuperAgent">
        {glass && <SidebarGlass />}
        <div className="partner-content">
          <button type="button" className="partner-create" onClick={onCreateNew}>
            <Plus size={17} />{t('hub.createNew')}
          </button>
          <div className="partner-list" role="group" aria-label={t('hub.partnerListLabel')}
            onKeyDown={e => {
              if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
              e.preventDefault();
              const next = (companies.indexOf(active) + (e.key === 'ArrowUp' ? -1 : 1) + companies.length) % companies.length;
              setChosen(companies[next].tenantId);
              document.getElementById('partner-' + next)?.focus();
            }}>
            {companies.map((company, i) => {
              const summary = launcherSummaries?.[company.tenantId];
              const status = deriveAgentPanelStatus(
                summary?.chiefActivity,
                summary?.chiefOperationalControl.paused,
                summary?.chiefOperationalControl,
              );
              const selected = active.tenantId === company.tenantId;
              const pending = summary?.pendingReviewCount ?? 0;
              const tasks = summary?.activeTaskCount ?? 0;
              return (
                <button type="button" key={company.tenantId} id={'partner-' + i} aria-pressed={selected}
                  className="partner-row" title={company.name} onClick={() => setChosen(company.tenantId)}
                  onDoubleClick={() => onEnterWorkspace(company.tenantId)}>
                  <CatAvatar tenantId={company.tenantId} role="chief" employeeId={summary?.chiefEmployeeId}
                    activity={summary?.chiefActivity} presence={status} mode="icon" size={50} />
                  <span className="partner-details">
                    <b className="truncate">{company.name}</b>
                    <small className="truncate">
                      {summary?.chiefDisplayName && summary.chiefDisplayName !== company.name && summary.chiefDisplayName + ' · '}
                      {pending ? t('hub.pendingReviewCount', { count: pending }) : tasks ? t('hub.activeTaskCount', { count: tasks }) : t('hub.idle')}
                    </small>
                  </span>
                  <AgentStatusPill status={status} />
                </button>
              );
            })}
          </div>
          {renderTools(recipe)}
        </div>
      </aside>

      <CompanionStage
        recipe={recipe}
        presence={agent && deriveAgentPanelStatus(agent.chiefActivity, agent.chiefOperationalControl.paused, agent.chiefOperationalControl)}
        name={active.name}
        onStep={companies.length > 1 ? step : undefined}
        headerActions={
          <div className="scene-actions">
            <button
              type="button"
              className="launcher-cta-secondary"
              disabled={!agent?.chiefEmployeeId}
              onClick={() => setProfileTenantId(active.tenantId)}
            >
              <UserRound size={16} aria-hidden="true" />
              {t('hub.profile')}
            </button>
            <button
              type="button"
              className="launcher-cta-secondary"
              onClick={() => setDraft({ tenant: active.tenantId, recipe })}
            >
              <Shirt size={16} aria-hidden="true" />
              {t('hub.changeOutfit')}
            </button>
            <button
              type="button"
              className="launcher-cta-primary scene-actions-primary"
              onClick={() => onEnterWorkspace(active.tenantId)}
            >
              {t('hub.enterWorkspace')} <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
        }
      />

      {agent?.chiefEmployeeId && (
        <AgentProfileModal
          open={profileTenantId === active.tenantId}
          tenantId={active.tenantId}
          employeeId={agent.chiefEmployeeId}
          initialTab="activity"
          onClose={() => setProfileTenantId(null)}
          onOpenTask={(taskId) => {
            setProfileTenantId(null);
            onEnterWorkspace(active.tenantId);
            useUiStore.getState().openTaskDrawer(taskId);
          }}
          onConfigureModels={
            onConfigureModels
              ? () => {
                  setProfileTenantId(null);
                  onConfigureModels(recipe);
                }
              : undefined
          }
          onOpenOrganization={() => {
            setProfileTenantId(null);
            onEnterWorkspace(active.tenantId);
            useUiStore.getState().setActiveTab('organization');
          }}
        />
      )}
    </div>
  );
};
