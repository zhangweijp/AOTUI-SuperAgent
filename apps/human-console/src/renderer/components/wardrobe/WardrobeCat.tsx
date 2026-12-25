import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatCatActivityLabel, type CatActivityState, type CatAvatarRecipe } from '../../contracts/cat-avatar';
import { tNs } from '../../i18n';
import { GarmentLook } from './GarmentLook';
import { resolvePrimaryClipForState } from './clips';
import { selectedGarment } from '../../contracts/wardrobe';
import { getBadgeBgById } from '../pixel-cat/catalog';
import { garmentURL, stageMotionURL } from './assets';
import { watchMotion } from './motion';
import { framePixels, hdThreshold } from './framing';
import type { StatusTone } from '../../contracts/status-mapping';
import { paintCat } from './paint';

const rings = { idle: '#a9978060', working: '#4687d9', sleeping: '#99a4b4', error: '#d84a4d' };

interface WardrobeCatProps {
  recipe: CatAvatarRecipe;
  state: CatActivityState;
  mode: 'icon' | 'sprite';
  size: number;
  shape: 'circle' | 'rounded';
  animate?: boolean;
  title?: string;
  className?: string;
  showcase?: boolean;
  statusTone?: StatusTone;
}

export function WardrobeCat({ recipe, state, mode, size, shape, animate, title, className = '', showcase, statusTone }: WardrobeCatProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const id = selectedGarment(recipe).id;
  const icon = mode === 'icon';
  const still = !!showcase && !icon;
  const large = !icon && size > hdThreshold;
  const clip = resolvePrimaryClipForState(state);
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(media.matches);
    media.addEventListener('change', sync);
    sync();
    return () => media.removeEventListener('change', sync);
  }, []);

  // Try the selected pose with its palette before falling back to the plain outfit.
  const moving = !icon && !still && animate !== false && !reduced;
  const sources: ('hd-motion' | 'motion' | 'portrait' | 'hd-pose' | 'pose' | 'stage')[] = [];
  if (moving && large) sources.push('hd-motion');
  if (moving) sources.push('motion');
  if (icon) sources.push('portrait');
  if (!icon && !still && state !== 'idle') {
    if (large) sources.push('hd-pose');
    sources.push('pose');
  }
  sources.push('stage');
  const key = [id, mode, state, still, large, moving].join('/');
  const [attempt, setAttempt] = useState({ key, index: 0 });
  if (attempt.key !== key) setAttempt({ key, index: 0 });
  const source = sources[attempt.index];
  const hd = source === 'hd-motion' || source === 'hd-pose';
  const activeRecipe = useRef(recipe);
  const redraw = useRef<(() => void) | undefined>(undefined);
  // Keep the current video time while swapping breeds and irises, even when paused.
  useLayoutEffect(() => {
    activeRecipe.current = recipe;
    if (canvas.current?.dataset.painted === id) redraw.current?.();
  }, [recipe.breedId, recipe.eyeId, id, size]);

  useEffect(() => {
    const node = canvas.current;
    if (!node || !source) return;
    delete node.dataset.painted;
    delete node.dataset.clip;
    let active = true;
    let visible = !('IntersectionObserver' in window);
    let stop: (() => void) | undefined;
    const fail = () => {
      if (active) setAttempt({ key, index: attempt.index + 1 });
    };
    function paint(frame: HTMLVideoElement | HTMLImageElement) {
      if (!node || !active || (frame instanceof HTMLVideoElement && frame.readyState < 2)) return;
      try {
        paintCat(node, frame, activeRecipe.current);
        node.dataset.painted = id;
      } catch {
        fail();
      }
    }
    function update() {
      stop?.();
      stop = undefined;
      redraw.current = undefined;
      if (!visible || document.hidden) return;
      if (source !== 'motion' && source !== 'hd-motion') {
        const image = new Image();
        image.onload = () => {
          if (node && !icon && !still) node.dataset.clip = source === 'stage' ? 'idle_breathe' : clip;
          redraw.current = () => paint(image);
          redraw.current();
        };
        image.onerror = fail;
        const url = source === 'portrait' ? garmentURL(id, 'portrait.png')
          : source === 'stage' ? garmentURL(id, 'stage.webp')
          : hd ? stageMotionURL(id, clip, 'webp') : garmentURL(id, `${clip}.webp`);
        if (!url) return fail();
        image.src = url;
        stop = () => { image.onload = image.onerror = null; };
      } else {
        stop = watchMotion(id, clip, hd, (video, current) => {
          if (!video) return fail();
          if (node) node.dataset.clip = current;
          paint(video);
        });
      }
    }
    const observer = visible ? null : new IntersectionObserver(([entry]) => {
      if (visible === entry.isIntersecting) return;
      visible = entry.isIntersecting;
      update();
    });
    observer?.observe(node);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      active = false;
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
      stop?.();
      redraw.current = undefined;
    };
  }, [id, key, icon, still, source, hd, clip, attempt.index]);

  const pixels = framePixels(size, still, hd || (large && source === 'stage'));
  const ringColor = statusTone ? `var(--state-${statusTone === 'queued' ? 'ai' : statusTone}-dot)` : rings[state];
  const ring = Math.min(2, Math.max(1, size * .045));
  const frameStyle = {
    display: 'block',
    ...(icon && {
      backgroundColor: getBadgeBgById(recipe.badgeBg).hex,
      borderRadius: shape === 'circle' ? '50%' : '24%',
      outline: `${ring}px solid ${ringColor}`,
      outlineOffset: -ring,
    }),
  };
  const showStatus = !icon && state !== 'idle' && (!source || source === 'stage');
  const statusTitle = title ?? (showStatus ? tNs('wardrobe', 'activity.statusTitle', { label: formatCatActivityLabel(state) }) : undefined);
  return (
    <span className={`cat-avatar inline-flex shrink-0 select-none ${className}`} title={statusTitle}
      aria-hidden="true" style={{ width: size, height: size }} data-cat-renderer="wardrobe"
      data-showcase={still || undefined} data-cat-state={state} data-cat-mode={mode} data-outfit={id} data-breed={recipe.breedId} data-eyes={recipe.eyeId}
      data-cat-source={source ?? 'look'} data-cat-fallback={attempt.index > 0 || undefined}>
      {source ? (
        <canvas ref={canvas} width={pixels} height={pixels} style={{ ...frameStyle, width: size, height: size }} />
      ) : (
        <GarmentLook key={id} id={id} style={{ ...frameStyle, width: '100%', height: '100%' }} />
      )}
      {showStatus && <span style={{ flex: 'none', alignSelf: 'flex-start', marginLeft: '-12%', width: '10%',
        aspectRatio: '1', borderRadius: '50%', background: ringColor, zIndex: 2 }} />}
    </span>
  );
}
