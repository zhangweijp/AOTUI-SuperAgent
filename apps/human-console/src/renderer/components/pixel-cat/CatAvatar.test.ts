import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentFace } from '../status/AgentFace';
import { CatAvatar } from './CatAvatar';
import { CatWardrobe } from './CatWardrobe';
import { defaultCatRecipeForAgent } from './deterministic';

describe('CatAvatar & CatWardrobe SSR rendering', () => {
  it('retains the four states and chooses independent stills for paused and reduced motion', () => {
    for (const state of ['idle', 'working', 'sleeping', 'error'] as const) {
      for (const size of [88, 560]) {
        const sprite = renderToStaticMarkup(createElement(CatAvatar, { state, mode: 'sprite', size, animate: false }));
        expect(sprite).toContain(`data-cat-state="${state}"`);
        const still = state === 'idle' ? 'stage' : size === 560 ? 'hd-pose' : 'pose';
        expect(sprite).toContain(`data-cat-source="${still}"`);
        const moving = renderToStaticMarkup(createElement(CatAvatar, { state, mode: 'sprite', size }));
        expect(moving).toContain(`data-cat-source="${size === 560 ? 'hd-motion' : 'motion'}"`);
      }
      const icon = renderToStaticMarkup(createElement(CatAvatar, { state, mode: 'icon', size: 32, shape: 'rounded' }));
      expect(icon).toContain('data-cat-source="portrait"');
      expect(icon).toContain('border-radius:24%');
      expect(icon).toContain('outline:');
    }
  });

  it('renders CatAvatar, AgentFace, and CatWardrobe cleanly under Node SSR', () => {
    const recipe = defaultCatRecipeForAgent('tenant:ten-ssr:chief', 'chief');

    const iconHtml = renderToStaticMarkup(
      createElement(CatAvatar, { tenantId: 'ten-ssr', role: 'chief', mode: 'icon', size: 32 }),
    );
    const spriteHtml = renderToStaticMarkup(
      createElement(CatAvatar, {
        tenantId: 'ten-ssr',
        role: 'executor',
        employeeId: 'emp-1',
        mode: 'sprite',
        size: 88,
        state: 'working',
      }),
    );
    const faceHtml = renderToStaticMarkup(
      createElement(AgentFace, { tenantId: 'ten-ssr', role: 'chief', size: 28 }),
    );
    const wardrobeHtml = renderToStaticMarkup(
      createElement(CatWardrobe, {
        variant: 'inline',
        value: recipe,
        onChange: () => {},
        role: 'chief',
        defaultExpanded: true,
      }),
    );

    expect(iconHtml).toContain('<canvas');
    expect(spriteHtml).toContain('data-cat-renderer="wardrobe"');
    expect(faceHtml).toContain('<canvas');
    expect(faceHtml).toContain('data-cat-renderer="wardrobe"');
    expect(faceHtml).toContain(`data-outfit="${recipe.wardrobeId}"`);
    expect(faceHtml).toContain('width:28px');
    expect(wardrobeHtml).toContain('16 种精选猫种');
    expect(wardrobeHtml).toContain('品种');
    expect(wardrobeHtml).toContain('颜色');
    expect(wardrobeHtml).toContain('套装');
    expect(wardrobeHtml).not.toContain('配饰');
    expect(wardrobeHtml).not.toContain('公版');
    expect(wardrobeHtml).not.toContain('母版');
    expect(wardrobeHtml).toContain('收起穿搭');
    expect(wardrobeHtml).not.toContain('颈饰');
  });
});
