import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const entryPoint = path.join(rootDir, 'src', 'index.ts');
const distDir = path.join(rootDir, 'dist');
const outFile = path.join(distDir, 'index.mjs');

async function cleanStaleDistFiles() {
  let entries;
  try {
    entries = await fs.readdir(distDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name === 'studio-pane.html') {
      continue;
    }
    await fs.rm(path.join(distDir, entry.name), { recursive: true, force: true });
  }
}

async function buildServer() {
  await fs.mkdir(distDir, { recursive: true });
  await cleanStaleDistFiles();

  await esbuild.build({
    entryPoints: [entryPoint],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    loader: { '.svg': 'text' },
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    minify: false,
    logLevel: 'info',
    banner: {
      js: [
        "import { createRequire as __aeCreateRequire } from 'node:module';",
        'const require = __aeCreateRequire(import.meta.url);',
      ].join('\n'),
    },
  });

  await fs.chmod(outFile, 0o755);
  const stat = await fs.stat(outFile);
  console.log(`[mcp-server] bundled standalone server ${outFile} (${stat.size} bytes)`);
}

await buildServer();
