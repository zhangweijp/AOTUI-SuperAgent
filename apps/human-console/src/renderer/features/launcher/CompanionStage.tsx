import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { AgentPresence } from '../../contracts/status-mapping';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';
import { selectedGarment } from '../../contracts/wardrobe';
import { getBreedById, getEyeById, getBadgeBgById } from '../../components/pixel-cat/catalog';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import { useTranslation } from '../../i18n/react';

interface Props {
  recipe: CatAvatarRecipe;
  presence?: AgentPresence;
  name: string;
  onStep?: (delta: number) => void;
  headerActions?: ReactNode;
  children?: ReactNode;
}

function Landscape() {
  return (
    <svg className="scene-hills" viewBox="0 0 1200 560" preserveAspectRatio="none" aria-hidden="true">
      <path fill="currentColor" opacity=".23" d="M0 208Q80 242 124 297T300 341Q414 348 469 393Q631 426 863 342Q908 340 979 288Q1055 212 1104 243Q1154 258 1200 226V447H0Z"/>
      <path fill="currentColor" opacity=".38" d="M0 280Q37 272 113 310T210 329Q305 310 363 355Q451 401 602 398T832 375Q929 350 1031 314T1200 290V441H0Z"/>
      <path fill="currentColor" opacity=".43" d="M0 317Q84 368 143 366T302 380Q507 415 709 407T1200 326V447H0Z"/>
      <path fill="var(--canvas-surface)" d="M0 409Q272 434 542 422T1200 414V560H0Z"/>
      <path stroke="var(--text-tertiary)" opacity=".43" fill="none" strokeWidth="1.5" strokeLinecap="round" d="M193 149q8 -2 15 4q3 -7 12 -10 M227 128q6 -1 10 4q3 -5 9 -6 M915 181q5 -4 12 1q4 -6 12 -5"/>
    </svg>
  );
}

export function CompanionStage({ recipe, presence, name, onStep, headerActions, children }: Props) {
  const { t } = useTranslation('launcher');
  return (
    <section className="companion-scene" aria-label={t('stage.previewLabel')}>
      <Landscape />
      <div className="scene-title" aria-live="polite">
        <h2 className="truncate" title={name}>{name || t('stage.newPartner')}</h2>
        <span>{getBreedById(recipe.breedId).name} · {selectedGarment(recipe).name}</span>
        {headerActions}
      </div>
      <div className="scene-space">
        <div className="scene-actor">
          <CatAvatar recipe={recipe} mode="sprite" size={560} presence={presence} />
        </div>
        {onStep && <>
          <button type="button" className="scene-prev" onClick={() => onStep(-1)} aria-label={t('stage.prevPartner')}><ChevronLeft size={22}/></button>
          <button type="button" className="scene-next" onClick={() => onStep(1)} aria-label={t('stage.nextPartner')}><ChevronRight size={22}/></button>
        </>}
      </div>
      {!headerActions && (
        <div className="scene-controls">
          {children ?? <div className="scene-caption">
            <CatAvatar recipe={recipe} mode="icon" size={36} />
            {getEyeById(recipe.eyeId).name} · {getBadgeBgById(recipe.badgeBg).name}
          </div>}
        </div>
      )}
    </section>
  );
}
