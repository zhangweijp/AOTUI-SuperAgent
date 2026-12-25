import type { AgentActivitySummary, EmployeeRole } from '../../contracts/api';
import type { CatActivityState, CatAvatarRecipe } from '../../contracts/cat-avatar';
import { CatAvatar, type CatAvatarProps } from '../pixel-cat/CatAvatar';

export interface AgentFaceProps {
  role?: EmployeeRole | null;
  identity?: string | null;
  tenantId?: string | null;
  employeeId?: string | null;
  activity?: Pick<AgentActivitySummary, 'hostStatus' | 'blockingReason'> | null;
  state?: CatActivityState;
  presence?: CatAvatarProps['presence'];
  mode?: 'icon' | 'sprite';
  recipe?: CatAvatarRecipe;
  size?: number;
  className?: string;
}

export function AgentFace({
  role,
  identity,
  tenantId,
  employeeId,
  activity,
  state,
  presence,
  mode = 'icon',
  recipe,
  size = 28,
  className,
}: AgentFaceProps) {
  return (
    <CatAvatar
      tenantId={tenantId}
      role={role}
      employeeId={employeeId ?? identity}
      activity={activity}
      state={state}
      presence={presence}
      mode={mode}
      recipe={recipe}
      size={size}
      className={className}
    />
  );
}
