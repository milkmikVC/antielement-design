import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@antielement/shared', '@antielement/daemon', 'fflate'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@antielement/shared', '@antielement/daemon'] })],
    build: {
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
  },
});
