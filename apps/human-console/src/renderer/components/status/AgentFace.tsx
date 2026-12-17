import type { EmployeeRole } from '../../contracts/api';

const shapes = [
  ['#9fd6c4', 'M24 3C38 3 46 10 44 23C42 34 31 46 24 46C17 46 6 34 4 23C2 10 10 3 24 3Z'],
  ['#94dbdc', 'M24 3C37 2 46 12 46 23C46 36 38 46 23 45C10 44 2 36 2 23C2 11 11 4 24 3Z'],
  ['#9ab8de', 'M9 6Q22 1 37 5Q45 7 45 19L44 36Q43 44 32 45L14 44Q4 43 3 32L4 15Q4 9 9 6Z'],
  ['#cbb9e9', 'M16 8Q24 -3 32 8Q42 23 45 34Q48 44 35 45H13Q0 44 3 34Q6 23 16 8Z'],
  ['#f3d586', 'M24 3C37 3 47 14 45 27C43 38 31 47 19 45C7 43 0 31 4 19Q10 3 24 3Z'],
] as const;

export function AgentFace({ role, identity, shape, size = 28 }: {
  role?: EmployeeRole | null; identity?: string | null; shape?: 'gold' | 'lilac'; size?: number;
}) {
  const index = shape === 'gold' ? 4 : shape === 'lilac' ? 3 : role === 'chief' ? 0 : role === 'department_router' ? 1 :
    role === 'executor' ? 2 : 3 + ((identity?.codePointAt(0) ?? 0) % 2);
  const [fill, path] = shapes[index];
  return <svg aria-hidden="true" width={size} height={size} className="shrink-0" viewBox="0 0 48 48" fill="#263633">
    <path d={path} fill={fill} />
    <circle cx="17" cy="22" r="2.45" /><circle cx="30" cy="22" r="2.45" />
    {index !== 1 && <path d="M21 28Q24 31 27 28" fill="none" stroke="#263633" strokeLinecap="round" strokeWidth="1.65" />}
  </svg>;
}

export function WelcomeFaces() {
  return <div className="welcome-agents" aria-hidden="true">
    <AgentFace shape="gold" size={44} />
    <AgentFace role="chief" size={68} />
    <AgentFace shape="lilac" size={46} />
  </div>;
}
