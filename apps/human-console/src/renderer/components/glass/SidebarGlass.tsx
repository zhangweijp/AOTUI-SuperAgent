import { lazy, Suspense, useSyncExternalStore } from 'react';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import type { GlassOptics } from './vendor/liquid-glass/glass-layer';

// bilalgursen/liquid-glass (MIT). Both views share the library's WebGL engine.
// If an optional chunk is unavailable, keep the accessible CSS surfaces.
const Layer = lazy(() => import('./vendor/liquid-glass/glass-layer')
  .then(({ GlassLayer }) => ({ default: GlassLayer }))
  .catch(() => ({ default: () => <></> })));
const Lens = lazy(() => import('./vendor/liquid-glass/glass-lens')
  .catch(() => ({ default: () => <></> })));

// Bezel depth is relative to half the shorter side: 12px at 268px and
// 9.5px at 212px. Keep the stationary pane free of pointer-following light.
const optics: GlassOptics = {
  bendMode: 'bezel', bendDepth: 0.09, refraction: 2.8, zoom: 1,
  frostMix: 0.68, frostEdge: 0.12, saturation: 1, dispersion: 0,
  rimShine: 0.66, light: 0.65, rim: 0.86, rimWidth: 0.76, bevel: 0.72,
  fresnel: 0.76, inner: 0.96, reflection: 0.34, caustic: 0, cursorLight: false,
  shadow: 0, borderColor: '#ffffff', borderAlpha: 0.18, borderWidth: 0.75,
  dark: { tint: 0.34, borderAlpha: 0.06 },
};
const darkOptics: GlassOptics = {
  ...optics, light: 0.4, rimShine: 0.33, rim: 0.62, inner: 1.3,
};

const preference = '(prefers-reduced-transparency: reduce)';
function listen(notify: () => void) {
  const media = window.matchMedia(preference);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}
export function useSidebarGlass() {
  const { reducedTransparency } = useAppRuntime();
  const reduced = useSyncExternalStore(listen,
    () => window.matchMedia(preference).matches, () => true);
  return !reduced && !reducedTransparency;
}

export function SidebarGlass() {
  const { resolvedTheme } = useAppRuntime();
  // The sampler ignores hidden nodes. Keep its isolated backdrop paintable
  // and reveal only the outer wrapper once the first frame is ready.
  return <Suspense fallback={null}>
    <div className="sidebar-crystal" aria-hidden="true">
      <div className="sidebar-optics">
        <div key={resolvedTheme} data-glass-host="" className="sidebar-lens">
          <Layer
            backdrop=".sidebar-optics" restHeight={152} blur={4} tint={0.28}
            swell={false} pull={false} optics={resolvedTheme === 'dark' ? darkOptics : optics}
          />
        </div>
      </div>
    </div>
  </Suspense>;
}

export function NavigationLens({ value }: { value: string }) {
  const { resolvedTheme } = useAppRuntime();
  return <Suspense fallback={null}>
    <Lens key={resolvedTheme} orientation="vertical" value={value} />
  </Suspense>;
}
