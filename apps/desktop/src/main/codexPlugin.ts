import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  APP_VERSION,
  getCodexMarketplaceDir,
  getSharedRuntimeDir,
  isNewerVersion,
  type AiHostConnectionState,
  type AiHostIntegrationStatus,
  type PluginInstallResult,
} from '@antielement/shared';
import { replaceDirectorySafely } from './fsSafe.js';

const execFileAsync = promisify(execFileCb);

export const CODEX_MARKETPLACE_NAME = 'antielement-design';
export const CODEX_PLUGIN_NAME = 'antielement-design';
export const CODEX_PLUGIN_ID = `${CODEX_PLUGIN_NAME}@${CODEX_MARKETPLACE_NAME}`;

export interface CodexExecFileFn {
  (
    file: string,
    args: string[],
    opts: { timeout: number; maxBuffer: number; windowsHide?: boolean; env?: NodeJS.ProcessEnv },
  ): Promise<{ stdout: string; stderr: string }>;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function isExecutableFile(target: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) {
      return false;
    }
    if (platform === 'win32') {
      return true;
    }
    return (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function getCodexHomeDir(
  userHome: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env.CODEX_HOME?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(userHome, '.codex');
}

export interface ParsedCodexConfig {
  pluginEntryFound: boolean;
  pluginEnabled: boolean | null;
  marketplaceFound: boolean;
  marketplaceSource: string | null;
}

function unquoteTomlString(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\(["\\])/g, '$1');
    }
    return inner;
  }
  return trimmed;
}

function stripTomlInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Lightweight offline reader for `~/.codex/config.toml` that inspects Antielement Design's
 * plugin and local marketplace registration without modifying or executing Codex CLI.
 */
export function parseCodexConfigToml(
  content: string,
  pluginId: string = CODEX_PLUGIN_ID,
  marketplaceName: string = CODEX_MARKETPLACE_NAME,
): ParsedCodexConfig {
  const result: ParsedCodexConfig = {
    pluginEntryFound: false,
    pluginEnabled: null,
    marketplaceFound: false,
    marketplaceSource: null,
  };

  let activeSection: 'plugin' | 'marketplace' | 'other' = 'other';

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTomlInlineComment(rawLine).trim();
    if (!line) {
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']') && !line.startsWith('[[')) {
      const header = line.slice(1, -1).trim();
      const pluginMatch = header.match(/^plugins\.(.+)$/);
      if (pluginMatch) {
        const key = unquoteTomlString(pluginMatch[1]!);
        if (key === pluginId) {
          activeSection = 'plugin';
          result.pluginEntryFound = true;
          continue;
        }
      }
      const marketplaceMatch = header.match(/^marketplaces\.(.+)$/);
      if (marketplaceMatch) {
        const key = unquoteTomlString(marketplaceMatch[1]!);
        if (key === marketplaceName) {
          activeSection = 'marketplace';
          result.marketplaceFound = true;
          continue;
        }
      }
      activeSection = 'other';
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();

    if (activeSection === 'plugin' && key === 'enabled') {
      if (val === 'true') {
        result.pluginEnabled = true;
      } else if (val === 'false') {
        result.pluginEnabled = false;
      }
    } else if (activeSection === 'marketplace' && key === 'source') {
      result.marketplaceSource = unquoteTomlString(val);
    }
  }

  return result;
}

export function buildCodexMarketplaceManifest(): Record<string, unknown> {
  return {
    name: CODEX_MARKETPLACE_NAME,
    interface: {
      displayName: 'Antielement Design',
    },
    plugins: [
      {
        name: CODEX_PLUGIN_NAME,
        source: {
          source: 'local',
          path: `./plugins/${CODEX_PLUGIN_NAME}`,
        },
        policy: {
          installation: 'AVAILABLE',
          authentication: 'ON_INSTALL',
        },
        category: 'Design',
      },
    ],
  };
}

export function buildCodexPluginManifest(version: string): Record<string, unknown> {
  return {
    name: CODEX_PLUGIN_NAME,
    version,
    description: [
      'Antielement Design — Local-first visual design studio plugin',
      '',
      'Aliases: @antielement-design, @Antielement Design, antielement, design studio.',
      '',
      'Use Antielement Design whenever the user asks for UI/UX layout exploration, multi-direction page comparisons, interactive HTML prototypes, Design System v2 extraction (DESIGN.md + tokens + component previews), or resolving pinned canvas comments ($design-comments / /design-comments).',
      '',
      'Always route visual design workflows through the bundled `design-orchestrator` skill (or `design-comments` when addressing open comments on the active canvas). Keep generated design artifacts inside the global studio directory via the `studio` MCP server instead of scattering temporary prototype HTML files inside the code repository.',
      '',
      'Before modifying an existing design or design system, call `get_artifact` / `get_design_system` to inspect locks (`meta.locked`, `locks.frames`, `locks.elements`) and preserve manual `styleOverrides` (`<style data-ae-overrides="1">`) and `/*EDITMODE-BEGIN*/` defaults. Call `set_canvas_activity` (`phase: "working"`) before authoring and `open_artifact` after saving so the Antielement Design desktop canvas updates live.',
      '',
      'For icon design, selective replacement, rollback or export, use the bundled `custom-icons` skill and project icon tools.',
      '',
      'Built-in curated EN/ZH fonts (Google Sans, Inter, Plus Jakarta Sans, Space Grotesk, Playfair Display, Instrument Serif, JetBrains Mono, MiSans, Noto Sans SC, Noto Serif SC, LXGW WenKai, Smiley Sans Oblique) are pre-loaded automatically and can be referenced directly in CSS font-family without calling `inject_fonts`.',
    ].join('\n'),
    author: {
      name: 'Antielement Design',
    },
    license: 'GPL-3.0-only',
    keywords: [
      'design',
      'ui',
      'ux',
      'prototype',
      'design-system',
      'canvas',
      'antielement',
    ],
    skills: './skills/',
    mcpServers: './.mcp.json',
    interface: {
      displayName: 'Antielement Design',
      shortDescription:
        'Local-first visual design canvas, Design System v2, and pinned comment iteration.',
      longDescription:
        'Connect ChatGPT & Codex to the Antielement Design desktop studio. Explore side-by-side 1440px/390px UI directions, extract structured DESIGN.md design systems from codebases, tune visual tweaks live with zero token cost, and resolve pinned canvas comments surgically.',
      developerName: 'Antielement Design',
      category: 'Design',
      capabilities: ['Interactive', 'Read', 'Write'],
      defaultPrompt: [
        'Use @Antielement Design to explore 2 contrasting layout directions for a clean SaaS dashboard.',
        'Use @Antielement Design to extract a structured Design System v2 from this codebase.',
        'Use $design-comments to inspect and resolve open pinned comments on my active Antielement Design canvas.',
      ],
      brandColor: '#C86446',
      composerIcon: './assets/logo.svg',
      logo: './assets/logo.svg',
    },
  };
}

export function buildCodexMcpConfig(
  runtimeDir: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, unknown> {
  if (platform === 'win32') {
    const launcher = path.win32.join(runtimeDir, 'bin', 'start-mcp.cmd');
    return {
      mcpServers: {
        studio: {
          command: 'cmd.exe',
          args: ['/d', '/c', launcher, '--client', 'codex'],
          enabled: true,
          startup_timeout_sec: 20,
          tool_timeout_sec: 120,
          env: {
            ANTIELEMENT_CLIENT: 'codex',
          },
          env_vars: [
            'USERPROFILE',
            'HOME',
            'LOCALAPPDATA',
            'APPDATA',
            'ProgramFiles',
            'ProgramFiles(x86)',
            'NVM_HOME',
            'NVM_SYMLINK',
            'PATH',
            'ANTIELEMENT_HOME',
          ],
        },
      },
    };
  }

  const launcher = path.posix.join(runtimeDir, 'bin', 'start-mcp.sh');
  return {
    mcpServers: {
      studio: {
        command: '/bin/bash',
        args: [launcher, '--client', 'codex'],
        enabled: true,
        startup_timeout_sec: 20,
        tool_timeout_sec: 120,
        env: {
          ANTIELEMENT_CLIENT: 'codex',
        },
        env_vars: ['HOME', 'PATH', 'NVM_DIR', 'FNM_DIR', 'ANTIELEMENT_HOME'],
      },
    },
  };
}

function parseVersionKey(versionDirName: string): string {
  const cleaned = versionDirName.replace(/^v/i, '').split(/[+-]/)[0] ?? '';
  const parts = cleaned.split('.').map((seg) => Number.parseInt(seg, 10));
  if (parts.length === 0 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    return '00000.00000.00000';
  }
  const [maj = 0, min = 0, pat = 0] = parts;
  return `${String(maj).padStart(5, '0')}.${String(min).padStart(5, '0')}.${String(pat).padStart(5, '0')}`;
}

async function pickHighestVersionBin(rootDir: string, relBin: string): Promise<string | null> {
  try {
    const entries = await fs.readdir(rootDir, { withFileTypes: true });
    const candidates: Array<{ key: string; fullPath: string }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const fullPath = path.join(rootDir, entry.name, relBin);
      if (await isExecutableFile(fullPath, process.platform)) {
        candidates.push({ key: parseVersionKey(entry.name), fullPath });
      }
    }
    candidates.sort((a, b) => b.key.localeCompare(a.key));
    return candidates[0]?.fullPath ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve the official `codex` CLI binary, preferring ChatGPT/Codex desktop app's bundled
 * CLI when available so users do not need a separate global npm install.
 */
export async function resolveCodexCliPath(opts?: {
  platform?: NodeJS.Platform;
  userHome?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string | null> {
  const platform = opts?.platform ?? process.platform;
  const userHome = opts?.userHome ?? os.homedir();
  const env = opts?.env ?? process.env;

  const directCandidates: string[] = [];

  if (platform === 'darwin') {
    directCandidates.push(
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
      path.join(userHome, 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
      '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
      path.join(userHome, 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
      path.join(userHome, '.local', 'bin', 'codex'),
      path.join(userHome, '.volta', 'bin', 'codex'),
      path.join(userHome, '.local', 'share', 'mise', 'shims', 'codex'),
      path.join(userHome, '.asdf', 'shims', 'codex'),
    );
  } else if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    const appData = env.APPDATA?.trim();
    const programFiles = env.ProgramFiles?.trim();
    if (localAppData) {
      directCandidates.push(
        path.win32.join(localAppData, 'Programs', 'ChatGPT', 'resources', 'codex-cli', 'bin', 'codex.exe'),
        path.win32.join(localAppData, 'Programs', 'Codex', 'resources', 'codex-cli', 'bin', 'codex.exe'),
      );
    }
    if (programFiles) {
      directCandidates.push(
        path.win32.join(programFiles, 'ChatGPT', 'resources', 'codex-cli', 'bin', 'codex.exe'),
        path.win32.join(programFiles, 'Codex', 'resources', 'codex-cli', 'bin', 'codex.exe'),
      );
    }
    if (appData) {
      directCandidates.push(
        path.win32.join(appData, 'npm', 'codex.cmd'),
        path.win32.join(appData, 'npm', 'codex.exe'),
      );
    }
    directCandidates.push(
      path.win32.join(userHome, '.volta', 'bin', 'codex.exe'),
      path.win32.join(userHome, 'scoop', 'shims', 'codex.exe'),
      path.win32.join(userHome, 'scoop', 'shims', 'codex.cmd'),
    );
  } else {
    directCandidates.push(
      '/usr/local/bin/codex',
      '/usr/bin/codex',
      path.join(userHome, '.local', 'bin', 'codex'),
      path.join(userHome, '.volta', 'bin', 'codex'),
    );
  }

  for (const cand of directCandidates) {
    if (await isExecutableFile(cand, platform)) {
      return cand;
    }
  }

  // Search PATH entries explicitly (GUI apps may have a trimmed PATH, but still check it).
  const pathEnv = env.PATH ?? '';
  const pathSep = platform === 'win32' ? ';' : ':';
  const exeNames = platform === 'win32' ? ['codex.exe', 'codex.cmd'] : ['codex'];
  for (const dir of pathEnv.split(pathSep)) {
    const trimmed = dir.trim();
    if (!trimmed) {
      continue;
    }
    for (const exe of exeNames) {
      const cand = path.join(trimmed, exe);
      if (await isExecutableFile(cand, platform)) {
        return cand;
      }
    }
  }

  if (platform !== 'win32') {
    const nvmRoot = env.NVM_DIR?.trim() || path.join(userHome, '.nvm');
    const nvmCodex = await pickHighestVersionBin(path.join(nvmRoot, 'versions', 'node'), 'bin/codex');
    if (nvmCodex) {
      return nvmCodex;
    }
    const fnmDirs = [
      env.FNM_DIR?.trim(),
      path.join(userHome, 'Library', 'Application Support', 'fnm'),
      path.join(userHome, '.local', 'share', 'fnm'),
      path.join(userHome, '.fnm'),
    ].filter((d): d is string => Boolean(d));
    for (const fnmDir of fnmDirs) {
      const defBin = path.join(fnmDir, 'aliases', 'default', 'bin', 'codex');
      if (await isExecutableFile(defBin, platform)) {
        return defBin;
      }
      const verBin = await pickHighestVersionBin(
        path.join(fnmDir, 'node-versions'),
        path.join('installation', 'bin', 'codex'),
      );
      if (verBin) {
        return verBin;
      }
    }
  }

  return null;
}

async function readJsonVersion(filePath: string): Promise<string | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

async function cleanupStagingDirs(parentDir: string, prefix: string): Promise<void> {
  try {
    const entries = await fs.readdir(parentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(prefix)) {
        await fs
          .rm(path.join(parentDir, entry.name), {
            recursive: true,
            force: true,
            maxRetries: 3,
            retryDelay: 80,
          })
          .catch(() => {});
      }
    }
  } catch {
    // Ignore cleanup failures.
  }
}

export interface SyncSharedRuntimeOptions {
  sourcePath: string;
  version: string;
  antielementHome?: string;
  platform?: NodeJS.Platform;
  packagedExecPath?: string | null;
}

/**
 * Sync the host-agnostic MCP server runtime into `~/.antielement-design/runtime` so Codex
 * (and future AI hosts) can launch `studio` MCP without depending on `~/.gemini/`.
 */
export async function syncSharedMcpRuntime(
  options: SyncSharedRuntimeOptions,
): Promise<{ runtimeDir: string; version: string }> {
  const platform = options.platform ?? process.platform;
  const runtimeDir = getSharedRuntimeDir(options.antielementHome);
  const parentDir = path.dirname(runtimeDir);
  await fs.mkdir(parentDir, { recursive: true });
  await cleanupStagingDirs(parentDir, '.runtime-staging-');

  const stagingDir = path.join(parentDir, `.runtime-staging-${Date.now()}`);
  try {
    await fs.mkdir(path.join(stagingDir, 'bin'), { recursive: true });
    await fs.mkdir(path.join(stagingDir, 'mcp-server', 'dist'), { recursive: true });

    await fs.copyFile(
      path.join(options.sourcePath, 'bin', 'start-mcp.sh'),
      path.join(stagingDir, 'bin', 'start-mcp.sh'),
    );
    const cmdSrc = path.join(options.sourcePath, 'bin', 'start-mcp.cmd');
    if (await pathExists(cmdSrc)) {
      await fs.copyFile(cmdSrc, path.join(stagingDir, 'bin', 'start-mcp.cmd'));
    }

    if (options.packagedExecPath) {
      await fs.writeFile(
        path.join(stagingDir, 'bin', 'desktop-exec-path.txt'),
        `${options.packagedExecPath}\n`,
        'utf8',
      );
    }

    const mjsSrc = path.join(options.sourcePath, 'mcp-server', 'dist', 'index.mjs');
    const jsSrc = path.join(options.sourcePath, 'mcp-server', 'dist', 'index.js');
    if (await pathExists(mjsSrc)) {
      const dest = path.join(stagingDir, 'mcp-server', 'dist', 'index.mjs');
      await fs.copyFile(mjsSrc, dest);
      if (platform !== 'win32') {
        await fs.chmod(dest, 0o755);
      }
    } else if (await pathExists(jsSrc)) {
      const dest = path.join(stagingDir, 'mcp-server', 'dist', 'index.js');
      await fs.copyFile(jsSrc, dest);
      if (platform !== 'win32') {
        await fs.chmod(dest, 0o755);
      }
    } else {
      throw new Error('Bundled MCP server entrypoint is missing.');
    }

    const paneSrc = path.join(options.sourcePath, 'mcp-server', 'dist', 'studio-pane.html');
    if (await pathExists(paneSrc)) {
      await fs.copyFile(paneSrc, path.join(stagingDir, 'mcp-server', 'dist', 'studio-pane.html'));
    }

    await fs.writeFile(
      path.join(stagingDir, 'version.json'),
      `${JSON.stringify({ version: options.version }, null, 2)}\n`,
      'utf8',
    );

    if (platform !== 'win32') {
      await fs.chmod(path.join(stagingDir, 'bin', 'start-mcp.sh'), 0o755);
    }

    await replaceDirectorySafely(stagingDir, runtimeDir);
    return { runtimeDir, version: options.version };
  } catch (err) {
    await fs
      .rm(stagingDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 })
      .catch(() => {});
    throw err;
  }
}

export interface StageCodexMarketplaceOptions {
  sourcePath: string;
  version: string;
  runtimeDir: string;
  antielementHome?: string;
  platform?: NodeJS.Platform;
}

/**
 * Materialize the local Codex plugin marketplace under `~/.antielement-design/codex-marketplace/`
 * containing `.agents/plugins/marketplace.json` and `plugins/antielement-design/`.
 */
export async function stageCodexPluginMarketplace(
  options: StageCodexMarketplaceOptions,
): Promise<{ marketplaceDir: string; pluginDir: string }> {
  const platform = options.platform ?? process.platform;
  const marketplaceDir = getCodexMarketplaceDir(options.antielementHome);
  const parentDir = path.dirname(marketplaceDir);
  await fs.mkdir(parentDir, { recursive: true });
  await cleanupStagingDirs(parentDir, '.codex-marketplace-staging-');

  const stagingDir = path.join(parentDir, `.codex-marketplace-staging-${Date.now()}`);
  try {
    const metaDir = path.join(stagingDir, '.agents', 'plugins');
    const pluginDir = path.join(stagingDir, 'plugins', CODEX_PLUGIN_NAME);
    const codexPluginMetaDir = path.join(pluginDir, '.codex-plugin');

    await Promise.all([
      fs.mkdir(metaDir, { recursive: true }),
      fs.mkdir(codexPluginMetaDir, { recursive: true }),
    ]);

    const marketplaceJson = `${JSON.stringify(buildCodexMarketplaceManifest(), null, 2)}\n`;
    const pluginManifestJson = `${JSON.stringify(buildCodexPluginManifest(options.version), null, 2)}\n`;
    const mcpJson = `${JSON.stringify(buildCodexMcpConfig(options.runtimeDir, platform), null, 2)}\n`;

    await Promise.all([
      fs.writeFile(path.join(metaDir, 'marketplace.json'), marketplaceJson, 'utf8'),
      fs.writeFile(path.join(codexPluginMetaDir, 'plugin.json'), pluginManifestJson, 'utf8'),
      fs.writeFile(path.join(pluginDir, 'plugin.json'), pluginManifestJson, 'utf8'),
      fs.writeFile(path.join(pluginDir, '.mcp.json'), mcpJson, 'utf8'),
      fs.cp(path.join(options.sourcePath, 'skills'), path.join(pluginDir, 'skills'), {
        recursive: true,
      }),
    ]);

    const assetsSrc = path.join(options.sourcePath, 'assets');
    if (await pathExists(assetsSrc)) {
      await fs.cp(assetsSrc, path.join(pluginDir, 'assets'), { recursive: true });
    }

    await replaceDirectorySafely(stagingDir, marketplaceDir);
    return {
      marketplaceDir,
      pluginDir: path.join(marketplaceDir, 'plugins', CODEX_PLUGIN_NAME),
    };
  } catch (err) {
    await fs
      .rm(stagingDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 })
      .catch(() => {});
    throw err;
  }
}

async function runCodexCliCommand(
  cliPath: string,
  args: string[],
  opts?: {
    platform?: NodeJS.Platform;
    execFileFn?: CodexExecFileFn;
    timeoutMs?: number;
  },
): Promise<{ stdout: string; stderr: string }> {
  const platform = opts?.platform ?? process.platform;
  const runExec: CodexExecFileFn =
    opts?.execFileFn ??
    ((file, execArgs, execOpts) => execFileAsync(file, execArgs, execOpts));
  const execOpts = {
    timeout: opts?.timeoutMs ?? 20_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  };

  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(cliPath)) {
    return await runExec('cmd.exe', ['/d', '/c', cliPath, ...args], execOpts);
  }
  return await runExec(cliPath, args, execOpts);
}

interface CachedCodexPluginInfo {
  cacheDir: string;
  version: string | null;
  valid: boolean;
}

async function inspectCodexPluginCache(codexHome: string): Promise<CachedCodexPluginInfo | null> {
  const pluginCacheRoot = path.join(codexHome, 'plugins', 'cache', CODEX_MARKETPLACE_NAME, CODEX_PLUGIN_NAME);
  try {
    const entries = await fs.readdir(pluginCacheRoot, { withFileTypes: true });
    const versionDirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => parseVersionKey(b).localeCompare(parseVersionKey(a)));

    for (const dirName of versionDirs) {
      const versionDir = path.join(pluginCacheRoot, dirName);
      const codexManifestPath = path.join(versionDir, '.codex-plugin', 'plugin.json');
      const rootManifestPath = path.join(versionDir, 'plugin.json');
      const mcpPath = path.join(versionDir, '.mcp.json');
      const skillsPath = path.join(versionDir, 'skills');

      const [hasCodexManifest, hasRootManifest, hasMcp, hasSkills] = await Promise.all([
        pathExists(codexManifestPath),
        pathExists(rootManifestPath),
        pathExists(mcpPath),
        pathExists(skillsPath),
      ]);
      if ((hasCodexManifest || hasRootManifest) && hasMcp && hasSkills) {
        const manifestVersion =
          (hasCodexManifest ? await readJsonVersion(codexManifestPath) : null) ??
          (hasRootManifest ? await readJsonVersion(rootManifestPath) : null) ??
          dirName;
        return {
          cacheDir: versionDir,
          version: manifestVersion,
          valid: true,
        };
      }
    }
  } catch {
    // Cache directory does not exist yet.
  }
  return null;
}

export interface ProbeCodexStatusOptions {
  pluginSourcePath: string | null;
  pluginBundledVersion: string | null;
  mcpLastSeenAt: string | null;
  mcpProcessRunning?: boolean;
  mcpProcessPid?: number | null;
  autoSyncedVersion?: string | null;
  userHome?: string;
  antielementHome?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

/**
 * Fast, fully offline status probe for the Codex Plugin integration (<5ms).
 * Never calls `codex plugin list` over the network.
 */
export async function probeCodexStatus(
  options: ProbeCodexStatusOptions,
): Promise<AiHostIntegrationStatus> {
  const userHome = options.userHome ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const codexHome = getCodexHomeDir(userHome, env);
  const configPath = path.join(codexHome, 'config.toml');
  const marketplacePath = getCodexMarketplaceDir(options.antielementHome);
  const runtimeDir = getSharedRuntimeDir(options.antielementHome);
  const bundledVersion = options.pluginBundledVersion ?? APP_VERSION;

  const [rawConfig, cachedPlugin, runtimeVersion, hasRuntimeEntry, cliPath] = await Promise.all([
    fs.readFile(configPath, 'utf8').catch(() => ''),
    inspectCodexPluginCache(codexHome),
    readJsonVersion(path.join(runtimeDir, 'version.json')),
    (async () =>
      (await pathExists(path.join(runtimeDir, 'mcp-server', 'dist', 'index.mjs'))) ||
      (await pathExists(path.join(runtimeDir, 'mcp-server', 'dist', 'index.js'))))(),
    resolveCodexCliPath({ platform, userHome, env }),
  ]);

  const parsedConfig = parseCodexConfigToml(rawConfig);
  const pluginInstalled = Boolean(
    cachedPlugin?.valid && hasRuntimeEntry && parsedConfig.pluginEntryFound,
  );
  const pluginDisabled = Boolean(pluginInstalled && parsedConfig.pluginEnabled === false);
  const pluginInstalledVersion = pluginInstalled ? cachedPlugin?.version ?? null : null;

  const cacheOutdated = Boolean(
    pluginInstalled &&
      pluginInstalledVersion &&
      bundledVersion &&
      isNewerVersion(bundledVersion, pluginInstalledVersion),
  );
  const runtimeOutdated = Boolean(
    pluginInstalled &&
      bundledVersion &&
      (!runtimeVersion || isNewerVersion(bundledVersion, runtimeVersion)),
  );
  const pluginOutdated = cacheOutdated || runtimeOutdated;

  let mcpConnected = Boolean(options.mcpLastSeenAt);
  let mcpVerificationSource: 'heartbeat' | 'process-probe' | 'none' = mcpConnected
    ? 'heartbeat'
    : 'none';
  let mcpProcessPid: number | null = null;

  if (pluginInstalled && !pluginDisabled && !mcpConnected && options.mcpProcessRunning) {
    mcpConnected = true;
    mcpVerificationSource = 'process-probe';
    mcpProcessPid = options.mcpProcessPid ?? null;
  }

  let state: AiHostConnectionState = 'configured';
  if (!pluginInstalled) {
    state = 'not-installed';
  } else if (pluginDisabled) {
    state = 'disabled';
  } else if (mcpConnected) {
    state = 'connected';
  }

  return {
    host: 'codex',
    state,
    pluginInstalled,
    pluginDisabled,
    pluginInstallPath:
      cachedPlugin?.cacheDir ??
      path.join(codexHome, 'plugins', 'cache', CODEX_MARKETPLACE_NAME, CODEX_PLUGIN_NAME),
    pluginSourcePath: options.pluginSourcePath,
    pluginInstalledVersion,
    pluginBundledVersion: bundledVersion,
    pluginOutdated,
    pluginIsSymlink: false,
    pluginAutoSyncedVersion: options.autoSyncedVersion ?? null,
    mcpConnected,
    mcpLastSeenAt: options.mcpLastSeenAt,
    mcpVerificationSource,
    mcpProcessPid,
    cliPath,
    marketplacePath,
    pluginId: CODEX_PLUGIN_ID,
    marketplaceRegistered: parsedConfig.marketplaceFound,
  };
}

export interface InstallCodexPluginOptions {
  sourcePath: string;
  version: string;
  packagedExecPath?: string | null;
  userHome?: string;
  antielementHome?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execFileFn?: CodexExecFileFn;
  cliPathOverride?: string | null;
}

export async function installCodexPlugin(
  options: InstallCodexPluginOptions,
): Promise<Omit<PluginInstallResult, 'hosts' | 'status'>> {
  const platform = options.platform ?? process.platform;
  const userHome = options.userHome ?? os.homedir();
  const env = options.env ?? process.env;

  const { runtimeDir } = await syncSharedMcpRuntime({
    sourcePath: options.sourcePath,
    version: options.version,
    antielementHome: options.antielementHome,
    platform,
    packagedExecPath: options.packagedExecPath,
  });

  const { marketplaceDir } = await stageCodexPluginMarketplace({
    sourcePath: options.sourcePath,
    version: options.version,
    runtimeDir,
    antielementHome: options.antielementHome,
    platform,
  });

  const cliPath =
    options.cliPathOverride !== undefined
      ? options.cliPathOverride
      : await resolveCodexCliPath({ platform, userHome, env });

  if (!cliPath) {
    return {
      ok: false,
      host: 'codex',
      mode: 'codex-marketplace-staged',
      marketplacePath: marketplaceDir,
      error:
        'Codex CLI / ChatGPT Desktop app was not found on this machine. Install ChatGPT (with Codex) or @openai/codex, then retry or run the manual install command.',
    };
  }

  const codexHome = getCodexHomeDir(userHome, env);
  const configPath = path.join(codexHome, 'config.toml');
  const pluginCacheRoot = path.join(
    codexHome,
    'plugins',
    'cache',
    CODEX_MARKETPLACE_NAME,
    CODEX_PLUGIN_NAME,
  );

  // Snapshot existing Codex config & plugin cache BEFORE mutating so a failed upgrade
  // or reinstall rolls back cleanly instead of leaving the user with no plugin installed.
  const prevConfigRaw = await fs.readFile(configPath, 'utf8').catch(() => null);
  const prevCached = await inspectCodexPluginCache(codexHome);
  const prevParsed = prevConfigRaw !== null ? parseCodexConfigToml(prevConfigRaw) : null;
  const wasPreviouslyInstalled = Boolean(prevCached?.valid || prevParsed?.pluginEntryFound);

  let backupDir: string | null = null;
  let backupCacheDir: string | null = null;
  if (wasPreviouslyInstalled) {
    try {
      const stat = await fs.stat(pluginCacheRoot).catch(() => null);
      if (stat?.isDirectory()) {
        backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-codex-backup-'));
        backupCacheDir = path.join(backupDir, 'plugin-cache');
        await fs.cp(pluginCacheRoot, backupCacheDir, { recursive: true, force: true });
      }
    } catch {
      backupCacheDir = null;
    }
  }

  const restorePreviousInstallation = async (): Promise<void> => {
    if (!wasPreviouslyInstalled) {
      return;
    }
    try {
      if (backupCacheDir) {
        await fs
          .rm(pluginCacheRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
          .catch(() => {});
        await fs.mkdir(path.dirname(pluginCacheRoot), { recursive: true });
        await fs.cp(backupCacheDir, pluginCacheRoot, { recursive: true, force: true });
      }
      if (prevConfigRaw !== null) {
        await fs.mkdir(path.dirname(configPath), { recursive: true });
        await fs.writeFile(configPath, prevConfigRaw, 'utf8');
      }
    } catch {
      // Best-effort rollback.
    }
  };

  try {
    // Register (or re-register if root changed) the local marketplace.
    try {
      await runCodexCliCommand(
        cliPath,
        ['plugin', 'marketplace', 'add', marketplaceDir, '--json'],
        { platform, execFileFn: options.execFileFn },
      );
    } catch (err) {
      const msg = formatExecError(err);
      const alreadyExists = /already\s+(?:exists|configured|registered)/i.test(msg);
      if (!alreadyExists) {
        // Retry cleanly by removing any stale marketplace registration with the same name first.
        await runCodexCliCommand(
          cliPath,
          ['plugin', 'marketplace', 'remove', CODEX_MARKETPLACE_NAME],
          { platform, execFileFn: options.execFileFn },
        ).catch(() => {});
        await runCodexCliCommand(
          cliPath,
          ['plugin', 'marketplace', 'add', marketplaceDir, '--json'],
          { platform, execFileFn: options.execFileFn },
        );
      }
    }

    // Only remove existing installation when upgrading/reinstalling, and roll back if `add` fails.
    if (wasPreviouslyInstalled) {
      await runCodexCliCommand(
        cliPath,
        ['plugin', 'remove', CODEX_PLUGIN_ID, '--json'],
        { platform, execFileFn: options.execFileFn },
      ).catch(() => {});
    }

    // Install & enable the plugin via official Codex CLI.
    await runCodexCliCommand(
      cliPath,
      ['plugin', 'add', CODEX_PLUGIN_ID, '--json'],
      { platform, execFileFn: options.execFileFn },
    );

    const cached = await inspectCodexPluginCache(codexHome);
    return {
      ok: true,
      host: 'codex',
      mode: 'codex-cli',
      installPath: cached?.cacheDir ?? marketplaceDir,
      marketplacePath: marketplaceDir,
    };
  } catch (err) {
    await restorePreviousInstallation();
    throw err;
  } finally {
    if (backupDir) {
      await fs
        .rm(backupDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        .catch(() => {});
    }
  }
}

export interface UninstallCodexPluginOptions {
  userHome?: string;
  antielementHome?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execFileFn?: CodexExecFileFn;
  cliPathOverride?: string | null;
}

export interface PrepareCodexMarketplaceOptions {
  sourcePath: string;
  version: string;
  packagedExecPath?: string | null;
  antielementHome?: string;
  platform?: NodeJS.Platform;
}

/**
 * Sync shared runtime and materialize the local Codex plugin marketplace without invoking Codex CLI,
 * so manual CLI install commands work immediately even on a brand-new machine.
 */
export async function prepareCodexMarketplaceFiles(
  options: PrepareCodexMarketplaceOptions,
): Promise<{ runtimeDir: string; marketplaceDir: string; pluginDir: string }> {
  const platform = options.platform ?? process.platform;
  const { runtimeDir } = await syncSharedMcpRuntime({
    sourcePath: options.sourcePath,
    version: options.version,
    antielementHome: options.antielementHome,
    platform,
    packagedExecPath: options.packagedExecPath,
  });
  const { marketplaceDir, pluginDir } = await stageCodexPluginMarketplace({
    sourcePath: options.sourcePath,
    version: options.version,
    runtimeDir,
    antielementHome: options.antielementHome,
    platform,
  });
  return { runtimeDir, marketplaceDir, pluginDir };
}

export async function uninstallCodexPlugin(
  options: UninstallCodexPluginOptions = {},
): Promise<{ ok: boolean; error?: string }> {
  const platform = options.platform ?? process.platform;
  const userHome = options.userHome ?? os.homedir();
  const env = options.env ?? process.env;
  const codexHome = getCodexHomeDir(userHome, env);

  const cliPath =
    options.cliPathOverride !== undefined
      ? options.cliPathOverride
      : await resolveCodexCliPath({ platform, userHome, env });

  if (!cliPath) {
    return {
      ok: false,
      error: 'Codex CLI was not found to uninstall the plugin cleanly.',
    };
  }

  let removeError: string | null = null;
  try {
    await runCodexCliCommand(
      cliPath,
      ['plugin', 'remove', CODEX_PLUGIN_ID, '--json'],
      { platform, execFileFn: options.execFileFn },
    );
  } catch (err) {
    const formatted = formatExecError(err);
    if (!/not\s+(?:installed|found)/i.test(formatted)) {
      removeError = formatted || 'Failed to uninstall Codex plugin.';
    }
  }

  // Verify the plugin was actually removed from Codex config & cache before deleting the marketplace.
  const [rawConfig, cachedAfter] = await Promise.all([
    fs.readFile(path.join(codexHome, 'config.toml'), 'utf8').catch(() => ''),
    inspectCodexPluginCache(codexHome),
  ]);
  const parsedAfter = parseCodexConfigToml(rawConfig);
  const stillInstalled = Boolean(cachedAfter?.valid || parsedAfter.pluginEntryFound);

  if (removeError || stillInstalled) {
    return {
      ok: false,
      error:
        removeError ??
        'Codex plugin is still present in local Codex config or cache after uninstall attempt.',
    };
  }

  let marketplaceRemoveError: string | null = null;
  try {
    await runCodexCliCommand(
      cliPath,
      ['plugin', 'marketplace', 'remove', CODEX_MARKETPLACE_NAME],
      { platform, execFileFn: options.execFileFn },
    );
  } catch (err) {
    const formatted = formatExecError(err);
    if (!/not\s+(?:configured|found|installed)/i.test(formatted)) {
      marketplaceRemoveError = formatted || 'Failed to remove Codex plugin marketplace.';
    }
  }

  if (marketplaceRemoveError) {
    // Do NOT delete the local marketplace folder while Codex still holds a registration pointing to it.
    return {
      ok: false,
      error: marketplaceRemoveError,
    };
  }

  const marketplaceDir = getCodexMarketplaceDir(options.antielementHome);
  await fs
    .rm(marketplaceDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
    .catch(() => {});

  return { ok: true };
}

function formatExecError(err: unknown): string {
  if (!err || typeof err !== 'object') {
    return String(err);
  }
  const e = err as { stderr?: unknown; stdout?: unknown; message?: unknown };
  const stderr = typeof e.stderr === 'string' ? e.stderr.trim() : '';
  const stdout = typeof e.stdout === 'string' ? e.stdout.trim() : '';
  const message = typeof e.message === 'string' ? e.message.trim() : '';
  return [stderr, stdout, message].filter(Boolean).join('\n');
}
