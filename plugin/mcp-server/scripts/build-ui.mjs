import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const uiDir = path.join(rootDir, 'src', 'ui');
const distDir = path.join(rootDir, 'dist');

async function buildUi() {
  const [templateHtml, stylesCss, logo, jsResult] = await Promise.all([
    fs.readFile(path.join(uiDir, 'index.html'), 'utf8'),
    fs.readFile(path.join(uiDir, 'styles.css'), 'utf8'),
    fs.readFile(path.join(rootDir, '../assets/logo.svg'), 'base64'),
    esbuild.build({
      entryPoints: [path.join(uiDir, 'app.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2022',
      minify: true,
    }),
  ]);

  const bundledJs = jsResult.outputFiles[0]?.text ?? '';
  const finalHtml = templateHtml
    .replace('__LOGO_URL__', `data:image/svg+xml;base64,${logo}`)
    .replace('<!--INLINE_CSS-->', () => `<style>${stylesCss}</style>`)
    .replace('<!--INLINE_JS-->', () => `<script>${bundledJs}</script>`);

  await fs.mkdir(distDir, { recursive: true });
  const outPath = path.join(distDir, 'studio-pane.html');
  await fs.writeFile(outPath, finalHtml, 'utf8');
  console.log(`[mcp-server] built ${outPath} (${Buffer.byteLength(finalHtml)} bytes)`);
}

await buildUi();
