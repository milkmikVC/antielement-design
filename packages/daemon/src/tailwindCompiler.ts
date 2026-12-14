import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { rewriteViewportMediaQueriesToContainer } from './capture.js';

const execFileAsync = promisify(execFile);

export interface DiscoveredTailwindProject {
  version: 3 | 4;
  workspaceRoot: string;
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

interface CachedV4Output {
  css: string;
  deps: Array<{ path: string; mtimeMs: number; size: number }>;
}

const MAX_V4_OUTPUT_CACHE = 48;
const v4OutputCache = new Map<string, CachedV4Output>();

const V4_SUBPROCESS_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isInsideDir(targetPath, rootDir) {
  const realTarget = safeRealpath(targetPath);
  const realRoot = safeRealpath(rootDir);
  const rel = path.relative(realRoot, realTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

(async () => {
  const reqFile = process.argv[1];
  const payload = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
  const workspaceRoot = payload.workspaceRoot || path.dirname(payload.packageJsonPath);
  if (!isInsideDir(payload.cssEntryPath, workspaceRoot)) {
    throw new Error('Tailwind CSS entry path escapes the trusted workspace root.');
  }
  const req = createRequire(payload.packageJsonPath);
  const tw = req(payload.tailwindcssPath);
  if (typeof tw?.compile !== 'function') {
    throw new Error('Resolved Tailwind CSS module does not export compile().');
  }
  const loadedPaths = new Set([payload.cssEntryPath]);
  const rawCss = fs.readFileSync(payload.cssEntryPath, 'utf8');
  const compiler = await tw.compile(rawCss, {
    base: path.dirname(payload.cssEntryPath),
    async loadStylesheet(id, base) {
      if (id === 'tailwindcss') {
        const p = req.resolve('tailwindcss/index.css');
        loadedPaths.add(p);
        return { path: p, base: path.dirname(p), content: fs.readFileSync(p, 'utf8') };
      }
      if (id.startsWith('tailwindcss/')) {
        const p = req.resolve(id);
        loadedPaths.add(p);
        return { path: p, base: path.dirname(p), content: fs.readFileSync(p, 'utf8') };
      }
      if (id.startsWith('.') || path.isAbsolute(id)) {
        const resolved = path.resolve(base, id);
        if (!isInsideDir(resolved, workspaceRoot)) {
          throw new Error('Stylesheet import "' + id + '" escapes workspace root.');
        }
        try {
          const content = fs.readFileSync(resolved, 'utf8');
          loadedPaths.add(resolved);
          return { path: resolved, base: path.dirname(resolved), content };
        } catch {
          return { path: resolved, base: path.dirname(resolved), content: '' };
        }
      }
      if (id.startsWith('@fontsource')) {
        return { path: id, base, content: '' };
      }
      try {
        const p = req.resolve(id);
        if (p.endsWith('.css')) {
          loadedPaths.add(p);
          return { path: p, base: path.dirname(p), content: fs.readFileSync(p, 'utf8') };
        }
        return { path: p, base: path.dirname(p), content: '' };
      } catch {
        return { path: id, base, content: '' };
      }
    },
    async loadModule(id, base) {
      const isFileRef = id.startsWith('.') || path.isAbsolute(id);
      const resolved = isFileRef ? path.resolve(base, id) : req.resolve(id);
      if (isFileRef && !isInsideDir(resolved, workspaceRoot)) {
        throw new Error('Tailwind module "' + id + '" escapes workspace root.');
      }
      loadedPaths.add(resolved);
      const mod = req(resolved);
      return {
        path: resolved,
        base: path.dirname(resolved),
        module: mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod,
      };
    },
  });
  const css = compiler.build(Array.isArray(payload.candidates) ? payload.candidates : []);
  process.stdout.write(JSON.stringify({ css, loadedPaths: Array.from(loadedPaths) }));
})().catch((err) => {
  process.stderr.write(err instanceof Error ? (err.stack || err.message) : String(err));
  process.exit(1);
});
`;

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

async function safeRealpath(targetPath: string): Promise<string> {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

async function isPathInsideDir(targetPath: string, rootDir: string): Promise<boolean> {
  const [realTarget, realRoot] = await Promise.all([
    safeRealpath(targetPath),
    safeRealpath(rootDir),
  ]);
  const rel = path.relative(realRoot, realTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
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
  const workspaceRoot = await safeRealpath(cleanWorkspace);

  if (explicitCssPath?.trim()) {
    const resolvedCss = path.isAbsolute(explicitCssPath.trim())
      ? path.resolve(explicitCssPath.trim())
      : path.resolve(cleanWorkspace, explicitCssPath.trim());
    if ((await fileExists(resolvedCss)) && (await isPathInsideDir(resolvedCss, workspaceRoot))) {
      let cur = path.dirname(resolvedCss);
      const rootBound = path.parse(cur).root;
      while (cur && cur !== rootBound) {
        if (!(await isPathInsideDir(cur, workspaceRoot))) {
          break;
        }
        const pkgJsonPath = path.join(cur, 'package.json');
        if (await fileExists(pkgJsonPath)) {
          const resolved = resolveTailwindPackage(pkgJsonPath);
          if (resolved) {
            return {
              version: resolved.majorVersion,
              workspaceRoot,
              packageDir: cur,
              packageJsonPath: pkgJsonPath,
              cssEntryPath: resolvedCss,
              tailwindcssPath: resolved.tailwindcssPath,
            };
          }
        }
        if ((await safeRealpath(cur)) === workspaceRoot) break;
        cur = path.dirname(cur);
      }
    }
    // When an explicit tailwindCssPath was requested (or escaped workspaceRoot), never silently
    // fall back to auto-discovering an unrelated stylesheet in this workspace.
    return null;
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
      workspaceRoot,
      packageDir: dir,
      packageJsonPath: pkgJsonPath,
      cssEntryPath: entry.path,
      tailwindcssPath: resolved.tailwindcssPath,
    };
  }

  return null;
}

/**
 * Discover Tailwind CSS across one or more linked workspace directories.
 * When `explicitCssPath` is set, checks all workspaces strictly for that entry and returns a
 * visible warning instead of silently falling back to another repository's default CSS.
 */
export async function discoverWorkspaceTailwindAcrossDirs(
  workspacePaths: string[],
  explicitCssPath?: string,
): Promise<{ discovered: DiscoveredTailwindProject | null; warning?: string }> {
  const dirs = workspacePaths.map((p) => p.trim()).filter(Boolean);
  if (dirs.length === 0) {
    return { discovered: null };
  }

  for (const dir of dirs) {
    const found = await discoverWorkspaceTailwind(dir, explicitCssPath);
    if (found) {
      return { discovered: found };
    }
  }

  if (explicitCssPath?.trim()) {
    return {
      discovered: null,
      warning: `Explicit tailwindCssPath "${explicitCssPath.trim()}" was not found in any linked workspace.`,
    };
  }
  return { discovered: null };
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

async function compileTailwindV4Isolated(
  discovered: DiscoveredTailwindProject,
  candidates: string[],
): Promise<string> {
  const sortedCandidates = Array.from(new Set(candidates)).sort();
  const candidatesHash = crypto
    .createHash('sha256')
    .update(sortedCandidates.join('\n'))
    .digest('hex');
  const cacheKey = `${discovered.cssEntryPath}::${candidatesHash}`;

  const cached = v4OutputCache.get(cacheKey);
  if (cached) {
    let allFresh = true;
    for (const dep of cached.deps) {
      try {
        const st = await fs.stat(dep.path);
        if (st.mtimeMs !== dep.mtimeMs || st.size !== dep.size) {
          allFresh = false;
          break;
        }
      } catch {
        allFresh = false;
        break;
      }
    }
    if (allFresh) {
      return cached.css;
    }
    v4OutputCache.delete(cacheKey);
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-tw4-'));
  const reqFile = path.join(tmpDir, 'request.json');
  try {
    await fs.writeFile(
      reqFile,
      JSON.stringify({
        workspaceRoot: discovered.workspaceRoot,
        packageJsonPath: discovered.packageJsonPath,
        tailwindcssPath: discovered.tailwindcssPath,
        cssEntryPath: discovered.cssEntryPath,
        candidates: sortedCandidates,
      }),
      'utf8',
    );
    const { stdout } = await execFileAsync(process.execPath, ['-e', V4_SUBPROCESS_SCRIPT, reqFile], {
      cwd: discovered.packageDir,
      timeout: 15_000,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        USERPROFILE: process.env.USERPROFILE ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        NODE_ENV: 'production',
        ELECTRON_RUN_AS_NODE: '1',
      },
    });
    const parsed = JSON.parse(stdout) as { css?: string; loadedPaths?: string[] };
    const css = typeof parsed.css === 'string' ? parsed.css : '';
    const loadedPaths = Array.isArray(parsed.loadedPaths)
      ? parsed.loadedPaths.filter((p): p is string => typeof p === 'string')
      : [discovered.cssEntryPath];

    const deps: Array<{ path: string; mtimeMs: number; size: number }> = [];
    for (const depPath of loadedPaths) {
      try {
        const st = await fs.stat(depPath);
        deps.push({ path: depPath, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // Ignore non-file virtual entries
      }
    }

    if (v4OutputCache.size >= MAX_V4_OUTPUT_CACHE) {
      const oldestKey = v4OutputCache.keys().next().value;
      if (oldestKey !== undefined) {
        v4OutputCache.delete(oldestKey);
      }
    }
    v4OutputCache.set(cacheKey, { css, deps });
    return css;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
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
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          USERPROFILE: process.env.USERPROFILE ?? '',
          SYSTEMROOT: process.env.SYSTEMROOT ?? '',
          NODE_ENV: 'production',
        },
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

interface CssTopLevelNode {
  prelude: string;
  body: string;
  isStatement: boolean;
}

function scanCssTopLevelBlocks(css: string): CssTopLevelNode[] {
  const nodes: CssTopLevelNode[] = [];
  let i = 0;
  const len = css.length;

  const skipWsAndComments = () => {
    while (i < len) {
      if (/\s/.test(css[i]!)) {
        i += 1;
      } else if (css[i] === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
      } else {
        break;
      }
    }
  };

  while (i < len) {
    skipWsAndComments();
    if (i >= len) break;

    const preludeStart = i;
    let quote: string | null = null;
    while (i < len) {
      const ch = css[i]!;
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
        continue;
      }
      if (ch === '{' || ch === ';') {
        break;
      }
      i += 1;
    }

    const prelude = css.slice(preludeStart, i).trim();
    const delim = css[i];
    if (delim === ';') {
      i += 1;
      if (prelude) {
        nodes.push({ prelude, body: '', isStatement: true });
      }
      continue;
    }

    if (delim === '{') {
      const bodyStart = i + 1;
      let depth = 1;
      i += 1;
      quote = null;
      while (i < len && depth > 0) {
        const ch = css[i]!;
        if (quote) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === quote) quote = null;
          i += 1;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '/' && css[i + 1] === '*') {
          const end = css.indexOf('*/', i + 2);
          i = end === -1 ? len : end + 2;
          continue;
        } else if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
        }
        i += 1;
      }
      const bodyEnd = depth === 0 ? i - 1 : i;
      nodes.push({ prelude, body: css.slice(bodyStart, bodyEnd), isStatement: false });
    } else {
      break;
    }
  }

  return nodes;
}

function unescapeCssClassIdent(raw: string): string {
  return raw.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, (_m, seq: string) => {
    if (/^[0-9a-fA-F]+/.test(seq) && seq.length > 1) {
      const cp = Number.parseInt(seq.trim(), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : seq;
    }
    return seq;
  });
}

function stripCssAttributeAndQuotedSegments(selector: string): string {
  return selector
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
    .replace(/\[(?:\\.|[^\]\\])*\]/g, '[]');
}

function selectorHasClassOrId(selector: string): boolean {
  const cleaned = stripCssAttributeAndQuotedSegments(selector);
  return /(?:^|[\s,>+~:(])(?:\\.|[.#])[a-zA-Z0-9_\\-]/.test(cleaned) && /[.#]/.test(cleaned);
}

function extractClassNamesFromSelector(selector: string): string[] {
  const cleaned = stripCssAttributeAndQuotedSegments(selector);
  const out: string[] = [];
  const re = /\.((?:\\.|[a-zA-Z0-9_-])+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    if (m[1]) {
      out.push(unescapeCssClassIdent(m[1]));
    }
  }
  return out;
}

function collectClassNamesFromCss(css: string): Set<string> {
  const names = new Set<string>();
  const walk = (chunk: string) => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        if (/^@(?:layer|media|container|supports|scope|starting-style)\b/i.test(node.prelude)) {
          walk(node.body);
        }
        continue;
      }
      for (const cls of extractClassNamesFromSelector(node.prelude)) {
        names.add(cls);
      }
    }
  };
  walk(css);
  return names;
}

function isPureTwPropertiesOnlyBody(body: string): boolean {
  const nodes = scanCssTopLevelBlocks(body);
  if (nodes.length === 0) return false;
  let sawDecl = false;
  for (const node of nodes) {
    if (node.isStatement) {
      if (/^--tw-/.test(node.prelude)) {
        sawDecl = true;
        continue;
      }
      return false;
    }
    if (node.prelude.startsWith('@')) {
      if (/^@(?:layer|supports|media)\b/i.test(node.prelude)) {
        if (!isPureTwPropertiesOnlyBody(node.body)) return false;
        sawDecl = true;
        continue;
      }
      return false;
    }
    if (selectorHasClassOrId(node.prelude)) {
      return false;
    }
    // Check declarations inside selector block
    const innerDecls = node.body
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    if (innerDecls.length === 0) continue;
    for (const decl of innerDecls) {
      if (!/^--tw-[a-zA-Z0-9_-]+\s*:/.test(decl)) {
        return false;
      }
      sawDecl = true;
    }
  }
  return sawDecl;
}

function isPureTailwindBaseLayer(body: string, compiledCss?: string): boolean {
  const walk = (chunk: string): boolean => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        if (/^@(?:media|supports|container|starting-style)\b/i.test(node.prelude)) {
          if (!walk(node.body)) return false;
          continue;
        }
        return false;
      }
      // Tailwind preflight NEVER targets custom .class, #id, or [data-*] selectors
      if (selectorHasClassOrId(node.prelude) || /\[data-/i.test(node.prelude)) {
        return false;
      }
      // Reject custom literal colors (rgb/rgba/hsl/oklch/#hex outside color-mix) unless
      // they are explicitly present in the freshly compiled workspace Tailwind CSS.
      const declWithoutColorMix = node.body
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/color-mix\([^)]*\)/gi, '');
      const colorMatches = declWithoutColorMix.match(
        /(?:rgba?|hsla?|oklch|oklab)\([^)]*\)|#[0-9a-fA-F]{3,8}\b/gi,
      );
      if (colorMatches) {
        if (!compiledCss) return false;
        for (const c of colorMatches) {
          if (!compiledCss.includes(c)) return false;
        }
      }
    }
    return true;
  };
  return walk(body);
}

const LIKELY_TAILWIND_UTILITY_RE =
  /^(?:!)?(?:-)?(?:flex|inline-flex|grid|inline-grid|block|inline-block|inline|hidden|contents|table|table-|flow-root|list-item|static|fixed|absolute|relative|sticky|visible|invisible|collapse|isolate|isolation-|z-|order-|col-|row-|float-|clear-|box-|overflow-|overscroll-|inset-|top-|right-|bottom-|left-|start-|end-|items-|justify-|content-|place-|self-|gap-|space-|divide-|p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|w-|h-|size-|min-w-|min-h-|max-w-|max-h-|basis-|grow|shrink|aspect-|columns-|break-|container|sr-only|not-sr-only|text-|font-|leading-|tracking-|indent-|align-|whitespace-|hyphens-|truncate|italic|not-italic|underline|overline|line-through|no-underline|decoration-|underline-offset-|uppercase|lowercase|capitalize|normal-case|antialiased|subpixel-antialiased|tabular-nums|lining-nums|ordinal|slashed-zero|bg-|from-|via-|to-|border|rounded|outline|ring|shadow|opacity-|mix-blend-|bg-blend-|blur|brightness-|contrast-|drop-shadow|grayscale|hue-rotate-|invert|saturate-|sepia|backdrop-|transition|duration-|ease-|delay-|animate-|scale-|rotate-|translate-|skew-|origin-|transform|accent-|appearance-|cursor-|caret-|pointer-events-|resize|scroll-|snap-|touch-|select-|will-change-|fill-|stroke-|object-|line-clamp-|prose|group|peer)(?:$|[-/[])/;

function isLikelyTailwindUtilityClass(cls: string): boolean {
  const parts = cls.split(':');
  const base = parts[parts.length - 1] ?? cls;
  if (!base) return false;
  if (base.startsWith('[') && base.endsWith(']')) return true;
  return LIKELY_TAILWIND_UTILITY_RE.test(base);
}

function isPureTailwindUtilitiesLayer(
  body: string,
  compiledClasses: Set<string> | null,
  usedClasses: Set<string>,
): boolean {
  const walk = (chunk: string): boolean => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        if (/^@(?:media|container|supports|starting-style|layer)\b/i.test(node.prelude)) {
          if (!walk(node.body)) return false;
          continue;
        }
        return false;
      }
      const cleanedPrelude = stripCssAttributeAndQuotedSegments(node.prelude);
      if (/#[a-zA-Z0-9_\\-]/.test(cleanedPrelude)) {
        return false;
      }
      const classes = extractClassNamesFromSelector(node.prelude);
      if (classes.length === 0) {
        return false;
      }
      for (const cls of classes) {
        if (compiledClasses) {
          if (compiledClasses.has(cls)) {
            continue;
          }
          // Class is NOT in freshly compiled workspace Tailwind CSS:
          // if it is actively used in HTML OR does not look like a standard Tailwind utility,
          // preserve the stylesheet so custom business CSS inside @layer utilities is never dropped.
          if (usedClasses.has(cls) || !isLikelyTailwindUtilityClass(cls)) {
            return false;
          }
        } else if (!isLikelyTailwindUtilityClass(cls)) {
          return false;
        }
      }
    }
    return true;
  };
  return walk(body);
}

/**
 * Checks whether a captured stylesheet chunk consists strictly of Tailwind v4/v3 layers
 * (`@layer theme`, `@layer base`, `@layer utilities`, `@layer properties`, `@property --tw-*`,
 * `@keyframes`, `@layer ...;`) without any custom unlayered business selectors, `@layer components`,
 * custom selectors in `@layer base`/`@layer utilities`, or non-Tailwind `@supports` blocks.
 * Mixed Vite/Next bundles containing custom rules (e.g. `.custom-card`) return `false` and are
 * preserved intact so business styles are never stripped.
 */
function isPureTailwindStylesheet(
  css: string,
  compiledCss?: string,
  compiledClasses?: Set<string> | null,
  usedClasses?: Set<string>,
): boolean {
  const hasTwMarkers =
    (/@layer\s+theme\b/.test(css) && /@layer\s+utilities\b/.test(css)) ||
    (/@layer\s+properties\b/.test(css) && /--tw-/.test(css));
  if (!hasTwMarkers) {
    return false;
  }

  const nodes = scanCssTopLevelBlocks(css);
  let sawAnyRule = false;
  const effectiveUsed = usedClasses ?? new Set<string>();
  const effectiveCompiledClasses =
    compiledClasses !== undefined
      ? compiledClasses
      : compiledCss
        ? collectClassNamesFromCss(compiledCss)
        : null;

  for (const node of nodes) {
    if (node.isStatement) {
      if (!/^@(?:layer|charset|import)\b/i.test(node.prelude)) {
        return false;
      }
      continue;
    }

    sawAnyRule = true;
    const prelude = node.prelude;
    if (/^@layer\s+theme\b/i.test(prelude)) {
      continue;
    }
    if (/^@layer\s+properties\b/i.test(prelude)) {
      if (!isPureTwPropertiesOnlyBody(node.body)) {
        return false;
      }
      continue;
    }
    if (/^@layer\s+base\b/i.test(prelude)) {
      if (!isPureTailwindBaseLayer(node.body, compiledCss)) {
        return false;
      }
      continue;
    }
    if (/^@layer\s+utilities\b/i.test(prelude)) {
      if (!isPureTailwindUtilitiesLayer(node.body, effectiveCompiledClasses, effectiveUsed)) {
        return false;
      }
      continue;
    }
    if (/^@property\s+--tw-/i.test(prelude)) {
      continue;
    }
    if (/^@keyframes\b/i.test(prelude)) {
      continue;
    }
    if (/^@supports\b/i.test(prelude)) {
      if (!isPureTwPropertiesOnlyBody(node.body)) {
        return false;
      }
      continue;
    }
    return false;
  }

  return sawAnyRule;
}

/**
 * Strip strictly pure Tailwind v4/v3 stylesheet chunks from `<style data-ae-captured-css="1">`
 * once workspace Tailwind has been freshly compiled into `<style data-ae-tailwind="1">`,
 * while preserving all non-Tailwind or mixed page/module stylesheets (e.g. `.custom-card`, `venue-dashboard.css`).
 */
export function deduplicateCapturedTailwindCss(html: string, compiledCss?: string): string {
  const capturedRe = /(<style\b[^>]*\bdata-ae-captured-css=["']1["'][^>]*>)([\s\S]*?)(<\/style>)/i;
  const match = html.match(capturedRe);
  if (!match) return html;

  const cssBody = match[2] ?? '';
  const sheetRe = /\/\*\s*__AE_SHEET_START__\s*\*\/([\s\S]*?)\/\*\s*__AE_SHEET_END__\s*\*\//g;
  const chunks = Array.from(cssBody.matchAll(sheetRe));
  if (chunks.length === 0) return html;

  const compiledClasses = compiledCss ? collectClassNamesFromCss(compiledCss) : null;
  const usedClasses = new Set(extractTailwindCandidatesFromHtml(html));

  const kept: string[] = [];
  let strippedAny = false;
  for (const c of chunks) {
    const body = c[1] ?? '';
    if (isPureTailwindStylesheet(body, compiledCss, compiledClasses, usedClasses)) {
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
 * Compile Tailwind CSS against the project's linked workspace(s) and statically inline the result
 * into the Artifact HTML so the Artifact stays 100% self-contained offline.
 */
export async function compileAndInlineWorkspaceTailwind(options: {
  html: string;
  workspacePath?: string;
  workspacePaths?: string[];
  tailwindCssPath?: string;
  compileTailwind?: boolean;
}): Promise<TailwindCompileResult> {
  const candidateWorkspaceDirs = [
    ...(Array.isArray(options.workspacePaths) ? options.workspacePaths : []),
    ...(options.workspacePath?.trim() ? [options.workspacePath.trim()] : []),
  ]
    .map((p) => p.trim())
    .filter(Boolean);

  if (candidateWorkspaceDirs.length === 0) {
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
  let discoveryWarning: string | undefined;
  try {
    const res = await discoverWorkspaceTailwindAcrossDirs(
      candidateWorkspaceDirs,
      options.tailwindCssPath,
    );
    discovered = res.discovered;
    discoveryWarning = res.warning;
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
      ...(discoveryWarning ? { warning: discoveryWarning } : {}),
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
      compiledCss = await compileTailwindV4Isolated(discovered, candidates);
    } else {
      compiledCss = await compileTailwindV3(discovered, options.html);
    }

    // For captured artboards (e.g. 390px mobile frame inside a 1440px canvas viewport),
    // rewrite viewport width breakpoints in compiled Tailwind CSS to @container queries
    // so responsive utilities match the artboard width rather than the outer iframe window.
    if (/data-ae-captured\s*=\s*["']1["']/i.test(options.html)) {
      compiledCss = rewriteViewportMediaQueriesToContainer(compiledCss);
    }

    const dedupedHtml = deduplicateCapturedTailwindCss(options.html, compiledCss);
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
