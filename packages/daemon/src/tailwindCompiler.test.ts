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

    // #8 Mixed stylesheet containing both Tailwind layers and custom business CSS is preserved intact
    const mixedHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer utilities { .flex { display: flex; } }
.custom-card { border: 2px solid #339cff; }
/* __AE_SHEET_END__ */
      </style>
    </head><body></body></html>`;
    const keptMixed = deduplicateCapturedTailwindCss(mixedHtml);
    expect(keptMixed).toContain('.custom-card { border: 2px solid #339cff; }');

    // R2 #6: Business CSS placed inside @layer base, @layer utilities, or @supports (display: grid) must NOT be deleted
    const layerBaseBizHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer base { .biz-shell { background: #0f172a; } }
@layer utilities { .flex { display: flex; } }
/* __AE_SHEET_END__ */
      </style>
    </head><body><div class="biz-shell flex"></div></body></html>`;
    expect(deduplicateCapturedTailwindCss(layerBaseBizHtml, '@layer utilities { .flex { display: flex; } }')).toContain(
      '.biz-shell { background: #0f172a; }',
    );

    const layerUtilBizHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer utilities { .flex { display: flex; } .custom-card { border: 2px solid #dc2626; } }
/* __AE_SHEET_END__ */
      </style>
    </head><body><div class="flex custom-card"></div></body></html>`;
    expect(deduplicateCapturedTailwindCss(layerUtilBizHtml, '@layer utilities { .flex { display: flex; } }')).toContain(
      '.custom-card { border: 2px solid #dc2626; }',
    );
    expect(deduplicateCapturedTailwindCss(layerUtilBizHtml)).toContain(
      '.custom-card { border: 2px solid #dc2626; }',
    );

    const supportsBizHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer utilities { .flex { display: flex; } }
@supports (display: grid) { .custom-grid { display: grid; gap: 16px; } }
/* __AE_SHEET_END__ */
      </style>
    </head><body><div class="custom-grid flex"></div></body></html>`;
    expect(deduplicateCapturedTailwindCss(supportsBizHtml, '@layer utilities { .flex { display: flex; } }')).toContain(
      '.custom-grid { display: grid; gap: 16px; }',
    );

    // Pure Tailwind @supports (--tw-* fallback only) IS safely stripped when theme + utilities match compiledCss
    const pureTwSupportsHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer utilities { .flex { display: flex; } }
@supports ((-webkit-hyphens: none)) { *, ::before, ::after { --tw-translate-x: 0; } }
/* __AE_SHEET_END__ */
      </style>
    </head><body><div class="flex"></div></body></html>`;
    expect(
      deduplicateCapturedTailwindCss(
        pureTwSupportsHtml,
        '@layer theme { :root { --color-white: #fff; } }\n@layer utilities { .flex { display: flex; } }',
      ),
    ).not.toContain('--tw-translate-x');

    // R3 #4: Custom @layer theme variables, compound tag.class selectors in @layer base (h1.custom-card),
    //        and augmented declarations on standard utility classes (.flex { display: flex; gap: 12px })
    //        must NEVER be stripped when not identically present in compiledCss
    const compiledBaseline =
      '@layer theme { :root { --color-white: #fff; } }\n@layer utilities { .flex { display: flex; } }';

    const customThemeVarHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; --tracking-hero: 7px; } }
@layer utilities { .flex { display: flex; } }
/* __AE_SHEET_END__ */
      </style>
    </head><body><div class="flex"></div></body></html>`;
    expect(deduplicateCapturedTailwindCss(customThemeVarHtml, compiledBaseline)).toContain(
      '--tracking-hero: 7px',
    );

    const compoundBaseSelectorHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer base { h1.custom-card { padding-left: 17px; } }
@layer utilities { .flex { display: flex; } }
/* __AE_SHEET_END__ */
      </style>
    </head><body><h1 class="custom-card flex">Title</h1></body></html>`;
    expect(deduplicateCapturedTailwindCss(compoundBaseSelectorHtml, compiledBaseline)).toContain(
      'h1.custom-card { padding-left: 17px; }',
    );
    expect(deduplicateCapturedTailwindCss(compoundBaseSelectorHtml)).toContain(
      'h1.custom-card { padding-left: 17px; }',
    );

    const augmentedUtilHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme { :root { --color-white: #fff; } }
@layer utilities { .flex { display: flex; gap: 12px; } }
/* __AE_SHEET_END__ */
      </style>
    </head><body><div class="flex"></div></body></html>`;
    expect(deduplicateCapturedTailwindCss(augmentedUtilHtml, compiledBaseline)).toContain(
      'gap: 12px',
    );

    // R4 #4: Minified CSS omitting trailing semicolon (`.flex{display:flex;gap:12px}`) must NOT drop the last declaration
    const minifiedNoSemiHtml = `<!doctype html><html><head>
      <style id="ae-captured-css" data-ae-captured-css="1">
/* __AE_SHEET_START__ */
@layer theme{:root{--color-white:#fff}}@layer utilities{.flex{display:flex;gap:12px}}
/* __AE_SHEET_END__ */
      </style>
    </head><body><div class="flex"></div></body></html>`;
    expect(deduplicateCapturedTailwindCss(minifiedNoSemiHtml, compiledBaseline)).toContain(
      'gap:12px',
    );
  });

  it('isolates Tailwind v4 compilation across artifacts, invalidates on imported theme.css edits, and respects explicit tailwindCssPath across multiple repos', async () => {
    const desktopNodeModules = path.resolve(process.cwd(), 'apps/desktop/node_modules');
    const hasDesktopTw = await fs
      .access(path.join(desktopNodeModules, 'tailwindcss/package.json'))
      .then(() => true)
      .catch(() => false);
    if (!hasDesktopTw) {
      return;
    }

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-tw-iso-'));
    tempDirs.push(tmpRoot);

    const webRepo = path.join(tmpRoot, 'web-repo');
    const mobileRepo = path.join(tmpRoot, 'mobile-repo');
    await fs.mkdir(path.join(webRepo, 'src'), { recursive: true });
    await fs.mkdir(path.join(mobileRepo, 'src'), { recursive: true });
    await fs.symlink(desktopNodeModules, path.join(webRepo, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    await fs.symlink(desktopNodeModules, path.join(mobileRepo, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');

    await fs.writeFile(
      path.join(webRepo, 'package.json'),
      JSON.stringify({ name: 'web-repo', devDependencies: { tailwindcss: '^4.0.0' } }),
    );
    await fs.writeFile(
      path.join(webRepo, 'src/theme.css'),
      '@theme { --color-accent-test: #112233; }\n',
    );
    await fs.writeFile(
      path.join(webRepo, 'src/index.css'),
      '@import "tailwindcss";\n@import "./theme.css";\n',
    );

    await fs.writeFile(
      path.join(mobileRepo, 'package.json'),
      JSON.stringify({ name: 'mobile-repo', devDependencies: { tailwindcss: '^4.0.0' } }),
    );
    await fs.writeFile(
      path.join(mobileRepo, 'src/mobile.css'),
      '@import "tailwindcss";\n@theme { --color-mobile-brand: #ff5500; }\n',
    );

    // #9 Cross-artifact isolation: Artifact A has `flex`, Artifact B only has `grid`
    const resA = await compileAndInlineWorkspaceTailwind({
      html: '<section data-ae-captured="1"><div class="flex bg-accent-test">A</div></section>',
      workspacePath: webRepo,
    });
    expect(resA.compiled, `resA failed: warning=${resA.warning ?? 'none'}, entry=${resA.cssEntryPath}`).toBe(true);
    expect(resA.html).toContain('.flex');
    expect(resA.html).toContain('#112233');

    const resB = await compileAndInlineWorkspaceTailwind({
      html: '<section data-ae-captured="1"><div class="grid bg-accent-test">B</div></section>',
      workspacePath: webRepo,
    });
    expect(resB.compiled, `resB failed: warning=${resB.warning ?? 'none'}, entry=${resB.cssEntryPath}`).toBe(true);
    expect(resB.html).toContain('.grid');
    expect(resB.html).not.toContain('.flex');

    // #9 Imported theme.css edit invalidates cache immediately
    await new Promise((r) => setTimeout(r, 25));
    await fs.writeFile(
      path.join(webRepo, 'src/theme.css'),
      '@theme { --color-accent-test: #44aa55; }\n',
    );
    const resBUpdated = await compileAndInlineWorkspaceTailwind({
      html: '<section data-ae-captured="1"><div class="grid bg-accent-test">B</div></section>',
      workspacePath: webRepo,
    });
    expect(resBUpdated.compiled).toBe(true);
    expect(resBUpdated.html).toContain('#44aa55');
    expect(resBUpdated.html).not.toContain('#112233');

    // #10 Explicit relative tailwindCssPath finds mobileRepo/src/mobile.css instead of webRepo/src/index.css
    const resMobile = await compileAndInlineWorkspaceTailwind({
      html: '<section data-ae-captured="1"><div class="md:flex bg-mobile-brand">M</div></section>',
      workspacePaths: [webRepo, mobileRepo],
      tailwindCssPath: 'src/mobile.css',
    });
    expect(resMobile.compiled).toBe(true);
    expect(resMobile.cssEntryPath).toBe(path.join(mobileRepo, 'src/mobile.css'));
    expect(resMobile.html).toContain('#ff5500');
    // #7 / R2 #5 Recompiled responsive utility rewritten to named @container ae-artboard for captured artboards
    expect(resMobile.html).toContain('@container ae-artboard');

    // #10 Missing explicit tailwindCssPath returns warning and does NOT fall back to webRepo/src/index.css
    const resMissing = await compileAndInlineWorkspaceTailwind({
      html: '<section data-ae-captured="1"><div class="flex">X</div></section>',
      workspacePaths: [webRepo, mobileRepo],
      tailwindCssPath: 'src/nonexistent.css',
    });
    expect(resMissing.compiled).toBe(false);
    expect(resMissing.warning).toContain('nonexistent.css');

    // R2 #3 Path traversal in explicit tailwindCssPath outside workspaceRoot is rejected
    const outsideCss = path.join(tmpRoot, 'outside.css');
    await fs.writeFile(outsideCss, '@import "tailwindcss";\n@theme { --color-leaked: #ff00ff; }\n');
    expect(await discoverWorkspaceTailwind(webRepo, '../outside.css')).toBeNull();
    expect(await discoverWorkspaceTailwind(webRepo, outsideCss)).toBeNull();

    // R2 #3 @import escaping workspaceRoot inside v4 CSS entry is blocked in subprocess
    await fs.writeFile(
      path.join(webRepo, 'src/escape.css'),
      '@import "tailwindcss";\n@import "../../outside.css";\n',
    );
    const resEscape = await compileAndInlineWorkspaceTailwind({
      html: '<section data-ae-captured="1"><div class="flex bg-leaked">E</div></section>',
      workspacePath: webRepo,
      tailwindCssPath: 'src/escape.css',
    });
    expect(resEscape.compiled).toBe(false);
    expect(resEscape.warning).toMatch(/escapes workspace root/i);
  }, 30_000);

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
    await fs.symlink(desktopNodeModules, path.join(webDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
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

    expect(res.compiled, `monorepo tw failed: warning=${res.warning ?? 'none'}, entry=${res.cssEntryPath}`).toBe(true);
    expect(res.warning).toBeUndefined();
    expect(res.html).toContain('data-ae-tailwind="1"');
    expect(res.html).toContain('--color-soft-surface');
    expect(res.html).toContain('.grid-cols-4');
    expect(res.html).toContain('.bg-soft-surface');
    expect(res.html).toContain('.rounded-soft-card');
    expect(res.html).toContain('>svg');
    // Captured pages already have their own base styles. Fresh designs still need Preflight.
    expect(res.html).not.toMatch(/h1,\s*h2,\s*h3/);
    const fresh = await compileAndInlineWorkspaceTailwind({
      html: artifactHtml.replace('data-ae-captured="1"', ''),
      workspacePath: tmpRoot,
      compileTailwind: true,
    });
    expect(fresh.html).toMatch(/h1,\s*h2,\s*h3/);
  });
});
