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
  createAppUpdater,
  resolveAppBundlePath,
  selectMacReleaseAssets,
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
});
