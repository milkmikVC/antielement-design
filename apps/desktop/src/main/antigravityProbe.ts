import { execFile as execFileCb } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AiHostId } from '@antielement/shared';

const execFileAsync = promisify(execFileCb);

/**
 * Resolve the full path to Windows PowerShell 5.1 using SystemRoot/WINDIR when available,
 * avoiding PATH resolution issues in packaged GUI apps.
 */
export function resolveWindowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot?.trim() || env.WINDIR?.trim();
  if (systemRoot) {
    return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  }
  return 'powershell.exe';
}

const PROBE_CACHE_TTL_MS = 2000;
const MCP_ENTRY_PATTERN = /(?:^|\/)mcp-server\/dist\/index\.(?:mjs|js)(?=$|[\s"'])/i;

function normalizeForMatch(value: string, platform: NodeJS.Platform): string {
  const slashed = value.replace(/\\/g, '/').replace(/\/+/g, '/');
  return platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/**
 * Determine whether an OS process command line represents a live vibit
 * MCP server process (rather than a shell query, grep, or unrelated Node process).
 */
export function isAntielementMcpCommandLine(
  commandLine: string,
  candidateDirs: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
): boolean {
  const trimmed = commandLine.trim();
  if (!trimmed) {
    return false;
  }

  // Exclude diagnostic / probe commands that might embed the pattern in their own arguments.
  if (
    /Get-CimInstance|Win32_Process|\bps\s+-ax\b|\bgrep\b|\brg\b/i.test(trimmed)
  ) {
    return false;
  }

  const normalizedCmd = normalizeForMatch(trimmed, platform);
  const entryMatch = normalizedCmd.match(MCP_ENTRY_PATTERN);
  if (!entryMatch) {
    return false;
  }

  const normalizedDirs = candidateDirs
    .map((dir) => normalizeForMatch(dir.trim(), platform).replace(/\/$/, ''))
    .filter((dir) => dir.length > 0);

  // A different install may still be running while this one upgrades.
  // Only use generic path hints when no installation directories are known.
  if (normalizedDirs.length) {
    return normalizedDirs.some((dir) => normalizedCmd.includes(`${dir}/mcp-server/dist/index.`));
  }

  return (
    normalizedCmd.includes('antielement-design/mcp-server/dist/index.') ||
    normalizedCmd.includes('antielement-design/plugin/mcp-server/dist/index.') ||
    normalizedCmd.includes('.vibit/runtime/mcp-server/dist/index.') ||
    normalizedCmd.includes('.antielement-design/runtime/mcp-server/dist/index.')
  );
}

/**
 * Infer which AI host owns a running vibit MCP process from its command line.
 */
export function inferMcpCommandHost(
  commandLine: string,
  platform: NodeJS.Platform = process.platform,
): AiHostId {
  const normalized = normalizeForMatch(commandLine, platform);
  if (
    /(?:^|\s)--client(?:=|\s+)(?:["']?)codex(?:-mcp)?(?:["']?)(?=$|\s)/i.test(normalized) ||
    normalized.includes('/.codex/') ||
    normalized.includes('/codex-marketplace/')
  ) {
    return 'codex';
  }
  return 'antigravity';
}

export interface RunningMcpByHostResult {
  antigravity: RunningMcpProbeResult;
  codex: RunningMcpProbeResult;
}

function emptyByHostResult(): RunningMcpByHostResult {
  return {
    antigravity: { running: false, pid: null },
    codex: { running: false, pid: null },
  };
}

export function parseUnixPsOutputByHost(
  stdout: string,
  currentPid: number,
  candidateDirs: readonly string[] = [],
): RunningMcpByHostResult {
  const result = emptyByHostResult();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const match = rawLine.match(/^\s*(\d+)\s+(.+)$/);
    if (!match) {
      continue;
    }
    const pid = Number.parseInt(match[1]!, 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === currentPid) {
      continue;
    }
    const cmd = match[2]!;
    if (!isAntielementMcpCommandLine(cmd, candidateDirs, 'darwin')) {
      continue;
    }
    const host = inferMcpCommandHost(cmd, 'darwin');
    if (!result[host].running) {
      result[host] = { running: true, pid };
    }
  }
  return result;
}

export function parseWindowsProcessOutputByHost(
  stdout: string,
  currentPid: number,
  candidateDirs: readonly string[] = [],
): RunningMcpByHostResult {
  const result = emptyByHostResult();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const tabIndex = rawLine.indexOf('\t');
    if (tabIndex <= 0) {
      continue;
    }
    const pid = Number.parseInt(rawLine.slice(0, tabIndex).trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === currentPid) {
      continue;
    }
    const cmd = rawLine.slice(tabIndex + 1);
    if (!isAntielementMcpCommandLine(cmd, candidateDirs, 'win32')) {
      continue;
    }
    const host = inferMcpCommandHost(cmd, 'win32');
    if (!result[host].running) {
      result[host] = { running: true, pid };
    }
  }
  return result;
}

/**
 * Parse `ps -ax -o pid=,command=` output and return the first live vibit MCP PID.
 */
export function parseUnixPsOutput(
  stdout: string,
  currentPid: number,
  candidateDirs: readonly string[] = [],
): number | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const match = rawLine.match(/^\s*(\d+)\s+(.+)$/);
    if (!match) {
      continue;
    }
    const pid = Number.parseInt(match[1]!, 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === currentPid) {
      continue;
    }
    const cmd = match[2]!;
    if (isAntielementMcpCommandLine(cmd, candidateDirs, 'darwin')) {
      return pid;
    }
  }
  return null;
}

/**
 * Parse tab-delimited `<pid>\t<commandLine>` lines emitted by Windows CIM process queries.
 */
export function parseWindowsProcessOutput(
  stdout: string,
  currentPid: number,
  candidateDirs: readonly string[] = [],
): number | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const tabIndex = rawLine.indexOf('\t');
    if (tabIndex <= 0) {
      continue;
    }
    const pid = Number.parseInt(rawLine.slice(0, tabIndex).trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === currentPid) {
      continue;
    }
    const cmd = rawLine.slice(tabIndex + 1);
    if (isAntielementMcpCommandLine(cmd, candidateDirs, 'win32')) {
      return pid;
    }
  }
  return null;
}

export interface ProbeRunningMcpOptions {
  candidateDirs?: readonly string[];
  force?: boolean;
  platform?: NodeJS.Platform;
  currentPid?: number;
  execFileFn?: (
    file: string,
    args: string[],
    opts: { timeout: number; maxBuffer: number; windowsHide?: boolean },
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface RunningMcpProbeResult {
  running: boolean;
  pid: number | null;
}

let cachedProbe: { at: number; result: RunningMcpByHostResult } | null = null;
let probeInFlight: Promise<RunningMcpByHostResult> | null = null;

export function resetMcpProbeCache(): void {
  cachedProbe = null;
  probeInFlight = null;
}

/**
 * Actively inspect running OS processes from the Desktop client to confirm which AI host(s)
 * (Antigravity and/or Codex) currently have a live vibit MCP server process.
 */
export async function probeRunningMcpProcessesByHost(
  options: ProbeRunningMcpOptions = {},
): Promise<RunningMcpByHostResult> {
  const platform = options.platform ?? process.platform;
  const currentPid = options.currentPid ?? process.pid;
  const candidateDirs = options.candidateDirs ?? [];
  const customExec = options.execFileFn;

  if (!customExec && !options.force && cachedProbe && Date.now() - cachedProbe.at < PROBE_CACHE_TTL_MS) {
    return cachedProbe.result;
  }
  if (!customExec && probeInFlight) {
    return probeInFlight;
  }

  const runExec =
    customExec ??
    ((file: string, args: string[], opts: { timeout: number; maxBuffer: number; windowsHide?: boolean }) =>
      execFileAsync(file, args, opts));

  const task = (async (): Promise<RunningMcpByHostResult> => {
    try {
      if (platform === 'win32') {
        const psExe = resolveWindowsPowerShellPath();
        const psArgs = [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance -ClassName Win32_Process -Filter "Name = \'node.exe\' OR Name = \'vibit.exe\' OR Name = \'Antielement Design.exe\'" -ErrorAction SilentlyContinue | ForEach-Object { if ($_.CommandLine) { "$($_.ProcessId)`t$($_.CommandLine)" } }',
        ];
        const execOpts = {
          timeout: 3000,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
        };
        let stdout: string;
        try {
          ({ stdout } = await runExec(psExe, psArgs, execOpts));
        } catch (err) {
          if (psExe !== 'powershell.exe' && (err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            ({ stdout } = await runExec('powershell.exe', psArgs, execOpts));
          } else {
            throw err;
          }
        }
        return parseWindowsProcessOutputByHost(stdout, currentPid, candidateDirs);
      }

      if (platform === 'darwin' || platform === 'linux') {
        const { stdout } = await runExec('ps', ['-ax', '-o', 'pid=,command='], {
          timeout: 2000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return parseUnixPsOutputByHost(stdout, currentPid, candidateDirs);
      }

      return emptyByHostResult();
    } catch {
      return emptyByHostResult();
    }
  })();

  if (customExec) {
    return task;
  }

  probeInFlight = task;
  try {
    const result = await task;
    cachedProbe = { at: Date.now(), result };
    return result;
  } finally {
    probeInFlight = null;
  }
}

/**
 * Backwards-compatible single-result wrapper returning the first live Antigravity MCP process
 * (or Codex if only Codex is running when no host filter is specified).
 */
export async function probeRunningMcpProcess(
  options: ProbeRunningMcpOptions = {},
): Promise<RunningMcpProbeResult> {
  const byHost = await probeRunningMcpProcessesByHost(options);
  return byHost.antigravity.running ? byHost.antigravity : byHost.codex;
}
