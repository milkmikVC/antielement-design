import { describe, expect, it } from 'vitest';
import {
  inferMcpCommandHost,
  isAntielementMcpCommandLine,
  parseUnixPsOutput,
  parseWindowsProcessOutput,
  probeRunningMcpProcess,
  probeRunningMcpProcessesByHost,
} from './antigravityProbe.js';

describe('antigravityProbe', () => {
  it('detects installed and symlinked vibit MCP command lines on macOS/Linux', () => {
    const stdout = [
      '  101 /Applications/vibit.app/Contents/MacOS/vibit',
      '  202 /usr/bin/grep antielement-design/mcp-server/dist/index.mjs',
      '  70513 /Users/kirei/.nvm/versions/node/v24.11.1/bin/node /Users/kirei/.gemini/config/plugins/antielement-design/mcp-server/dist/index.mjs',
    ].join('\n');

    expect(
      parseUnixPsOutput(stdout, 101, ['/Users/kirei/.gemini/config/plugins/antielement-design']),
    ).toBe(70513);

    // Ignores currentPid even if it matches.
    expect(
      parseUnixPsOutput(stdout, 70513, ['/Users/kirei/.gemini/config/plugins/antielement-design']),
    ).toBeNull();
  });

  it('detects Windows node.exe and Electron fallback MCP command lines including spaces', () => {
    const winLines = [
      '400\t"C:\\Program Files\\vibit\\vibit.exe"',
      '912\t"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-CimInstance Win32_Process antielement-design/mcp-server/dist/index.mjs"',
      '5512\t"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Alice Smith\\.gemini\\config\\plugins\\antielement-design\\mcp-server\\dist\\index.mjs"',
    ].join('\r\n');

    expect(
      parseWindowsProcessOutput(winLines, 400, [
        'C:\\Users\\Alice Smith\\.gemini\\config\\plugins\\antielement-design',
      ]),
    ).toBe(5512);

    const electronFallbackLine =
      '6620\t"C:\\Program Files\\vibit\\vibit.exe" "C:\\Users\\Alice\\.gemini\\config\\plugins\\antielement-design\\mcp-server\\dist\\index.mjs"';
    expect(parseWindowsProcessOutput(electronFallbackLine, 400)).toBe(6620);
  });

  it('matches custom candidate symlink dirs and rejects unrelated node scripts', () => {
    expect(
      isAntielementMcpCommandLine(
        '/opt/homebrew/bin/node /Users/dev/custom-plugin-dir/mcp-server/dist/index.mjs',
        ['/Users/dev/custom-plugin-dir'],
        'darwin',
      ),
    ).toBe(true);

    expect(
      isAntielementMcpCommandLine(
        '/opt/homebrew/bin/node /Users/dev/other-app/dist/index.mjs',
        ['/Users/dev/custom-plugin-dir'],
        'darwin',
      ),
    ).toBe(false);
  });

  it('runs platform-specific process probe via injected execFileFn', async () => {
    const macResult = await probeRunningMcpProcess({
      platform: 'darwin',
      currentPid: 100,
      candidateDirs: ['/Users/kirei/.gemini/config/plugins/antielement-design'],
      execFileFn: async (file) => {
        expect(file).toBe('ps');
        return {
          stdout:
            '999 /usr/local/bin/node /Users/kirei/.gemini/config/plugins/antielement-design/mcp-server/dist/index.mjs\n',
          stderr: '',
        };
      },
    });
    expect(macResult).toEqual({ running: true, pid: 999 });

    const winResult = await probeRunningMcpProcess({
      platform: 'win32',
      currentPid: 100,
      execFileFn: async (_file, args, opts) => {
        expect(args.join(' ')).toContain("Name = 'vibit.exe'");
        expect(args.join(' ')).toContain("Name = 'Antielement Design.exe'");
        expect(opts.windowsHide).toBe(true);
        return {
          stdout:
            '8888\t"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\kirei\\.gemini\\config\\plugins\\antielement-design\\mcp-server\\dist\\index.mjs"\r\n',
          stderr: '',
        };
      },
    });
    expect(winResult).toEqual({ running: true, pid: 8888 });
  });

  it('separates running Antigravity and Codex MCP server processes by host across both .vibit and legacy .antielement-design runtimes', async () => {
    expect(
      inferMcpCommandHost(
        '/usr/local/bin/node /Users/kirei/.vibit/runtime/mcp-server/dist/index.mjs --client codex',
      ),
    ).toBe('codex');
    expect(
      inferMcpCommandHost(
        '/usr/local/bin/node /Users/kirei/.antielement-design/runtime/mcp-server/dist/index.mjs --client codex',
      ),
    ).toBe('codex');
    expect(
      inferMcpCommandHost(
        '/usr/local/bin/node /Users/kirei/.gemini/config/plugins/antielement-design/mcp-server/dist/index.mjs',
      ),
    ).toBe('antigravity');
    expect(
      isAntielementMcpCommandLine(
        '/usr/local/bin/node /Users/kirei/.vibit/runtime/mcp-server/dist/index.mjs --client codex',
        [],
        'darwin',
      ),
    ).toBe(true);
    expect(
      isAntielementMcpCommandLine(
        '/usr/local/bin/node /Users/kirei/.antielement-design/runtime/mcp-server/dist/index.mjs --client codex',
        [],
        'darwin',
      ),
    ).toBe(true);

    const byHost = await probeRunningMcpProcessesByHost({
      platform: 'darwin',
      currentPid: 100,
      candidateDirs: [
        '/Users/kirei/.gemini/config/plugins/antielement-design',
        '/Users/kirei/.antielement-design/runtime',
      ],
      execFileFn: async () => ({
        stdout: [
          '1199 /usr/local/bin/node /Users/other/.gemini/config/plugins/antielement-design/mcp-server/dist/index.mjs',
          '1200 /usr/local/bin/node /Users/other/.antielement-design/runtime/mcp-server/dist/index.mjs --client codex',
          '1201 /usr/local/bin/node /Users/kirei/.gemini/config/plugins/antielement-design/mcp-server/dist/index.mjs',
          '1202 /usr/local/bin/node /Users/kirei/.antielement-design/runtime/mcp-server/dist/index.mjs --client codex',
        ].join('\n'),
        stderr: '',
      }),
    });

    expect(byHost).toEqual({
      antigravity: { running: true, pid: 1201 },
      codex: { running: true, pid: 1202 },
    });
  });
});
