import type { QueryClient } from '@tanstack/react-query';
import { tenantQueryKey } from '../../context/AppRuntimeContext';
import type { CompanyOverviewResponse, GovernanceHostSnapshot, GovernanceAgentHostState } from '../../contracts/api';
import { canResumeGovernanceAgent } from '../../contracts/status-mapping';
import { tNs } from '../../i18n';

export { deriveAgentPanelStatus } from '../../contracts/status-mapping';

// Apply a confirmed action immediately, before the background refresh returns.
export function applyControlReceipt(cache: QueryClient, tenantId: string, agent: GovernanceAgentHostState) {
  const key = tenantQueryKey(tenantId, 'governance_host');
  const snapshot = cache.getQueryData<GovernanceHostSnapshot>(key);
  const old = snapshot?.agents.find(row => row.agentId === agent.agentId);
  if (old && old.operationalControl.controlRevision > agent.operationalControl.controlRevision) return;
  // A governance refresh can win the race with this receipt. The launcher has its own cache.
  if (agent.role === 'chief') void cache.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
  if (!snapshot || !old || old.operationalControl.controlRevision === agent.operationalControl.controlRevision) return;

  cache.setQueryData(key, { ...snapshot, agents: snapshot.agents.map(row => row === old ? agent : row) });
  cache.setQueryData<CompanyOverviewResponse>(tenantQueryKey(tenantId, 'overview'), overview => {
    const pulse = overview?.sections.activePulse;
    if (!overview || !pulse?.data) return overview;
    const data = pulse.data.map(row => row.agentId === agent.agentId ? agent.activity : row);
    return { ...overview, sections: { ...overview.sections, activePulse: { ...pulse, data } } };
  });
}

export function formatReadableToolName(toolName: string): {
  app: string | null;
  label: string;
} {
  const parts = toolName.split('-');
  if (parts.length >= 3) {
    return {
      app: parts[0],
      label: `${parts[1]}.${parts.slice(2).join('-')}`,
    };
  }
  return { app: null, label: toolName };
}

export function canTogglePower(agent?: GovernanceAgentHostState | null): {
  enabled: boolean;
  action: 'pause' | 'resume';
  label: string;
  disabledReason?: string;
} {
  if (!agent) {
    return {
      enabled: false,
      action: 'pause',
      label: tNs('status', 'agentPanel.stop'),
      disabledReason: tNs('status', 'agentPanel.fetchingStatus'),
    };
  }
  const paused = agent.operationalControl.paused;
  const isClosing = agent.activity.hostStatus.primary === 'Closing';
  const isBlocked =
    agent.activity.hostStatus.primary === 'ResourceBlocked' ||
    agent.operationalControl.recoveryBlocked;
  const isRestarting = !paused && !isBlocked && (agent.operationalControl.restarting === true || isClosing);
  const canResume = !paused && !isRestarting && canResumeGovernanceAgent(agent);
  const action: 'pause' | 'resume' = paused || canResume ? 'resume' : 'pause';
  const label = tNs(
    'status',
    paused ? 'agentPanel.start' : canResume ? 'agentPanel.resume' : 'agentPanel.stop',
  );
  if (agent.operationalControl.modelCutoverPending) {
    return { enabled: false, action, label, disabledReason: tNs('status', 'agentPanel.cutoverPending') };
  }
  if (action === 'resume' && agent.operationalControl.revocationConverging) {
    return { enabled: false, action, label, disabledReason: tNs('status', 'agentPanel.revocationConverging') };
  }
  if ((paused || canResume) && agent.activity.employmentStatus !== 'active') {
    return {
      enabled: false,
      action,
      label,
      disabledReason: tNs(
        'status',
        paused ? 'agentPanel.inactiveCannotStart' : 'agentPanel.inactiveCannotResume',
      ),
    };
  }
  return { enabled: true, action, label };
}

export function canRestartAgent(agent?: GovernanceAgentHostState | null): {
  visible: boolean;
  enabled: boolean;
  disabledReason?: string;
} {
  if (!agent) {
    return { visible: false, enabled: false, disabledReason: tNs('status', 'agentPanel.fetchingStatus') };
  }
  const paused = agent.operationalControl.paused;
  const isClosing = agent.activity.hostStatus.primary === 'Closing';
  const isBlocked =
    agent.activity.hostStatus.primary === 'ResourceBlocked' ||
    agent.operationalControl.recoveryBlocked;
  const isRestarting = !paused && !isBlocked && (agent.operationalControl.restarting === true || isClosing);
  if (paused || isClosing || isRestarting) {
    return { visible: false, enabled: false };
  }
  if (agent.activity.employmentStatus !== 'active') {
    return { visible: true, enabled: false, disabledReason: tNs('status', 'agentPanel.inactiveCannotRestart') };
  }
  if (agent.operationalControl.modelCutoverPending) {
    return { visible: true, enabled: false, disabledReason: tNs('status', 'agentPanel.cutoverPending') };
  }
  if (agent.operationalControl.recoveryBlocked) {
    return { visible: true, enabled: false, disabledReason: tNs('status', 'agentPanel.recoveryBlocked') };
  }
  if (agent.operationalControl.revocationConverging) {
    return { visible: true, enabled: false, disabledReason: tNs('status', 'agentPanel.revocationConverging') };
  }
  return { visible: true, enabled: true };
}
