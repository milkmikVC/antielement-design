import { execFile, type ExecFileOptions } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeFileSha256,
  DEFAULT_MOTION_TOOLCHAIN_MANIFEST,
  ManagedToolchainManager,
  type MotionToolchainManifest,
  ToolchainIntegrityError,
  validateMacOsBrowserBundle,
} from './index.js';
import { normalizeExpectedSha256 } from './toolchainArchive.js';

// Only the fixture executables need a launcher. Run the extracted files with Node
// on every platform, keeping the real archive commands and probe parsers in use.
vi.mock('node:child_process', async (importOriginal) => {
  const cp = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const run = promisify(cp.execFile);
  const execFile = Object.assign(cp.execFile.bind(cp), {
    [promisify.custom](file: string, args: string[], options?: ExecFileOptions) {
      if (/[\\/](ffmpeg|ffprobe|chrome-headless-shell)$/.test(file)) {
        return run(process.execPath, [file, ...args], options);
      }
      return run(file, args, options);
    },
  });
  return { ...cp, execFile };
});

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

/**
 * Builds a self-contained mock toolchain bundle directory with Node scripts
 * for `ffmpeg` (advertising all 5 required encoders + libvpx-vp9 decoder), `ffprobe`,
 * and a valid macOS `.app` bundle (`MockChrome.app/Contents/MacOS/MockChrome` + `Info.plist`)
 * or standalone `chrome-headless-shell`.
 */
async function createMockToolchainStagingBundle(
  stagingRoot: string,
  versionTag = '7.1-mock',
  useHeadlessShellOnMac = false,
) {
  await fs.mkdir(stagingRoot, { recursive: true });

  const ffmpegScript = `
    const responses = {
      '-version': 'ffmpeg version ${versionTag} Copyright (c) 2000-2026 the FFmpeg developers',
      '-encoders': [
        ' V....D libx264              libx264 H.264',
        ' V....D libvpx-vp9           libvpx VP9',
        ' VFS... prores_ks            Apple ProRes',
        ' V....D h264_videotoolbox    VideoToolbox H.264',
        ' A....D aac                  AAC',
        ' A....D pcm_s24le            PCM signed 24-bit little-endian',
      ].join('\\n'),
      '-decoders': ' V..... libvpx-vp9           libvpx VP9',
      '-buildconf': '  configuration: --enable-gpl --enable-libx264 --enable-libvpx',
    };
    const output = responses[process.argv.at(-1)];
    if (!output) throw new Error('Unexpected probe argument');
    console.log(output);
  `;
  const ffprobeScript = `console.log('ffprobe version ${versionTag}');`;

  const ffmpegPath = path.join(stagingRoot, 'ffmpeg');
  const ffprobePath = path.join(stagingRoot, 'ffprobe');
  await fs.writeFile(ffmpegPath, ffmpegScript, { mode: 0o755 });
  await fs.writeFile(ffprobePath, ffprobeScript, { mode: 0o755 });

  let chromeRelPath: string;
  if (process.platform === 'darwin' && !useHeadlessShellOnMac) {
    const appDir = path.join(stagingRoot, 'MockChrome.app');
    const macOsDir = path.join(appDir, 'Contents', 'MacOS');
    await fs.mkdir(macOsDir, { recursive: true });
    await fs.writeFile(
      path.join(appDir, 'Contents', 'Info.plist'),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<plist version="1.0"><dict>',
        '<key>CFBundleIdentifier</key><string>org.vibit.mockchrome</string>',
        '<key>CFBundleShortVersionString</key><string>159.0.8154.112</string>',
        '</dict></plist>',
      ].join('\n'),
      'utf8',
    );
    const chromeBin = path.join(macOsDir, 'MockChrome');
    await fs.writeFile(chromeBin, 'console.log("Google Chrome 159.0.8154.112");', {
      mode: 0o755,
    });
    chromeRelPath = 'MockChrome.app/Contents/MacOS/MockChrome';
  } else {
    const shellDir = path.join(stagingRoot, 'chrome-headless-shell-dir');
    await fs.mkdir(shellDir, { recursive: true });
    const chromeBin = path.join(shellDir, 'chrome-headless-shell');
    await fs.writeFile(
      chromeBin,
      'console.log("Google Chrome for Testing 159.0.8154.112");',
      { mode: 0o755 },
    );
    await fs.writeFile(
      path.join(shellDir, 'LICENSE.headless_shell'),
      'BSD 3-Clause License - The Chromium Authors\n',
      'utf8',
    );
    chromeRelPath = 'chrome-headless-shell-dir/chrome-headless-shell';
  }

  return {
    ffmpegPath,
    ffprobePath,
    chromePath: path.join(stagingRoot, chromeRelPath),
    chromeRelPath,
  };
}

async function packTarGz(sourceDir: string, archivePath: string): Promise<string> {
  await execFileAsync('tar', ['-czf', archivePath, '-C', sourceDir, '.']);
  return computeFileSha256(archivePath);
}

describe('DEFAULT_MOTION_TOOLCHAIN_MANIFEST upstream integrity', () => {
  it('declares real non-placeholder 64-char SHA-256 digests and official HTTPS URLs across all 4 platforms', () => {
    const requiredPlatforms = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64'] as const;
    for (const platformKey of requiredPlatforms) {
      const bundle = DEFAULT_MOTION_TOOLCHAIN_MANIFEST.platforms[platformKey];
      expect(bundle, `missing platform ${platformKey}`).toBeDefined();
      expect('components' in bundle! && Array.isArray(bundle.components)).toBe(true);
      if (!bundle || !('components' in bundle) || !bundle.components) continue;

      const ids = bundle.components.map((c) => c.id);
      expect(ids).toEqual(['ffmpeg', 'ffprobe', 'chrome']);

      for (const comp of bundle.components) {
        // Must pass strict 64-char hex non-zero validation (ZERO 0000... placeholders!)
        const normalized = normalizeExpectedSha256(comp.sha256);
        expect(normalized).toMatch(/^[a-f0-9]{64}$/);
        expect(normalized).not.toMatch(/^0{64}$/);

        // Must point to verified official HTTPS upstream channels, NEVER nonexistent releases.vibit.design
        expect(comp.url.startsWith('https://')).toBe(true);
        expect(comp.url).not.toContain('releases.vibit.design');
        expect(
          comp.url.startsWith('https://registry.npmjs.org/') ||
            comp.url.startsWith('https://storage.googleapis.com/chrome-for-testing-public/'),
        ).toBe(true);

        expect(comp.executableRelPath.length).toBeGreaterThan(0);
        expect(comp.sizeBytes).toBeGreaterThan(1_000_000);
        expect(comp.version.length).toBeGreaterThan(0);
        expect(comp.license.length).toBeGreaterThan(0);
        expect(comp.upstreamProjectUrl.startsWith('https://')).toBe(true);
        expect(comp.sourceArchiveUrl.startsWith('https://')).toBe(true);
        expect(comp.attributionNotice.length).toBeGreaterThan(10);
      }
    }
  });
});

describe('ManagedToolchainManager', () => {
  it('rejects tampered SHA-256 downloads & deletes temporary files without extracting', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-tc-tamper-'));
    tempDirs.push(root);

    const bundleSrc = path.join(root, 'bundle-src');
    const archivePath = path.join(root, 'toolchain.tar.gz');
    const bundle = await createMockToolchainStagingBundle(bundleSrc);
    const realSha256 = await packTarGz(bundleSrc, archivePath);

    // Flip the first hex character of the expected SHA-256
    const wrongFirst = realSha256[0] === 'a' ? 'b' : 'a';
    const wrongSha256 = `${wrongFirst}${realSha256.slice(1)}`;

    const platformKey = `${process.platform}-${process.arch}`;
    const manifest: MotionToolchainManifest = {
      schemaVersion: 1,
      version: '9.9.9-test',
      releasedAt: '2026-12-29T00:00:00.000Z',
      platforms: {
        [platformKey]: {
          url: 'https://releases.vibit.test/motion-toolchain.tar.gz',
          sha256: wrongSha256,
          archiveType: 'tar.gz',
          ffmpegRelPath: 'ffmpeg',
          ffprobeRelPath: 'ffprobe',
          chromeRelPath: bundle.chromeRelPath,
          ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
          chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
        },
      },
    };

    const archiveBytes = await fs.readFile(archivePath);
    const homeDir = path.join(root, 'vibit-home');
    const manager = new ManagedToolchainManager({
      homeDir,
      manifest,
      env: { PATH: '' },
      allowSystemFallback: false,
      fetchImpl: async () =>
        new Response(archiveBytes, {
          status: 200,
          headers: { 'content-length': String(archiveBytes.byteLength) },
        }),
    });

    await expect(manager.ensureInstalled()).rejects.toThrow(ToolchainIntegrityError);

    // Ensure zero temporary download or staging files survived inside toolchains/motion
    const toolchainsDir = manager.getToolchainsDir();
    const leftoverEntries = fsSync.existsSync(toolchainsDir)
      ? await fs.readdir(toolchainsDir)
      : [];
    expect(leftoverEntries).toEqual([]);

    // Also verify installFromArchive with deleteArchiveOnMismatch deletes the tampered temp copy
    const tempCopy = path.join(root, 'tampered-copy.tar.gz');
    await fs.copyFile(archivePath, tempCopy);
    await expect(
      manager.installFromArchive(tempCopy, {
        expectedSha256: wrongSha256,
        deleteArchiveOnMismatch: true,
      }),
    ).rejects.toThrow(ToolchainIntegrityError);
    expect(fsSync.existsSync(tempCopy)).toBe(false);
  });

  it('installs verified single-archive bundle, supports VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL, enforces resolution priority, and detects post-install tamper', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-tc-install-'));
    tempDirs.push(root);

    const managedSrc = path.join(root, 'managed-src');
    const envSrc = path.join(root, 'env-src');
    const managedBundle = await createMockToolchainStagingBundle(managedSrc, '7.1-managed');
    const envBundle = await createMockToolchainStagingBundle(envSrc, '6.0-env');

    const archivePath = path.join(root, 'valid-toolchain.tar.gz');
    const validSha256 = await packTarGz(managedSrc, archivePath);
    const archiveBytes = await fs.readFile(archivePath);

    const platformKey = `${process.platform}-${process.arch}`;
    const manifest: MotionToolchainManifest = {
      schemaVersion: 1,
      version: '2026.12.9',
      releasedAt: '2026-12-29T00:00:00.000Z',
      platforms: {
        [platformKey]: {
          url: 'https://releases.vibit.test/valid-toolchain.tar.gz',
          sha256: validSha256,
          archiveType: 'tar.gz',
          ffmpegRelPath: 'ffmpeg',
          ffprobeRelPath: 'ffprobe',
          chromeRelPath: managedBundle.chromeRelPath,
          ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
          chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
        },
      },
    };

    const homeDir = path.join(root, 'vibit-home');

    // Step 1: Before managed install, explicit VIBIT_*_PATH env binaries resolve at priority (2)
    const envManager = new ManagedToolchainManager({
      homeDir,
      manifest,
      env: {
        PATH: '',
        VIBIT_FFMPEG_PATH: envBundle.ffmpegPath,
        VIBIT_FFPROBE_PATH: envBundle.ffprobePath,
        VIBIT_CHROME_PATH: envBundle.chromePath,
      },
      allowSystemFallback: false,
    });

    const envResolved = await envManager.resolveToolchainBinaries();
    expect(envResolved.tierBReady).toBe(true);
    expect(envResolved.sources).toEqual({
      ffmpeg: 'env',
      ffprobe: 'env',
      headlessBrowser: 'env',
    });

    // Step 2: Stream-download & install managed toolchain via VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL
    const progressValues: number[] = [];
    const customManifestUrl = 'https://mirror.vibit.test/toolchain-manifest.json';
    const isolatedManager = new ManagedToolchainManager({
      homeDir,
      env: {
        PATH: '',
        VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL: customManifestUrl,
        VIBIT_FFMPEG_PATH: envBundle.ffmpegPath,
        VIBIT_FFPROBE_PATH: envBundle.ffprobePath,
        VIBIT_CHROME_PATH: envBundle.chromePath,
      },
      allowSystemFallback: false,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === customManifestUrl) {
          return new Response(JSON.stringify(manifest), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(archiveBytes, {
          status: 200,
          headers: { 'content-length': String(archiveBytes.byteLength) },
        });
      },
    });

    const installedStatus = await isolatedManager.ensureInstalled({
      forceManaged: true,
      onProgress: (r) => progressValues.push(r),
    });

    expect(installedStatus.tierBReady).toBe(true);
    expect(installedStatus.state).toBe('ready');
    expect(installedStatus.ffmpeg.version).toBe('7.1-managed');
    expect(installedStatus.ffmpeg.sha256).toHaveLength(64);
    expect(installedStatus.ffmpeg.licenseFile).toBeTruthy();
    expect(progressValues.at(-1)).toBe(1);

    // Managed installation (1) MUST take precedence over explicit VIBIT_*_PATH env (2)
    const postInstallResolved = await isolatedManager.resolveToolchainBinaries();
    expect(postInstallResolved.sources).toEqual({
      ffmpeg: 'managed',
      ffprobe: 'managed',
      headlessBrowser: 'managed',
    });

    // Verify persisted LICENSES/ files in both version folder and toolchains/motion/LICENSES
    const rootLicensesDir = path.join(isolatedManager.getToolchainsDir(), 'LICENSES');
    for (const fileName of [
      'FFMPEG-LICENSE.txt',
      'ffmpeg-buildconf.txt',
      'CHROMIUM-LICENSE.txt',
      'SOURCES.json',
    ]) {
      expect(fsSync.existsSync(path.join(rootLicensesDir, fileName))).toBe(true);
    }

    const doctorReport = await isolatedManager.doctor();
    expect(doctorReport.ok).toBe(true);
    expect(doctorReport.companionVerification.ok).toBe(true);
    expect(doctorReport.runtimeIife.available).toBe(true);

    // Step 3: Tamper with installed managed ffmpeg binary on disk -> receipt SHA-256 check must fail!
    await fs.appendFile(installedStatus.ffmpeg.executablePath!, '\n# tampered\n', 'utf8');
    const noFallbackManager = new ManagedToolchainManager({
      homeDir,
      manifest,
      env: { PATH: '' },
      allowSystemFallback: false,
    });
    const tamperedStatus = await noFallbackManager.getStatus();
    expect(tamperedStatus.tierBReady).toBe(false);
    expect(tamperedStatus.state).toBe('error');
    expect(tamperedStatus.error).toContain('SHA-256 receipt mismatch');
  });

  it('installs multi-component manifest atomically, reuses local cache with 0 network calls, and rolls back aborted or corrupted reinstalls non-destructively', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-tc-multicomp-'));
    tempDirs.push(root);

    const srcAll = path.join(root, 'src-all');
    const mockBins = await createMockToolchainStagingBundle(srcAll, '4.4-multi', true);

    // Pack 3 separate component archives (ffmpeg, ffprobe, chrome-headless-shell)
    const ffDir = path.join(root, 'comp-ff', 'package');
    const fpDir = path.join(root, 'comp-fp', 'package');
    const chDir = path.join(root, 'comp-ch');
    await fs.mkdir(ffDir, { recursive: true });
    await fs.mkdir(fpDir, { recursive: true });
    await fs.mkdir(chDir, { recursive: true });

    await fs.copyFile(mockBins.ffmpegPath, path.join(ffDir, 'ffmpeg'));
    await fs.writeFile(path.join(ffDir, 'package.json'), '{"name":"mock-ffmpeg"}\n');
    await fs.copyFile(mockBins.ffprobePath, path.join(fpDir, 'ffprobe'));
    await fs.writeFile(path.join(fpDir, 'package.json'), '{"name":"mock-ffprobe"}\n');
    await fs.cp(
      path.join(srcAll, 'chrome-headless-shell-dir'),
      path.join(chDir, 'chrome-headless-shell-dir'),
      { recursive: true },
    );

    const ffTgz = path.join(root, 'ffmpeg.tgz');
    const fpTgz = path.join(root, 'ffprobe.tgz');
    const chTgz = path.join(root, 'chrome.tgz');
    const [ffSha, fpSha, chSha] = await Promise.all([
      packTarGz(path.join(root, 'comp-ff'), ffTgz),
      packTarGz(path.join(root, 'comp-fp'), fpTgz),
      packTarGz(chDir, chTgz),
    ]);
    const [ffBytes, fpBytes, chBytes] = await Promise.all([
      fs.readFile(ffTgz),
      fs.readFile(fpTgz),
      fs.readFile(chTgz),
    ]);

    const platformKey = `${process.platform}-${process.arch}`;
    const multiManifest: MotionToolchainManifest = {
      schemaVersion: 1,
      version: '2026.12.1',
      releasedAt: '2026-12-29T00:00:00.000Z',
      platforms: {
        [platformKey]: {
          ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz',
          chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
          ffmpegLicenseName: 'GPL-3.0-or-later',
          components: [
            {
              id: 'ffmpeg',
              url: 'https://registry.npmjs.test/ffmpeg.tgz',
              sha256: ffSha,
              archiveType: 'tar.gz',
              executableRelPath: 'package/ffmpeg',
              sizeBytes: ffBytes.byteLength,
              version: '4.4-multi',
              license: 'GPL-3.0-or-later',
              upstreamProjectUrl: 'https://www.ffmpeg.org/',
              sourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz',
              attributionNotice: 'FFmpeg GPL-3.0-or-later notice',
            },
            {
              id: 'ffprobe',
              url: 'https://registry.npmjs.test/ffprobe.tgz',
              sha256: fpSha,
              archiveType: 'tar.gz',
              executableRelPath: 'package/ffprobe',
              sizeBytes: fpBytes.byteLength,
              version: '4.4-multi',
              license: 'GPL-3.0-or-later',
              upstreamProjectUrl: 'https://www.ffmpeg.org/',
              sourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz',
              attributionNotice: 'FFprobe GPL-3.0-or-later notice',
            },
            {
              id: 'chrome',
              url: 'https://storage.googleapis.test/chrome-headless-shell.tgz',
              sha256: chSha,
              archiveType: 'tar.gz',
              executableRelPath: 'chrome-headless-shell-dir/chrome-headless-shell',
              licenseRelPath: 'chrome-headless-shell-dir/LICENSE.headless_shell',
              sizeBytes: chBytes.byteLength,
              version: '159.0.8154.112',
              license: 'BSD-3-Clause',
              upstreamProjectUrl: 'https://googlechromelabs.github.io/chrome-for-testing/',
              sourceArchiveUrl:
                'https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.112',
              attributionNotice: 'Copyright The Chromium Authors.',
            },
          ],
        },
      },
    };

    const payloadByUrl: Record<string, Buffer> = {
      'https://registry.npmjs.test/ffmpeg.tgz': ffBytes,
      'https://registry.npmjs.test/ffprobe.tgz': fpBytes,
      'https://storage.googleapis.test/chrome-headless-shell.tgz': chBytes,
    };

    const homeDir = path.join(root, 'clean-home');

    // 1. Partial failure on component 2 SHA-256 mismatch leaves toolchainsDir completely clean
    const badSecondManifest: MotionToolchainManifest = {
      ...multiManifest,
      platforms: {
        [platformKey]: {
          ...multiManifest.platforms[platformKey]!,
          components: (
            multiManifest.platforms[platformKey] as Extract<
              MotionToolchainManifest['platforms'][string],
              { components: readonly unknown[] }
            >
          ).components.map((c) =>
            c.id === 'ffprobe'
              ? { ...c, sha256: `${c.sha256[0] === 'a' ? 'b' : 'a'}${c.sha256.slice(1)}` }
              : c,
          ),
        },
      },
    };
    const failingFirstManager = new ManagedToolchainManager({
      homeDir,
      manifest: badSecondManifest,
      env: { PATH: '/usr/bin:/bin' },
      allowSystemFallback: false,
      fetchImpl: async (input) => {
        const buf = payloadByUrl[String(input)];
        return new Response(buf, {
          status: 200,
          headers: { 'content-length': String(buf.byteLength) },
        });
      },
    });
    await expect(failingFirstManager.ensureInstalled()).rejects.toThrow(ToolchainIntegrityError);
    expect(await fs.readdir(failingFirstManager.getToolchainsDir())).toEqual([]);

    // 2. Clean multi-component install succeeds and writes SOURCES.json + bundled license
    let installFetchCount = 0;
    const progressRatios: number[] = [];
    const manager = new ManagedToolchainManager({
      homeDir,
      manifest: multiManifest,
      env: { PATH: '/usr/bin:/bin' },
      allowSystemFallback: false,
      fetchImpl: async (input) => {
        installFetchCount += 1;
        const buf = payloadByUrl[String(input)];
        return new Response(buf, {
          status: 200,
          headers: { 'content-length': String(buf.byteLength) },
        });
      },
    });

    const status = await manager.ensureInstalled({
      onProgress: (r) => progressRatios.push(r),
    });
    expect(installFetchCount).toBe(3);
    expect(status.state).toBe('ready');
    expect(status.tierBReady).toBe(true);
    expect(progressRatios.at(-1)).toBe(1);
    for (let i = 1; i < progressRatios.length; i += 1) {
      expect(progressRatios[i]!).toBeGreaterThanOrEqual(progressRatios[i - 1]!);
    }

    const versionDir = path.join(manager.getToolchainsDir(), '2026.12.1');
    const sourcesJson = JSON.parse(
      await fs.readFile(path.join(versionDir, 'LICENSES', 'SOURCES.json'), 'utf8'),
    );
    expect(sourcesJson.components).toHaveLength(3);
    const chromiumLic = await fs.readFile(
      path.join(versionDir, 'LICENSES', 'CHROMIUM-LICENSE.txt'),
      'utf8',
    );
    expect(chromiumLic).toContain('BSD 3-Clause License - The Chromium Authors');

    // 3. Cache hit on fresh manager makes ZERO network requests
    let cachedFetchCalls = 0;
    const cachedManager = new ManagedToolchainManager({
      homeDir,
      manifest: multiManifest,
      env: { PATH: '/usr/bin:/bin' },
      allowSystemFallback: false,
      fetchImpl: async () => {
        cachedFetchCalls += 1;
        throw new Error('Unexpected network call on cached toolchain');
      },
    });
    const cachedStatus = await cachedManager.getStatus();
    expect(cachedStatus.state).toBe('ready');
    expect(cachedStatus.tierBReady).toBe(true);
    const ensuredCached = await cachedManager.ensureInstalled();
    expect(ensuredCached.state).toBe('ready');
    expect(cachedFetchCalls).toBe(0);

    // 4. Mid-stream AbortSignal cancellation AND bad-SHA reinstall leave existing ready toolchain 100% intact!
    const abortController = new AbortController();
    const abortingReinstallManager = new ManagedToolchainManager({
      homeDir,
      manifest: multiManifest,
      env: { PATH: '/usr/bin:/bin' },
      allowSystemFallback: false,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('ffprobe.tgz')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(fpBytes.subarray(0, 64));
              abortController.abort(new Error('Simulated mid-stream cancel'));
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-length': String(fpBytes.byteLength) },
          });
        }
        const buf = payloadByUrl[url]!;
        return new Response(buf, {
          status: 200,
          headers: { 'content-length': String(buf.byteLength) },
        });
      },
    });

    await expect(
      abortingReinstallManager.ensureInstalled({
        forceManaged: true,
        signal: abortController.signal,
      }),
    ).rejects.toThrow(/Simulated mid-stream cancel|Abort/i);

    await expect(
      failingFirstManager.ensureInstalled({ forceManaged: true }),
    ).rejects.toThrow(ToolchainIntegrityError);

    // Verify zero leftover .staging-* or .part entries and existing 2026.12.1 installation is STILL ready!
    const entriesAfterFailures = (await fs.readdir(manager.getToolchainsDir())).sort();
    expect(entriesAfterFailures).toEqual(['2026.12.1', 'LICENSES']);

    const postAbortStatus = await abortingReinstallManager.getStatus();
    expect(postAbortStatus.state).toBe('ready');
    expect(postAbortStatus.tierBReady).toBe(true);
    expect(postAbortStatus.error).toBeUndefined();
  });

  it('enforces macOS .app bundle / standalone chrome-headless-shell rules and rejects bare Mach-O symlinks outside .app', async () => {
    if (process.platform !== 'darwin') {
      return;
    }
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-macos-bundle-'));
    tempDirs.push(root);

    const bundle = await createMockToolchainStagingBundle(path.join(root, 'real-bundle'));

    // Directory-level .app bundle passes
    const validCheck = await validateMacOsBrowserBundle(bundle.chromePath, 'darwin');
    expect(validCheck.ok).toBe(true);
    expect(validCheck.versionFromPlist).toBe('159.0.8154.112');

    // Standalone chrome-headless-shell binary passes
    const standaloneBundle = await createMockToolchainStagingBundle(
      path.join(root, 'headless-shell-bundle'),
      '7.1',
      true,
    );
    const headlessShellCheck = await validateMacOsBrowserBundle(
      standaloneBundle.chromePath,
      'darwin',
    );
    expect(headlessShellCheck.ok).toBe(true);

    // Directory symlink of the entire .app bundle also passes
    const symlinkedAppDir = path.join(root, 'SymlinkedChrome.app');
    await fs.symlink(path.join(root, 'real-bundle', 'MockChrome.app'), symlinkedAppDir);
    const symlinkAppCheck = await validateMacOsBrowserBundle(
      path.join(symlinkedAppDir, 'Contents', 'MacOS', 'MockChrome'),
      'darwin',
    );
    expect(symlinkAppCheck.ok).toBe(true);

    // Bare file symlink outside .app pointing to Contents/MacOS/MockChrome MUST fail closed (even if named chrome-headless-shell)!
    for (const linkName of ['bare-chrome-link', 'chrome-headless-shell']) {
      const bareMachOSymlink = path.join(root, linkName);
      await fs.symlink(bundle.chromePath, bareMachOSymlink);
      const bareCheck = await validateMacOsBrowserBundle(bareMachOSymlink, 'darwin');
      expect(bareCheck.ok).toBe(false);
      expect(bareCheck.error).toContain('Seatbelt');
    }
  });
});
