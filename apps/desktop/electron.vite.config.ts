import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command }) => {
  const isBuild = command === 'build';

  return {
    main: {
      plugins: [
        externalizeDepsPlugin({
          exclude: [
            '@antielement/shared',
            '@antielement/font-forge',
            '@antielement/daemon',
            '@resvg/resvg-wasm',
            'fflate',
            'fontkit',
            'jpeg-js',
            'pdf-lib',
            'pngjs',
            'svg2ttf',
            'wawoff2',
            'ws',
          ],
        }),
      ],
      build: {
        minify: isBuild ? 'esbuild' : false,
        rollupOptions: {
          external: ['bufferutil', 'utf-8-validate'],
        },
      },
    },
    preload: {
      plugins: [externalizeDepsPlugin({ exclude: ['@antielement/shared', '@antielement/daemon'] })],
      build: {
        minify: isBuild ? 'esbuild' : false,
        rollupOptions: {
          output: {
            format: 'cjs',
            entryFileNames: '[name].cjs',
          },
        },
      },
    },
    renderer: {
      plugins: [tailwindcss(), react()],
      build: {
        minify: isBuild ? 'esbuild' : false,
      },
    },
  };
});
