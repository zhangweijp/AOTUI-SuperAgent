import React, { useEffect, useId, useRef, useState } from 'react';
import { Dices, RotateCcw, Shirt, Sparkles, X } from 'lucide-react';
import type { EmployeeRole } from '../../contracts/api';
import {
  resolveAgentAvatarKey,
  type CatAvatarRecipe,
  type CatBodyType,
} from '../../contracts/cat-avatar';
import { useCatAvatarStore } from '../../stores/avatar-store';
import { GlassButton, GlassSurface } from '../glass';
import {
  CAT_BADGE_BGS,
  CAT_BREEDS,
  CAT_EYES,
  getBreedById,
  getEyeById,
} from './catalog';
import {
  defaultCatRecipeForAgent,
  rerollCat,
  chooseCatSex,
} from './deterministic';
import { selectedGarment, wardrobe } from '../../contracts/wardrobe';
import { GarmentLook } from '../wardrobe/GarmentLook';
import { CatAvatar } from './CatAvatar';
import { useTranslation } from '../../i18n/react';
import './cat-wardrobe.css';

type WardrobeTab = 'breed' | 'outfit' | 'eyes';

export interface CatWardrobeProps {
  variant?: 'inline' | 'panel';
  value: CatAvatarRecipe;
  onChange: (next: CatAvatarRecipe) => void;
  role?: EmployeeRole | null;
  defaultExpanded?: boolean;
}

export const CatWardrobe: React.FC<CatWardrobeProps> = ({
  variant = 'inline',
  value,
  onChange,
  defaultExpanded = false,
}) => {
  const { t } = useTranslation('wardrobe');
  const [expanded, setExpanded] = useState(variant === 'panel' || defaultExpanded);
  const [tab, setTab] = useState<WardrobeTab>('breed');

  const selectedSex = value.bodyTypeLocked === true ? value.bodyType : null;
  const breed = getBreedById(value.breedId);
  const eyes = getEyeById(value.eyeId);
  const outfits = wardrobe[value.bodyType];
  const selectedOutfit = selectedGarment(value);

  const editorBody = (
    <div
      className={variant === 'inline' ? 'mt-3 border-t pt-3' : ''}
      style={{ borderColor: 'var(--canvas-hairline)' }}
    >
      <div className="cat-wardrobe-tabs" role="tablist" aria-label={t('ui.tabsLabel')}>
        {(
          [
            { id: 'breed', label: t('ui.tabBreed') },
            { id: 'outfit', label: t('ui.tabOutfit') },
            { id: 'eyes', label: t('ui.tabEyes') },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            data-active={tab === item.id}
            className="cat-wardrobe-tab"
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'breed' && (
        <div className="space-y-3">
          <div className="cat-wardrobe-sex">
            <span className="cat-wardrobe-section-label">{t('ui.sexLabel')}</span>
            <div className="cat-wardrobe-gender-switch" role="group" aria-label={t('ui.sexSwitchLabel')}>
              {([
                { id: null, title: t('ui.sexAny') },
                { id: 'male', title: t('ui.sexMale') },
                { id: 'female', title: t('ui.sexFemale') },
              ] satisfies { id: CatBodyType | null; title: string }[]).map(opt => (
                <button type="button" key={opt.id ?? 'any'} aria-label={opt.title}
                  aria-pressed={selectedSex === opt.id} data-active={selectedSex === opt.id}
                  onClick={() => onChange(chooseCatSex(value, opt.id))}
                  className="cat-wardrobe-gender-btn">
                  {opt.title}
                </button>
              ))}
            </div>
            <span className="cat-wardrobe-hint">
              {selectedSex
                ? t('ui.sexLockedHint')
                : t('ui.sexCurrentHint', { sex: value.bodyType === 'male' ? t('ui.sexMale') : t('ui.sexFemale') })}
            </span>
          </div>
          <div>
            <div className="cat-wardrobe-section-label">{t('ui.breedCount', { count: CAT_BREEDS.length })}</div>
            <div className="cat-wardrobe-surface">
              <div className="cat-wardrobe-breeds">
                {CAT_BREEDS.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={value.breedId === b.id}
                    data-selected={value.breedId === b.id}
                    className="cat-wardrobe-chip cat-wardrobe-breed"
                    title={`${b.name} · ${b.tag}`}
                    onClick={() => onChange({ ...value, breedId: b.id })}
                  >
                    <CatAvatar
                      recipe={{ ...value, breedId: b.id }}
                      mode="icon"
                      size={44}
                      animate={false}
                    />
                    <span className="truncate">{b.name}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'eyes' && (
        <div>
          <div className="cat-wardrobe-portrait">
            <CatAvatar recipe={value} mode="icon" size={132} animate={false} shape="rounded" />
            <div>
              <div className="text-sm font-semibold">{eyes.name}</div>
              <div className="mt-1 text-xs text-[var(--text-secondary)]">{breed.name} · {selectedOutfit.name}</div>
            </div>
          </div>
          <div>
            <div className="cat-wardrobe-section-label">{t('ui.eyeColor')}</div>
            <div className="cat-wardrobe-surface">
              <div className="cat-wardrobe-chips">
                {CAT_EYES.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    aria-pressed={value.eyeId === e.id}
                    data-selected={value.eyeId === e.id}
                    className="cat-wardrobe-chip"
                    onClick={() => onChange({ ...value, eyeId: e.id })}
                  >
                    <span
                      className="cat-wardrobe-swatch-dual"
                      style={{
                        background:
                          e.swatchLeft !== e.swatchRight
                            ? `linear-gradient(90deg, ${e.swatchLeft} 50%, ${e.swatchRight} 50%)`
                            : e.swatchLeft,
                      }}
                    />
                    <span className="truncate">{e.name}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="mt-4">
            <div className="cat-wardrobe-section-label">{t('ui.badgeBgWithName', { name: CAT_BADGE_BGS.find(bg => bg.id === value.badgeBg)?.name ?? '' })}</div>
            <div className="cat-wardrobe-backgrounds cat-wardrobe-surface" role="group" aria-label={t('ui.badgeBgLabel')}>
              {CAT_BADGE_BGS.map(bg => (
                <button key={bg.id} type="button" aria-label={bg.name} title={bg.name}
                  aria-pressed={value.badgeBg === bg.id}
                  style={{ backgroundColor: bg.hex }}
                  onClick={() => onChange({ ...value, badgeBg: bg.id })} />
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'outfit' && (
        <div className="space-y-3">
          <div>
            <div className="cat-wardrobe-section-label">{t('ui.outfitsSection')}</div>
            <div className="cat-wardrobe-surface">
              <div className="cat-wardrobe-outfits" role="radiogroup" aria-label={t('ui.outfitsGroupLabel')}>
              {outfits.map((outfit) => {
                const selected = selectedOutfit.id === outfit.id;
                return (
                  <button
                    key={outfit.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-selected={selected}
                    className="cat-wardrobe-outfit-card" title={outfit.style}
                    aria-label={outfit.name + " · " + outfit.style}
                    onClick={() =>
                      onChange({
                        ...value,
                        wardrobeId: outfit.id,
                      })
                    }
                  >
                    <GarmentLook id={outfit.id} className="cat-wardrobe-outfit-thumb" />
                    <span className="cat-wardrobe-outfit-name">{outfit.name}</span>
                  </button>
                );
              })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (variant === 'panel') {
    return editorBody;
  }

  return (
    <section className="cat-wardrobe-inline" aria-label={t('ui.inlineAriaLabel')}>
      <div className="cat-wardrobe-inline-bar">
        <div className="cat-wardrobe-inline-stage">
          <CatAvatar recipe={value} mode="sprite" size={64} state="idle" />
          <CatAvatar recipe={value} mode="icon" size={40} state="idle" />
        </div>
        <div className="cat-wardrobe-inline-meta">
          <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
            <Sparkles size={13} className="text-[var(--state-ai-dot)]" aria-hidden="true" />
            <span>
              {breed.name} · {value.bodyType === 'male' ? '♂' : '♀'}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
            {selectedOutfit.name}
          </p>
          <div className="cat-wardrobe-inline-actions">
            <GlassButton
              variant="subtle"
              size="sm"
              onClick={() => onChange(rerollCat(value))}
            >
              <Dices size={13} aria-hidden="true" />
              {t('ui.reroll')}
            </GlassButton>
            <GlassButton
              variant={expanded ? 'prominent' : 'glass'}
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <Shirt size={13} aria-hidden="true" />
              {expanded ? t('ui.collapseOutfit') : t('ui.customizeOutfit')}
            </GlassButton>
          </div>
        </div>
      </div>
      {expanded && editorBody}
    </section>
  );
};

export interface CatWardrobeModalProps {
  open: boolean;
  tenantId?: string | null;
  role?: EmployeeRole | null;
  employeeId?: string | null;
  displayName?: string;
  onClose: () => void;
}

export const CatWardrobeModal: React.FC<CatWardrobeModalProps> = ({
  open,
  tenantId,
  role,
  employeeId,
  displayName,
  onClose,
}) => {
  const { t } = useTranslation('wardrobe');
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const avatarKey = resolveAgentAvatarKey({ tenantId, role, employeeId });
  const setRecipe = useCatAvatarStore((s) => s.setRecipe);
  const [draft, setDraft] = useState<CatAvatarRecipe>(
    () =>
      useCatAvatarStore.getState().recipes[avatarKey] ??
      defaultCatRecipeForAgent(avatarKey, role),
  );
  useEffect(() => {
    if (!open) return;
    setDraft(
      useCatAvatarStore.getState().recipes[avatarKey] ??
        defaultCatRecipeForAgent(avatarKey, role),
    );
  }, [open, avatarKey, role]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal?.();
    }
    return () => {
      if (el.open) el.close?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="cat-wardrobe-modal glass-sheet"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <GlassSurface variant="sheet" className="flex max-h-[calc(100dvh-40px)] flex-col p-5">
        <header className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 id={titleId} className="font-display text-[17px] font-semibold tracking-[-0.02em]">
              {displayName ? t('ui.modalTitleWithName', { name: displayName }) : t('ui.modalTitle')}
            </h2>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {t('ui.modalSubtitle')}
            </p>
          </div>
          <GlassButton variant="ghost" size="icon" aria-label={t('ui.closeModal')} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </GlassButton>
        </header>

        <div className="cat-wardrobe-modal-body flex-1 overflow-y-auto pr-0.5">
          <aside className="cat-wardrobe-stage">
            <div className="relative flex justify-center">
              <CatAvatar recipe={draft} mode="sprite" size={190} state="idle" />
              <CatAvatar className="absolute bottom-0 right-0" recipe={draft} mode="icon" size={42} state="idle" />
            </div>

            <div className="flex w-full gap-2 pt-1">
              <GlassButton
                variant="subtle"
                size="sm"
                className="flex-1"
                onClick={() => setDraft(rerollCat)}
              >
                <Dices size={13} aria-hidden="true" />
                {t('ui.reroll')}
              </GlassButton>
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => setDraft(defaultCatRecipeForAgent(avatarKey, role))}
                title={t('ui.resetTitle')}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {t('ui.reset')}
              </GlassButton>
            </div>
          </aside>

          <div className="min-w-0">
            <CatWardrobe variant="panel" value={draft} onChange={setDraft} role={role} />
          </div>
        </div>

        <footer
          className="mt-4 flex items-center justify-end gap-2 border-t pt-3.5"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <GlassButton variant="ghost" onClick={onClose}>
            {t('ui.cancel')}
          </GlassButton>
          <GlassButton
            variant="prominent"
            onClick={() => {
              setRecipe({ tenantId, role, employeeId }, draft);
              onClose();
            }}
          >
            {t('ui.save')}
          </GlassButton>
        </footer>
      </GlassSurface>
    </dialog>
  );
};
