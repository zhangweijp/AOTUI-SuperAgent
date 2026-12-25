import { useEffect, useRef } from 'react';

/**
 * Focuses and scrolls to the first invalid control inside a provider editor
 * card after each refused submit attempt (ported from DeepSeek Harness).
 */
export function useInvalidFocus(attempt: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const lastAttempt = useRef(attempt);

  useEffect(() => {
    if (attempt === lastAttempt.current) return;
    lastAttempt.current = attempt;
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 0);
    const id = frame(() => {
      const container = ref.current;
      if (!container) return;
      const first = container.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)');
      if (!first) return;
      first.focus?.();
      first.scrollIntoView?.({ block: 'nearest' });
    });
    return () => {
      if (typeof cancelAnimationFrame === 'function' && typeof id === 'number') {
        cancelAnimationFrame(id);
      }
    };
  }, [attempt]);

  return ref;
}
