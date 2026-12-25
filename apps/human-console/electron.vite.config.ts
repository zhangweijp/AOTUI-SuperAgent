import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command, mode }) => ({
  main: {
    build: {
      externalizeDeps: true,
      rollupOptions: {
        external: ['electron-liquid-glass'],
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: true,
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    // Serve the local film plates only for development or the dedicated review build.
    publicDir: command === 'serve' || mode === 'atelier'
      ? resolve('src/renderer/assets/cat-atelier-preview')
      : undefined,
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer'),
        '@shared': resolve('src/shared'),
      },
    },
    plugins: [react(), tailwindcss()],
  },
}));
