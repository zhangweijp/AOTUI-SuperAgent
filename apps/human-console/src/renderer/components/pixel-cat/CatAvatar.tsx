import type React from 'react';
import type { AgentActivitySummary, EmployeeRole } from '../../contracts/api';
import type { CatActivityState, CatAvatarRecipe } from '../../contracts/cat-avatar';
import { deriveAgentPanelStatus, type AgentPresence } from '../../contracts/status-mapping';
import { useAgentCatRecipe } from '../../stores/avatar-store';
import { WardrobeCat } from '../wardrobe/WardrobeCat';
import { AtelierCatPreview } from '../atelier-preview/AtelierCatPreview';
import {
  atelierEnabled,
  useCatPreviewStore,
  type CatRendererPreviewMode,
} from '../atelier-preview/preview-store';
import type { AtelierClipId } from '../wardrobe/clips';

export interface CatAvatarProps {
  tenantId?: string | null;
  role?: EmployeeRole | null;
  employeeId?: string | null;
  activity?: Pick<AgentActivitySummary, 'hostStatus' | 'blockingReason'> | null;
  state?: CatActivityState;
  presence?: AgentPresence;
  recipe?: CatAvatarRecipe;
  mode?: 'icon' | 'sprite';
  size?: number;
  shape?: 'circle' | 'rounded';
  animate?: boolean;
  /** High-resolution standing frame for the launcher fitting room. */
  showcase?: boolean;
  title?: string;
  className?: string;
  /** 可选覆盖渲染器（仅用于 02.6 新旧对照面板，不影响默认衣橱） */
  previewOverride?: CatRendererPreviewMode;
  /** 可选指定 02.6 单段动作（仅用于对照预览台逐段检查） */
  atelierClipOverride?: AtelierClipId;
}

export const CatAvatar: React.FC<CatAvatarProps> = (props) => {
  const {
    tenantId,
    role,
    employeeId,
    activity,
    state,
    recipe: explicitRecipe,
    mode = 'icon',
    size = 32,
    shape = 'circle',
    animate,
    title,
    className = '',
    previewOverride,
    atelierClipOverride,
  } = props;
  const storeRecipe = useAgentCatRecipe({ tenantId, role, employeeId });
  const previewMode = useCatPreviewStore((s) => s.mode);
  const recipe = explicitRecipe ?? storeRecipe;
  const presence = props.presence ?? (activity ? deriveAgentPanelStatus(activity) : undefined);
  const resolvedState = state ?? presence?.catState ?? 'idle';
  const shouldAnimate = animate ?? (mode === 'sprite' && presence?.kind !== 'queued');
  const statusTitle = title ?? presence?.label;
  const activeRenderer = previewOverride ?? previewMode;

  const wardrobe = (
    <WardrobeCat
      showcase={props.showcase}
      recipe={recipe}
      state={resolvedState}
      mode={mode}
      size={size}
      shape={shape}
      animate={shouldAnimate}
      title={statusTitle}
      statusTone={presence?.tone}
      className={className}
    />
  );

  if (atelierEnabled && activeRenderer === 'atelier-preview') {
    return (
      <AtelierCatPreview
        recipe={recipe}
        state={resolvedState}
        mode={mode}
        size={size}
        shape={shape}
        animate={shouldAnimate}
        clipOverride={atelierClipOverride}
        title={statusTitle}
        className={className}
        fallback={wardrobe}
      />
    );
  }

  return wardrobe;
};
