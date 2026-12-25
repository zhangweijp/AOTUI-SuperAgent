import React from 'react';
import { ArrowLeft, Cat } from 'lucide-react';
import type { ThemePreference } from '../../../shared/bridge';
import type {
  BootstrapStatusResponse,
  CompanySummary,
  ModelProfileSummary,
  ModelProvider,
  WorkspaceLauncherSummary,
} from '../../contracts/api';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';
import { SettingsTools } from '../../components/glass/SettingsTools';
import { useTranslation } from '../../i18n/react';
import { ModelSettingsPage } from '../onboarding/ModelSettingsPage';
import { SettingsPage } from '../onboarding/SettingsPage';
import { LauncherHub } from './LauncherHub';
import { LauncherWizard } from './LauncherWizard';
import './launcher.css';

export interface SuperAgentLauncherProps {
  view: 'hub' | 'wizard' | 'models';
  returnView: 'hub' | 'wizard';
  companies: CompanySummary[];
  launcherSummaries?: Record<string, WorkspaceLauncherSummary>;
  modelProfiles: ModelProfileSummary[];
  modelAssignments?: BootstrapStatusResponse['modelAssignments'];
  modelProviders?: ModelProvider[];
  managedNativeProviderIds?: string[];
  supportsRoleModelProfileIds: boolean;
  isInitialSetup: boolean;
  wizardInitialStep?: 1 | 2 | 3;
  themePreference: ThemePreference;
  onChangeTheme: (theme: ThemePreference) => void;
  isMac: boolean;
  onEnterWorkspace: (tenantId: string) => void;
  onOpenWizard: () => void;
  onOpenHub: () => void;
  onOpenModels: (from: 'hub' | 'wizard') => void;
  onReturnFromModels: () => void;
}

export const SuperAgentLauncher: React.FC<SuperAgentLauncherProps> = ({
  view,
  returnView,
  companies,
  launcherSummaries,
  modelProfiles,
  modelAssignments,
  modelProviders,
  managedNativeProviderIds,
  supportsRoleModelProfileIds,
  isInitialSetup,
  wizardInitialStep,
  themePreference,
  onChangeTheme,
  isMac,
  onEnterWorkspace,
  onOpenWizard,
  onOpenHub,
  onOpenModels,
  onReturnFromModels,
}) => {
  const { t } = useTranslation('launcher');
  // Settings temporarily cover the current launcher screen. Keep the selected
  // companion and unsaved fitting-room draft when returning from settings.
  const underlyingView = view === 'models' ? returnView : view;
  const showBackToHub = companies.length > 0;

  // Capture the visible draft only when opening settings. Previewing a
  // theme must never write a fitting-room or creation draft to the store.
  const [preview, setPreview] = React.useState<CatAvatarRecipe>();
  const renderTools = (recipe: CatAvatarRecipe) => (
    <SettingsTools
      theme={themePreference}
      onChangeTheme={onChangeTheme}
      onSettings={() => { setPreview(recipe); onOpenModels(underlyingView); }}
    />
  );
  const renderToolbar = (recipe: CatAvatarRecipe) => (
    <header className="launcher-topbar titlebar-drag" data-mac={isMac}>
      <div className="launcher-topbar-left titlebar-no-drag">
        {showBackToHub ? (
          <button
            type="button"
            className="launcher-nav-btn"
            onClick={onOpenHub}
          >
            <ArrowLeft size={14} strokeWidth={2} aria-hidden="true" />
            {t('topbar.backToAll')}
          </button>
        ) : (
          <div className="launcher-brand">
            <span className="launcher-brand-mark">
              <Cat size={24} strokeWidth={1.8} aria-hidden="true" />
            </span>
            <span>SuperAgent</span>
          </div>
        )}
      </div>

      {renderTools(recipe)}
    </header>
  );

  return (
    <div className="launcher-shell" data-mac={isMac}>
      <div className="launcher-stage" data-view={view}>
        <div className="launcher-body">
          {underlyingView === 'hub' && (
            <LauncherHub
              companies={companies}
              launcherSummaries={launcherSummaries}
              renderTools={renderTools}
              onEnterWorkspace={onEnterWorkspace}
              onCreateNew={onOpenWizard}
              onConfigureModels={(recipe) => {
                setPreview(recipe);
                onOpenModels(underlyingView);
              }}
            />
          )}

          {underlyingView === 'wizard' && (
            <LauncherWizard
              renderToolbar={renderToolbar}
              key={`wizard-${wizardInitialStep ?? 'default'}`}
              modelProfiles={modelProfiles}
              modelProviders={modelProviders}
              managedNativeProviderIds={managedNativeProviderIds}
              supportsRoleModelProfileIds={supportsRoleModelProfileIds}
              isInitialSetup={isInitialSetup}
              initialStep={wizardInitialStep}
              initialCreatedTenant={
                wizardInitialStep === 3 && companies[0]
                  ? { tenantId: companies[0].tenantId, name: companies[0].name }
                  : null
              }
              onComplete={onEnterWorkspace}
              onCancel={companies.length > 0 ? onOpenHub : undefined}
            />
          )}

          {view === 'models' && (
            <div className="launcher-models-host">
              <SettingsPage companies={companies} launcher={{
                preview,
                onBack: onReturnFromModels,
                label: returnView === 'wizard' ? t('topbar.backToWizard') : t('topbar.backToHub'),
              }}>
                <ModelSettingsPage
                  profiles={modelProfiles}
                  modelAssignments={modelAssignments}
                  supported={managedNativeProviderIds}
                  directory={modelProviders}
                />
              </SettingsPage>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
