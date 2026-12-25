import type { CatActivityState } from '../../contracts/cat-avatar';

export type AtelierClipId =
  | 'idle_breathe'
  | 'idle_stretch'
  | 'idle_coffee'
  | 'working_typing'
  | 'sleeping_nap'
  | 'error_panic';

export const ATELIER_IDLE_SEQUENCE: readonly AtelierClipId[] = [
  'idle_breathe', 'idle_breathe', 'idle_stretch',
  'idle_breathe', 'idle_breathe', 'idle_coffee',
];

export function resolvePrimaryClipForState(state: CatActivityState): AtelierClipId {
  switch (state) {
    case 'idle':
      return 'idle_breathe';
    case 'working':
      return 'working_typing';
    case 'sleeping':
      return 'sleeping_nap';
    case 'error':
      return 'error_panic';
  }
}
