import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertTriangle, Clock, PauseCircle, WifiOff } from 'lucide-react';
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
  type AgentPresence,
  type StatusTone,
} from '../../contracts/status-mapping';
import { GlassButton } from '../glass';
import { useTranslation } from '../../i18n/react';

const TONE_STYLE: Record<StatusTone, { bg: string; dot: string; fg: string }> = {
  neutral: { bg: 'var(--state-neutral-bg)', dot: 'var(--state-neutral-dot)', fg: 'var(--state-neutral)' },
  info: { bg: 'var(--state-info-bg)', dot: 'var(--state-info-dot)', fg: 'var(--state-info)' },
  queued: { bg: 'var(--state-ai-bg)', dot: 'var(--state-ai-dot)', fg: 'var(--state-ai)' },
  brand: { bg: 'var(--state-info-bg)', dot: 'var(--state-info-dot)', fg: 'var(--state-info)' },
  success: { bg: 'var(--state-success-bg)', dot: 'var(--state-success-dot)', fg: 'var(--state-success)' },
  warning: { bg: 'var(--state-warning-bg)', dot: 'var(--state-warning-dot)', fg: 'var(--state-warning)' },
  danger: { bg: 'var(--state-danger-bg)', dot: 'var(--state-danger-dot)', fg: 'var(--state-danger)' },
};

export function getToneDotColor(tone: StatusTone): string {
  return TONE_STYLE[tone].dot;
}

/**
 * Precision Semantic Status Indicator:
 * - `subtle`: crisp 6px dot (optional) + label with zero capsule noise;
 * - `tinted`: clean semantic wash badge with optional leading dot.
 */
export const StatusPill: React.FC<{
  tone: StatusTone;
  label: string;
  title?: string;
  pulse?: boolean;
  emphasis?: 'subtle' | 'tinted';
  showDot?: boolean;
  neutralText?: boolean;
  className?: string;
}> = ({ tone, label, title, pulse = false, emphasis = 'tinted', showDot = true, neutralText = false, className = '' }) => {
  const s = TONE_STYLE[tone];

  if (emphasis === 'subtle') {
    return (
      <span
        title={title}
        className={`inline-flex items-center ${showDot ? 'gap-1.5' : ''} max-w-full text-[12px] font-medium ${className}`.trim()}
        style={{
          color: tone === 'neutral' ? 'var(--text-secondary)' : showDot ? 'var(--text-primary)' : s.dot,
        }}
      >
        {showDot && (
          <span
            aria-hidden="true"
            className={`h-[6px] w-[6px] rounded-full shrink-0 ${pulse ? 'animate-pulse' : ''}`}
            style={{ backgroundColor: s.dot }}
          />
        )}
        <span className="min-w-0 break-words">{label}</span>
      </span>
    );
  }

  return (
    <span
      title={title}
      className={`status-badge inline-flex items-center ${showDot ? 'gap-1.5 px-2' : 'px-2.5'} rounded-[6px] py-[1.5px] text-[11.5px] max-w-full font-medium leading-[17px] ${className}`.trim()}
      style={{
        backgroundColor: s.bg,
        color: neutralText ? 'var(--text-primary)' : s.fg,
      }}
    >
      {showDot && (
        <span
          aria-hidden="true"
          className={`h-[5px] w-[5px] rounded-full shrink-0 ${pulse ? 'animate-pulse' : ''}`}
          style={{ backgroundColor: s.dot }}
        />
      )}
      <span className="min-w-0 break-words">{label}</span>
    </span>
  );
};

export function AgentStatusMark({ status }: { status: AgentPresence }) {
  const Icon = status.warning || status.kind === 'error' ? AlertTriangle :
    status.kind === 'queued' ? Clock : status.kind === 'stopped' ? PauseCircle : null;
  const color = getToneDotColor(status.warning && status.kind === 'stopped' ? 'warning' : status.tone);
  const label = status.warning ? [status.label, status.warning].join(' · ') : status.label;
  return <span className="inline-flex shrink-0 items-center" title={label} role="img" aria-label={label} style={{ color }}>
    {Icon ? <Icon size={13} aria-hidden="true" /> :
      <span className={`h-2 w-2 rounded-full bg-current ${status.pulse ? 'motion-safe:animate-pulse' : ''}`} />}
  </span>;
}

export function AgentStatusPill({ status }: { status: AgentPresence }) {
  const { tone, label, title } = status;
  const s = TONE_STYLE[tone];
  return <span title={title} className="status-badge inline-flex shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 py-[1.5px] text-[11.5px] font-medium leading-[17px]"
    style={{ backgroundColor: s.bg, color: s.fg }}>
    {status.kind !== 'standby' && status.kind !== 'loading' && <AgentStatusMark status={status} />}
    {label}
  </span>;
}

export const HostStatusBadge: React.FC<{
  status: HostRuntimeStatus;
  pendingAttentionCount?: number;
  emphasis?: 'subtle' | 'tinted';
}> = ({ status, pendingAttentionCount = 0 }) => {
  useTranslation('status');
  const p = describeHostStatus(status, pendingAttentionCount);
  return <StatusPill tone={p.tone} label={p.overviewLabel} title={p.inspectorLabel} emphasis="tinted" showDot={false} />;
};

export const BlockingReasonBadge: React.FC<{
  reason: BlockingReason;
  blockingDetail?: string | null;
  nextRetryAt?: string | null;
}> = ({ reason, blockingDetail, nextRetryAt }) => {
  const { t } = useTranslation('status');
  if (reason === 'none') return null;
  const p = describeBlockingReason(reason, blockingDetail);
  const suffix =
    (reason === 'provider_retrying' || reason === 'app_unavailable_retrying') && nextRetryAt
      ? t('blocking.nextRetrySuffix', { time: formatUtcTime(nextRetryAt) })
      : '';
  return <StatusPill tone={p.tone} label={p.overviewLabel} title={`${p.inspectorDetail}${suffix}`} emphasis="tinted" showDot={false} />;
};

export const DeliveryStageBadge: React.FC<{
  stage: RootTaskDeliveryStage;
  receipt: HumanDeliveryReceipt | null;
  labelOnly?: boolean;
}> = ({ stage, receipt, labelOnly = false }) => {
  useTranslation('status');
  const p = describeDeliveryStage(stage, receipt);
  const emphasis =
    stage === 'delivered' || stage === 'delivery_unknown' || stage === 'cleanup_pending'
      ? 'tinted'
      : 'subtle';
  return <StatusPill tone={p.tone} label={p.overviewLabel} title={p.taskDetailLabel} emphasis={labelOnly ? 'tinted' : emphasis} showDot={!labelOnly} neutralText={labelOnly} />;
};

export const TaskStatusBadge: React.FC<{
  status: TaskStatus;
  held?: true;
  cleanupStatus?: 'cleanup_pending' | 'settled' | null;
  labelOnly?: boolean;
}> = ({ status, held, labelOnly = false }) => {
  useTranslation('status');
  if (held === true && status !== 'accepted' && status !== 'cancelled') {
    return <StatusPill tone="warning" label={formatTaskStatusLabel(status, held)} showDot={!labelOnly} neutralText={labelOnly} />;
  }
  const toneMap: Record<TaskStatus, StatusTone> = {
    assigned: 'neutral',
    pending_review: 'warning',
    revision_requested: 'warning',
    accepted: 'success',
    cancelled: 'neutral',
  };
  const label = formatTaskStatusLabel(status);
  const emphasis =
    status === 'pending_review' ||
    status === 'revision_requested'
      ? 'tinted'
      : 'subtle';
  return <StatusPill tone={labelOnly && status === 'assigned' ? 'info' : toneMap[status]} label={label} emphasis={labelOnly ? 'tinted' : emphasis} showDot={!labelOnly} neutralText={labelOnly} />;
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
          backgroundColor: 'var(--state-ai-bg)',
          color: 'var(--text-primary)',
        }
      : tone === 'success'
        ? {
            backgroundColor: 'var(--state-success-bg)',
            color: 'var(--state-success)',
          }
        : {
            backgroundColor: 'var(--canvas-surface-subtle)',
            color: 'var(--text-primary)',
          };

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center font-semibold select-none ${sizeClass}`}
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
}> = ({ title, asOf, error, onRetry }) => {
  const { t } = useTranslation('common');
  return (
  <div
    role="alert"
    className="flex items-start justify-between gap-3 rounded-[var(--radius-card)] px-4 py-3 text-[13px]"
    style={{
      backgroundColor: 'var(--state-danger-bg)',
      color: 'var(--state-danger)',
    }}
  >
    <div className="flex items-start gap-2.5 min-w-0">
      <WifiOff className="h-4 w-4 mt-0.5 shrink-0 text-[var(--state-danger-dot)]" strokeWidth={1.8} aria-hidden="true" />
      <div className="min-w-0">
        <div className="font-semibold">{title}</div>
        <div className="mt-0.5 text-[12.5px] opacity-90 break-words">
          {error?.message ?? t('fallback.offlineBanner')}
          {asOf ? t('fallback.lastSnapshot', { time: formatUtcTime(asOf) }) : ''}
        </div>
      </div>
    </div>
    {onRetry && (
      <GlassButton variant="subtle" size="sm" onClick={onRetry}>
        {t('actions.retry')}
      </GlassButton>
    )}
  </div>
  );
};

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
