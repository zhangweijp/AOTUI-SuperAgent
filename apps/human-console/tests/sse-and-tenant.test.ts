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
  beforeEach(() => {
    useUiStore.setState({
      activeTenantId: 'tenant_a',
      tenantSwitchGeneration: 1,
      activeTab: 'overview',
      chiefFloatingMode: 'panel',
      selectedTaskId: 'task_1',
      selectedConversationId: 'conv_1',
      selectedEmployeeId: 'emp_1',
      chiefQuoteDraft: {
        tenantId: 'tenant_a',
        quote: {
          sourceKind: 'audit_message',
          sourceConversationId: 'conv_1',
          sourceMessageId: 'm1',
          sourceLabel: '私聊摘录',
          excerpt: '仅限 A 公司的私聊内容',
          capturedAt: '2026-12-10T12:00:00.000Z',
        },
      },
    });
  });

  it('enforces strict mutual exclusion between Chief main tab and floating orb/panel', () => {
    expect(isChiefFloatingVisible('chief')).toBe(false);
    expect(isChiefFloatingVisible('overview')).toBe(true);
    expect(isChiefFloatingVisible('conversations')).toBe(true);
    expect(isChiefFloatingVisible('tasks')).toBe(true);
    expect(isChiefFloatingVisible('organization')).toBe(true);
    expect(isChiefFloatingVisible('governance')).toBe(true);
  });

  it('atomically clears drawers, selections, and unsent Chief quote draft on switchTenant', () => {
    const nextGen = useUiStore.getState().switchTenant('tenant_b');
    const state = useUiStore.getState();

    expect(nextGen).toBe(2);
    expect(state.activeTenantId).toBe('tenant_b');
    expect(state.selectedTaskId).toBeNull();
    expect(state.selectedConversationId).toBeNull();
    expect(state.selectedEmployeeId).toBeNull();
    expect(state.chiefQuoteDraft).toBeNull();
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
