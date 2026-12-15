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
  tailwindcssDir: string;
}

export interface WorkspaceTrustRules {
  trustedPaths: string[];
  deniedPaths: string[];
}

export interface LockedElementScopeTarget {
  frameId: string;
  dcId?: string;
  selector?: string;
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
  localDeps: string[];
}

const MAX_V4_OUTPUT_CACHE = 48;
const v4OutputCache = new Map<string, CachedV4Output>();

const V4_SUBPROCESS_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

function safeRealpath(p) {
  const abs = path.resolve(p);
  try {
    return typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(abs)
      : fs.realpathSync(abs);
  } catch {
    try {
      return fs.realpathSync(abs);
    } catch {
      const trailing = [];
      let cur = abs;
      while (true) {
        const parent = path.dirname(cur);
        if (parent === cur) {
          return abs;
        }
        trailing.unshift(path.basename(cur));
        cur = parent;
        try {
          const realParent = typeof fs.realpathSync.native === 'function'
            ? fs.realpathSync.native(cur)
            : fs.realpathSync(cur);
          return path.join(realParent, ...trailing);
        } catch {
          // continue walking up
        }
      }
    }
  }
}

function normalizeTrustPath(targetPath) {
  const resolved = path.resolve(targetPath).replace(/[\\\\/]+$/, '');
  return process.platform === 'darwin' || process.platform === 'win32'
    ? resolved.toLowerCase()
    : resolved;
}

function isSameOrDescendantNorm(candidateNorm, ancestorNorm) {
  if (candidateNorm === ancestorNorm) return true;
  return candidateNorm.startsWith(ancestorNorm + path.sep);
}

function longestMatchLen(candidateNorm, norms) {
  let best = -1;
  for (const n of norms) {
    if (isSameOrDescendantNorm(candidateNorm, n) && n.length > best) {
      best = n.length;
    }
  }
  return best;
}

function isInsideDir(targetPath, rootDir) {
  let realTarget = safeRealpath(targetPath);
  let realRoot = safeRealpath(rootDir);
  if (process.platform === 'win32') {
    realTarget = realTarget.toLowerCase();
    realRoot = realRoot.toLowerCase();
  }
  const rel = path.relative(realRoot, realTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

(async () => {
  const reqFile = process.argv[1];
  const payload = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
  const workspaceRoot = payload.workspaceRoot || path.dirname(payload.packageJsonPath);
  const trustRules =
    payload.trustRules && typeof payload.trustRules === 'object' ? payload.trustRules : null;
  const trustedNorms =
    trustRules && Array.isArray(trustRules.trustedPaths)
      ? trustRules.trustedPaths.map(normalizeTrustPath)
      : [];
  const deniedNorms =
    trustRules && Array.isArray(trustRules.deniedPaths)
      ? trustRules.deniedPaths.map(normalizeTrustPath)
      : [];

  function checkTrustStatus(candidatePath) {
    if (!trustRules) {
      return { allowed: true, explicitlyDenied: false };
    }
    const rawNorm = normalizeTrustPath(candidatePath);
    const canonNorm = normalizeTrustPath(safeRealpath(candidatePath));
    const bestTrusted = Math.max(
      longestMatchLen(rawNorm, trustedNorms),
      longestMatchLen(canonNorm, trustedNorms),
    );
    const bestDenied = Math.max(
      longestMatchLen(rawNorm, deniedNorms),
      longestMatchLen(canonNorm, deniedNorms),
    );
    const explicitlyDenied = bestDenied >= 0 && bestDenied >= bestTrusted;
    const allowed = bestTrusted >= 0 && bestTrusted > bestDenied;
    return { allowed, explicitlyDenied };
  }

  function assertAllowedLocalPath(candidatePath, label) {
    if (!isInsideDir(candidatePath, workspaceRoot)) {
      throw new Error(label + ' escapes workspace root.');
    }
    if (trustRules && !checkTrustStatus(candidatePath).allowed) {
      throw new Error(label + ' resolves to a revoked or untrusted directory.');
    }
  }

  function assertNotDeniedPackagePath(candidatePath, label) {
    if (!trustRules) return;
    const status = checkTrustStatus(candidatePath);
    if (status.explicitlyDenied || (isInsideDir(candidatePath, workspaceRoot) && !status.allowed)) {
      throw new Error(label + ' resolves to a revoked or untrusted directory.');
    }
  }

  assertAllowedLocalPath(payload.cssEntryPath, 'Tailwind CSS entry path');
  const req = createRequire(safeRealpath(payload.packageJsonPath));
  const tw = req(payload.tailwindcssPath);
  if (typeof tw?.compile !== 'function') {
    throw new Error('Resolved Tailwind CSS module does not export compile().');
  }
  const twPkgDir = payload.tailwindcssDir
    ? safeRealpath(payload.tailwindcssDir)
    : path.dirname(req.resolve('tailwindcss/package.json'));
  const loadedPaths = new Set([payload.cssEntryPath]);
  const localLoadedPaths = new Set([payload.cssEntryPath]);
  const rawCss = fs.readFileSync(payload.cssEntryPath, 'utf8');
  const compiler = await tw.compile(rawCss, {
    base: path.dirname(payload.cssEntryPath),
    async loadStylesheet(id, base) {
      if (id === 'tailwindcss') {
        const p = path.join(twPkgDir, 'index.css');
        loadedPaths.add(p);
        return { path: p, base: twPkgDir, content: fs.readFileSync(p, 'utf8') };
      }
      if (id.startsWith('tailwindcss/')) {
        const sub = id.slice('tailwindcss/'.length);
        const directCss = path.join(twPkgDir, sub.endsWith('.css') ? sub : sub + '.css');
        const p = fs.existsSync(directCss) ? directCss : req.resolve(id);
        loadedPaths.add(p);
        return { path: p, base: path.dirname(p), content: fs.readFileSync(p, 'utf8') };
      }
      if (id.startsWith('.') || path.isAbsolute(id)) {
        const resolved = path.resolve(base, id);
        assertAllowedLocalPath(resolved, 'Stylesheet import "' + id + '"');
        localLoadedPaths.add(resolved);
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
      let p;
      try {
        p = req.resolve(id);
      } catch {
        return { path: id, base, content: '' };
      }
      assertNotDeniedPackagePath(p, 'Stylesheet import "' + id + '"');
      if (isInsideDir(p, workspaceRoot)) {
        localLoadedPaths.add(p);
      }
      if (p.endsWith('.css')) {
        loadedPaths.add(p);
        return { path: p, base: path.dirname(p), content: fs.readFileSync(p, 'utf8') };
      }
      return { path: p, base: path.dirname(p), content: '' };
    },
    async loadModule(id, base) {
      const isFileRef = id.startsWith('.') || path.isAbsolute(id);
      const resolved = isFileRef ? path.resolve(base, id) : req.resolve(id);
      if (isFileRef) {
        assertAllowedLocalPath(resolved, 'Tailwind module "' + id + '"');
        localLoadedPaths.add(resolved);
      } else {
        assertNotDeniedPackagePath(resolved, 'Tailwind module "' + id + '"');
        if (isInsideDir(resolved, workspaceRoot)) {
          localLoadedPaths.add(resolved);
        }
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
  process.stdout.write(
    JSON.stringify({
      css,
      loadedPaths: Array.from(loadedPaths),
      localLoadedPaths: Array.from(localLoadedPaths),
    }),
  );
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
  tailwindcssDir: string;
  majorVersion: 3 | 4;
} | null {
  try {
    const req = createRequire(pkgJsonPath);
    const twPkgJsonPath = req.resolve('tailwindcss/package.json');
    const tailwindcssDir = path.dirname(twPkgJsonPath);
    const twPkg = req(twPkgJsonPath) as { version?: string };
    const major = Number.parseInt(String(twPkg.version || '').split('.')[0] || '', 10);
    const tailwindcssPath = req.resolve('tailwindcss');
    if (major >= 4) {
      return { tailwindcssPath, tailwindcssDir, majorVersion: 4 };
    }
    if (major === 3) {
      return { tailwindcssPath, tailwindcssDir, majorVersion: 3 };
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
  let [realTarget, realRoot] = await Promise.all([
    safeRealpath(targetPath),
    safeRealpath(rootDir),
  ]);
  if (process.platform === 'win32') {
    realTarget = realTarget.toLowerCase();
    realRoot = realRoot.toLowerCase();
  }
  const rel = path.relative(realRoot, realTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Discover a Tailwind CSS entry file and installed tailwindcss package from a workspace path.
 * When `isPathAllowed` is provided, every resolved `packageDir` and `cssEntryPath` is verified
 * so revoked subdirectories inside a trusted parent repository are never compiled.
 */
export async function discoverWorkspaceTailwind(
  workspacePath: string,
  explicitCssPath?: string,
  isPathAllowed?: (candidatePath: string) => Promise<boolean>,
): Promise<DiscoveredTailwindProject | null> {
  const result = await discoverWorkspaceTailwindDetailed(
    workspacePath,
    explicitCssPath,
    isPathAllowed,
  );
  return result.discovered;
}

async function discoverWorkspaceTailwindDetailed(
  workspacePath: string,
  explicitCssPath?: string,
  isPathAllowed?: (candidatePath: string) => Promise<boolean>,
): Promise<{ discovered: DiscoveredTailwindProject | null; deniedPath?: string }> {
  const cleanWorkspace = workspacePath.trim();
  if (!cleanWorkspace || !(await fileExists(cleanWorkspace))) {
    return { discovered: null };
  }
  const workspaceRoot = await safeRealpath(cleanWorkspace);

  const checkAllowed = async (pkgDir: string, cssPath: string): Promise<boolean> => {
    if (!isPathAllowed) return true;
    const [pkgOk, cssOk] = await Promise.all([isPathAllowed(pkgDir), isPathAllowed(cssPath)]);
    return pkgOk && cssOk;
  };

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
            if (!(await checkAllowed(cur, resolvedCss))) {
              return { discovered: null, deniedPath: resolvedCss };
            }
            return {
              discovered: {
                version: resolved.majorVersion,
                workspaceRoot,
                packageDir: cur,
                packageJsonPath: pkgJsonPath,
                cssEntryPath: resolvedCss,
                tailwindcssPath: resolved.tailwindcssPath,
                tailwindcssDir: resolved.tailwindcssDir,
              },
            };
          }
        }
        if ((await safeRealpath(cur)) === workspaceRoot) break;
        cur = path.dirname(cur);
      }
    }
    // When an explicit tailwindCssPath was requested (or escaped workspaceRoot), never silently
    // fall back to auto-discovering an unrelated stylesheet in this workspace.
    return { discovered: null };
  }

  let deniedCandidatePath: string | undefined;
  const dirs = await listCandidatePackageDirs(cleanWorkspace);
  for (const dir of dirs) {
    const pkgJsonPath = path.join(dir, 'package.json');
    const pkg = await readJsonSafe(pkgJsonPath);
    if (!hasTailwindDependency(pkg)) continue;

    const entry = await findTailwindEntryCssInDir(dir);
    if (!entry) continue;

    const resolved = resolveTailwindPackage(pkgJsonPath);
    if (!resolved) continue;

    if (!(await checkAllowed(dir, entry.path))) {
      deniedCandidatePath ??= dir;
      continue;
    }

    return {
      discovered: {
        version: resolved.majorVersion,
        workspaceRoot,
        packageDir: dir,
        packageJsonPath: pkgJsonPath,
        cssEntryPath: entry.path,
        tailwindcssPath: resolved.tailwindcssPath,
        tailwindcssDir: resolved.tailwindcssDir,
      },
    };
  }

  return {
    discovered: null,
    ...(deniedCandidatePath ? { deniedPath: deniedCandidatePath } : {}),
  };
}

/**
 * Discover Tailwind CSS across one or more linked workspace directories.
 * When `explicitCssPath` is set, checks all workspaces strictly for that entry and returns a
 * visible warning instead of silently falling back to another repository's default CSS.
 */
export async function discoverWorkspaceTailwindAcrossDirs(
  workspacePaths: string[],
  explicitCssPath?: string,
  isPathAllowed?: (candidatePath: string) => Promise<boolean>,
): Promise<{ discovered: DiscoveredTailwindProject | null; warning?: string }> {
  const dirs = workspacePaths.map((p) => p.trim()).filter(Boolean);
  if (dirs.length === 0) {
    return { discovered: null };
  }

  let firstDeniedPath: string | undefined;
  for (const dir of dirs) {
    const res = await discoverWorkspaceTailwindDetailed(dir, explicitCssPath, isPathAllowed);
    if (res.discovered) {
      return { discovered: res.discovered };
    }
    if (res.deniedPath && !firstDeniedPath) {
      firstDeniedPath = res.deniedPath;
    }
  }

  if (firstDeniedPath) {
    return {
      discovered: null,
      warning: `Workspace Tailwind compilation skipped: "${firstDeniedPath}" is not trusted or has been revoked in Antielement Design (··· → Linked repos).`,
    };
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
  options: {
    isPathAllowed?: (candidatePath: string) => Promise<boolean>;
    trustRules?: WorkspaceTrustRules;
  } = {},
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
      if (options.isPathAllowed) {
        for (const localDep of cached.localDeps) {
          if (!(await options.isPathAllowed(localDep))) {
            v4OutputCache.delete(cacheKey);
            throw new Error(
              `Tailwind dependency "${localDep}" resolves to a revoked or untrusted directory.`,
            );
          }
        }
      }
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
        tailwindcssDir: discovered.tailwindcssDir,
        cssEntryPath: discovered.cssEntryPath,
        candidates: sortedCandidates,
        ...(options.trustRules ? { trustRules: options.trustRules } : {}),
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
    const parsed = JSON.parse(stdout) as {
      css?: string;
      loadedPaths?: string[];
      localLoadedPaths?: string[];
    };
    const css = typeof parsed.css === 'string' ? parsed.css : '';
    const loadedPaths = Array.isArray(parsed.loadedPaths)
      ? parsed.loadedPaths.filter((p): p is string => typeof p === 'string')
      : [discovered.cssEntryPath];
    const localDeps = Array.isArray(parsed.localLoadedPaths)
      ? parsed.localLoadedPaths.filter((p): p is string => typeof p === 'string')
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
    v4OutputCache.set(cacheKey, { css, deps, localDeps });
    return css;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function assertCssImportsAllowed(
  entryCssPath: string,
  workspaceRoot: string,
  isPathAllowed?: (candidatePath: string) => Promise<boolean>,
): Promise<void> {
  if (!isPathAllowed) return;
  const visited = new Set<string>();
  const queue: string[] = [entryCssPath];
  const importRe = /@import\s+(?:url\(\s*)?(?:['"]([^'"]+)['"]|([^)\s;]+))(?:\s*\))?/gi;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const key = await safeRealpath(cur);
    if (visited.has(key)) continue;
    visited.add(key);
    if (!(await isPathAllowed(cur))) {
      throw new Error(`Stylesheet "${cur}" resolves to a revoked or untrusted directory.`);
    }
    const text = await fs.readFile(cur, 'utf8').catch(() => '');
    if (!text) continue;
    let m: RegExpExecArray | null;
    importRe.lastIndex = 0;
    while ((m = importRe.exec(text)) !== null) {
      const target = (m[1] ?? m[2] ?? '').trim();
      if (!target || (!target.startsWith('.') && !path.isAbsolute(target))) continue;
      const resolved = path.resolve(path.dirname(cur), target);
      if (!(await isPathInsideDir(resolved, workspaceRoot))) {
        throw new Error(`Stylesheet import "${target}" escapes workspace root.`);
      }
      if (!(await isPathAllowed(resolved))) {
        throw new Error(`Stylesheet import "${target}" resolves to a revoked or untrusted directory.`);
      }
      if (await fileExists(resolved)) {
        queue.push(resolved);
      }
    }
  }
}

async function compileTailwindV3(
  discovered: DiscoveredTailwindProject,
  html: string,
  isPathAllowed?: (candidatePath: string) => Promise<boolean>,
): Promise<string> {
  await assertCssImportsAllowed(discovered.cssEntryPath, discovered.workspaceRoot, isPathAllowed);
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

// Captures already include the page's base styles. Don't apply a second reset
// from the workspace (unlayered in v3, @layer base in v4).
function omitWorkspaceResets(css: string, inBase: boolean): string {
  const rules: string[] = [];
  for (const { prelude, body, isStatement } of scanCssTopLevelBlocks(css)) {
    if (isStatement) {
      rules.push(`${prelude};`);
      continue;
    }
    let content = body;
    if (/^@layer\s+base$/i.test(prelude)) {
      content = omitWorkspaceResets(body, true);
    } else if (
      inBase &&
      !prelude.startsWith('@') &&
      !selectorHasClassOrId(prelude) &&
      !/\[data-/i.test(prelude)
    ) {
      // Preserve theme tokens and v3's universal --tw-* utility defaults.
      content = extractRawCustomPropertyDeclarations(body);
    }
    if (content) rules.push(`${prelude} {${content}}`);
  }
  return rules.join('\n');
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
      // Preserve trailing statement/declaration without a final semicolon (common in minified CSS, e.g. `.flex{display:flex;gap:12px}`)
      if (prelude) {
        nodes.push({ prelude, body: '', isStatement: true });
      }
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
  return /[.#](?:\\.|[a-zA-Z_-])/.test(cleaned);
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

function normalizeCssCondition(prelude: string): string {
  return prelude
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([():,])\s*/g, '$1')
    .trim()
    .toLowerCase();
}

function normalizeCssSelectorPart(sel: string): string {
  return sel
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([>+~,])\s*/g, '$1')
    .trim();
}

function splitCssSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < selector.length) {
        cur += selector[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      cur += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      const n = normalizeCssSelectorPart(cur);
      if (n) parts.push(n);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const tail = normalizeCssSelectorPart(cur);
  if (tail) parts.push(tail);
  return parts;
}

function normalizeCssValue(rawValue: string): string {
  let val = rawValue
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  // Normalize 3-digit hex to 6-digit hex and rgb(r, g, b) to #rrggbb so CSSOM vs compiler formatting aligns
  val = val.replace(/#([0-9a-f])([0-9a-f])([0-9a-f])\b/g, '#$1$1$2$2$3$3');
  val = val.replace(
    /rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/g,
    (_m, r: string, g: string, b: string) => {
      const hex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
      return `#${hex(r)}${hex(g)}${hex(b)}`;
    },
  );
  // Normalize 0px/0rem/0em -> 0
  val = val.replace(/\b0(?:px|rem|em|%)\b/g, '0');
  val = val.replace(/\s*,\s*/g, ',').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  return val;
}

function parseCssDeclarations(body: string): Array<{ prop: string; value: string }> {
  const decls: Array<{ prop: string; value: string }> = [];
  const cleaned = body.replace(/\/\*[\s\S]*?\*\//g, '');
  let cur = '';
  let quote: string | null = null;
  let parenDepth = 0;
  let braceDepth = 0;
  const flush = (chunk: string) => {
    const trimmed = chunk.trim();
    if (!trimmed) return;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) return;
    const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = trimmed.slice(colonIdx + 1).trim();
    if (prop && rawVal) {
      decls.push({ prop, value: normalizeCssValue(rawVal) });
    }
  };
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < cleaned.length) {
        cur += cleaned[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === '{') {
      braceDepth += 1;
      cur += ch;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      cur += ch;
    } else if (ch === ';' && parenDepth === 0 && braceDepth === 0) {
      flush(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (braceDepth === 0) {
    flush(cur);
  }
  return decls;
}

interface CompiledCssIndex {
  themeVars: Map<string, Set<string>>;
  ruleDeclsByKey: Map<string, Map<string, Set<string>>>;
  keyframesNames: Set<string>;
}

function buildCompiledCssIndex(compiledCss: string): CompiledCssIndex {
  const themeVars = new Map<string, Set<string>>();
  const ruleDeclsByKey = new Map<string, Map<string, Set<string>>>();
  const keyframesNames = new Set<string>();

  const recordDecl = (key: string, prop: string, value: string) => {
    let propMap = ruleDeclsByKey.get(key);
    if (!propMap) {
      propMap = new Map();
      ruleDeclsByKey.set(key, propMap);
    }
    let valSet = propMap.get(prop);
    if (!valSet) {
      valSet = new Set();
      propMap.set(prop, valSet);
    }
    valSet.add(value);
  };

  const walk = (chunk: string, condStack: string[], inThemeLayer: boolean) => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        const kfMatch = node.prelude.match(/^@keyframes\s+([^\s{]+)/i);
        if (kfMatch?.[1]) {
          keyframesNames.add(kfMatch[1].trim().toLowerCase());
          continue;
        }
        if (/^@(?:layer|media|container|supports|scope|starting-style)\b/i.test(node.prelude)) {
          const isTheme = inThemeLayer || /^@layer\s+theme\b/i.test(node.prelude);
          walk(node.body, [...condStack, normalizeCssCondition(node.prelude)], isTheme);
        }
        continue;
      }
      const condSig = condStack.join('|');
      const selectors = splitCssSelectorList(node.prelude);
      // Extract only direct declarations (ignore nested rule blocks if any)
      const directNodes = scanCssTopLevelBlocks(node.body);
      const directDeclText = directNodes
        .filter((n) => n.isStatement)
        .map((n) => `${n.prelude};`)
        .join('');
      const decls = parseCssDeclarations(directDeclText || (node.body.includes('{') ? '' : node.body));

      for (const sel of selectors) {
        const key = `${condSig}@@${sel}`;
        for (const { prop, value } of decls) {
          recordDecl(key, prop, value);
          if (inThemeLayer && prop.startsWith('--')) {
            let set = themeVars.get(prop);
            if (!set) {
              set = new Set();
              themeVars.set(prop, set);
            }
            set.add(value);
          }
        }
      }
      // Recurse into any CSS nesting blocks inside this selector (e.g. Tailwind v4 nested @media / &:hover)
      for (const child of directNodes) {
        if (!child.isStatement) {
          if (child.prelude.startsWith('@')) {
            walk(
              `${node.prelude} { ${child.body} }`,
              [...condStack, normalizeCssCondition(child.prelude)],
              inThemeLayer,
            );
          } else {
            walk(
              `${child.prelude} { ${child.body} }`,
              [...condStack, `parent:${normalizeCssSelectorPart(node.prelude)}`],
              inThemeLayer,
            );
          }
        }
      }
    }
  };

  walk(compiledCss, [], false);
  return { themeVars, ruleDeclsByKey, keyframesNames };
}

function isRuleCoveredByCompiledIndex(
  condStack: string[],
  selectorPrelude: string,
  body: string,
  compiledIndex: CompiledCssIndex,
): boolean {
  const condSig = condStack.join('|');
  const selectors = splitCssSelectorList(selectorPrelude);
  if (selectors.length === 0) return false;

  const directNodes = scanCssTopLevelBlocks(body);
  const directDeclText = directNodes
    .filter((n) => n.isStatement)
    .map((n) => `${n.prelude};`)
    .join('');
  const decls = parseCssDeclarations(directDeclText || (body.includes('{') ? '' : body));

  for (const sel of selectors) {
    const key = `${condSig}@@${sel}`;
    const propMap = compiledIndex.ruleDeclsByKey.get(key);
    if (!propMap) {
      return false;
    }
    for (const { prop, value } of decls) {
      const compiledVals = propMap.get(prop);
      if (!compiledVals || !compiledVals.has(value)) {
        return false;
      }
    }
  }

  for (const child of directNodes) {
    if (!child.isStatement) {
      if (child.prelude.startsWith('@')) {
        if (
          !isRuleCoveredByCompiledIndex(
            [...condStack, normalizeCssCondition(child.prelude)],
            selectorPrelude,
            child.body,
            compiledIndex,
          )
        ) {
          return false;
        }
      } else if (
        !isRuleCoveredByCompiledIndex(
          [...condStack, `parent:${normalizeCssSelectorPart(selectorPrelude)}`],
          child.prelude,
          child.body,
          compiledIndex,
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

function isPureTailwindThemeLayer(
  body: string,
  compiledIndex: CompiledCssIndex | null,
): boolean {
  const walk = (chunk: string, condStack: string[]): boolean => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        if (/^@(?:media|supports|container)\b/i.test(node.prelude)) {
          if (!walk(node.body, [...condStack, normalizeCssCondition(node.prelude)])) return false;
          continue;
        }
        return false;
      }
      if (selectorHasClassOrId(node.prelude)) {
        return false;
      }
      const decls = parseCssDeclarations(node.body);
      for (const { prop, value } of decls) {
        if (!prop.startsWith('--')) {
          return false;
        }
        if (compiledIndex) {
          const vals = compiledIndex.themeVars.get(prop);
          if (!vals || !vals.has(value)) {
            return false;
          }
        }
      }
    }
    return true;
  };
  return walk(body, ['@layer theme']);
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
    const decls = parseCssDeclarations(node.body);
    if (decls.length === 0) continue;
    for (const { prop } of decls) {
      if (!prop.startsWith('--tw-')) {
        return false;
      }
      sawDecl = true;
    }
  }
  return sawDecl;
}

function isPureTailwindBaseLayer(
  body: string,
  compiledIndex: CompiledCssIndex | null,
): boolean {
  const walk = (chunk: string, condStack: string[]): boolean => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        if (/^@(?:media|supports|container|starting-style)\b/i.test(node.prelude)) {
          if (!walk(node.body, [...condStack, normalizeCssCondition(node.prelude)])) return false;
          continue;
        }
        return false;
      }
      // Tailwind preflight NEVER targets custom .class, #id, or [data-*] selectors
      if (selectorHasClassOrId(node.prelude) || /\[data-/i.test(node.prelude)) {
        return false;
      }
      if (compiledIndex) {
        if (!isRuleCoveredByCompiledIndex(condStack, node.prelude, node.body, compiledIndex)) {
          return false;
        }
      } else {
        // Without compiledCss reference, fail closed on literal colors or custom spacing/layout rules
        const declWithoutColorMix = node.body
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/color-mix\([^)]*\)/gi, '');
        if (/(?:rgba?|hsla?|oklch|oklab)\([^)]*\)|#[0-9a-fA-F]{3,8}\b/i.test(declWithoutColorMix)) {
          return false;
        }
      }
    }
    return true;
  };
  return walk(body, ['@layer base']);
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
  compiledIndex: CompiledCssIndex | null,
  usedClasses: Set<string>,
): boolean {
  const walk = (chunk: string, condStack: string[]): boolean => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        if (/^@(?:media|container|supports|starting-style|layer)\b/i.test(node.prelude)) {
          if (!walk(node.body, [...condStack, normalizeCssCondition(node.prelude)])) return false;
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
      if (compiledIndex) {
        const covered = isRuleCoveredByCompiledIndex(
          condStack,
          node.prelude,
          node.body,
          compiledIndex,
        );
        if (covered) {
          continue;
        }
        // Rule is NOT identically covered by compiledCss:
        // If ANY class in the selector is used in HTML, OR the selector already exists in compiledCss
        // with different declarations (e.g. `.flex { display: flex; gap: 12px }` vs `.flex { display: flex }`),
        // OR any class is not a standard Tailwind utility, fail closed and preserve the stylesheet!
        const condSig = condStack.join('|');
        const selectors = splitCssSelectorList(node.prelude);
        const existsWithDifferentDecls = selectors.some((sel) =>
          compiledIndex.ruleDeclsByKey.has(`${condSig}@@${sel}`),
        );
        if (
          existsWithDifferentDecls ||
          classes.some((cls) => usedClasses.has(cls) || !isLikelyTailwindUtilityClass(cls))
        ) {
          return false;
        }
      } else {
        for (const cls of classes) {
          if (!isLikelyTailwindUtilityClass(cls)) {
            return false;
          }
        }
      }
    }
    return true;
  };
  return walk(body, ['@layer utilities']);
}

/**
 * Checks whether a captured stylesheet chunk is provably redundant with the freshly compiled
 * workspace Tailwind CSS (`compiledCss`) without losing ANY custom theme variables, compound
 * selectors (e.g. `h1.custom-card`), extra utility declarations (e.g. `.flex { gap: 12px }`),
 * custom keyframes, or non-Tailwind `@supports` rules. Fails closed (returns `false`) whenever
 * equivalence cannot be proven so locked baselines never drift.
 */
function isPureTailwindStylesheet(
  css: string,
  compiledIndex: CompiledCssIndex | null,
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
      if (!isPureTailwindThemeLayer(node.body, compiledIndex)) {
        return false;
      }
      continue;
    }
    if (/^@layer\s+properties\b/i.test(prelude)) {
      if (!isPureTwPropertiesOnlyBody(node.body)) {
        return false;
      }
      continue;
    }
    if (/^@layer\s+base\b/i.test(prelude)) {
      if (!isPureTailwindBaseLayer(node.body, compiledIndex)) {
        return false;
      }
      continue;
    }
    if (/^@layer\s+utilities\b/i.test(prelude)) {
      if (!isPureTailwindUtilitiesLayer(node.body, compiledIndex, effectiveUsed)) {
        return false;
      }
      continue;
    }
    if (/^@property\s+--tw-/i.test(prelude)) {
      continue;
    }
    if (/^@keyframes\b/i.test(prelude)) {
      if (compiledIndex) {
        const kfMatch = prelude.match(/^@keyframes\s+([^\s{]+)/i);
        const name = kfMatch?.[1]?.trim().toLowerCase() ?? '';
        if (!name || !compiledIndex.keyframesNames.has(name)) {
          return false;
        }
      }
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
 * Strip strictly provably-equivalent Tailwind v4/v3 stylesheet chunks from `<style data-ae-captured-css="1">`
 * once workspace Tailwind has been freshly compiled into `<style data-ae-tailwind="1">`,
 * while preserving all non-Tailwind, mixed, or augmented stylesheets so locked baselines never drift.
 */
export function deduplicateCapturedTailwindCss(html: string, compiledCss?: string): string {
  const capturedRe = /(<style\b[^>]*\bdata-ae-captured-css=["']1["'][^>]*>)([\s\S]*?)(<\/style>)/i;
  const match = html.match(capturedRe);
  if (!match) return html;

  const cssBody = match[2] ?? '';
  const sheetRe = /\/\*\s*__AE_SHEET_START__\s*\*\/([\s\S]*?)\/\*\s*__AE_SHEET_END__\s*\*\//g;
  const chunks = Array.from(cssBody.matchAll(sheetRe));
  if (chunks.length === 0) return html;

  const compiledIndex = compiledCss ? buildCompiledCssIndex(compiledCss) : null;
  const usedClasses = new Set(extractTailwindCandidatesFromHtml(html));

  const kept: string[] = [];
  let strippedAny = false;
  for (const c of chunks) {
    const body = c[1] ?? '';
    if (isPureTailwindStylesheet(body, compiledIndex, usedClasses)) {
      strippedAny = true;
      continue;
    }
    kept.push(c[0]);
  }

  if (!strippedAny) return html;
  const replacement = `${match[1]}\n${kept.join('\n\n')}\n${match[3]}`;
  return html.replace(capturedRe, () => replacement);
}

function escapeCssAttrSelectorValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildLockedElementTargetSelector(el: LockedElementScopeTarget): string | null {
  const frameId = el.frameId.trim();
  if (!frameId) return null;
  const framePart = `[data-ae-frame="${escapeCssAttrSelectorValue(frameId)}"]`;
  const dcId = el.dcId?.trim();
  if (dcId) {
    return `${framePart} [data-dc-id="${escapeCssAttrSelectorValue(dcId)}"]`;
  }
  const rawSel = el.selector?.trim();
  if (!rawSel) return null;
  const parts = rawSel
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.includes('[data-ae-frame=') ? s : `${framePart} ${s}`));
  return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * Build a `<scope-end>` selector for `@scope ([data-ae-frame]...) to (...)`.
 * In CSS Scoping Level 1, `<scope-end>` selectors without `:scope` are implicitly
 * prepended with `:scope ` (searching descendants of the scope root), so we must
 * anchor `:scope[data-ae-frame="..."]` directly onto the artboard scope root.
 */
function buildLockedElementScopeLimitSelector(el: LockedElementScopeTarget): string | null {
  const frameId = el.frameId.trim();
  if (!frameId) return null;
  const framePart = `:scope[data-ae-frame="${escapeCssAttrSelectorValue(frameId)}"]`;
  const dcId = el.dcId?.trim();
  if (dcId) {
    return `${framePart} [data-dc-id="${escapeCssAttrSelectorValue(dcId)}"]`;
  }
  const rawSel = el.selector?.trim();
  if (!rawSel) return null;
  const parts = rawSel
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) =>
      s.includes('[data-ae-frame=')
        ? s.replace(/\[data-ae-frame=/, ':scope[data-ae-frame=')
        : `${framePart} ${s}`,
    );
  return parts.length > 0 ? parts.join(', ') : null;
}

function lockedFrameFrozenAttrKey(frameId: string): string {
  return encodeURIComponent(frameId.trim());
}

function lockedElementFrozenAttrKey(el: LockedElementScopeTarget): string {
  const framePart = encodeURIComponent(el.frameId.trim());
  const elKey = el.dcId?.trim() ? `dc:${el.dcId.trim()}` : `sel:${(el.selector ?? '').trim()}`;
  const hash = crypto.createHash('sha256').update(elKey).digest('hex').slice(0, 12);
  return `${framePart}--${hash}`;
}

function extractExistingCompiledTailwindCss(html: string): string | null {
  const match = html.match(/<style\b[^>]*\bdata-ae-tailwind=["']1["'][^>]*>([\s\S]*?)<\/style>/i);
  if (!match) return null;
  const css = (match[1] ?? '').trim();
  return css.length > 0 ? css : null;
}

function wasFrameExcludedInTailwindCss(css: string, frameId: string): boolean {
  return css.includes(`:not([data-ae-frame="${escapeCssAttrSelectorValue(frameId)}"])`);
}

function wasElementExcludedInTailwindCss(css: string, elSelector: string): boolean {
  const check = (chunk: string): boolean => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (/^@scope\b/i.test(node.prelude)) {
        if (/\bto\s*\(/i.test(node.prelude) && node.prelude.includes(elSelector)) {
          return true;
        }
        continue;
      }
      if (/^@layer\b/i.test(node.prelude)) {
        if (check(node.body)) return true;
      }
    }
    return false;
  };
  return check(css);
}

function hasScopeAtRule(css: string): boolean {
  const check = (chunk: string): boolean => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (/^@scope\b/i.test(node.prelude)) return true;
      if (/^@layer\b/i.test(node.prelude) && check(node.body)) return true;
    }
    return false;
  };
  return check(css);
}

function replaceScopePreludeRoot(scopePrelude: string, newRoot: string): string {
  const startParen = scopePrelude.indexOf('(');
  if (startParen === -1) return `@scope (${newRoot})`;
  let depth = 0;
  let quote: string | null = null;
  let endParen = -1;
  for (let i = startParen; i < scopePrelude.length; i += 1) {
    const ch = scopePrelude[i]!;
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        endParen = i;
        break;
      }
    }
  }
  if (endParen === -1) return `@scope (${newRoot})`;
  const suffix = scopePrelude.slice(endParen + 1).trim();
  return suffix ? `@scope (${newRoot}) ${suffix}` : `@scope (${newRoot})`;
}

function splitCssSelectorListRaw(selector: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (ch === '\\' && i + 1 < selector.length) {
      cur += ch + selector[i + 1]!;
      i += 1;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      cur += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

function selectorHasUnescapedScopeOrAmpersand(sel: string): boolean {
  let quote: string | null = null;
  let bracketDepth = 0;
  for (let i = 0; i < sel.length; i += 1) {
    const ch = sel[i]!;
    if (ch === '\\' && i + 1 < sel.length) {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (bracketDepth > 0) continue;
    if (ch === '&') return true;
    if (
      ch === ':' &&
      sel.slice(i, i + 6).toLowerCase() === ':scope' &&
      !/[a-zA-Z0-9_-]/.test(sel[i + 6] ?? '')
    ) {
      return true;
    }
  }
  return false;
}

function splitComplexSelectorSegments(sel: string): {
  compounds: string[];
  combinators: string[];
} {
  const compounds: string[] = [];
  const combinators: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = 0;
  while (i < sel.length) {
    const ch = sel[i]!;
    if (ch === '\\' && i + 1 < sel.length) {
      cur += ch + sel[i + 1]!;
      i += 2;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
      i += 1;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) {
      let combEnd = i;
      while (
        combEnd < sel.length &&
        (/\s/.test(sel[combEnd]!) ||
          sel[combEnd] === '>' ||
          sel[combEnd] === '+' ||
          sel[combEnd] === '~')
      ) {
        combEnd += 1;
      }
      const trimmedCur = cur.trim();
      const comb = sel.slice(i, combEnd);
      if (trimmedCur) {
        compounds.push(trimmedCur);
        combinators.push(comb);
      }
      cur = '';
      i = combEnd;
      continue;
    }
    cur += ch;
    i += 1;
  }
  const tail = cur.trim();
  if (tail) {
    compounds.push(tail);
  } else if (combinators.length >= compounds.length && combinators.length > 0) {
    combinators.pop();
  }
  return { compounds, combinators };
}

function attachWhereScopeToCompound(compound: string): string | null {
  const c = compound.trim();
  if (!c || selectorHasUnescapedScopeOrAmpersand(c)) return null;
  if (c.startsWith('::')) {
    return `:where(:scope)${c}`;
  }
  if (c.startsWith('*')) {
    return `:where(:scope)${c.slice(1)}`;
  }
  const typeMatch = c.match(
    /^((?:[a-zA-Z_-]|\\[^\s])(?:[a-zA-Z0-9_-]|\\[^\s])*(?:\|(?:[a-zA-Z_-]|\\[^\s])(?:[a-zA-Z0-9_-]|\\[^\s])*)?)([\s\S]*)$/,
  );
  if (typeMatch?.[1]) {
    return `${typeMatch[1]}:where(:scope)${typeMatch[2] ?? ''}`;
  }
  return `:where(:scope)${c}`;
}

function expandSelectorForInclusiveScopeRoot(selectorPrelude: string): string {
  const expanded: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (s: string) => {
    const clean = s.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      expanded.push(clean);
    }
  };

  for (const rawSel of splitCssSelectorListRaw(selectorPrelude)) {
    if (!rawSel) continue;
    if (selectorHasUnescapedScopeOrAmpersand(rawSel)) {
      pushUnique(rawSel);
      continue;
    }
    const { compounds, combinators } = splitComplexSelectorSegments(rawSel);
    if (compounds.length === 1) {
      const scoped = attachWhereScopeToCompound(compounds[0]!);
      if (scoped) pushUnique(scoped);
      pushUnique(rawSel);
      continue;
    }
    if (compounds.length > 1) {
      const rebuild = (idx: number, replacement: string): string => {
        let out = '';
        for (let k = 0; k < compounds.length; k += 1) {
          out += k === idx ? replacement : compounds[k]!;
          if (k < combinators.length) {
            out += combinators[k]!;
          }
        }
        return out;
      };
      const firstScoped = attachWhereScopeToCompound(compounds[0]!);
      if (firstScoped) pushUnique(rebuild(0, firstScoped));
      const lastIdx = compounds.length - 1;
      const lastScoped = attachWhereScopeToCompound(compounds[lastIdx]!);
      if (lastScoped) pushUnique(rebuild(lastIdx, lastScoped));
      pushUnique(rawSel);
      continue;
    }
    pushUnique(rawSel);
  }
  return expanded.join(', ');
}

const DOCUMENT_ROOT_SELECTOR_RE = /^(?:html|:root|:host|:scope)$/i;

function extractRawCustomPropertyDeclarations(body: string): string {
  const directNodes = scanCssTopLevelBlocks(body);
  const statements = directNodes.filter((n) => n.isStatement);
  if (statements.length > 0) {
    const kept = statements
      .map((n) => n.prelude.trim())
      .filter((stmt) => /^--[a-zA-Z0-9_-]+\s*:/.test(stmt));
    return kept.map((s) => `${s};`).join(' ');
  }
  if (!body.includes('{')) {
    const trimmed = body.trim();
    if (/^--[a-zA-Z0-9_-]+\s*:/.test(trimmed)) {
      return trimmed;
    }
  }
  return '';
}

/**
 * Inside `@scope (lockedElement)`, Chrome matches selectors without `:scope` only against strict
 * descendants of the scope root. Expanding each rule with zero-specificity `:where(:scope)` ensures
 * frozen snapshot styles match BOTH the locked element itself AND all of its descendants.
 *
 * Document/artboard-root selectors (`html`, `:root`, `:host`, standalone `:scope`) are stripped
 * from non-custom-property rules (such as Tailwind Preflight's `html, :host { font-family; line-height: 1.5 }`)
 * so nested locked elements keep inheriting typography from their parent container, while `:scope`
 * custom-property (`--*`) declarations in `@layer theme` are preserved verbatim.
 */
function rewriteSelectorsForInclusiveScopeRoot(css: string): string {
  const out: string[] = [];
  for (const node of scanCssTopLevelBlocks(css)) {
    if (node.isStatement) {
      out.push(`${node.prelude};`);
      continue;
    }
    if (node.prelude.startsWith('@')) {
      if (/^@(?:media|container|supports|layer|scope|starting-style)\b/i.test(node.prelude)) {
        out.push(`${node.prelude} {\n${rewriteSelectorsForInclusiveScopeRoot(node.body)}\n}`);
      } else {
        out.push(`${node.prelude} {\n${node.body}\n}`);
      }
      continue;
    }
    const rawParts = splitCssSelectorListRaw(node.prelude);
    const rootParts: string[] = [];
    const nonRootParts: string[] = [];
    for (const part of rawParts) {
      if (DOCUMENT_ROOT_SELECTOR_RE.test(part.trim())) {
        rootParts.push(part);
      } else {
        nonRootParts.push(part);
      }
    }
    if (rootParts.length === 0) {
      const expandedPrelude = expandSelectorForInclusiveScopeRoot(node.prelude);
      out.push(`${expandedPrelude} {${node.body}}`);
      continue;
    }
    if (nonRootParts.length > 0) {
      const expandedNonRoot = expandSelectorForInclusiveScopeRoot(nonRootParts.join(', '));
      out.push(`${expandedNonRoot} {${node.body}}`);
    }
    const customPropDecls = extractRawCustomPropertyDeclarations(node.body);
    if (customPropDecls) {
      out.push(`:scope { ${customPropDecls} }`);
    }
  }
  return out.join('\n');
}

function rescopeCompiledCssForFrozenTarget(
  prevCss: string,
  targetRootSelector: string,
  options: { matchScopeRootToo?: boolean } = {},
): string {
  const matchRoot = options.matchScopeRootToo === true;
  if (!hasScopeAtRule(prevCss)) {
    const baseScoped = scopeCompiledTailwindCssWithRoot(prevCss, targetRootSelector, []);
    return matchRoot ? rewriteSelectorsForInclusiveScopeRoot(baseScoped) : baseScoped;
  }

  const rewriteScopeNodes = (chunk: string): string => {
    const out: string[] = [];
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) {
        out.push(`${node.prelude};`);
        continue;
      }
      if (/^@scope\b/i.test(node.prelude)) {
        const body = matchRoot ? rewriteSelectorsForInclusiveScopeRoot(node.body) : node.body;
        out.push(`${replaceScopePreludeRoot(node.prelude, targetRootSelector)} {\n${body}\n}`);
        continue;
      }
      if (/^@(?:property|keyframes|font-face|counter-style)\b/i.test(node.prelude)) {
        out.push(`${node.prelude} {\n${node.body}\n}`);
        continue;
      }
      if (/^@layer\s+\S+/i.test(node.prelude)) {
        out.push(`${node.prelude} {\n${rewriteScopeNodes(node.body)}\n}`);
        continue;
      }
      const ruleText = `${node.prelude} {${node.body}}`;
      const body = matchRoot ? rewriteSelectorsForInclusiveScopeRoot(ruleText) : ruleText;
      out.push(`@scope (${targetRootSelector}) {\n${body}\n}`);
    }
    return out.join('\n');
  };

  return rewriteScopeNodes(prevCss);
}

function extractCapturedDeclaredLayerNames(html: string): Set<string> {
  const declared = new Set<string>();
  const capturedRe = /<style\b[^>]*\bdata-ae-captured-css=["']1["'][^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = capturedRe.exec(html)) !== null) {
    const css = match[1] ?? '';
    for (const node of scanCssTopLevelBlocks(css)) {
      if (node.isStatement) {
        const stmtMatch = node.prelude.match(/^@layer\s+(.+)$/i);
        if (stmtMatch?.[1]) {
          for (const rawName of stmtMatch[1].split(',')) {
            const top = rawName.trim().split('.')[0]?.trim().toLowerCase();
            if (top) declared.add(top);
          }
        }
        continue;
      }
      const blockMatch = node.prelude.match(/^@layer\s+([^\s{]+)$/i);
      if (blockMatch?.[1]) {
        const top = blockMatch[1].trim().split('.')[0]?.trim().toLowerCase();
        if (top) declared.add(top);
      }
    }
  }
  return declared;
}

function isRootLikeSelector(selectorPrelude: string): boolean {
  return splitCssSelectorList(selectorPrelude).some(
    (part) => part === ':root' || part === ':host' || part === 'html' || part === ':scope',
  );
}

function extractRootCustomPropsFromCss(css: string): Map<string, string> {
  const props = new Map<string, string>();
  const walk = (chunk: string) => {
    for (const node of scanCssTopLevelBlocks(chunk)) {
      if (node.isStatement) continue;
      if (node.prelude.startsWith('@')) {
        if (/^@(?:layer|scope)\b/i.test(node.prelude)) {
          walk(node.body);
        }
        continue;
      }
      if (!isRootLikeSelector(node.prelude)) continue;
      const directNodes = scanCssTopLevelBlocks(node.body);
      const directDeclText = directNodes
        .filter((n) => n.isStatement)
        .map((n) => `${n.prelude};`)
        .join('');
      const decls = parseCssDeclarations(
        directDeclText || (node.body.includes('{') ? '' : node.body),
      );
      for (const { prop, value } of decls) {
        if (prop.startsWith('--')) {
          props.set(prop, value);
        }
      }
    }
  };
  walk(css);
  return props;
}

function extractCapturedRootCustomProps(html: string): Map<string, string> {
  const merged = new Map<string, string>();
  const capturedRe = /<style\b[^>]*\bdata-ae-captured-css=["']1["'][^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = capturedRe.exec(html)) !== null) {
    const css = match[1] ?? '';
    for (const [k, v] of extractRootCustomPropsFromCss(css).entries()) {
      merged.set(k, v);
    }
  }
  return merged;
}

function buildCapturedElementThemeResetCss(
  elTargetSelector: string,
  compiledRootPropNames: Iterable<string>,
  capturedRootProps: Map<string, string>,
): string {
  const decls: string[] = [];
  for (const prop of compiledRootPropNames) {
    const capturedVal = capturedRootProps.get(prop);
    decls.push(`  ${prop}: ${capturedVal ?? 'initial'};`);
  }
  if (decls.length === 0) return '';
  return `@layer theme {\n${elTargetSelector} {\n${decls.join('\n')}\n}\n}`;
}

function insertBeforeTailwindOrOverrides(html: string, block: string): string {
  if (!block.trim()) return html;
  const twIdx = html.search(/<style\b[^>]*\bdata-ae-tailwind=["']1["'][^>]*>/i);
  if (twIdx !== -1) {
    return `${html.slice(0, twIdx)}${block}\n${html.slice(twIdx)}`;
  }
  const ovIdx = html.search(/<style\b[^>]*\bdata-ae-overrides=["']1["'][^>]*>/i);
  if (ovIdx !== -1) {
    return `${html.slice(0, ovIdx)}${block}\n${html.slice(ovIdx)}`;
  }
  const closeHeadIdx = html.search(/<\/head>/i);
  if (closeHeadIdx !== -1) {
    return `${html.slice(0, closeHeadIdx)}${block}\n${html.slice(closeHeadIdx)}`;
  }
  return `${block}\n${html}`;
}

/**
 * Preserve frozen Tailwind style tags from `oldHtml` into `newHtml` for any locked frame/element
 * whose frozen style tag was omitted during a full-document `upsert_artifact` write, and
 * statically materialize frozen tags from `oldHtml`'s existing compiled CSS when `newHtml` omits
 * `<style data-ae-tailwind="1">` (so locked styles survive even when workspace trust is revoked
 * or Tailwind dependencies are unavailable and recompilation cannot run).
 */
export function preserveFrozenTailwindStylesInHtml(
  oldHtml: string,
  newHtml: string,
  locks: { frames: string[]; elements: LockedElementScopeTarget[] },
): string {
  const cleanFrames = Array.from(new Set(locks.frames.map((id) => id.trim()).filter(Boolean)));
  const cleanElements = locks.elements.filter((el) => Boolean(el?.frameId?.trim()));
  if (cleanFrames.length === 0 && cleanElements.length === 0) {
    return newHtml;
  }

  const wantedFrameKeys = new Set(cleanFrames.map(lockedFrameFrozenAttrKey));
  const wantedElKeys = new Set(cleanElements.map(lockedElementFrozenAttrKey));
  const excludeFrameSet = new Set(cleanFrames);

  const missingTags: string[] = [];
  const oldFrozenFrameCssByKey = new Map<string, string>();
  const preservedFrameKeys = new Set<string>();
  const preservedElKeys = new Set<string>();

  const hasFrameTagInNew = (key: string) =>
    newHtml.includes(`data-ae-tailwind-frozen-frame="${key}"`) ||
    newHtml.includes(`data-ae-tailwind-frozen-frame='${key}'`);
  const hasElTagInNew = (key: string) =>
    newHtml.includes(`data-ae-tailwind-frozen-el="${key}"`) ||
    newHtml.includes(`data-ae-tailwind-frozen-el='${key}'`);

  const frameTagRe =
    /<style\b[^>]*\bdata-ae-tailwind-frozen-frame=["']([^"']+)["'][^>]*>([\s\S]*?)<\/style>/gi;
  let m: RegExpExecArray | null;
  while ((m = frameTagRe.exec(oldHtml)) !== null) {
    const key = m[1] ?? '';
    const innerCss = (m[2] ?? '').trim();
    if (key && innerCss) {
      oldFrozenFrameCssByKey.set(key, innerCss);
    }
    if (wantedFrameKeys.has(key)) {
      preservedFrameKeys.add(key);
      if (!hasFrameTagInNew(key)) {
        missingTags.push(m[0]);
      }
    }
  }

  const elTagRe =
    /<style\b[^>]*\bdata-ae-tailwind-frozen-el=["']([^"']+)["'][^>]*>([\s\S]*?)<\/style>/gi;
  while ((m = elTagRe.exec(oldHtml)) !== null) {
    const key = m[1] ?? '';
    if (wantedElKeys.has(key)) {
      preservedElKeys.add(key);
      if (!hasElTagInNew(key)) {
        missingTags.push(m[0]);
      }
    }
  }

  const oldTwCss = extractExistingCompiledTailwindCss(oldHtml);
  const newTwCss = extractExistingCompiledTailwindCss(newHtml);

  for (const frameId of cleanFrames) {
    const key = lockedFrameFrozenAttrKey(frameId);
    if (preservedFrameKeys.has(key) || hasFrameTagInNew(key)) continue;
    const newAlreadyStylesFrame =
      Boolean(newTwCss) && !wasFrameExcludedInTailwindCss(newTwCss!, frameId);
    if (newAlreadyStylesFrame) continue;
    if (oldTwCss && !wasFrameExcludedInTailwindCss(oldTwCss, frameId)) {
      const targetRoot = `[data-ae-frame="${escapeCssAttrSelectorValue(frameId)}"]`;
      const frozenCss = sanitizeCompiledTailwindCss(
        rescopeCompiledCssForFrozenTarget(oldTwCss, targetRoot),
      );
      if (frozenCss) {
        missingTags.push(
          `<style data-ae-tailwind-frozen-frame="${key}">\n${frozenCss}\n</style>`,
        );
        preservedFrameKeys.add(key);
      }
    }
  }

  for (const el of cleanElements) {
    const frameId = el.frameId.trim();
    if (excludeFrameSet.has(frameId)) continue;
    const key = lockedElementFrozenAttrKey(el);
    if (preservedElKeys.has(key) || hasElTagInNew(key)) continue;
    const elSelector = buildLockedElementTargetSelector(el);
    const elScopeLimit = buildLockedElementScopeLimitSelector(el);
    if (!elSelector || !elScopeLimit) continue;

    const newAlreadyStylesEl =
      Boolean(newTwCss) &&
      !wasFrameExcludedInTailwindCss(newTwCss!, frameId) &&
      !wasElementExcludedInTailwindCss(newTwCss!, elScopeLimit) &&
      !wasElementExcludedInTailwindCss(newTwCss!, elSelector);
    if (newAlreadyStylesEl) continue;

    const oldParentFrozenCss = oldFrozenFrameCssByKey.get(lockedFrameFrozenAttrKey(frameId));
    const sourceCss =
      oldParentFrozenCss &&
      !wasElementExcludedInTailwindCss(oldParentFrozenCss, elScopeLimit) &&
      !wasElementExcludedInTailwindCss(oldParentFrozenCss, elSelector)
        ? oldParentFrozenCss
        : oldTwCss &&
            !wasFrameExcludedInTailwindCss(oldTwCss, frameId) &&
            !wasElementExcludedInTailwindCss(oldTwCss, elScopeLimit) &&
            !wasElementExcludedInTailwindCss(oldTwCss, elSelector)
          ? oldTwCss
          : null;

    if (sourceCss) {
      const frozenCss = sanitizeCompiledTailwindCss(
        rescopeCompiledCssForFrozenTarget(sourceCss, elSelector, {
          matchScopeRootToo: true,
        }),
      );
      if (frozenCss) {
        missingTags.push(
          `<style data-ae-tailwind-frozen-el="${key}" data-ae-tailwind-frozen-mode="snapshot">\n${frozenCss}\n</style>`,
        );
        preservedElKeys.add(key);
      }
    }
  }

  if (missingTags.length === 0) {
    return newHtml;
  }
  return insertBeforeTailwindOrOverrides(newHtml, missingTags.join('\n'));
}

function syncFrozenTailwindStyles(options: {
  html: string;
  previousHtml?: string;
  prevTailwindCss: string | null;
  unscopedCompiledCss: string;
  excludeFrames: string[];
  allLockedElements: LockedElementScopeTarget[];
}): string {
  const { prevTailwindCss, unscopedCompiledCss, excludeFrames, allLockedElements } = options;
  const excludeFrameSet = new Set(excludeFrames);
  const activeFrameKeys = new Set(excludeFrames.map(lockedFrameFrozenAttrKey));
  const activeElKeys = new Set(allLockedElements.map(lockedElementFrozenAttrKey));

  // 1. Prune frozen <style> tags for frames/elements that have since been unlocked,
  //    capturing any removed frozen-frame CSS so elements that REMAIN locked inside a
  //    just-unlocked frame can inherit their exact pre-unlock styles seamlessly.
  const existingFrameKeys = new Set<string>();
  const removedFrozenFrameCssByKey = new Map<string, string>();
  let updatedHtml = options.html.replace(
    /<style\b[^>]*\bdata-ae-tailwind-frozen-frame=["']([^"']+)["'][^>]*>([\s\S]*?)<\/style>\n?/gi,
    (full, key: string, innerCss: string) => {
      if (!activeFrameKeys.has(key)) {
        const cleanInner = (innerCss ?? '').trim();
        if (cleanInner) {
          removedFrozenFrameCssByKey.set(key, cleanInner);
        }
        return '';
      }
      existingFrameKeys.add(key);
      return full;
    },
  );

  if (options.previousHtml) {
    const prevFrameTagRe =
      /<style\b[^>]*\bdata-ae-tailwind-frozen-frame=["']([^"']+)["'][^>]*>([\s\S]*?)<\/style>/gi;
    let m: RegExpExecArray | null;
    while ((m = prevFrameTagRe.exec(options.previousHtml)) !== null) {
      const key = m[1] ?? '';
      const cleanInner = (m[2] ?? '').trim();
      if (key && cleanInner && !activeFrameKeys.has(key) && !removedFrozenFrameCssByKey.has(key)) {
        removedFrozenFrameCssByKey.set(key, cleanInner);
      }
    }
  }

  const existingSnapshotElKeys = new Set<string>();
  updatedHtml = updatedHtml.replace(
    /<style\b[^>]*\bdata-ae-tailwind-frozen-el=["']([^"']+)["'][^>]*>[\s\S]*?<\/style>\n?/gi,
    (full, key: string) => {
      if (!activeElKeys.has(key)) {
        return '';
      }
      if (/data-ae-tailwind-frozen-mode=["']captured-reset["']/i.test(full)) {
        // Refresh captured-reset tags against the latest compiled theme variables below
        return '';
      }
      existingSnapshotElKeys.add(key);
      return full;
    },
  );

  const newFrozenTags: string[] = [];

  // 2. Freeze previously active workspace Tailwind styles for newly locked frames
  //    (skip frames like captured `baseline` that were already excluded from prevTailwindCss).
  for (const frameId of excludeFrames) {
    const key = lockedFrameFrozenAttrKey(frameId);
    if (existingFrameKeys.has(key)) continue;
    if (!prevTailwindCss || wasFrameExcludedInTailwindCss(prevTailwindCss, frameId)) {
      continue;
    }
    const targetRoot = `[data-ae-frame="${escapeCssAttrSelectorValue(frameId)}"]`;
    const frozenCss = sanitizeCompiledTailwindCss(
      rescopeCompiledCssForFrozenTarget(prevTailwindCss, targetRoot),
    );
    if (frozenCss) {
      newFrozenTags.push(
        `<style data-ae-tailwind-frozen-frame="${key}">\n${frozenCss}\n</style>`,
      );
      existingFrameKeys.add(key);
    }
  }

  // 3. Preserve styles & isolate inherited theme variables for locked elements inside unlocked frames.
  const activeLockedElements = allLockedElements.filter(
    (el) => el.frameId && !excludeFrameSet.has(el.frameId.trim()),
  );
  let compiledRootProps: Map<string, string> | null = null;
  let capturedRootProps: Map<string, string> | null = null;

  for (const el of activeLockedElements) {
    const key = lockedElementFrozenAttrKey(el);
    if (existingSnapshotElKeys.has(key)) continue;
    const elSelector = buildLockedElementTargetSelector(el);
    const elScopeLimit = buildLockedElementScopeLimitSelector(el);
    if (!elSelector || !elScopeLimit) continue;

    const removedParentFrozenCss = removedFrozenFrameCssByKey.get(
      lockedFrameFrozenAttrKey(el.frameId),
    );
    const wasStyledByRemovedParentFrame =
      Boolean(removedParentFrozenCss) &&
      !wasElementExcludedInTailwindCss(removedParentFrozenCss!, elScopeLimit) &&
      !wasElementExcludedInTailwindCss(removedParentFrozenCss!, elSelector);

    const wasStyledByPrev =
      Boolean(prevTailwindCss) &&
      !wasFrameExcludedInTailwindCss(prevTailwindCss!, el.frameId.trim()) &&
      !wasElementExcludedInTailwindCss(prevTailwindCss!, elScopeLimit) &&
      !wasElementExcludedInTailwindCss(prevTailwindCss!, elSelector);

    const sourceCssForEl = wasStyledByRemovedParentFrame
      ? removedParentFrozenCss!
      : wasStyledByPrev
        ? prevTailwindCss!
        : null;

    if (sourceCssForEl) {
      const frozenCss = sanitizeCompiledTailwindCss(
        rescopeCompiledCssForFrozenTarget(sourceCssForEl, elSelector, {
          matchScopeRootToo: true,
        }),
      );
      if (frozenCss) {
        newFrozenTags.push(
          `<style data-ae-tailwind-frozen-el="${key}" data-ae-tailwind-frozen-mode="snapshot">\n${frozenCss}\n</style>`,
        );
        existingSnapshotElKeys.add(key);
      }
    } else {
      compiledRootProps ??= extractRootCustomPropsFromCss(unscopedCompiledCss);
      capturedRootProps ??= extractCapturedRootCustomProps(updatedHtml);
      const resetCss = sanitizeCompiledTailwindCss(
        buildCapturedElementThemeResetCss(elSelector, compiledRootProps.keys(), capturedRootProps),
      );
      if (resetCss) {
        newFrozenTags.push(
          `<style data-ae-tailwind-frozen-el="${key}" data-ae-tailwind-frozen-mode="captured-reset">\n${resetCss}\n</style>`,
        );
        existingSnapshotElKeys.add(key);
      }
    }
  }

  if (newFrozenTags.length === 0) {
    return updatedHtml;
  }
  return insertBeforeTailwindOrOverrides(updatedHtml, newFrozenTags.join('\n'));
}

function rewriteRootSelectorsToScope(css: string): string {
  const nodes = scanCssTopLevelBlocks(css);
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.isStatement) {
      parts.push(`${node.prelude};`);
      continue;
    }
    if (node.prelude.startsWith('@')) {
      if (/^@(?:media|container|supports|layer|scope|starting-style)\b/i.test(node.prelude)) {
        parts.push(`${node.prelude} {\n${rewriteRootSelectorsToScope(node.body)}\n}`);
      } else {
        parts.push(`${node.prelude} {\n${node.body}\n}`);
      }
      continue;
    }
    const rewrittenSel = node.prelude
      .replace(/:root\b/gi, ':scope')
      .replace(/:host\b/gi, ':scope');
    parts.push(`${rewrittenSel} {${node.body}}`);
  }
  return parts.join('\n');
}

function scopeCompiledTailwindCssWithRoot(
  compiledCss: string,
  scopeRoot: string,
  scopeLimits: string[],
): string {
  const scopePrelude =
    scopeLimits.length > 0
      ? `@scope (${scopeRoot}) to (${scopeLimits.join(', ')})`
      : `@scope (${scopeRoot})`;

  const out: string[] = [];
  const topNodes = scanCssTopLevelBlocks(compiledCss);
  for (const node of topNodes) {
    if (node.isStatement) {
      out.push(`${node.prelude};`);
      continue;
    }
    if (/^@(?:property|keyframes|font-face|counter-style)\b/i.test(node.prelude)) {
      out.push(`${node.prelude} {\n${node.body}\n}`);
      continue;
    }
    if (/^@layer\s+\S+/i.test(node.prelude)) {
      const scopedInner = rewriteRootSelectorsToScope(node.body);
      out.push(`${node.prelude} {\n${scopePrelude} {\n${scopedInner}\n}\n}`);
      continue;
    }
    // Top-level unlayered rules (e.g. Tailwind v3) or conditional rules (@media/@container/@supports)
    const rewrittenRule = node.prelude.startsWith('@')
      ? `${node.prelude} {\n${rewriteRootSelectorsToScope(node.body)}\n}`
      : `${node.prelude.replace(/:root\b/gi, ':scope').replace(/:host\b/gi, ':scope')} {${node.body}}`;
    out.push(`${scopePrelude} {\n${rewrittenRule}\n}`);
  }
  return out.join('\n');
}

/**
 * Scope freshly compiled workspace Tailwind rules & theme variables away from locked frames
 * and locked elements using CSS `@scope (root) [to (limits)]`, while keeping global at-rules
 * (`@layer` order statements, `@property`, `@keyframes`) at top level.
 */
export function scopeCompiledTailwindCssExcludingTargets(
  compiledCss: string,
  options: {
    excludeFrameIds?: string[];
    lockedElements?: LockedElementScopeTarget[];
  },
): string {
  const cleanIds = Array.from(
    new Set((options.excludeFrameIds ?? []).map((id) => id.trim()).filter(Boolean)),
  );
  const excludeFrameSet = new Set(cleanIds);
  const lockedElSelectors = Array.from(
    new Set(
      (options.lockedElements ?? [])
        .filter((el) => el.frameId && !excludeFrameSet.has(el.frameId.trim()))
        .map((el) => buildLockedElementScopeLimitSelector(el))
        .filter((sel): sel is string => Boolean(sel)),
    ),
  );
  if (cleanIds.length === 0 && lockedElSelectors.length === 0) {
    return compiledCss;
  }

  const scopeRoot =
    cleanIds.length > 0
      ? `[data-ae-frame]${cleanIds
          .map((id) => `:not([data-ae-frame="${escapeCssAttrSelectorValue(id)}"])`)
          .join('')}`
      : '[data-ae-frame]';

  return scopeCompiledTailwindCssWithRoot(compiledCss, scopeRoot, lockedElSelectors);
}

/**
 * Scope freshly compiled workspace Tailwind rules & theme variables away from locked frames
 * (such as locked 1:1 captured `baseline` artboards) using zero-specificity CSS `@scope`,
 * while keeping global at-rules (`@layer` order statements, `@property`, `@keyframes`) at top level.
 */
export function scopeCompiledTailwindCssExcludingFrames(
  compiledCss: string,
  excludeFrameIds: string[],
): string {
  return scopeCompiledTailwindCssExcludingTargets(compiledCss, { excludeFrameIds });
}

/**
 * Compile Tailwind CSS against the project's linked workspace(s) and statically inline the result
 * into the Artifact HTML so the Artifact stays 100% self-contained offline.
 */
export async function compileAndInlineWorkspaceTailwind(options: {
  html: string;
  /** Previous on-disk Artifact HTML used as fallback source for pre-lock compiled Tailwind styles when full-document saves omit `<style data-ae-tailwind="1">`. */
  previousHtml?: string;
  workspacePath?: string;
  workspacePaths?: string[];
  tailwindCssPath?: string;
  compileTailwind?: boolean;
  isPathAllowed?: (candidatePath: string) => Promise<boolean>;
  /** Normalized workspace trust/deny rules passed into the isolated Tailwind subprocess. */
  trustRules?: WorkspaceTrustRules;
  /** Locked frame IDs (e.g. locked captured `baseline` or locked `proposal`) that must remain 100% isolated from newly compiled Tailwind CSS. */
  excludeFrameIds?: string[];
  /** Locked elements inside unlocked frames that must keep their exact styles and inherited variables. */
  lockedElements?: LockedElementScopeTarget[];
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

  const shouldCompile =
    shouldCompileWorkspaceTailwind(options.html, options.compileTailwind) ||
    (options.compileTailwind !== false &&
      Boolean(options.previousHtml && extractExistingCompiledTailwindCss(options.previousHtml)));
  if (!shouldCompile) {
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
      options.isPathAllowed,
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
      compiledCss = await compileTailwindV4Isolated(discovered, candidates, {
        isPathAllowed: options.isPathAllowed,
        trustRules: options.trustRules,
      });
    } else {
      compiledCss = await compileTailwindV3(discovered, options.html, options.isPathAllowed);
    }

    // For captured artboards (e.g. 390px mobile frame inside a 1440px canvas viewport),
    // rewrite viewport width breakpoints in compiled Tailwind CSS to @container queries
    // so responsive utilities match the artboard width rather than the outer iframe window.
    const isCapturedArtifact = /data-ae-captured\s*=\s*["']1["']/i.test(options.html);
    if (isCapturedArtifact) {
      compiledCss = omitWorkspaceResets(compiledCss, discovered.version === 3);
      compiledCss = rewriteViewportMediaQueriesToContainer(compiledCss);
    }

    const unscopedCompiledCss = compiledCss;
    const prevTailwindCss =
      extractExistingCompiledTailwindCss(options.html) ??
      (options.previousHtml ? extractExistingCompiledTailwindCss(options.previousHtml) : null);
    const excludeFrames = Array.from(
      new Set((options.excludeFrameIds ?? []).map((id) => id.trim()).filter(Boolean)),
    );
    const allLockedElements = Array.isArray(options.lockedElements)
      ? options.lockedElements.filter((el) => Boolean(el?.frameId?.trim()))
      : [];
    const hasLocksToIsolate = excludeFrames.length > 0 || allLockedElements.length > 0;

    let baseHtml = syncFrozenTailwindStyles({
      html: options.html,
      previousHtml: options.previousHtml,
      prevTailwindCss,
      unscopedCompiledCss,
      excludeFrames,
      allLockedElements,
    });

    // Remove any previously injected layer-order shim and only register missing `properties` / `base`
    // layers when `<style data-ae-captured-css="1">` defines `@layer utilities` without declaring
    // `@layer base` at all. Because the injected names are strictly disjoint from the captured CSS's
    // declared layers, any custom captured layer order (e.g. `theme, base, utilities, components`)
    // remains 100% unchanged on locked baselines while workspace `@layer base` never overrides utilities.
    baseHtml = baseHtml.replace(
      /<style\b[^>]*\bdata-ae-layer-order=["']1["'][^>]*>[\s\S]*?<\/style>\n?/gi,
      '',
    );
    if (/@layer\s+base\b/i.test(unscopedCompiledCss)) {
      const capturedLayers = extractCapturedDeclaredLayerNames(baseHtml);
      if (capturedLayers.has('utilities') && !capturedLayers.has('base')) {
        const missingEarlyLayers = ['properties', 'base'].filter(
          (name) => !capturedLayers.has(name),
        );
        const capturedIdx = baseHtml.search(/<style\b[^>]*\bdata-ae-captured-css=["']1["'][^>]*>/i);
        if (capturedIdx !== -1 && missingEarlyLayers.length > 0) {
          const layerOrderTag = `<style data-ae-layer-order="1">@layer ${missingEarlyLayers.join(', ')};</style>\n`;
          baseHtml = `${baseHtml.slice(0, capturedIdx)}${layerOrderTag}${baseHtml.slice(capturedIdx)}`;
        }
      }
    }

    if (hasLocksToIsolate) {
      // Keep <style data-ae-captured-css="1"> and frozen locked-frame/element styles 100% intact,
      // and scope newly compiled Tailwind CSS strictly to unlocked frames & unlocked elements.
      compiledCss = scopeCompiledTailwindCssExcludingTargets(unscopedCompiledCss, {
        excludeFrameIds: excludeFrames,
        lockedElements: allLockedElements,
      });
    } else {
      baseHtml = deduplicateCapturedTailwindCss(baseHtml, unscopedCompiledCss);
    }

    const updatedHtml = injectCompiledTailwindStyle(baseHtml, compiledCss);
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
