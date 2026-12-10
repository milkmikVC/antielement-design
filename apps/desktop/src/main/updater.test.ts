import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdateState } from '@antielement/shared';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => os.tmpdir(),
  },
  shell: {
    openExternal: vi.fn(async () => {}),
  },
}));

import {
  buildMacReplaceScript,
  buildWindowsElevateScript,
  buildWindowsUpdateScript,
  createAppUpdater,
  detectInstallCapability,
  parseExpandedAssetsHtml,
  resolveAppBundlePath,
  resolveWindowsPowerShellPath,
  selectMacReleaseAssets,
  selectReleaseAssets,
} from './updater.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('updater pure helpers', () => {
  it('selects arm64 zip, dmg, digest, and checksum assets from GitHub release JSON', () => {
    const sha = 'a'.repeat(64);
    const selected = selectMacReleaseAssets(
      {
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.2.0',
        published_at: '2026-12-08T10:00:00Z',
        body: '## Added\n- Auto update',
        assets: [
          {
            name: 'Antielement-Design-0.2.0-x64-mac.zip',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-x64-mac.zip',
            size: 1000,
          },
          {
            name: 'Antielement-Design-0.2.0-arm64-mac.zip',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip',
            size: 2000,
            digest: `sha256:${sha}`,
          },
          {
            name: 'Antielement-Design-0.2.0-arm64.dmg',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64.dmg',
            size: 3000,
          },
          {
            name: 'checksums.sha256',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums.sha256',
            size: 128,
          },
        ],
      },
      'arm64',
    );

    expect(selected).toEqual({
      version: '0.2.0',
      tagName: 'v0.2.0',
      publishedAt: '2026-12-08T10:00:00Z',
      releaseUrl: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.2.0',
      notes: '## Added\n- Auto update',
      zipUrl:
        'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip',
      zipName: 'Antielement-Design-0.2.0-arm64-mac.zip',
      zipSize: 2000,
      zipSha256: sha,
      dmgUrl:
        'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64.dmg',
      dmgName: 'Antielement-Design-0.2.0-arm64.dmg',
      checksumUrl:
        'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums.sha256',
    });
  });

  it('resolves enclosing .app bundle path from execPath', () => {
    expect(
      resolveAppBundlePath('/Applications/Antielement Design.app/Contents/MacOS/Antielement Design'),
    ).toBe('/Applications/Antielement Design.app');
    expect(resolveAppBundlePath('/usr/local/bin/electron')).toBeNull();
  });

  it('generates safe positional-arg replacement script with rollback and quarantine strip', () => {
    const script = buildMacReplaceScript();
    expect(script).toContain('PARENT_PID="$1"');
    expect(script).toContain('CURRENT="$2"');
    expect(script).toContain('NEW_APP="$3"');
    expect(script).toContain('ditto "$NEW_APP" "$CURRENT"');
    expect(script).toContain('mv "$BACKUP" "$CURRENT"');
    expect(script).toContain('xattr -dr com.apple.quarantine "$CURRENT"');
    expect(script).toContain('open -n "$CURRENT"');
  });

  it('parses download links and sha256 digests from GitHub expanded_assets HTML', () => {
    const zipSha = 'b'.repeat(64);
    const dmgSha = 'c'.repeat(64);
    const html = `
      <ul>
        <li class="Box-row">
          <a href="/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip">zip</a>
          <span>sha256:${zipSha}</span>
        </li>
        <li class="Box-row">
          <a href="/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64.dmg">dmg</a>
          <span>sha256:${dmgSha}</span>
        </li>
        <li class="Box-row">
          <a href="/milkmikVC/antielement-design/releases/download/v0.2.0/checksums.sha256">checksums</a>
        </li>
      </ul>
    `;

    expect(parseExpandedAssetsHtml(html, 'milkmikVC/antielement-design')).toEqual([
      {
        name: 'Antielement-Design-0.2.0-arm64-mac.zip',
        browser_download_url:
          'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip',
        digest: `sha256:${zipSha}`,
      },
      {
        name: 'Antielement-Design-0.2.0-arm64.dmg',
        browser_download_url:
          'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64.dmg',
        digest: `sha256:${dmgSha}`,
      },
      {
        name: 'checksums.sha256',
        browser_download_url:
          'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums.sha256',
        digest: undefined,
      },
    ]);
  });
});

describe('createAppUpdater state machine', () => {
  it('transitions to up-to-date when remote tag matches current version', async () => {
    const states: AppUpdateState[] = [];
    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      accessFn: async () => {},
      onStateChange: (s) => states.push(s),
      requestQuit: () => {},
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v0.1.1',
            html_url: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.1.1',
            assets: [],
          }),
          { status: 200 },
        ),
    });

    const result = await updater.checkForUpdates();
    expect(result.ok).toBe(true);
    expect(result.state.status).toBe('up-to-date');
    expect(states.map((s) => s.status)).toEqual(['checking', 'up-to-date']);
  });

  it('keeps silent check errors quiet while reporting explicit check errors', async () => {
    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: async () => {
        throw new Error('Network offline');
      },
    });

    const silentRes = await updater.checkForUpdates({ silent: true });
    expect(silentRes.ok).toBe(false);
    expect(silentRes.state.status).toBe('idle');
    expect(silentRes.state.error).toBeNull();

    const manualRes = await updater.checkForUpdates({ silent: false });
    expect(manualRes.ok).toBe(false);
    expect(manualRes.state.status).toBe('error');
    expect(manualRes.state.canRetry).toBe(true);
    expect(manualRes.state.error).toContain('Network offline');
  });

  it('downgrades to manual-download when release has no SHA-256 checksum', async () => {
    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            html_url: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.2.0',
            assets: [
              {
                name: 'Antielement-Design-0.2.0-arm64-mac.zip',
                browser_download_url:
                  'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip',
                size: 1000,
              },
            ],
          }),
          { status: 200 },
        ),
    });

    const res = await updater.checkForUpdates();
    expect(res.ok).toBe(true);
    expect(res.state.status).toBe('available');
    expect(res.state.capability).toBe('manual-download');
    expect(res.state.capabilityReason).toContain('verified');
  });

  it('resolves checksums.sha256, downloads zip, and verifies SHA-256 success & mismatch', async () => {
    const userDataDir = await makeTempDir('ae-updater-test-');
    const zipBytes = Buffer.from('mock-zip-archive-payload-for-antielement');
    const validSha = crypto.createHash('sha256').update(zipBytes).digest('hex');

    const zipUrl =
      'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip';
    const sumUrl =
      'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums.sha256';

    let returnCorruptedZip = false;

    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      userDataDir,
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: async (input) => {
        const url = String(input);
        if (url.includes('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.2.0',
              html_url: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.2.0',
              assets: [
                {
                  name: 'Antielement-Design-0.2.0-arm64-mac.zip',
                  browser_download_url: zipUrl,
                  size: zipBytes.byteLength,
                },
                {
                  name: 'checksums.sha256',
                  browser_download_url: sumUrl,
                  size: 120,
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === sumUrl) {
          return new Response(`${validSha}  Antielement-Design-0.2.0-arm64-mac.zip\n`, {
            status: 200,
          });
        }
        if (url === zipUrl) {
          const payload = returnCorruptedZip ? Buffer.from('tampered-bytes') : zipBytes;
          return new Response(payload, {
            status: 200,
            headers: { 'content-length': String(payload.byteLength) },
          });
        }
        return new Response('not found', { status: 404 });
      },
    });

    const checkRes = await updater.checkForUpdates();
    expect(checkRes.ok).toBe(true);
    expect(checkRes.state.status).toBe('available');
    expect(checkRes.state.capability).toBe('auto-replace');
    expect(checkRes.state.release?.zipSha256).toBe(validSha);

    returnCorruptedZip = true;
    const failedDl = await updater.downloadUpdate();
    expect(failedDl.ok).toBe(false);
    expect(failedDl.state.status).toBe('error');
    expect(failedDl.state.error).toContain('SHA-256');

    returnCorruptedZip = false;
    const okDl = await updater.downloadUpdate();
    expect(okDl.ok).toBe(true);
    expect(okDl.state.status).toBe('ready-to-install');
    expect(okDl.state.downloadedFilePath).toBe(
      path.join(userDataDir, 'updates', '0.2.0', 'Antielement-Design-0.2.0-arm64-mac.zip'),
    );
    const saved = await fs.readFile(okDl.state.downloadedFilePath!);
    expect(saved.equals(zipBytes)).toBe(true);
  });

  it('reuses cached release payload when API responds 304 Not Modified via ETag', async () => {
    const seenIfNoneMatch: Array<string | null> = [];
    let callCount = 0;

    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: async (_input, init) => {
        callCount += 1;
        const headers = new Headers(init?.headers);
        seenIfNoneMatch.push(headers.get('if-none-match'));
        if (callCount === 1) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.1.1',
              html_url: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.1.1',
              assets: [],
            }),
            { status: 200, headers: { etag: '"etag-v011"' } },
          );
        }
        return new Response(null, { status: 304 });
      },
    });

    const first = await updater.checkForUpdates();
    const second = await updater.checkForUpdates();

    expect(first.ok).toBe(true);
    expect(first.state.status).toBe('up-to-date');
    expect(second.ok).toBe(true);
    expect(second.state.status).toBe('up-to-date');
    expect(seenIfNoneMatch).toEqual([null, '"etag-v011"']);
  });

  it('falls back to github.com web release endpoint when REST API returns HTTP 403 rate limit (up-to-date)', async () => {
    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: async (input) => {
        const url = String(input);
        if (url === 'https://api.github.com/repos/milkmikVC/antielement-design/releases/latest') {
          return new Response(
            JSON.stringify({ message: 'API rate limit exceeded' }),
            { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
          );
        }
        if (url === 'https://github.com/milkmikVC/antielement-design/releases/latest') {
          return new Response(JSON.stringify({ tag_name: 'v0.1.1' }), { status: 200 });
        }
        return new Response('unexpected url', { status: 500 });
      },
    });

    const res = await updater.checkForUpdates();
    expect(res.ok).toBe(true);
    expect(res.state.status).toBe('up-to-date');
    expect(res.state.error).toBeNull();
  });

  it('falls back to github.com web release + expanded_assets HTML for newer release on HTTP 403', async () => {
    const armZipSha = 'd'.repeat(64);
    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: async (input) => {
        const url = String(input);
        if (url === 'https://api.github.com/repos/milkmikVC/antielement-design/releases/latest') {
          return new Response(
            JSON.stringify({ message: 'API rate limit exceeded' }),
            { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
          );
        }
        if (url === 'https://github.com/milkmikVC/antielement-design/releases/latest') {
          return new Response(JSON.stringify({ tag_name: 'v0.2.0' }), { status: 200 });
        }
        if (url === 'https://github.com/milkmikVC/antielement-design/releases/expanded_assets/v0.2.0') {
          return new Response(
            `<ul>
              <li>
                <a href="/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip">zip</a>
                <span>sha256:${armZipSha}</span>
              </li>
              <li>
                <a href="/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64.dmg">dmg</a>
              </li>
            </ul>`,
            { status: 200 },
          );
        }
        return new Response('not found', { status: 404 });
      },
    });

    const res = await updater.checkForUpdates();
    expect(res.ok).toBe(true);
    expect(res.state.status).toBe('available');
    expect(res.state.capability).toBe('auto-replace');
    expect(res.state.release?.version).toBe('0.2.0');
    expect(res.state.release?.zipSha256).toBe(armZipSha);
    expect(res.state.release?.dmgName).toBe('Antielement-Design-0.2.0-arm64.dmg');
  });

  it('reports clear rate-limit error message when API is 403 and web fallback also fails', async () => {
    const updater = createAppUpdater({
      currentVersion: '0.1.1',
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: async (input) => {
        const url = String(input);
        if (url === 'https://api.github.com/repos/milkmikVC/antielement-design/releases/latest') {
          return new Response(
            JSON.stringify({ message: 'API rate limit exceeded' }),
            { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
          );
        }
        return new Response('unavailable', { status: 503 });
      },
    });

    const res = await updater.checkForUpdates();
    expect(res.ok).toBe(false);
    expect(res.state.status).toBe('error');
    expect(res.state.error).toContain('GitHub API rate limit exceeded');
  });
});

describe('Windows updater support', () => {
  it('selects x64 NSIS .exe installer and prioritizes checksums-win.sha256', () => {
    const exeSha = 'e'.repeat(64);
    const selected = selectReleaseAssets(
      {
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.2.0',
        published_at: '2026-12-08T10:00:00Z',
        body: 'Windows release',
        assets: [
          {
            name: 'Antielement-Design-0.2.0-arm64-mac.zip',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-0.2.0-arm64-mac.zip',
            size: 1000,
          },
          {
            name: 'Antielement-Design-Setup-0.2.0-x64.exe',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-Setup-0.2.0-x64.exe',
            size: 4000,
            digest: `sha256:${exeSha}`,
          },
          {
            name: 'checksums.sha256',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums.sha256',
            size: 128,
          },
          {
            name: 'checksums-win.sha256',
            browser_download_url:
              'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums-win.sha256',
            size: 128,
          },
        ],
      },
      'win32',
      'x64',
    );

    expect(selected?.packageName).toBe('Antielement-Design-Setup-0.2.0-x64.exe');
    expect(selected?.packageSize).toBe(4000);
    expect(selected?.packageSha256).toBe(exeSha);
    expect(selected?.checksumUrl).toBe(
      'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums-win.sha256',
    );
    expect(selected?.checksumUrls).toEqual([
      'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums-win.sha256',
      'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums.sha256',
    ]);
  });

  it('detects Windows install capability for Program Files, per-user, non-.exe, and dev environments', async () => {
    const programFiles = await detectInstallCapability({
      platform: 'win32',
      isPackaged: true,
      execPath: 'C:\\Program Files\\Antielement Design\\Antielement Design.exe',
      accessFn: async () => {
        throw new Error('EACCES');
      },
    });
    expect(programFiles.capability).toBe('auto-replace');
    expect(programFiles.appBundlePath).toBe(
      'C:\\Program Files\\Antielement Design\\Antielement Design.exe',
    );

    const perUser = await detectInstallCapability({
      platform: 'win32',
      isPackaged: true,
      execPath: 'C:\\Users\\kirei\\AppData\\Local\\Programs\\Antielement Design\\Antielement Design.exe',
    });
    expect(perUser.capability).toBe('auto-replace');
    expect(perUser.appBundlePath).toBe(
      'C:\\Users\\kirei\\AppData\\Local\\Programs\\Antielement Design\\Antielement Design.exe',
    );

    const nonExe = await detectInstallCapability({
      platform: 'win32',
      isPackaged: true,
      execPath: 'C:\\Program Files\\Antielement Design\\Antielement Design',
    });
    expect(nonExe.capability).toBe('manual-download');
    expect(nonExe.reason).toContain('executable');

    const devBuild = await detectInstallCapability({
      platform: 'win32',
      isPackaged: false,
      execPath: 'C:\\repo\\node_modules\\electron\\dist\\electron.exe',
    });
    expect(devBuild.capability).toBe('manual-download');
  });

  it('generates elevated UAC bootstrap and direct-logging PowerShell update scripts for Windows', () => {
    const elevate = buildWindowsElevateScript();
    expect(elevate).toContain('[string]$PowerShellPath');
    expect(elevate).toContain('[string]$ApplyScriptPath');
    expect(elevate).toContain('[string]$JobFile');
    expect(elevate).toContain('-Verb RunAs');
    expect(elevate).toContain('NativeErrorCode -eq 1223');

    const script = buildWindowsUpdateScript();
    expect(script).toContain('[string]$JobFile');
    expect(script).not.toContain('Start-Transcript');
    expect(script).toContain('Wait-Process -Id $parentPid');
    expect(script).toContain('/S --updated --force-run');
    expect(script).toContain('System.Diagnostics.ProcessStartInfo');
    expect(script).toContain('Resolve-InstalledAppExe');
    expect(script).toContain('Launch-AppAsUser');

    expect(resolveWindowsPowerShellPath({ SystemRoot: 'C:\\Windows' })).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    expect(resolveWindowsPowerShellPath({})).toBe('powershell.exe');
  });

  it('checks checksums-win.sha256, downloads .exe, reuses verified cache, handles UAC cancel, and elevates before quit', async () => {
    const userDataDir = await makeTempDir('ae-win-updater-test-');
    const exeBytes = Buffer.from('mock-windows-nsis-installer-payload');
    const validSha = crypto.createHash('sha256').update(exeBytes).digest('hex');

    const exeUrl =
      'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/Antielement-Design-Setup-0.2.0-x64.exe';
    const winSumUrl =
      'https://github.com/milkmikVC/antielement-design/releases/download/v0.2.0/checksums-win.sha256';

    const executed: Array<{ command: string; args: string[] }> = [];
    let quitRequested = false;
    let simulateUacCancel = false;
    let exeFetchCount = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            html_url: 'https://github.com/milkmikVC/antielement-design/releases/tag/v0.2.0',
            assets: [
              {
                name: 'Antielement-Design-Setup-0.2.0-x64.exe',
                browser_download_url: exeUrl,
                size: exeBytes.byteLength,
              },
              {
                name: 'checksums-win.sha256',
                browser_download_url: winSumUrl,
                size: 120,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === winSumUrl) {
        return new Response(`${validSha}  Antielement-Design-Setup-0.2.0-x64.exe\n`, {
          status: 200,
        });
      }
      if (url === exeUrl) {
        exeFetchCount += 1;
        return new Response(exeBytes, {
          status: 200,
          headers: { 'content-length': String(exeBytes.byteLength) },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const updater = createAppUpdater({
      currentVersion: '0.1.4',
      platform: 'win32',
      arch: 'x64',
      isPackaged: true,
      execPath: 'C:\\Program Files\\Antielement Design\\Antielement Design.exe',
      userDataDir,
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {
        quitRequested = true;
      },
      execFileFn: async (command, args) => {
        executed.push({ command, args: [...args] });
        if (simulateUacCancel) {
          const cancelErr = Object.assign(new Error('User canceled UAC'), { code: 1223 });
          throw cancelErr;
        }
        return { stdout: '', stderr: '' };
      },
      fetchFn: mockFetch,
    });

    const checkRes = await updater.checkForUpdates();
    expect(checkRes.ok).toBe(true);
    expect(checkRes.state.status).toBe('available');
    expect(checkRes.state.capability).toBe('auto-replace');
    expect(checkRes.state.release?.packageName).toBe('Antielement-Design-Setup-0.2.0-x64.exe');
    expect(checkRes.state.release?.packageSha256).toBe(validSha);

    const dlRes = await updater.downloadUpdate();
    expect(dlRes.ok).toBe(true);
    expect(dlRes.state.status).toBe('ready-to-install');
    expect(exeFetchCount).toBe(1);
    const cachedExePath = path.join(
      userDataDir,
      'updates',
      '0.2.0',
      'Antielement-Design-Setup-0.2.0-x64.exe',
    );
    expect(dlRes.state.downloadedFilePath).toBe(cachedExePath);

    // Reopening the app and checking updates again should reuse the verified cached installer.
    const secondSessionUpdater = createAppUpdater({
      currentVersion: '0.1.4',
      platform: 'win32',
      arch: 'x64',
      isPackaged: true,
      execPath: 'C:\\Program Files\\Antielement Design\\Antielement Design.exe',
      userDataDir,
      accessFn: async () => {},
      onStateChange: () => {},
      requestQuit: () => {},
      fetchFn: mockFetch,
    });
    const recheck = await secondSessionUpdater.checkForUpdates();
    expect(recheck.ok).toBe(true);
    expect(recheck.state.status).toBe('ready-to-install');
    expect(recheck.state.downloadedFilePath).toBe(cachedExePath);
    expect(recheck.state.progressPercent).toBe(100);
    expect(exeFetchCount).toBe(1);

    // Canceling UAC keeps the app open in ready-to-install state without losing the download.
    simulateUacCancel = true;
    const canceledInstall = await updater.installUpdate();
    expect(canceledInstall.ok).toBe(false);
    expect(canceledInstall.state.status).toBe('ready-to-install');
    expect(canceledInstall.state.downloadedFilePath).toBe(cachedExePath);
    expect(quitRequested).toBe(false);

    // Approving UAC writes UTF-8 BOM scripts + update-job.json, runs launch-update.ps1, and quits.
    simulateUacCancel = false;
    const installRes = await updater.installUpdate();
    expect(installRes.ok).toBe(true);
    expect(quitRequested).toBe(true);
    expect(executed).toHaveLength(2);
    const lastExec = executed[1]!;
    expect(lastExec.command.toLowerCase()).toContain('powershell.exe');
    expect(lastExec.args).toContain('-File');
    expect(lastExec.args).toContain(path.join(userDataDir, 'updates', '0.2.0', 'launch-update.ps1'));
    expect(lastExec.args).toContain(path.join(userDataDir, 'updates', '0.2.0', 'apply-update.ps1'));
    const jobPath = path.join(userDataDir, 'updates', '0.2.0', 'update-job.json');
    expect(lastExec.args).toContain(jobPath);

    const jobJson = JSON.parse(await fs.readFile(jobPath, 'utf8')) as {
      installerPath: string;
      appExecPath: string;
      targetVersion: string;
    };
    expect(jobJson.installerPath).toBe(cachedExePath);
    expect(jobJson.appExecPath).toBe(
      'C:\\Program Files\\Antielement Design\\Antielement Design.exe',
    );
    expect(jobJson.targetVersion).toBe('0.2.0');
  });
});
