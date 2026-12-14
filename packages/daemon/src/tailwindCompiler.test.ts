import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compileAndInlineWorkspaceTailwind,
  deduplicateCapturedTailwindCss,
  discoverWorkspaceTailwind,
  extractTailwindCandidatesFromHtml,
  injectCompiledTailwindStyle,
  shouldCompileWorkspaceTailwind,
} from './tailwindCompiler.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('tailwindCompiler', () => {
  it('extracts unique class candidates while ignoring style and script blocks', () => {
    const html = `<!doctype html><html><head>
      <style>.fake-in-style { color: red; } .grid-cols-99 { display: grid; }</style>
    </head><body>
      <div class="flex items-center gap-4 bg-card rounded-2xl">
        <span class='text-sm font-medium text-muted-foreground'>Hello</span>
      </div>
      <script>const x = 'class="from-script-ignored"';</script>
    </body></html>`;

    const candidates = extractTailwindCandidatesFromHtml(html);
    expect(candidates).toContain('flex');
    expect(candidates).toContain('bg-card');
    expect(candidates).toContain('rounded-2xl');
    expect(candidates).toContain('text-muted-foreground');
    expect(candidates).not.toContain('grid-cols-99');
    expect(candidates).not.toContain('from-script-ignored');
  });

  it('decodes HTML entities in class attributes so shadcn arbitrary variants like [&>svg]:size-4 compile', () => {
    const html = `<!doctype html><html><body>
      <button class="flex items-center [&amp;&gt;svg]:size-4 [&amp;_svg]:shrink-0 group-data-[collapsible=icon]:[&amp;&gt;span:last-child]:hidden">
        <svg></svg><span>Dashboard</span>
      </button>
    </body></html>`;

    const candidates = extractTailwindCandidatesFromHtml(html);
    expect(candidates).toContain('[&>svg]:size-4');
    expect(candidates).toContain('[&_svg]:shrink-0');
    expect(candidates).toContain('group-data-[collapsible=icon]:[&>span:last-child]:hidden');
  });

  it('auto-detects Tailwind usage and respects explicit flags', () => {
    const plainHtml = '<div class="hero-box"><h1>Hi</h1></div>';
    expect(shouldCompileWorkspaceTailwind(plainHtml)).toBe(false);
    expect(shouldCompileWorkspaceTailwind(plainHtml, true)).toBe(true);

    const capturedHtml = '<section data-ae-captured="1" class="box">Hi</section>';
    expect(shouldCompileWorkspaceTailwind(capturedHtml)).toBe(true);
    expect(shouldCompileWorkspaceTailwind(capturedHtml, false)).toBe(false);

    const twHtml =
      '<div class="flex items-center justify-between gap-4 p-6 rounded-2xl bg-white border border-slate-200">Hi</div>';
    expect(shouldCompileWorkspaceTailwind(twHtml)).toBe(true);
  });

  it('injects compiled tailwind style before manual user style overrides', () => {
    const html = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">.a{}</style>
      <style id="ae-style-overrides" data-ae-overrides="1">[data-dc-id="x"] { color: red !important; }</style>
    </head><body></body></html>`;

    const out = injectCompiledTailwindStyle(html, '.grid-cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }');
    const twIdx = out.indexOf('data-ae-tailwind="1"');
    const overrideIdx = out.indexOf('data-ae-overrides="1"');
    expect(twIdx).toBeGreaterThan(-1);
    expect(overrideIdx).toBeGreaterThan(twIdx);

    // Replacing an existing compiled block does not duplicate tags
    const out2 = injectCompiledTailwindStyle(out, '.grid-cols-5 { display: grid; }');
    expect(out2.match(/data-ae-tailwind="1"/g)?.length).toBe(1);
    expect(out2).toContain('.grid-cols-5');
    expect(out2).not.toContain('.grid-cols-4');
  });

  it('deduplicates captured Tailwind sheets while preserving page-specific CSS modules', () => {
    const html = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer utilities { .flex { display: flex; } }
/* __AE_SHEET_END__ */

/* __AE_SHEET_START__ */
.vd-card { border-radius: 20px; }
/* __AE_SHEET_END__ */
      </style>
    </head><body></body></html>`;

    const deduped = deduplicateCapturedTailwindCss(html);
    expect(deduped).not.toContain('@layer utilities');
    expect(deduped).toContain('.vd-card { border-radius: 20px; }');
  });

  it('discovers and compiles Tailwind v4 with custom @theme tokens from a linked monorepo workspace', async () => {
    // Reuse the workspace's own installed Tailwind v4 package if present in apps/desktop
    const desktopNodeModules = path.resolve(process.cwd(), 'apps/desktop/node_modules');
    const hasDesktopTw = await fs
      .access(path.join(desktopNodeModules, 'tailwindcss/package.json'))
      .then(() => true)
      .catch(() => false);
    if (!hasDesktopTw) {
      return;
    }

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-tw-test-'));
    tempDirs.push(tmpRoot);
    const webDir = path.join(tmpRoot, 'apps/web');
    await fs.mkdir(path.join(webDir, 'src'), { recursive: true });
    await fs.symlink(desktopNodeModules, path.join(webDir, 'node_modules'));
    await fs.writeFile(
      path.join(webDir, 'package.json'),
      JSON.stringify({ name: 'fixture-web', devDependencies: { tailwindcss: '^4.0.0' } }),
    );
    await fs.writeFile(
      path.join(webDir, 'src/index.css'),
      [
        '@import "tailwindcss";',
        '@theme {',
        '  --color-soft-surface: #F5F7F8;',
        '  --color-brand-blue: #339CFF;',
        '  --radius-soft-card: 20px;',
        '}',
      ].join('\n'),
    );

    const discovered = await discoverWorkspaceTailwind(tmpRoot);
    expect(discovered).not.toBeNull();
    expect(discovered?.version).toBe(4);
    expect(discovered?.cssEntryPath).toBe(path.join(webDir, 'src/index.css'));

    const artifactHtml = `<!doctype html><html><head><title>Test</title></head><body>
      <section data-ae-frame="proposal" data-ae-captured="1">
        <div class="grid grid-cols-4 gap-5 bg-soft-surface text-brand-blue rounded-soft-card p-6 [&amp;&gt;svg]:size-4">Hello</div>
      </section>
    </body></html>`;

    const res = await compileAndInlineWorkspaceTailwind({
      html: artifactHtml,
      workspacePath: tmpRoot,
    });

    expect(res.compiled).toBe(true);
    expect(res.warning).toBeUndefined();
    expect(res.html).toContain('data-ae-tailwind="1"');
    expect(res.html).toContain('--color-soft-surface');
    expect(res.html).toContain('.grid-cols-4');
    expect(res.html).toContain('.bg-soft-surface');
    expect(res.html).toContain('.rounded-soft-card');
    expect(res.html).toContain('>svg');
  });
});
