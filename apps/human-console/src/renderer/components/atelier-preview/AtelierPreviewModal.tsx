import React, { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, Eye, RotateCcw, Sparkles, X } from 'lucide-react';
import {
  formatCatActivityLabel,
  type CatActivityState,
  type CatAvatarRecipe,
} from '../../contracts/cat-avatar';
import { GlassButton, GlassSurface } from '../glass';
import { CatAvatar } from '../pixel-cat/CatAvatar';
import { defaultCatRecipeForAgent } from '../pixel-cat/deterministic';
import { useTranslation } from '../../i18n/react';
import { tNs } from '../../i18n';
import { atelierMediaPool, type AtelierPoolMetrics } from './media-pool';
import { useCatPreviewStore } from './preview-store';
import type { AtelierClipId } from '../wardrobe/clips';

const SAMPLE_WHITE_MALE_RECIPE: CatAvatarRecipe = {
  version: 2,
  bodyType: 'male',
  outfitId: 'male_01_suit',
  breedId: 'white_odd_eye',
  eyeId: 'odd_blue_gold',
  hatId: null,
  hatColor: 'crimson',
  glassesId: null,
  badgeBg: 'warm_cream',
};

const ALL_STATES: readonly CatActivityState[] = ['idle', 'working', 'sleeping', 'error'];
const IDLE_INSPECT_IDS: ReadonlyArray<AtelierClipId | 'auto'> = [
  'auto',
  'idle_breathe',
  'idle_stretch',
  'idle_coffee',
];

function idleClipLabel(id: AtelierClipId | 'auto'): string {
  switch (id) {
    case 'auto': return tNs('wardrobe', 'atelier.idleAuto');
    case 'idle_breathe': return tNs('wardrobe', 'atelier.idleBreathe');
    case 'idle_stretch': return tNs('wardrobe', 'atelier.idleStretch');
    case 'idle_coffee': return tNs('wardrobe', 'atelier.idleCoffee');
    default: return tNs('wardrobe', 'atelier.idleBreathe');
  }
}

type BackdropMode = 'checker' | 'light' | 'dark';
type WorkbenchTab = 'compare' | 'stress';

interface StressMember {
  readonly id: string;
  readonly name: string;
  readonly state: CatActivityState;
  readonly recipe: CatAvatarRecipe;
}

function buildStressMembers(count: number): StressMember[] {
  const states: CatActivityState[] = ['idle', 'working', 'sleeping', 'error'];
  return Array.from({ length: count }, (_, idx) => {
    const id = `stress-member-${idx + 1}`;
    return {
      id,
      name: `${tNs('wardrobe', `atelier.stressNames.n${idx % 12}`)} #${idx + 1}`,
      state: states[idx % states.length],
      recipe: defaultCatRecipeForAgent(`tenant:preview:employee:${id}`, idx === 0 ? 'chief' : 'executor'),
    };
  });
}

function stageBackdropStyle(backdrop: BackdropMode): React.CSSProperties {
  if (backdrop === 'dark') {
    return {
      background: '#1c1f26',
      color: '#f5f6f8',
    };
  }
  if (backdrop === 'light') {
    return {
      background: '#fbf7f0',
      color: '#2e2a25',
    };
  }
  return {
    backgroundImage:
      'conic-gradient(#d8dee4 25%, #ffffff 0 50%, #d8dee4 0 75%, #ffffff 0)',
    backgroundSize: '18px 18px',
    color: '#2e2a25',
  };
}

function readJsHeapMb(): string {
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
  };
  if (!perf.memory) return '—';
  return `${(perf.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1)} MB`;
}

export const AtelierPreviewModal: React.FC = () => {
  const { t, locale } = useTranslation('wardrobe');
  const open = useCatPreviewStore((s) => s.compareModalOpen);
  const setOpen = useCatPreviewStore((s) => s.setCompareModalOpen);
  const previewMode = useCatPreviewStore((s) => s.mode);
  const setPreviewMode = useCatPreviewStore((s) => s.setMode);
  const simulateReducedMotion = useCatPreviewStore((s) => s.simulateReducedMotion);
  const setSimulateReducedMotion = useCatPreviewStore((s) => s.setSimulateReducedMotion);
  const simulateDecodeFailure = useCatPreviewStore((s) => s.simulateDecodeFailure);
  const setSimulateDecodeFailure = useCatPreviewStore((s) => s.setSimulateDecodeFailure);
  const resetPreview = useCatPreviewStore((s) => s.resetPreview);

  const [tab, setTab] = useState<WorkbenchTab>('compare');
  const [state, setState] = useState<CatActivityState>('working');
  const [idleClip, setIdleClip] = useState<AtelierClipId | 'auto'>('auto');
  const [backdrop, setBackdrop] = useState<BackdropMode>('light');
  const [compact, setCompact] = useState(true);
  const [stressCount, setStressCount] = useState<number>(24);
  const [stressMode, setStressMode] = useState<'mixed' | 'sprite' | 'icon'>('mixed');
  const [metrics, setMetrics] = useState<AtelierPoolMetrics>(() => atelierMediaPool.getMetrics());
  const [heapLabel, setHeapLabel] = useState<string>('—');
  const titleId = useId();

  const members = useMemo(() => buildStressMembers(stressCount), [stressCount, locale]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  useEffect(() => {
    if (!open) return;
    const update = () => {
      setMetrics(atelierMediaPool.getMetrics());
      setHeapLabel(readJsHeapMb());
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  const activeClipOverride =
    state === 'idle' && idleClip !== 'auto' ? idleClip : undefined;
  const idleLabel = idleClipLabel(activeClipOverride ?? (simulateReducedMotion ? 'idle_breathe' : metrics.idlePlaylistClip));
  const backdropStyle = stageBackdropStyle(backdrop);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-5"
      style={{ backgroundColor: 'rgba(15, 20, 28, 0.45)', backdropFilter: 'blur(8px)' }}
      onClick={() => setOpen(false)}
    >
      <GlassSurface
        as="section"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        variant="popover"
        className="flex max-h-[95vh] w-full max-w-[960px] flex-col overflow-hidden rounded-[20px] border shadow-2xl"
        style={{
          borderColor: 'var(--canvas-hairline-strong)',
          backgroundColor: 'var(--canvas-surface)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header
          className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
              <h2 id={titleId} className="font-display text-[16px] font-semibold tracking-[-0.02em]">
                {t('atelier.headerTitle')}
              </h2>
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor:
                    previewMode === 'atelier-preview'
                      ? 'var(--state-success-bg)'
                      : 'var(--canvas-row-selected)',
                  color:
                    previewMode === 'atelier-preview'
                      ? 'var(--state-success)'
                      : 'var(--text-secondary)',
                }}
              >
                {previewMode === 'atelier-preview' ? t('atelier.badgeActive') : t('atelier.badgeInactive')}
              </span>
            </div>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {t('atelier.headerSubtitle')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <GlassButton
              variant={previewMode === 'atelier-preview' ? 'prominent' : 'subtle'}
              size="sm"
              onClick={() =>
                setPreviewMode(previewMode === 'atelier-preview' ? 'wardrobe' : 'atelier-preview')
              }
            >
              {previewMode === 'atelier-preview' ? t('atelier.restoreWardrobe') : t('atelier.enablePreview')}
            </GlassButton>
            <GlassButton
              variant="ghost"
              size="icon"
              aria-label={t('atelier.resetAria')}
              title={t('atelier.resetTitle')}
              onClick={resetPreview}
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
            </GlassButton>
            <GlassButton
              variant="ghost"
              size="icon"
              aria-label={t('atelier.closeAria')}
              onClick={() => setOpen(false)}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </GlassButton>
          </div>
        </header>

        {/* Sub-nav + Telemetry Bar */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-2.5 text-[12px]"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <div className="flex items-center gap-1.5" role="tablist" aria-label={t('atelier.modeTablistLabel')}>
            <GlassButton
              variant={tab === 'compare' ? 'prominent' : 'ghost'}
              size="sm"
              role="tab"
              aria-selected={tab === 'compare'}
              onClick={() => setTab('compare')}
            >
              <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {t('atelier.tabCompare')}
            </GlassButton>
            <GlassButton
              variant={tab === 'stress' ? 'prominent' : 'ghost'}
              size="sm"
              role="tab"
              aria-selected={tab === 'stress'}
              onClick={() => setTab('stress')}
            >
              <Activity className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {t('atelier.tabStress')}
            </GlassButton>
          </div>

          {tab === 'stress' && <div
            className="flex flex-wrap items-center gap-3 font-mono text-[11px]"
            style={{ color: 'var(--text-secondary)' }}
            data-testid="atelier-telemetry"
          >
            <span>{t('atelier.telemetryDecoders', { playing: metrics.playingDecoders, created: metrics.createdDecoders })}</span>
            <span>{t('atelier.telemetryAnimated', { visible: metrics.visibleAnimatedSubscribers, hidden: metrics.hiddenAnimatedSubscribers })}</span>
            <span>{t('atelier.telemetryStatic', { count: metrics.staticSubscribers })}</span>
            <span>{t('atelier.telemetryDraws', { count: metrics.drawsPerSecond })}</span>
            <span>{t('atelier.telemetryHeap', { heap: heapLabel })}</span>
            <span>{t('atelier.telemetryFallback', { count: metrics.fallbackCount })}</span>
          </div>}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-auto overflow-y-auto px-5 py-3 space-y-3">
          {/* Global Verification Toggles */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border px-3.5 py-1.5 text-[12.5px]"
            style={{
              borderColor: 'var(--canvas-hairline)',
              backgroundColor: 'var(--canvas-surface-subtle, transparent)',
            }}
          >
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={simulateReducedMotion}
                  onChange={(e) => setSimulateReducedMotion(e.target.checked)}
                />
                <span>{t('atelier.reducedMotion')}</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={simulateDecodeFailure}
                  onChange={(e) => setSimulateDecodeFailure(e.target.checked)}
                />
                <span>{t('atelier.simulateFailure')}</span>
              </label>
            </div>
            <div className="flex items-center gap-1.5 text-[11.5px]">
              <span style={{ color: 'var(--text-tertiary)' }}>{t('atelier.backdrop')}</span>
              {([
                ['checker', t('atelier.backdropChecker')],
                ['light', t('atelier.backdropLight')],
                ['dark', t('atelier.backdropDark')],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={backdrop === id}
                  onClick={() => setBackdrop(id)}
                  className="cursor-pointer rounded-md px-2 py-0.5 transition-colors"
                  style={{
                    backgroundColor:
                      backdrop === id ? 'var(--canvas-row-selected)' : 'transparent',
                    fontWeight: backdrop === id ? 600 : 400,
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {tab === 'compare' ? (
            <div className="space-y-3">
              {/* 4-State Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('atelier.stateSwitchLabel')}>
                  {ALL_STATES.map((s) => (
                    <GlassButton
                      key={s}
                      variant={state === s ? 'prominent' : 'subtle'}
                      size="sm"
                      aria-pressed={state === s}
                      onClick={() => setState(s)}
                    >
                      {formatCatActivityLabel(s)}
                    </GlassButton>
                  ))}
                </div>
                {state === 'idle' && (
                  <select
                    aria-label={t('atelier.idleClipLabel')}
                    value={idleClip}
                    onChange={(e) => setIdleClip(e.target.value as AtelierClipId | 'auto')}
                    className="rounded-lg border px-2.5 py-1 text-[12px]"
                    style={{
                      borderColor: 'var(--canvas-hairline-strong)',
                      backgroundColor: 'var(--canvas-surface)',
                    }}
                  >
                    {IDLE_INSPECT_IDS.map((id) => (
                      <option key={id} value={id}>
                        {idleClipLabel(id)}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Side-by-side Full Body + Avatar Matrix */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {([
                  {
                    key: 'wardrobe' as const,
                    title: t('atelier.wardrobeTitle'),
                    subtitle: t('atelier.wardrobeSubtitle'),
                  },
                  {
                    key: 'atelier-preview' as const,
                    title: t('atelier.headerTitle'),
                    subtitle:
                      state === 'idle'
                        ? t('atelier.atelierIdleSubtitle', { label: idleLabel })
                        : t('atelier.atelierDefaultSubtitle'),
                  },
                ]).map((col) => (
                  <div
                    key={col.key}
                    className="rounded-[16px] border p-3 space-y-2"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <div>
                      <div className="text-[13.5px] font-semibold">{col.title}</div>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                        {col.subtitle}
                      </div>
                    </div>

                    {/* Full-body Sprite row */}
                    <div
                      className="flex items-end justify-around rounded-[14px] p-2"
                      style={backdropStyle}
                    >
                      <div className="flex flex-col items-center gap-1.5">
                        <CatAvatar
                          recipe={SAMPLE_WHITE_MALE_RECIPE}
                          mode="sprite"
                          size={128}
                          state={state}
                          animate={simulateReducedMotion ? false : undefined}
                          previewOverride={col.key}
                          atelierClipOverride={col.key === 'atelier-preview' ? activeClipOverride : undefined}
                        />
                        <span className="font-mono text-[11px] opacity-80">{t('atelier.fullBodySize', { size: 128 })}</span>
                      </div>
                      <div className="flex flex-col items-center gap-1.5">
                        <CatAvatar
                          recipe={SAMPLE_WHITE_MALE_RECIPE}
                          mode="sprite"
                          size={64}
                          state={state}
                          animate={simulateReducedMotion ? false : undefined}
                          previewOverride={col.key}
                          atelierClipOverride={col.key === 'atelier-preview' ? activeClipOverride : undefined}
                        />
                        <span className="font-mono text-[11px] opacity-80">{t('atelier.fullBodySize', { size: 64 })}</span>
                      </div>
                    </div>

                    {/* Icon sizes row: 64 / 32 / 24 + rounded 24 */}
                    <div
                      className="flex flex-wrap items-end justify-around gap-3 rounded-[14px] px-3 py-2"
                      style={backdropStyle}
                    >
                      {([
                        { size: 64, shape: 'circle' as const, label: '64 px' },
                        { size: 32, shape: 'circle' as const, label: '32 px' },
                        { size: 24, shape: 'circle' as const, label: '24 px' },
                        { size: 24, shape: 'rounded' as const, label: t('atelier.roundedSize', { size: 24 }) },
                      ]).map((item) => (
                        <div key={item.label} className="flex flex-col items-center gap-1.5">
                          <CatAvatar
                            recipe={SAMPLE_WHITE_MALE_RECIPE}
                            mode="icon"
                            size={item.size}
                            shape={item.shape}
                            state={state}
                            animate={simulateReducedMotion ? false : undefined}
                            previewOverride={col.key}
                            atelierClipOverride={col.key === 'atelier-preview' ? activeClipOverride : undefined}
                          />
                          <span className="font-mono text-[10.5px] opacity-80">{item.label}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            /* Multi-agent Stress Test Tab */
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px]">
                  <span style={{ color: 'var(--text-secondary)' }}>{t('atelier.membersLabel')}</span>
                  {[4, 12, 24, 36].map((n) => (
                    <GlassButton
                      key={n}
                      variant={stressCount === n ? 'prominent' : 'subtle'}
                      size="sm"
                      onClick={() => setStressCount(n)}
                    >
                      {t('atelier.memberCount', { count: n })}
                    </GlassButton>
                  ))}
                </div>
                <div className="flex items-center gap-1.5 text-[12px]">
                  <span style={{ color: 'var(--text-secondary)' }}>{t('atelier.displayLabel')}</span>
                  {([
                    ['mixed', t('atelier.displayMixed')],
                    ['sprite', t('atelier.displaySprite')],
                    ['icon', t('atelier.displayIcon')],
                  ] as const).map(([m, label]) => (
                    <GlassButton
                      key={m}
                      variant={stressMode === m ? 'prominent' : 'subtle'}
                      size="sm"
                      onClick={() => setStressMode(m)}
                    >
                      {label}
                    </GlassButton>
                  ))}
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-[12px]">
                <input type="checkbox" checked={compact} onChange={e => setCompact(e.target.checked)} />
                {t('atelier.compact')}
                <span style={{ color: 'var(--text-secondary)' }}>{t('atelier.compactHint')}</span>
              </label>
              <div
                id="atelier-stress-scroll"
                className={compact
                  ? 'grid grid-cols-9 gap-1 overflow-y-auto rounded-[14px] border p-2'
                  : 'grid max-h-[300px] grid-cols-4 gap-3 overflow-y-auto rounded-[14px] border p-3'}
                style={{
                  borderColor: 'var(--canvas-hairline)',
                  ...backdropStyle,
                }}
              >
                {members.map((m, idx) => {
                  const showSprite =
                    stressMode === 'sprite' || (stressMode === 'mixed' && idx % 3 === 0);
                  return (
                    <div
                      key={m.id}
                      title={m.name + ' · ' + formatCatActivityLabel(m.state)}
                      className={compact ? 'flex items-center justify-center' : 'flex items-center gap-2 rounded-[12px] border p-2'}
                      style={{
                        borderColor: 'rgba(128, 128, 128, 0.22)',
                        backgroundColor: compact ? 'transparent' :
                          backdrop === 'dark'
                            ? 'rgba(255,255,255,0.05)'
                            : 'rgba(255,255,255,0.72)',
                      }}
                    >
                      <CatAvatar
                        recipe={m.recipe}
                        mode={showSprite ? 'sprite' : 'icon'}
                        size={showSprite ? 88 : 32}
                        state={m.state}
                        animate={!simulateReducedMotion}
                        previewOverride="atelier-preview"
                      />
                      {!compact && <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-semibold">{m.name}</div>
                        <div className="text-[10.5px] opacity-75">
                          {formatCatActivityLabel(m.state)} · {showSprite ? t('atelier.kindFull') : t('atelier.kindIcon')}
                        </div>
                      </div>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </GlassSurface>
    </div>,
    document.body,
  );
};
