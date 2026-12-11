import type {
  TenantInvalidationEvent,
  TenantInvalidationResource,
} from '../contracts/api';

export type InvalidationDecision =
  | { action: 'ignore'; reason: 'wrong_tenant' | 'duplicate_or_stale_seq' }
  | { action: 'invalidate'; resources: TenantInvalidationResource[] }
  | {
      action: 'full_refresh';
      reason: 'epoch_changed' | 'seq_gap';
      resources: TenantInvalidationResource[];
    };

/**
 * X10 SSE 序列与代际状态机（纯逻辑，供真实 EventSource 订阅与 Node Vitest 共用）：
 * - 严格绑定当前 activeTenantId；
 * - streamEpoch 切换时，旧代际 seq 不参与比较，重置基线并触发全量重拉；
 * - 同一 streamEpoch 内 seq <= lastSeq 幂等忽略；seq > lastSeq + 1 判为缺口触发全量重拉；
 * - 支持在权威快照拉取期间缓冲失效并按 resources 去重合并，快照落盘后一次性回放。
 */
export class TenantStreamTracker {
  private readonly tenantId: string;
  private streamEpoch: string | null = null;
  private lastSeq: number | null = null;
  private snapshotInFlight = false;
  private bufferedResources = new Set<TenantInvalidationResource>();
  private bufferedFullRefresh = false;

  constructor(tenantId: string) {
    this.tenantId = tenantId;
  }

  get state(): { tenantId: string; streamEpoch: string | null; lastSeq: number | null } {
    return {
      tenantId: this.tenantId,
      streamEpoch: this.streamEpoch,
      lastSeq: this.lastSeq,
    };
  }

  beginSnapshotLoad(): void {
    this.snapshotInFlight = true;
  }

  endSnapshotLoad(): {
    needsFullRefresh: boolean;
    coalescedResources: TenantInvalidationResource[];
  } {
    this.snapshotInFlight = false;
    const needsFullRefresh = this.bufferedFullRefresh;
    const coalescedResources = Array.from(this.bufferedResources);
    this.bufferedFullRefresh = false;
    this.bufferedResources.clear();
    return { needsFullRefresh, coalescedResources };
  }

  process(event: TenantInvalidationEvent): InvalidationDecision {
    if (event.tenantId !== this.tenantId) {
      return { action: 'ignore', reason: 'wrong_tenant' };
    }

    if (!Number.isSafeInteger(event.seq) || event.seq < 0) {
      return { action: 'ignore', reason: 'duplicate_or_stale_seq' };
    }

    // 首次收到事件或流换代：旧代际 seq 不参与比较
    if (this.streamEpoch === null || event.streamEpoch !== this.streamEpoch) {
      const isEpochChange = this.streamEpoch !== null;
      this.streamEpoch = event.streamEpoch;
      this.lastSeq = event.seq;

      if (this.snapshotInFlight) {
        if (isEpochChange) {
          this.bufferedFullRefresh = true;
        } else {
          for (const res of event.resources) this.bufferedResources.add(res);
        }
        return { action: 'ignore', reason: 'duplicate_or_stale_seq' };
      }

      if (isEpochChange) {
        return {
          action: 'full_refresh',
          reason: 'epoch_changed',
          resources: event.resources,
        };
      }
      return { action: 'invalidate', resources: event.resources };
    }

    // 同一 streamEpoch 内比较安全整数 seq
    if (this.lastSeq !== null && event.seq <= this.lastSeq) {
      return { action: 'ignore', reason: 'duplicate_or_stale_seq' };
    }

    const hadGap = this.lastSeq !== null && event.seq > this.lastSeq + 1;
    this.lastSeq = event.seq;

    if (this.snapshotInFlight) {
      if (hadGap) {
        this.bufferedFullRefresh = true;
      } else {
        for (const res of event.resources) this.bufferedResources.add(res);
      }
      return { action: 'ignore', reason: 'duplicate_or_stale_seq' };
    }

    if (hadGap) {
      return {
        action: 'full_refresh',
        reason: 'seq_gap',
        resources: event.resources,
      };
    }

    return { action: 'invalidate', resources: event.resources };
  }
}

export function isValidInvalidationEvent(raw: unknown): raw is TenantInvalidationEvent {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.tenantId === 'string' &&
    typeof candidate.streamEpoch === 'string' &&
    typeof candidate.seq === 'number' &&
    Number.isSafeInteger(candidate.seq) &&
    candidate.seq >= 0 &&
    typeof candidate.asOf === 'string' &&
    Array.isArray(candidate.resources)
  );
}
