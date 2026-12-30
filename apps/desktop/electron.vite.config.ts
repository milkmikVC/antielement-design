import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fontForgePkgPath = path.resolve(__dirname, '../../packages/font-forge/package.json');

function resolveFontForgeRuntimeAssets(): { dataTriePath: string; resvgWasmPath: string } {
  const fromFontForge = createRequire(fontForgePkgPath);
  const resvgWasmPath = fromFontForge.resolve('@resvg/resvg-wasm/index_bg.wasm');
  // unicode-properties is a dependency of fontkit inside @antielement/font-forge
  const fontkitEntryPath = fromFontForge.resolve('fontkit');
  const fromFontkit = createRequire(fontkitEntryPath);
  const dataTriePath = fromFontkit.resolve('unicode-properties/data.trie');
  return { dataTriePath, resvgWasmPath };
}

function fontForgeRuntimePlugin() {
  return {
    name: 'antielement-font-forge-runtime',
    transform(code: string, id: string) {
      if (/[\\/]wawoff2[\\/]build[\\/](?:compress|decompress)_binding\.js$/.test(id)) {
        // wawoff2 embeds its WASM binary inline as a base64 data URI, so scriptDirectory is unused
        // at runtime; removing the bare CJS `__dirname` reference keeps the ESM main bundle valid.
        const patched = code.replace(/scriptDirectory\s*=\s*__dirname\s*\+\s*["']\/["']/g, 'scriptDirectory=""');
        if (patched !== code) {
          return { code: patched, map: null };
        }
      }
      return null;
    },
    writeBundle(options: { dir?: string; file?: string }) {
      const outDir = options.dir ?? (options.file ? path.dirname(options.file) : path.resolve(__dirname, 'out/main'));
      const { dataTriePath, resvgWasmPath } = resolveFontForgeRuntimeAssets();
      fs.mkdirSync(outDir, { recursive: true });
      fs.copyFileSync(dataTriePath, path.join(outDir, 'data.trie'));
      fs.copyFileSync(resvgWasmPath, path.join(outDir, 'resvg.wasm'));
    },
  };
}

export default defineConfig(({ command }) => {
  const isBuild = command === 'build';

  return {
    main: {
      plugins: [
        externalizeDepsPlugin({
          exclude: [
            '@antielement/shared',
            '@antielement/font-forge',
            '@antielement/icon-forge',
            '@iconify-json/lucide',
            '@iconify-json/heroicons',
            '@antielement/daemon',
            '@hyperframes/core',
            '@hyperframes/sdk',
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
        fontForgeRuntimePlugin(),
      ],
      build: {
        minify: isBuild ? 'esbuild' : false,
        rollupOptions: {
          // Keep linkedom's optional require('canvas') inside its try/catch so
          // it can use its bundled fallback when the native module is absent.
          external: ['bufferutil', 'utf-8-validate', 'canvas'],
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
      // Share the transparent brand mark with the plugin. OS icons live in build/.
      publicDir: path.resolve(__dirname, '../../plugin/assets'),
      plugins: [tailwindcss(), react()],
      build: {
        minify: isBuild ? 'esbuild' : false,
      },
    },
  };
});
