import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * 严格遵守根 package.json pnpm.overrides（禁用 vitest>jsdom / vitest>happy-dom）：
 * 所有 Vitest 纯逻辑与契约单测均在 Node 24 环境下执行，绝不引入 jsdom / happy-dom。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@renderer': resolve(import.meta.dirname, 'src/renderer'),
      '@shared': resolve(import.meta.dirname, 'src/shared'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/renderer/**/*.test.ts'],
    reporters: ['verbose'],
  },
});
