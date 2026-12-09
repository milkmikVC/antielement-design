import { execFile as execFileCb } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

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
 * Determine whether an OS process command line represents a live Antielement Design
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

  for (const dir of normalizedDirs) {
    if (normalizedCmd.includes(`${dir}/mcp-server/dist/index.`)) {
      return true;
    }
  }

  return (
    normalizedCmd.includes('antielement-design/mcp-server/dist/index.') ||
    normalizedCmd.includes('antielement-design/plugin/mcp-server/dist/index.')
  );
}

/**
 * Parse `ps -ax -o pid=,command=` output and return the first live Antielement MCP PID.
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

let cachedProbe: { at: number; result: RunningMcpProbeResult } | null = null;
let probeInFlight: Promise<RunningMcpProbeResult> | null = null;

export function resetMcpProbeCache(): void {
  cachedProbe = null;
  probeInFlight = null;
}

/**
 * Actively inspect running OS processes from the Desktop client to confirm whether
 * Antigravity has already launched the Antielement Design MCP server process.
 */
export async function probeRunningMcpProcess(
  options: ProbeRunningMcpOptions = {},
): Promise<RunningMcpProbeResult> {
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

  const task = (async (): Promise<RunningMcpProbeResult> => {
    try {
      if (platform === 'win32') {
        const psExe = resolveWindowsPowerShellPath();
        const psArgs = [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance -ClassName Win32_Process -Filter "Name = \'node.exe\' OR Name = \'Antielement Design.exe\'" -ErrorAction SilentlyContinue | ForEach-Object { if ($_.CommandLine) { "$($_.ProcessId)`t$($_.CommandLine)" } }',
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
        const pid = parseWindowsProcessOutput(stdout, currentPid, candidateDirs);
        return { running: pid !== null, pid };
      }

      if (platform === 'darwin' || platform === 'linux') {
        const { stdout } = await runExec('ps', ['-ax', '-o', 'pid=,command='], {
          timeout: 2000,
          maxBuffer: 4 * 1024 * 1024,
        });
        const pid = parseUnixPsOutput(stdout, currentPid, candidateDirs);
        return { running: pid !== null, pid };
      }

      return { running: false, pid: null };
    } catch {
      return { running: false, pid: null };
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
