import { beforeEach, describe, expect, it } from 'vitest';
import { TenantStreamTracker } from '../src/renderer/services/sse-manager';
import {
  isChiefFloatingVisible,
  pinnedConversationsStorageKey,
  readPinnedConversations,
  useUiStore,
  writePinnedConversations,
} from '../src/renderer/stores/ui-preferences';

describe('X10 TenantStreamTracker SSE sequencing & epoch isolation', () => {
  it('ignores wrong-tenant and duplicate/stale seq within the same streamEpoch', () => {
    const tracker = new TenantStreamTracker('tenant_a');

    expect(
      tracker.process({
        tenantId: 'tenant_b',
        streamEpoch: 'e1',
        seq: 1,
        asOf: '2026-12-10T12:00:00.000Z',
        resources: ['overview'],
      }),
    ).toEqual({ action: 'ignore', reason: 'wrong_tenant' });

    expect(
      tracker.process({
        tenantId: 'tenant_a',
        streamEpoch: 'e1',
        seq: 5,
        asOf: '2026-12-10T12:00:01.000Z',
        resources: ['tasks'],
      }),
    ).toEqual({ action: 'invalidate', resources: ['tasks'] });

    expect(
      tracker.process({
        tenantId: 'tenant_a',
        streamEpoch: 'e1',
        seq: 5,
        asOf: '2026-12-10T12:00:02.000Z',
        resources: ['tasks'],
      }),
    ).toEqual({ action: 'ignore', reason: 'duplicate_or_stale_seq' });
  });

  it('triggers full_refresh on seq gap and resets without comparing old seq when streamEpoch changes', () => {
    const tracker = new TenantStreamTracker('tenant_a');
    tracker.process({
      tenantId: 'tenant_a',
      streamEpoch: 'e1',
      seq: 10,
      asOf: '2026-12-10T12:00:00.000Z',
      resources: ['overview'],
    });

    // Gap: 10 -> 13
    expect(
      tracker.process({
        tenantId: 'tenant_a',
        streamEpoch: 'e1',
        seq: 13,
        asOf: '2026-12-10T12:00:01.000Z',
        resources: ['tasks'],
      }),
    ).toEqual({ action: 'full_refresh', reason: 'seq_gap', resources: ['tasks'] });

    // New streamEpoch with lower seq=1 MUST NOT be ignored as stale; old epoch seq is not compared
    expect(
      tracker.process({
        tenantId: 'tenant_a',
        streamEpoch: 'e2',
        seq: 1,
        asOf: '2026-12-10T12:01:00.000Z',
        resources: ['overview'],
      }),
    ).toEqual({ action: 'full_refresh', reason: 'epoch_changed', resources: ['overview'] });
    expect(tracker.state).toEqual({ tenantId: 'tenant_a', streamEpoch: 'e2', lastSeq: 1 });
  });

  it('buffers and coalesces invalidations arriving during snapshot load', () => {
    const tracker = new TenantStreamTracker('tenant_a');
    tracker.beginSnapshotLoad();
    tracker.process({
      tenantId: 'tenant_a',
      streamEpoch: 'e1',
      seq: 1,
      asOf: '2026-12-10T12:00:00.000Z',
      resources: ['tasks', 'overview'],
    });
    tracker.process({
      tenantId: 'tenant_a',
      streamEpoch: 'e1',
      seq: 2,
      asOf: '2026-12-10T12:00:01.000Z',
      resources: ['overview', 'chief_messages'],
    });

    const flushed = tracker.endSnapshotLoad();
    expect(flushed.needsFullRefresh).toBe(false);
    expect(flushed.coalescedResources.sort()).toEqual(['chief_messages', 'overview', 'tasks']);
  });
});

describe('Chief mutual exclusion, atomic switchTenant & tenant-isolated local Pin', () => {
  const legacySend = {
    input: {
      operationKey: 'quote', content: '提问',
      quotedContext: {
        sourceKind: 'audit_message' as const, sourceConversationId: 'conv_1', sourceMessageId: 'm1',
        sourceLabel: '私聊摘录', excerpt: '仅限 A 公司的私聊内容', capturedAt: '2026-12-10T12:00:00.000Z',
      },
    },
    error: '回执丢失',
  };

  beforeEach(() => {
    useUiStore.setState({
      activeTenantId: 'tenant_a',
      tenantSwitchGeneration: 1,
      activeTab: 'tasks',
      chiefSends: {},
      chiefDraftFiles: {},
      chiefDraftTextByTenant: {},
      repairProfileId: null,
      chiefFloatingMode: 'panel',
      selectedTaskId: 'task_1',
      selectedConversationId: 'conv_1',
      selectedEmployeeId: 'emp_1',
    });
  });

  it('keeps file-only drafts scoped and retries only the same attachment selection', () => {
    const ui = useUiStore.getState();
    const files = [new File(['draft'], 'notes.md')];
    ui.setChiefFiles('tenant_a', files);
    const initial = { content: '', files, operationKey: 'first' };
    expect(ui.beginChiefSend('tenant_a', initial)).toBe(initial);
    ui.settleChiefSend('tenant_a', 'first', 'lost receipt');
    ui.switchTenant('tenant_b');
    expect(useUiStore.getState().chiefDraftFiles.tenant_b).toBeUndefined();
    ui.switchTenant('tenant_a');
    expect(useUiStore.getState().chiefDraftFiles.tenant_a).toBe(files);
    expect(ui.beginChiefSend('tenant_a', {...initial,operationKey:'retry'})).toBe(initial);
    ui.settleChiefSend('tenant_a','first','lost receipt');
    const changed = { content: '', files: [new File(['changed'], 'notes.md')], operationKey: 'second' };
    ui.setChiefFiles('tenant_a',changed.files);
    expect(ui.beginChiefSend('tenant_a',changed)).toBe(changed);
    ui.settleChiefSend('tenant_a','first');
    expect(useUiStore.getState().chiefDraftFiles.tenant_a).toBe(changed.files);
    ui.settleChiefSend('tenant_a','second');
    expect(useUiStore.getState().chiefDraftFiles.tenant_a).toBeUndefined();
  });

  it('enforces strict mutual exclusion between Chief main tab and floating orb/panel', () => {
    expect(isChiefFloatingVisible('chief')).toBe(false);
    expect(isChiefFloatingVisible('conversations')).toBe(true);
    expect(isChiefFloatingVisible('tasks')).toBe(true);
    expect(isChiefFloatingVisible('organization')).toBe(true);
    expect(isChiefFloatingVisible('governance')).toBe(true);
  });

  it('atomically clears drawers and selections on switchTenant', () => {
    const nextGen = useUiStore.getState().switchTenant('tenant_b');
    const state = useUiStore.getState();

    expect(nextGen).toBe(2);
    expect(state.activeTenantId).toBe('tenant_b');
    expect(state.selectedTaskId).toBeNull();
    expect(state.selectedConversationId).toBeNull();
    expect(state.selectedEmployeeId).toBeNull();
  });

  it('rejects new quotes and never resends an old quote when retrying the same text', () => {
    const ui = useUiStore.getState();
    expect(ui.beginChiefSend('tenant_a', legacySend.input)).toBeNull();
    useUiStore.setState({ chiefSends: { tenant_a: legacySend } });
    const plain = { operationKey: 'plain', content: legacySend.input.content };
    expect(ui.beginChiefSend('tenant_a', plain)).toBe(plain);
  });

  it('reuses the operation key only for the same intent and keeps a newer draft', () => {
    const ui = useUiStore.getState();
    const input = { operationKey: 'first', content: '提问' };
    ui.setChiefDraftText('tenant_a', input.content);
    expect(ui.beginChiefSend('tenant_a', input)).toBe(input);
    expect(ui.beginChiefSend('tenant_a', input)).toBeNull();
    ui.settleChiefSend('tenant_a', 'first', '回执丢失');
    expect(ui.beginChiefSend('tenant_a', { ...input, operationKey: 'retry' })).toBe(input);
    ui.settleChiefSend('tenant_a', 'first', '回执丢失');
    const next = { operationKey: 'new', content: '改过的问题' };
    expect(ui.beginChiefSend('tenant_a', next)).toBe(next);
    ui.setChiefDraftText('tenant_a', '第二个问题');
    ui.settleChiefSend('tenant_a', 'first');
    expect(useUiStore.getState().chiefSends.tenant_a?.input).toBe(next);
    ui.settleChiefSend('tenant_a', 'new');
    expect(useUiStore.getState().chiefDraftTextByTenant.tenant_a).toBe('第二个问题');
    expect(useUiStore.getState().chiefSends.tenant_a).toBeUndefined();
  });

  it('keeps credential repair and pending sends in the original workspace', () => {
    const ui = useUiStore.getState();
    useUiStore.setState({ chiefSends: { tenant_a: legacySend } });
    ui.repairModel('tenant_a', 'profile_a');
    expect(useUiStore.getState().repairProfileId).toBe('profile_a');
    ui.switchTenant('tenant_b');
    expect(useUiStore.getState().chiefSends.tenant_a).toBeUndefined();
    ui.repairModel('tenant_a', 'profile_a');
    expect(useUiStore.getState().repairProfileId).toBeNull();
    expect(ui.beginChiefSend('tenant_a', { operationKey: 'old', content: '来自 A' })).toBeNull();
  });

  it('isolates pinned conversation lists strictly per tenantId', () => {
    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };

    writePinnedConversations('tenant_a', ['conv_1', 'conv_2'], fakeStorage);
    writePinnedConversations('tenant_b', ['conv_9'], fakeStorage);

    expect(pinnedConversationsStorageKey('tenant_a')).not.toBe(
      pinnedConversationsStorageKey('tenant_b'),
    );
    expect(readPinnedConversations('tenant_a', fakeStorage)).toEqual(['conv_1', 'conv_2']);
    expect(readPinnedConversations('tenant_b', fakeStorage)).toEqual(['conv_9']);
  });
});
