import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertTriangle, CheckCircle2, Clock, PauseCircle, ShieldAlert, WifiOff } from 'lucide-react';
import type {
  ApiErrorDetail,
  BlockingReason,
  HostRuntimeStatus,
  HumanDeliveryReceipt,
  RootTaskDeliveryStage,
  TaskStatus,
} from '../../contracts/api';
import {
  describeBlockingReason,
  describeDeliveryStage,
  describeHostStatus,
  formatTaskStatusLabel,
  formatUtcTime,
  type StatusTone,
} from '../../contracts/status-mapping';
import { GlassButton } from '../glass';

const TONE_STYLE: Record<StatusTone, { bg: string; border: string; fg: string; dot: string }> = {
  neutral: {
    bg: 'var(--state-neutral-bg)',
    border: 'var(--state-neutral-border)',
    fg: 'var(--state-neutral)',
    dot: 'var(--state-neutral-dot)',
  },
  info: {
    bg: 'var(--state-info-bg)',
    border: 'var(--state-info-border)',
    fg: 'var(--state-info)',
    dot: 'var(--state-info-dot)',
  },
  brand: {
    bg: 'var(--accent-soft)',
    border: 'var(--accent-border)',
    fg: 'var(--accent)',
    dot: 'var(--accent)',
  },
  success: {
    bg: 'var(--state-success-bg)',
    border: 'var(--state-success-border)',
    fg: 'var(--state-success)',
    dot: 'var(--state-success-dot)',
  },
  warning: {
    bg: 'var(--state-warning-bg)',
    border: 'var(--state-warning-border)',
    fg: 'var(--state-warning)',
    dot: 'var(--state-warning-dot)',
  },
  danger: {
    bg: 'var(--state-danger-bg)',
    border: 'var(--state-danger-border)',
    fg: 'var(--state-danger)',
    dot: 'var(--state-danger-dot)',
  },
};

export function getToneDotColor(tone: StatusTone): string {
  return TONE_STYLE[tone].dot;
}

/**
 * Precision Semantic Status Indicator:
 * - `subtle`: crisp 6px dot + label with zero capsule noise;
 * - `tinted`: 1px hairlined precision badge with restrained semantic wash.
 */
export const StatusPill: React.FC<{
  tone: StatusTone;
  label: string;
  pulse?: boolean;
  emphasis?: 'subtle' | 'tinted';
  className?: string;
}> = ({ tone, label, pulse = false, emphasis = 'tinted', className = '' }) => {
  const s = TONE_STYLE[tone];

  if (emphasis === 'subtle') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap ${className}`.trim()}
        style={{ color: tone === 'neutral' ? 'var(--text-secondary)' : s.fg }}
      >
        <span
          aria-hidden="true"
          className={`h-[6px] w-[6px] rounded-full shrink-0 ${pulse ? 'animate-pulse' : ''}`}
          style={{ backgroundColor: s.dot }}
        />
        {label}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-[1.5px] text-[11.5px] font-medium leading-[17px] whitespace-nowrap ${className}`.trim()}
      style={{
        backgroundColor: s.bg,
        borderColor: s.border,
        color: s.fg,
      }}
    >
      <span
        aria-hidden="true"
        className={`h-[5px] w-[5px] rounded-full shrink-0 ${pulse ? 'animate-pulse' : ''}`}
        style={{ backgroundColor: s.dot }}
      />
      {label}
    </span>
  );
};

export const HostStatusBadge: React.FC<{
  status: HostRuntimeStatus;
  pendingAttentionCount?: number;
  emphasis?: 'subtle' | 'tinted';
}> = ({ status, pendingAttentionCount = 0, emphasis = 'subtle' }) => {
  const p = describeHostStatus(status, pendingAttentionCount);
  const pulse =
    status.primary === 'Activating' ||
    (status.primary === 'Resident' && status.substate === 'Running');
  const resolvedEmphasis =
    status.primary === 'ResourceBlocked' || status.primary === 'OfflineUnknown'
      ? 'tinted'
      : emphasis;
  return <StatusPill tone={p.tone} label={p.overviewLabel} pulse={pulse} emphasis={resolvedEmphasis} />;
};

export const BlockingReasonBadge: React.FC<{
  reason: BlockingReason;
  blockingDetail?: string | null;
  nextRetryAt?: string | null;
}> = ({ reason, blockingDetail, nextRetryAt }) => {
  if (reason === 'none') return null;
  const p = describeBlockingReason(reason, blockingDetail);
  const suffix =
    (reason === 'provider_retrying' || reason === 'app_unavailable_retrying') && nextRetryAt
      ? `（下次尝试 ${formatUtcTime(nextRetryAt)}）`
      : '';
  return <StatusPill tone={p.tone} label={`${p.overviewLabel}${suffix}`} emphasis="tinted" />;
};

export const DeliveryStageBadge: React.FC<{
  stage: RootTaskDeliveryStage;
  receipt: HumanDeliveryReceipt | null;
}> = ({ stage, receipt }) => {
  const p = describeDeliveryStage(stage, receipt);
  const emphasis =
    stage === 'delivered' || stage === 'delivery_unknown' || stage === 'cleanup_pending'
      ? 'tinted'
      : 'subtle';
  return <StatusPill tone={p.tone} label={p.overviewLabel} emphasis={emphasis} />;
};

export const TaskStatusBadge: React.FC<{
  status: TaskStatus;
  held?: true;
  cleanupStatus?: 'cleanup_pending' | 'settled' | null;
}> = ({ status, held, cleanupStatus }) => {
  if (held === true && status !== 'accepted' && status !== 'cancelled') {
    return <StatusPill tone="warning" label={formatTaskStatusLabel(status, held)} />;
  }
  const toneMap: Record<TaskStatus, StatusTone> = {
    assigned: 'info',
    pending_review: 'brand',
    revision_requested: 'warning',
    accepted: 'success',
    cancelled: cleanupStatus === 'cleanup_pending' ? 'danger' : 'neutral',
  };
  const label =
    status === 'cancelled' && cleanupStatus
      ? `已取消 · ${cleanupStatus === 'cleanup_pending' ? '待清理' : '已结清'}`
      : formatTaskStatusLabel(status);
  const emphasis =
    status === 'pending_review' ||
    status === 'revision_requested' ||
    (status === 'cancelled' && cleanupStatus === 'cleanup_pending')
      ? 'tinted'
      : 'subtle';
  return <StatusPill tone={toneMap[status]} label={label} emphasis={emphasis} />;
};

/**
 * Architectural Hairline Squircle Monogram Plate (Monochrome precision instead of pastel circles)
 */
export const AvatarMonogram: React.FC<{
  name: string;
  tone?: 'accent' | 'neutral' | 'success';
  size?: 'sm' | 'md' | 'lg';
}> = ({ name, tone = 'neutral', size = 'md' }) => {
  const initial = Array.from(name.trim())[0] ?? 'A';
  const sizeClass =
    size === 'sm'
      ? 'h-7 w-7 rounded-[7px] text-[12px]'
      : size === 'lg'
        ? 'h-11 w-11 rounded-[10px] text-[16px]'
        : 'h-8 w-8 rounded-[8px] text-[12.5px]';
  const colors =
    tone === 'accent'
      ? {
          backgroundColor: 'var(--cta-bg)',
          borderColor: 'var(--canvas-hairline-strong)',
          color: 'var(--cta-fg)',
        }
      : tone === 'success'
        ? {
            backgroundColor: 'var(--state-success-bg)',
            borderColor: 'var(--state-success-border)',
            color: 'var(--state-success)',
          }
        : {
            backgroundColor: 'var(--canvas-surface-subtle)',
            borderColor: 'var(--canvas-hairline)',
            color: 'var(--text-primary)',
          };

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center border font-semibold select-none ${sizeClass}`}
      style={colors}
    >
      {initial}
    </span>
  );
};

export const FailClosedBanner: React.FC<{
  title: string;
  asOf?: string | null;
  error?: ApiErrorDetail | null;
  onRetry?: () => void;
}> = ({ title, asOf, error, onRetry }) => (
  <div
    role="alert"
    className="flex items-start justify-between gap-3 rounded-[10px] border px-4 py-3 text-[13px]"
    style={{
      backgroundColor: 'var(--state-danger-bg)',
      borderColor: 'var(--state-danger-border)',
      color: 'var(--state-danger)',
    }}
  >
    <div className="flex items-start gap-2.5 min-w-0">
      <WifiOff className="h-4 w-4 mt-0.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
      <div className="min-w-0">
        <div className="font-semibold">{title}</div>
        <div className="mt-0.5 text-[12.5px] opacity-90 break-words">
          {error?.message ?? '无法获取该域最新数据，界面保持诚实离线态。'}
          {asOf ? `（最近已知快照 ${formatUtcTime(asOf)}）` : ''}
        </div>
      </div>
    </div>
    {onRetry && (
      <GlassButton variant="subtle" size="sm" onClick={onRetry}>
        重试
      </GlassButton>
    )}
  </div>
);

export const SafeMarkdown: React.FC<{ content: string; className?: string }> = ({
  content,
  className = '',
}) => (
  <div className={`safe-markdown ${className}`}>
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      components={{
        a: ({ href, children }) => {
          const safeHref =
            typeof href === 'string' && /^https?:\/\//i.test(href) ? href : undefined;
          if (!safeHref) {
            return <span className="underline opacity-80">{children}</span>;
          }
          return (
            <a
              href={safeHref}
              onClick={(e) => {
                e.preventDefault();
                void window.humanConsoleBridge?.openExternal(safeHref);
              }}
              rel="noreferrer noopener"
            >
              {children}
            </a>
          );
        },
        table: ({ children }) => (
          <div className="safe-markdown-table-wrap">
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {content}
    </ReactMarkdown>
  </div>
);

export function blockingIcon(reason: BlockingReason): React.ReactNode {
  switch (reason) {
    case 'none':
      return <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />;
    case 'admin_paused':
      return <PauseCircle className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />;
    case 'offline_unknown':
      return <WifiOff className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />;
    case 'provider_auth_or_config_error':
    case 'resource_blocked':
    case 'recovery_blocked':
    case 'context_blocked':
      return <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />;
    case 'waiting_permit':
    case 'waiting_worker_capacity':
      return <Clock className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />;
    default:
      return <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />;
  }
}
