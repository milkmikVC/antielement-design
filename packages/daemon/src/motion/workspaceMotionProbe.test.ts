import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { probeWorkspaceMotionProfile } from './workspaceMotionProbe.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-motion-probe-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('workspaceMotionProbe', () => {
  it('returns css-only profile when no workspace is linked or package.json is absent', async () => {
    const emptyRes = await probeWorkspaceMotionProfile([]);
    expect(emptyRes).toEqual({
      workspacePath: null,
      packageJsonFound: false,
      installedPackages: {},
      hasMotion: false,
      hasFramerMotion: false,
      hasGsap: false,
      hasPaperShaders: false,
      hasThree: false,
      hasCssAnimationPlugin: false,
      recommendedHandoffMode: 'css-only',
    });

    const bareDir = await makeTempDir();
    const noPkgRes = await probeWorkspaceMotionProfile([bareDir]);
    expect(noPkgRes).toEqual({
      workspacePath: bareDir,
      packageJsonFound: false,
      installedPackages: {},
      hasMotion: false,
      hasFramerMotion: false,
      hasGsap: false,
      hasPaperShaders: false,
      hasThree: false,
      hasCssAnimationPlugin: false,
      recommendedHandoffMode: 'css-only',
    });
  });

  it('detects Tailwind version and CSS animation plugins without JS motion libs as css-only', async () => {
    const ws = await makeTempDir();
    await fs.writeFile(
      path.join(ws, 'package.json'),
      JSON.stringify({
        name: 'marketing-web',
        dependencies: {
          react: '^19.0.0',
          'tw-animate-css': '^1.2.4',
        },
        devDependencies: {
          tailwindcss: '^4.1.7',
          '@tailwindcss/vite': '^4.1.7',
        },
      }),
      'utf8',
    );

    const profile = await probeWorkspaceMotionProfile([ws]);
    expect(profile).toEqual({
      workspacePath: ws,
      packageJsonFound: true,
      installedPackages: {
        'tw-animate-css': '^1.2.4',
        tailwindcss: '^4.1.7',
        '@tailwindcss/vite': '^4.1.7',
      },
      hasMotion: false,
      hasFramerMotion: false,
      hasGsap: false,
      hasPaperShaders: false,
      hasThree: false,
      hasCssAnimationPlugin: true,
      recommendedHandoffMode: 'css-only',
    });
  });

  it('detects native-motion (motion / framer-motion) and native-gsap workspaces', async () => {
    const motionWs = await makeTempDir();
    await fs.writeFile(
      path.join(motionWs, 'package.json'),
      JSON.stringify({
        dependencies: {
          motion: '^12.6.0',
          'framer-motion': '^11.15.0',
          'tailwindcss-animate': '^1.0.7',
        },
        devDependencies: {
          tailwindcss: '^3.4.17',
        },
      }),
      'utf8',
    );

    const motionProfile = await probeWorkspaceMotionProfile([motionWs]);
    expect(motionProfile.hasMotion).toBe(true);
    expect(motionProfile.hasFramerMotion).toBe(true);
    expect(motionProfile.hasCssAnimationPlugin).toBe(true);
    expect(motionProfile.installedPackages.tailwindcss).toBe('^3.4.17');
    expect(motionProfile.recommendedHandoffMode).toBe('native-motion');

    const gsapWs = await makeTempDir();
    await fs.writeFile(
      path.join(gsapWs, 'package.json'),
      JSON.stringify({
        dependencies: {
          gsap: '^3.12.7',
        },
      }),
      'utf8',
    );
    const gsapProfile = await probeWorkspaceMotionProfile([gsapWs]);
    expect(gsapProfile.hasGsap).toBe(true);
    expect(gsapProfile.hasMotion).toBe(false);
    expect(gsapProfile.recommendedHandoffMode).toBe('native-gsap');
  });

  it('scans monorepo apps/* and packages/* for @paper-design/shaders*, three, motion, and gsap', async () => {
    const monoRoot = await makeTempDir();
    await fs.writeFile(
      path.join(monoRoot, 'package.json'),
      JSON.stringify({
        name: 'acme-monorepo',
        private: true,
        devDependencies: { tailwindcss: '^4.1.0' },
      }),
      'utf8',
    );
    await fs.writeFile(path.join(monoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n', 'utf8');
    await fs.mkdir(path.join(monoRoot, 'apps', 'web'), { recursive: true });
    await fs.writeFile(
      path.join(monoRoot, 'apps', 'web', 'package.json'),
      JSON.stringify({
        name: '@acme/web',
        dependencies: {
          motion: '^15.0.3',
          gsap: '^3.15.1',
          '@paper-design/shaders-react': '^0.0.84',
          three: '^0.160.0',
        },
      }),
      'utf8',
    );

    const profile = await probeWorkspaceMotionProfile([monoRoot]);
    expect(profile.packageJsonFound).toBe(true);
    expect(profile.hasMotion).toBe(true);
    expect(profile.hasGsap).toBe(true);
    expect(profile.hasPaperShaders).toBe(true);
    expect(profile.hasThree).toBe(true);
    expect(profile.installedPackages['@paper-design/shaders-react']).toBe('^0.0.84');
    expect(profile.installedPackages.three).toBe('^0.160.0');
    expect(profile.recommendedHandoffMode).toBe('mixed');
  });
});
