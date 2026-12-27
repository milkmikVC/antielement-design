import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

const MAX_NEW_MODULE_LINES = 600;

const SCAN_ROOTS = ['apps', 'packages', 'plugin'] as const;

const IGNORED_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
  '.git',
  '.turbo',
]);

/**
 * Frozen legacy baseline caps for pre-existing >600-line modules (recorded at Protocol v5
 * baseline + small wiring buffer). Every newly created business `.ts` / `.tsx` file MUST stay
 * `<= 600` lines and must NOT be added to this map.
 */
const LEGACY_LINE_LIMIT_BASELINE: Record<string, number> = {
  'apps/desktop/src/main/codexPlugin.ts': 1180,
  'apps/desktop/src/main/exporter.ts': 760,
  'apps/desktop/src/main/index.ts': 1820,
  'apps/desktop/src/main/updater.ts': 1700,
  'apps/desktop/src/renderer/src/App.tsx': 4850,
  'apps/desktop/src/renderer/src/components/AiHostsSetupDialog.tsx': 1120,
  'apps/desktop/src/renderer/src/components/ArtifactActionMenu.tsx': 1180,
  'apps/desktop/src/renderer/src/components/ArtifactViewport.tsx': 1100,
  'apps/desktop/src/renderer/src/components/DesignSystemTokenEditorPopover.tsx': 860,
  'apps/desktop/src/renderer/src/components/FontPicker.tsx': 690,
  'apps/desktop/src/renderer/src/components/HomeView.tsx': 1750,
  'apps/desktop/src/renderer/src/lib/artifactDomOps.ts': 1200,
  'packages/daemon/src/capture.ts': 2530,
  'packages/daemon/src/designSystemBuilder.ts': 2580,
  'packages/daemon/src/fontForgeService.ts': 950,
  'packages/daemon/src/importer.ts': 760,
  'packages/daemon/src/lockGuard.ts': 1560,
  'packages/daemon/src/server.ts': 3200,
  'packages/daemon/src/store.ts': 4250,
  'packages/daemon/src/tailwindCompiler.ts': 2900,
  'packages/font-forge/src/fontCompiler.ts': 740,
  'packages/font-forge/src/vectorizer.ts': 900,
  'packages/shared/src/types.ts': 1450,
  'packages/shared/src/version.ts': 760,
  'plugin/mcp-server/src/daemonProxy.ts': 1350,
  'plugin/mcp-server/src/server.ts': 2150,
  'plugin/mcp-server/src/ui/app.ts': 880,
};

function isExemptPath(relPath: string): boolean {
  if (relPath.endsWith('.d.ts')) {
    return true;
  }
  if (/\.test\.tsx?$/.test(relPath) || /\.spec\.tsx?$/.test(relPath)) {
    return true;
  }
  if (/\.generated\.tsx?$/.test(relPath)) {
    return true;
  }
  if (relPath.includes('/i18n/messages/')) {
    return true;
  }
  if (relPath.endsWith('/singleCanvasRuntime.ts')) {
    return true;
  }
  return false;
}

function countFileLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  return content.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

async function collectTsSourceFiles(absDir: string, relDir: string, out: string[]): Promise<void> {
  const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_DIR_NAMES.has(entry.name)) {
      continue;
    }
    const nextAbs = path.join(absDir, entry.name);
    const nextRel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectTsSourceFiles(nextAbs, nextRel, out);
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      if (!isExemptPath(nextRel)) {
        out.push(nextRel);
      }
    }
  }
}

describe('repository anti-monolith file-size guardrail', () => {
  it('enforces <= 600 lines on all new business .ts/.tsx modules across apps/, packages/, and plugin/', async () => {
    const discoveredFiles: string[] = [];
    for (const root of SCAN_ROOTS) {
      await collectTsSourceFiles(path.join(REPO_ROOT, root), root, discoveredFiles);
    }
    discoveredFiles.sort();

    expect(discoveredFiles.length).toBeGreaterThan(20);

    const violations: string[] = [];
    for (const relPath of discoveredFiles) {
      const content = await fs.readFile(path.join(REPO_ROOT, ...relPath.split('/')), 'utf8');
      const lineCount = countFileLines(content);
      const allowedMax = LEGACY_LINE_LIMIT_BASELINE[relPath] ?? MAX_NEW_MODULE_LINES;
      if (lineCount > allowedMax) {
        const tag =
          relPath in LEGACY_LINE_LIMIT_BASELINE
            ? `legacy baseline limit ${allowedMax}`
            : `new module limit ${MAX_NEW_MODULE_LINES}`;
        violations.push(`${relPath}: ${lineCount} lines (exceeds ${tag})`);
      }
    }

    expect(
      violations,
      `File-size guardrail failed — split oversized modules into focused files <= ${MAX_NEW_MODULE_LINES} lines:\n${violations.join('\n')}`,
    ).toEqual([]);
  });
});
