import React, { useEffect, useRef, useState } from 'react';
import type { CatActivityState, CatAvatarRecipe } from '../../contracts/cat-avatar';
import { getBadgeBgById } from '../pixel-cat/catalog';
import { useTranslation } from '../../i18n/react';
import { atelierMediaPool, type AtelierFrameSample } from './media-pool';
import {
  isDeskClip,
  shouldAnimateAtelierAvatar,
  useCatPreviewStore,
} from './preview-store';
import { resolvePrimaryClipForState, type AtelierClipId } from '../wardrobe/clips';
import { ATELIER_FRAME_SIZE, ATELIER_HEAD_TRACKS } from './tracking';

export interface AtelierCatPreviewProps {
  recipe: CatAvatarRecipe;
  state: CatActivityState;
  mode: 'icon' | 'sprite';
  size: number;
  shape: 'circle' | 'rounded';
  animate?: boolean;
  /** 可选指定单个片段（用于预览台逐段检查呼吸/伸懒腰/喝茶） */
  clipOverride?: AtelierClipId;
  title?: string;
  className?: string;
  /** 当透明片段缺失、浏览器不支持或解码失败时，自动无缝回退到正式衣橱 */
  fallback: React.ReactNode;
}

function useSystemReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/**
 * 计算头像模式下的头部跟踪裁切窗口（复用 02.6 tracking.js 世界坐标投影）。
 * 严禁将整幅桌前画面直接缩成 24/32/64 px 头像；确保不同尺寸下耳朵完整且蓝金异瞳清晰可辨。
 */
export function computeAtelierHeadCrop(
  clipId: AtelierClipId,
  frameIndex: number,
  displaySize: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const track = ATELIER_HEAD_TRACKS[clipId];
  const clamped = Math.max(0, Math.min(track.length - 1, frameIndex));
  const [cx, cy] = track[clamped];

  // 站姿正交机位头部占画幅约 0.21，桌前 75mm 透视机位约 0.252。
  // 在 <= 32px 小尺寸下保持原取景，让蓝金异瞳与鼻吻占据更大面积以保证辨识度；
  // 伏桌小憩头部下垂且贴近双臂，略微放宽并微调纵向偏移以完整保留耳尖与枕臂轮廓。
  const baseFrac = clipId === 'sleeping_nap' ? 0.268 : isDeskClip(clipId) ? 0.252 : 0.21;
  const smallSizeZoom = displaySize <= 32 ? 1 : 1.025;
  const frac = baseFrac * smallSizeZoom;
  const yBias = clipId === 'sleeping_nap' ? -0.01 : -0.004;

  const side = frac * ATELIER_FRAME_SIZE;
  const rawSx = (cx - frac / 2) * ATELIER_FRAME_SIZE;
  const rawSy = (cy + yBias - frac / 2) * ATELIER_FRAME_SIZE;
  const sx = Math.max(0, Math.min(ATELIER_FRAME_SIZE - side, rawSx));
  const sy = Math.max(0, Math.min(ATELIER_FRAME_SIZE - side, rawSy));
  return { sx, sy, sw: side, sh: side };
}

// Reuse the scaled transparent plate for subscribers sharing a source and size.
// Keep badge color and state marks outside this cache.
const rasters = new WeakMap<AtelierFrameSample['source'], Map<string, {
  plate: HTMLCanvasElement;
  frame: number;
}>>();

function drawPlate(ctx: CanvasRenderingContext2D, sample: AtelierFrameSample, px: number, size?: number) {
  let sizes = rasters.get(sample.source);
  if (!sizes) {
    sizes = new Map();
    rasters.set(sample.source, sizes);
  }
  const key = px + '/' + (size === undefined ? 'body' : size <= 32 ? 'small' : 'portrait');
  let entry = sizes.get(key);
  if (!entry) {
    const plate = document.createElement('canvas');
    plate.width = plate.height = px;
    entry = { plate, frame: -1 };
    sizes.set(key, entry);
  }
  if (entry.frame !== sample.frameIndex) {
    const target = entry.plate.getContext('2d')!;
    target.clearRect(0, 0, px, px);
    target.imageSmoothingQuality = 'high';
    if (size === undefined) {
      target.drawImage(sample.source, 0, 0, px, px);
    } else {
      const { sx, sy, sw, sh } = computeAtelierHeadCrop(sample.clipId, sample.frameIndex, size);
      target.drawImage(sample.source, sx, sy, sw, sh, 0, 0, px, px);
    }
    entry.frame = sample.frameIndex;
  }
  ctx.drawImage(entry.plate, 0, 0);
}

function paintAtelierFrame(
  canvas: HTMLCanvasElement,
  sample: AtelierFrameSample,
  opts: {
    badgeBg: CatAvatarRecipe['badgeBg'];
    state: CatActivityState;
    mode: 'icon' | 'sprite';
    size: number;
    shape: 'circle' | 'rounded';
    animateRing: boolean;
  },
): void {
  // At 1× a direct 720 → 24/64 video blit loses the warm outlines and iris highlights.
  const dpr = Math.max(2, Math.min(3, window.devicePixelRatio || 1));
  const px = Math.max(1, Math.round(opts.size * dpr));
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, px, px);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (opts.mode === 'sprite') {
    drawPlate(ctx, sample, px);
    return;
  }

  // mode === 'icon': 复用既有 badgeBg 与状态外环语义，保证与 SuperAgent 侧栏/对话/团队列表视觉统一
  const badge = getBadgeBgById(opts.badgeBg);
  let [br, bg, bb] = badge.rgb;
  if (opts.state === 'sleeping') {
    br = Math.round(br * 0.88 + 18);
    bg = Math.round(bg * 0.9 + 18);
    bb = Math.round(Math.min(255, bb * 0.94 + 22));
  }

  const ringWidth = Math.max(1.25, Math.round(px * 0.048));
  const halfRing = ringWidth / 2;
  const radius = opts.shape === 'rounded' ? Math.round(px * 0.24) : px / 2;

  const traceBadgePath = (inset: number) => {
    ctx.beginPath();
    if (opts.shape === 'rounded') {
      ctx.roundRect(inset, inset, px - inset * 2, px - inset * 2, Math.max(2, radius - inset));
    } else {
      ctx.arc(px / 2, px / 2, Math.max(2, px / 2 - inset), 0, Math.PI * 2);
    }
  };

  ctx.save();
  traceBadgePath(halfRing);
  ctx.fillStyle = `rgb(${br}, ${bg}, ${bb})`;
  ctx.fill();
  ctx.clip();

  drawPlate(ctx, sample, px, opts.size);
  ctx.restore();

  // 状态环
  ctx.save();
  traceBadgePath(halfRing);
  ctx.lineWidth = ringWidth;
  if (opts.state === 'error') {
    const pulse = opts.animateRing && Math.floor(sample.frameIndex / 14) % 2 === 1;
    ctx.strokeStyle = pulse ? '#e6424f' : '#c92d3b';
  } else if (opts.state === 'working') {
    const pulse = opts.animateRing && Math.floor(sample.frameIndex / 18) % 2 === 1;
    ctx.strokeStyle = pulse ? '#3b82f6' : '#60a5fa';
  } else if (opts.state === 'sleeping') {
    ctx.strokeStyle = '#9aa6b8';
  } else {
    ctx.strokeStyle = 'rgba(130, 144, 166, 0.35)';
  }
  ctx.stroke();

  // working / error 右上角状态微点（>= 24px）
  if (opts.size >= 24 && (opts.state === 'working' || opts.state === 'error')) {
    const pipR = Math.max(2, Math.round(px * 0.096));
    const cx = px - pipR - 1;
    const cy = pipR + 1;
    ctx.beginPath();
    ctx.arc(cx, cy, pipR, 0, Math.PI * 2);
    ctx.fillStyle = opts.state === 'error' ? '#e13b47' : '#3b82f6';
    ctx.fill();
    ctx.lineWidth = Math.max(1, Math.round(px * 0.035));
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  ctx.restore();
}

export const AtelierCatPreview: React.FC<AtelierCatPreviewProps> = ({
  recipe,
  state,
  mode,
  size,
  shape,
  animate,
  clipOverride,
  title,
  className = '',
  fallback,
}) => {
  const { t } = useTranslation('wardrobe');
  const storeReducedMotion = useCatPreviewStore((s) => s.simulateReducedMotion);
  const storeDecodeFailure = useCatPreviewStore((s) => s.simulateDecodeFailure);
  const simulateReducedMotion =
    typeof window === 'undefined'
      ? useCatPreviewStore.getState().simulateReducedMotion
      : storeReducedMotion;
  const simulateDecodeFailure =
    typeof window === 'undefined'
      ? useCatPreviewStore.getState().simulateDecodeFailure
      : storeDecodeFailure;
  const systemReducedMotion = useSystemReducedMotion();
  const reducedMotion = systemReducedMotion || simulateReducedMotion;

  const [failedSource, setFailedSource] = useState<string | null>(null);
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);


  // 清除模拟故障开关时恢复预览尝试
  useEffect(() => {
    if (!simulateDecodeFailure) {
      setFailedSource(null);
    } else {
      atelierMediaPool.recordFallback();
    }
  }, [simulateDecodeFailure]);

  // Inspection overrides only select a full-body shot. Idle icons always use the breathing portrait.
  const primaryClip = mode === 'sprite' && clipOverride ? clipOverride : resolvePrimaryClipForState(state);
  const wantAnimate = shouldAnimateAtelierAvatar(state, mode, animate, reducedMotion);
  const subMode: 'idle-playlist' | 'single-clip' | 'static-still' = !wantAnimate
    ? 'static-still'
    : !clipOverride && state === 'idle' && mode === 'sprite'
      ? 'idle-playlist'
      : 'single-clip';

  const sourceKey = subMode + '/' + primaryClip;
  const decodeFailed = failedSource === sourceKey;

  useEffect(() => {
    if (simulateDecodeFailure || decodeFailed || typeof window === 'undefined') return;

    const managed = atelierMediaPool.subscribeManaged({
      mode: subMode,
      clipId: primaryClip,
      visible: typeof IntersectionObserver === 'undefined',
      onFrame: (sample) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        paintAtelierFrame(canvas, sample, {
          badgeBg: recipe.badgeBg, state, mode, size, shape, animateRing: wantAnimate,
        });
      },
      onError: () => {
        setFailedSource(sourceKey);
      },
    });

    let observer: IntersectionObserver | null = null;
    const node = containerRef.current;
    if (node && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) {
            managed.setVisible(entry.isIntersecting);
          }
        },
        { threshold: 0.01 },
      );
      observer.observe(node);
    }

    return () => {
      observer?.disconnect();
      managed.unsubscribe();
    };
  }, [sourceKey, subMode, primaryClip, simulateDecodeFailure, decodeFailed, recipe.badgeBg, state, mode, size, shape, wantAnimate]);

  if (simulateDecodeFailure || decodeFailed) {
    return (
      <span
        data-atelier-fallback="wardrobe"
        className="inline-flex shrink-0 items-center justify-center"
      >
        {fallback}
      </span>
    );
  }

  return (
    <span
      ref={containerRef}
      data-cat-renderer="atelier-02.6-preview"
      data-cat-sample="xiaobai-white-male"
      data-cat-state={state}
      data-cat-mode={mode}
      data-cat-reduced-motion={reducedMotion ? 'true' : 'false'}
      className={`cat-avatar cat-avatar-atelier inline-flex shrink-0 items-center justify-center select-none ${className}`.trim()}
      style={{ width: size, height: size }}
      title={title ? t('atelier.previewTitleWithLabel', { title }) : t('atelier.previewTitle')}
      aria-hidden="true"
    >
      <canvas
        ref={canvasRef}
        width={size}
        height={size}
        style={{
          width: size,
          height: size,
          display: 'block',
          imageRendering: 'auto',
        }}
      />
    </span>
  );
};
