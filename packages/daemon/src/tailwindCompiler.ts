import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface DiscoveredTailwindProject {
  version: 3 | 4;
  packageDir: string;
  packageJsonPath: string;
  cssEntryPath: string;
  tailwindcssPath: string;
}

export interface TailwindCompileResult {
  html: string;
  compiled: boolean;
  cssEntryPath: string | null;
  candidateCount: number;
  compiledBytes: number;
  warning?: string;
}

interface CachedV4Compiler {
  mtimeMs: number;
  cssEntryPath: string;
  compiler: { build: (candidates: string[]) => string };
}

const v4CompilerCache = new Map<string, CachedV4Compiler>();

const COMMON_CSS_RELATIVE_PATHS = [
  'src/index.css',
  'src/globals.css',
  'src/global.css',
  'src/app.css',
  'src/main.css',
  'src/styles.css',
  'src/styles/index.css',
  'src/styles/globals.css',
  'src/styles/global.css',
  'src/app/globals.css',
  'app/globals.css',
  'styles/globals.css',
  'styles/index.css',
];

const MONOREPO_SUBDIR_PARENTS = ['apps', 'packages', 'web', 'frontend', 'client', 'site'];

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function hasTailwindDependency(pkg: Record<string, unknown> | null): boolean {
  if (!pkg) return false;
  const deps = (pkg.dependencies ?? {}) as Record<string, unknown>;
  const devDeps = (pkg.devDependencies ?? {}) as Record<string, unknown>;
  return Boolean(
    deps.tailwindcss ||
      devDeps.tailwindcss ||
      deps['@tailwindcss/vite'] ||
      devDeps['@tailwindcss/vite'] ||
      deps['@tailwindcss/postcss'] ||
      devDeps['@tailwindcss/postcss'],
  );
}

function detectTailwindCssKind(cssText: string): 3 | 4 | null {
  if (/@import\s+['"]tailwindcss(?:\/[^'"]*)?['"]\s*;/.test(cssText)) {
    return 4;
  }
  if (/@tailwind\s+(?:base|components|utilities)\s*;/.test(cssText)) {
    return 3;
  }
  return null;
}

async function findTailwindEntryCssInDir(pkgDir: string): Promise<{ path: string; kind: 3 | 4 } | null> {
  for (const rel of COMMON_CSS_RELATIVE_PATHS) {
    const abs = path.join(pkgDir, rel);
    if (!(await fileExists(abs))) continue;
    const text = await fs.readFile(abs, 'utf8').catch(() => '');
    const kind = detectTailwindCssKind(text);
    if (kind) {
      return { path: abs, kind };
    }
  }

  // Shallow scan of src/*.css as fallback
  const srcDir = path.join(pkgDir, 'src');
  try {
    const entries = await fs.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.css')) continue;
      const abs = path.join(srcDir, entry.name);
      const text = await fs.readFile(abs, 'utf8').catch(() => '');
      const kind = detectTailwindCssKind(text);
      if (kind) {
        return { path: abs, kind };
      }
    }
  } catch {
    // ignore missing src dir
  }

  return null;
}

function resolveTailwindPackage(pkgJsonPath: string): {
  tailwindcssPath: string;
  majorVersion: 3 | 4;
} | null {
  try {
    const req = createRequire(pkgJsonPath);
    const twPkgJsonPath = req.resolve('tailwindcss/package.json');
    const twPkg = req(twPkgJsonPath) as { version?: string };
    const major = Number.parseInt(String(twPkg.version || '').split('.')[0] || '', 10);
    const tailwindcssPath = req.resolve('tailwindcss');
    if (major >= 4) {
      return { tailwindcssPath, majorVersion: 4 };
    }
    if (major === 3) {
      return { tailwindcssPath, majorVersion: 3 };
    }
    return null;
  } catch {
    return null;
  }
}

async function listCandidatePackageDirs(workspacePath: string): Promise<string[]> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string) => {
    const norm = path.resolve(dir);
    if (!seen.has(norm)) {
      seen.add(norm);
      candidates.push(norm);
    }
  };

  add(workspacePath);

  for (const parent of MONOREPO_SUBDIR_PARENTS) {
    const subRoot = path.join(workspacePath, parent);
    if (!(await fileExists(subRoot))) continue;
    if (await fileExists(path.join(subRoot, 'package.json'))) {
      add(subRoot);
    }
    try {
      const entries = await fs.readdir(subRoot, { withFileTypes: true });
      // Prefer "web", "app", "frontend", "client" first in monorepos
      entries.sort((a, b) => {
        const rank = (name: string) =>
          name === 'web' ? 0 : name === 'app' || name === 'frontend' || name === 'client' ? 1 : 2;
        return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name);
      });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(subRoot, entry.name);
        if (await fileExists(path.join(dir, 'package.json'))) {
          add(dir);
        }
      }
    } catch {
      // ignore
    }
  }

  return candidates;
}

/**
 * Discover a Tailwind CSS entry file and installed tailwindcss package from a workspace path.
 */
export async function discoverWorkspaceTailwind(
  workspacePath: string,
  explicitCssPath?: string,
): Promise<DiscoveredTailwindProject | null> {
  const cleanWorkspace = workspacePath.trim();
  if (!cleanWorkspace || !(await fileExists(cleanWorkspace))) {
    return null;
  }

  if (explicitCssPath?.trim()) {
    const resolvedCss = path.isAbsolute(explicitCssPath.trim())
      ? explicitCssPath.trim()
      : path.resolve(cleanWorkspace, explicitCssPath.trim());
    if (await fileExists(resolvedCss)) {
      let cur = path.dirname(resolvedCss);
      const rootBound = path.parse(cur).root;
      while (cur && cur !== rootBound) {
        const pkgJsonPath = path.join(cur, 'package.json');
        if (await fileExists(pkgJsonPath)) {
          const resolved = resolveTailwindPackage(pkgJsonPath);
          if (resolved) {
            return {
              version: resolved.majorVersion,
              packageDir: cur,
              packageJsonPath: pkgJsonPath,
              cssEntryPath: resolvedCss,
              tailwindcssPath: resolved.tailwindcssPath,
            };
          }
        }
        if (path.resolve(cur) === path.resolve(cleanWorkspace)) break;
        cur = path.dirname(cur);
      }
    }
  }

  const dirs = await listCandidatePackageDirs(cleanWorkspace);
  for (const dir of dirs) {
    const pkgJsonPath = path.join(dir, 'package.json');
    const pkg = await readJsonSafe(pkgJsonPath);
    if (!hasTailwindDependency(pkg)) continue;

    const entry = await findTailwindEntryCssInDir(dir);
    if (!entry) continue;

    const resolved = resolveTailwindPackage(pkgJsonPath);
    if (!resolved) continue;

    return {
      version: resolved.majorVersion,
      packageDir: dir,
      packageJsonPath: pkgJsonPath,
      cssEntryPath: entry.path,
      tailwindcssPath: resolved.tailwindcssPath,
    };
  }

  return null;
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _m;
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _m;
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Extract unique Tailwind class candidates from an HTML document's class attributes.
 * Decodes HTML entities so arbitrary variants like `[&amp;&gt;svg]:size-4` compile accurately.
 */
export function extractTailwindCandidatesFromHtml(html: string): string[] {
  // Strip <style> and <script> blocks so CSS rules don't pollute class candidates
  const stripped = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');

  const candidates = new Set<string>();
  const classAttrRe = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match: RegExpExecArray | null;
  while ((match = classAttrRe.exec(stripped)) !== null) {
    const raw = decodeHtmlEntities(match[1] ?? match[2] ?? '');
    for (const token of raw.split(/\s+/)) {
      const clean = token.trim();
      if (clean && clean.length <= 160) {
        candidates.add(clean);
      }
    }
  }
  return Array.from(candidates);
}

const TAILWIND_UTILITY_SIGNAL_RE =
  /^(?:flex|inline-flex|grid|inline-grid|block|hidden|relative|absolute|fixed|sticky|items-|justify-|gap-|space-[xy]-|p[xytrbl]?-|m[xytrbl]?-|w-|h-|min-w-|min-h-|max-w-|max-h-|text-|font-|leading-|tracking-|bg-|border(?:-[trblxy])?-|rounded(?:-[trblse]+)?-|shadow(?:-[a-z0-9]+)?|ring-|opacity-|transition|duration-|hover:|focus:|dark:|sm:|md:|lg:|xl:|grid-cols-|col-span-)/;

/**
 * Decide whether an Artifact HTML should have workspace Tailwind CSS compiled and injected.
 */
export function shouldCompileWorkspaceTailwind(
  html: string,
  compileOption?: boolean,
): boolean {
  if (compileOption === false) return false;
  if (compileOption === true) return true;

  if (
    /data-ae-tailwind\s*=\s*["']1["']/i.test(html) ||
    /data-ae-captured\s*=\s*["']1["']/i.test(html) ||
    /<meta\b[^>]*name=["']ae-tailwind["'][^>]*content=["']workspace["']/i.test(html)
  ) {
    return true;
  }

  const candidates = extractTailwindCandidatesFromHtml(html);
  let utilityHits = 0;
  for (const token of candidates) {
    if (TAILWIND_UTILITY_SIGNAL_RE.test(token)) {
      utilityHits += 1;
      if (utilityHits >= 6) {
        return true;
      }
    }
  }
  return false;
}

async function getOrCreateV4Compiler(
  discovered: DiscoveredTailwindProject,
): Promise<{ build: (candidates: string[]) => string }> {
  const stat = await fs.stat(discovered.cssEntryPath);
  const cached = v4CompilerCache.get(discovered.cssEntryPath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.compiler;
  }

  const req = createRequire(discovered.packageJsonPath);
  const tw = req(discovered.tailwindcssPath) as {
    compile: (
      css: string,
      opts: {
        base?: string;
        loadStylesheet?: (
          id: string,
          base: string,
        ) => Promise<{ path: string; base: string; content: string }>;
        loadModule?: (
          id: string,
          base: string,
        ) => Promise<{ path: string; base: string; module: unknown }>;
      },
    ) => Promise<{ build: (candidates: string[]) => string }>;
  };

  if (typeof tw?.compile !== 'function') {
    throw new Error(`Resolved Tailwind CSS module at "${discovered.tailwindcssPath}" does not export compile().`);
  }

  const rawCss = await fs.readFile(discovered.cssEntryPath, 'utf8');
  const compiler = await tw.compile(rawCss, {
    base: path.dirname(discovered.cssEntryPath),
    async loadStylesheet(id, base) {
      if (id === 'tailwindcss') {
        const p = req.resolve('tailwindcss/index.css');
        return { path: p, base: path.dirname(p), content: await fs.readFile(p, 'utf8') };
      }
      if (id.startsWith('tailwindcss/')) {
        const p = req.resolve(id);
        return { path: p, base: path.dirname(p), content: await fs.readFile(p, 'utf8') };
      }
      if (id.startsWith('.') || path.isAbsolute(id)) {
        const resolved = path.resolve(base, id);
        try {
          const content = await fs.readFile(resolved, 'utf8');
          return { path: resolved, base: path.dirname(resolved), content };
        } catch {
          return { path: resolved, base: path.dirname(resolved), content: '' };
        }
      }
      // Package CSS imports (e.g. @fontsource-variable/inconsolata): skip binary font packages safely
      // so we don't emit broken relative woff2 URLs inside offline sandboxed HTML.
      if (id.startsWith('@fontsource')) {
        return { path: id, base, content: '' };
      }
      try {
        const p = req.resolve(id);
        if (p.endsWith('.css')) {
          return { path: p, base: path.dirname(p), content: await fs.readFile(p, 'utf8') };
        }
        return { path: p, base: path.dirname(p), content: '' };
      } catch {
        return { path: id, base, content: '' };
      }
    },
    async loadModule(id, base) {
      let resolved: string;
      if (id.startsWith('.') || path.isAbsolute(id)) {
        resolved = path.resolve(base, id);
      } else {
        resolved = req.resolve(id);
      }
      const mod = req(resolved) as { default?: unknown };
      return {
        path: resolved,
        base: path.dirname(resolved),
        module: mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod,
      };
    },
  });

  v4CompilerCache.set(discovered.cssEntryPath, {
    mtimeMs: stat.mtimeMs,
    cssEntryPath: discovered.cssEntryPath,
    compiler,
  });

  return compiler;
}

async function compileTailwindV3(
  discovered: DiscoveredTailwindProject,
  html: string,
): Promise<string> {
  const binName = process.platform === 'win32' ? 'tailwindcss.cmd' : 'tailwindcss';
  const binCandidates = [
    path.join(discovered.packageDir, 'node_modules', '.bin', binName),
    path.join(path.dirname(discovered.packageDir), 'node_modules', '.bin', binName),
    path.join(path.dirname(path.dirname(discovered.packageDir)), 'node_modules', '.bin', binName),
  ];

  let binPath: string | null = null;
  for (const cand of binCandidates) {
    if (await fileExists(cand)) {
      binPath = cand;
      break;
    }
  }
  if (!binPath) {
    throw new Error('Tailwind v3 CLI binary was not found in node_modules/.bin.');
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-tw3-'));
  const tmpHtml = path.join(tmpDir, 'artifact.html');
  try {
    await fs.writeFile(tmpHtml, html, 'utf8');
    const { stdout } = await execFileAsync(
      binPath,
      ['-i', discovered.cssEntryPath, '--content', tmpHtml],
      {
        cwd: discovered.packageDir,
        timeout: 12_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    return stdout;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function sanitizeCompiledTailwindCss(css: string): string {
  return css
    .replace(/@import\s+(?:url\([^)]*\)|['"][^'"]*['"])[^;]*;/gi, '')
    .replace(/<\/style/gi, '<\\/style')
    .trim();
}

/**
 * Inject or replace `<style id="ae-workspace-tailwind" data-ae-tailwind="1">` inside an Artifact HTML,
 * placed before `<style id="ae-style-overrides" data-ae-overrides="1">` so manual Electron overrides always win.
 */
export function injectCompiledTailwindStyle(html: string, compiledCss: string): string {
  const safeCss = sanitizeCompiledTailwindCss(compiledCss);
  const styleTag = `<style id="ae-workspace-tailwind" data-ae-tailwind="1">\n${safeCss}\n</style>`;

  const existingRe = /<style\b[^>]*\bdata-ae-tailwind=["']1["'][^>]*>[\s\S]*?<\/style>/i;
  if (existingRe.test(html)) {
    return html.replace(existingRe, () => styleTag);
  }

  // Prefer inserting right before manual overrides if present
  const overridesMatch = html.match(/<style\b[^>]*\bdata-ae-overrides=["']1["'][^>]*>/i);
  if (overridesMatch && overridesMatch.index !== undefined) {
    return `${html.slice(0, overridesMatch.index)}${styleTag}\n${html.slice(overridesMatch.index)}`;
  }

  const closeHeadIdx = html.search(/<\/head>/i);
  if (closeHeadIdx !== -1) {
    return `${html.slice(0, closeHeadIdx)}${styleTag}\n${html.slice(closeHeadIdx)}`;
  }

  return `${styleTag}\n${html}`;
}

/**
 * Strip duplicate Tailwind v4/v3 stylesheet chunks from `<style data-ae-captured-css="1">`
 * once workspace Tailwind has been freshly compiled into `<style data-ae-tailwind="1">`,
 * while preserving all non-Tailwind page/module stylesheets (e.g. venue-dashboard.css).
 */
export function deduplicateCapturedTailwindCss(html: string): string {
  const capturedRe = /(<style\b[^>]*\bdata-ae-captured-css=["']1["'][^>]*>)([\s\S]*?)(<\/style>)/i;
  const match = html.match(capturedRe);
  if (!match) return html;

  const cssBody = match[2] ?? '';
  const sheetRe = /\/\*\s*__AE_SHEET_START__\s*\*\/([\s\S]*?)\/\*\s*__AE_SHEET_END__\s*\*\//g;
  const chunks = Array.from(cssBody.matchAll(sheetRe));
  if (chunks.length === 0) return html;

  const kept: string[] = [];
  let strippedAny = false;
  for (const c of chunks) {
    const body = c[1] ?? '';
    const isTailwindBundle =
      (/@layer\s+theme\b/.test(body) && /@layer\s+utilities\b/.test(body)) ||
      (/@layer\s+properties\b/.test(body) && /--tw-/.test(body));
    if (isTailwindBundle) {
      strippedAny = true;
      continue;
    }
    kept.push(c[0]);
  }

  if (!strippedAny) return html;
  const replacement = `${match[1]}\n${kept.join('\n\n')}\n${match[3]}`;
  return html.replace(capturedRe, () => replacement);
}

/**
 * Compile Tailwind CSS against the project's linked workspace and statically inline the result
 * into the Artifact HTML so the Artifact stays 100% self-contained offline.
 */
export async function compileAndInlineWorkspaceTailwind(options: {
  html: string;
  workspacePath?: string;
  tailwindCssPath?: string;
  compileTailwind?: boolean;
}): Promise<TailwindCompileResult> {
  if (!options.workspacePath?.trim()) {
    return {
      html: options.html,
      compiled: false,
      cssEntryPath: null,
      candidateCount: 0,
      compiledBytes: 0,
    };
  }

  if (!shouldCompileWorkspaceTailwind(options.html, options.compileTailwind)) {
    return {
      html: options.html,
      compiled: false,
      cssEntryPath: null,
      candidateCount: 0,
      compiledBytes: 0,
    };
  }

  let discovered: DiscoveredTailwindProject | null;
  try {
    discovered = await discoverWorkspaceTailwind(options.workspacePath, options.tailwindCssPath);
  } catch (error) {
    return {
      html: options.html,
      compiled: false,
      cssEntryPath: null,
      candidateCount: 0,
      compiledBytes: 0,
      warning: `Tailwind discovery failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (!discovered) {
    return {
      html: options.html,
      compiled: false,
      cssEntryPath: null,
      candidateCount: 0,
      compiledBytes: 0,
    };
  }

  const candidates = extractTailwindCandidatesFromHtml(options.html);
  if (candidates.length === 0 && options.compileTailwind !== true) {
    return {
      html: options.html,
      compiled: false,
      cssEntryPath: discovered.cssEntryPath,
      candidateCount: 0,
      compiledBytes: 0,
    };
  }

  try {
    let compiledCss: string;
    if (discovered.version === 4) {
      const compiler = await getOrCreateV4Compiler(discovered);
      compiledCss = compiler.build(candidates);
    } else {
      compiledCss = await compileTailwindV3(discovered, options.html);
    }

    const dedupedHtml = deduplicateCapturedTailwindCss(options.html);
    const updatedHtml = injectCompiledTailwindStyle(dedupedHtml, compiledCss);
    return {
      html: updatedHtml,
      compiled: true,
      cssEntryPath: discovered.cssEntryPath,
      candidateCount: candidates.length,
      compiledBytes: Buffer.byteLength(compiledCss, 'utf8'),
    };
  } catch (error) {
    return {
      html: options.html,
      compiled: false,
      cssEntryPath: discovered.cssEntryPath,
      candidateCount: candidates.length,
      compiledBytes: 0,
      warning: `Workspace Tailwind compilation skipped: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
