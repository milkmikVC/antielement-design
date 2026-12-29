import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectProject } from './index.js';
import { discoverSystemBrowserCandidates } from './toolchainProbe.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function writeMultiSceneProject(projectDir: string, options: {
  includeRemoteUrl?: boolean;
  includeSharedTween?: boolean;
  includeClippedOverflow?: boolean;
} = {}): Promise<void> {
  await fs.mkdir(path.join(projectDir, 'compositions'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'assets', 'vendor'), { recursive: true });
  await fs.writeFile(
    path.join(projectDir, 'assets', 'vendor', 'timeline-stub.js'),
    'window.__timelines = window.__timelines || {};\n',
    'utf8',
  );

  await fs.writeFile(
    path.join(projectDir, 'motion.vibit.json'),
    JSON.stringify({ schemaVersion: 1, revision: 7 }, null, 2),
    'utf8',
  );

  const remoteTag = options.includeRemoteUrl
    ? '<script src="https://cdn.example.com/external-gsap.min.js"></script>'
    : '';

  const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Test Motion Project</title>
  <script src="assets/vendor/timeline-stub.js"></script>
  ${remoteTag}
  <style>
    html, body { margin: 0; padding: 0; width: 1280px; height: 720px; overflow: hidden; background: #0b0d12; color: #f8fafc; font-family: sans-serif; }
  </style>
</head>
<body>
  <div id="root" data-composition-id="root" data-width="1280" data-height="720" data-start="0" data-duration="4">
    <div id="scene-host-1" data-composition-id="scene-01" data-composition-src="compositions/scene-01.html" data-start="0" data-duration="4"></div>
  </div>
</body>
</html>`;

  const overflowBoxHtml = options.includeClippedOverflow
    ? `<div id="clipped-pill" data-hf-id="clipped-pill" data-start="0" data-duration="4" style="position:absolute;left:40px;top:240px;width:60px;height:28px;overflow:hidden;white-space:nowrap;font-size:24px;">SuperLongOverflowingHeadlineText123456789</div>`
    : '';

  const scriptBody = options.includeSharedTween
    ? `
      const tl = gsap.timeline({ paused: true });
      tl.from("#hero-title", { opacity: 0, y: 20, duration: 0.6 }, 0.2);
      tl.from("#badge-a, #badge-b", { opacity: 0, duration: 0.4 }, 0.5);
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-01"] = tl;
    `
    : `
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-01"] = {
        duration: () => 4,
        totalDuration: () => 4,
        time: () => 0,
        seek: () => {},
        pause: () => {},
      };
    `;

  const sceneHtml = `<template>
  <div id="scene-01-root" data-composition-id="scene-01" data-width="1280" data-height="720" data-start="0" data-duration="4" style="position:relative;width:1280px;height:720px;">
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#38bdf8" /></svg>
    <h1 id="hero-title" data-hf-id="hero-title" data-start="0.2" data-duration="3.6" style="position:absolute;left:40px;top:60px;margin:0;font-size:42px;">Ship Motion Fast</h1>
    <span id="badge-a" data-hf-id="badge-a" data-start="0.5" data-duration="3.0" style="position:absolute;left:40px;top:150px;">Badge A</span>
    <span id="badge-b" data-hf-id="badge-b" data-start="0.5" data-duration="3.0" style="position:absolute;left:180px;top:150px;">Badge B</span>
    ${overflowBoxHtml}
    <script>${scriptBody}</script>
  </div>
</template>`;

  await fs.writeFile(path.join(projectDir, 'index.html'), indexHtml, 'utf8');
  await fs.writeFile(path.join(projectDir, 'compositions', 'scene-01.html'), sceneHtml, 'utf8');
}

describe('inspectProject (realpath symlink normalization, remote scan & layout inspect)', () => {
  it('normalizes symlinked projectDir via realpath (~/.antielement-design -> ~/.vibit migration case) before lintProject', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-inspect-symlink-'));
    tempDirs.push(tmpRoot);

    const realVibitHome = path.join(tmpRoot, '.vibit');
    const legacySymlinkHome = path.join(tmpRoot, '.antielement-design');
    const realArtifactDir = path.join(realVibitHome, 'projects', 'proj_1', 'artifacts', 'art_1');
    await writeMultiSceneProject(realArtifactDir);
    await fs.symlink(realVibitHome, legacySymlinkHome);

    const symlinkedArtifactDir = path.join(
      legacySymlinkHome,
      'projects',
      'proj_1',
      'artifacts',
      'art_1',
    );

    const result = await inspectProject({ projectDir: symlinkedArtifactDir });
    expect(result.revision).toBe(7);
    // Zero false "Explicit lint entry is outside the project directory" errors, and SVG xmlns ignored!
    const outsideErrors = result.issues.filter((i) =>
      i.message.includes('outside the project directory'),
    );
    expect(outsideErrors).toEqual([]);
    const remoteIssues = result.issues.filter((i) => i.code === 'unlocalized_remote_asset');
    expect(remoteIssues).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('flags unlocalized remote http(s):// assets and Level B multi-selector shared tweens', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-inspect-coupling-'));
    tempDirs.push(tmpRoot);

    await writeMultiSceneProject(tmpRoot, {
      includeRemoteUrl: true,
      includeSharedTween: true,
    });

    const result = await inspectProject({ projectDir: tmpRoot });
    expect(
      result.issues.some(
        (i) =>
          i.code === 'unlocalized_remote_asset' &&
          i.message.includes('https://cdn.example.com/external-gsap.min.js'),
      ),
    ).toBe(true);

    expect(result.editabilitySummary.splittableCount).toBeGreaterThanOrEqual(2);
    expect(
      result.issues.some((i) => i.code === 'shared_multi_selector_tween' && i.hfId === 'badge-a'),
    ).toBe(true);
  });

  it('performs headless visualSweep layout overflow detection when Chrome is available (or skips cleanly without browser)', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-inspect-sweep-'));
    tempDirs.push(tmpRoot);

    await writeMultiSceneProject(tmpRoot, { includeClippedOverflow: true });

    const browsers = discoverSystemBrowserCandidates();
    if (browsers.length === 0) {
      const fallbackRes = await inspectProject({
        projectDir: tmpRoot,
        visualSweep: true,
        timestamps: [0.5, 1.5],
        homeDir: path.join(tmpRoot, 'empty-home'),
      });
      expect(
        fallbackRes.issues.some((i) => i.code === 'visual_sweep_skipped_no_browser'),
      ).toBe(true);
      return;
    }

    // Verify both `at` and Daemon/Plugin `timestamps` option parity
    const res = await inspectProject({
      projectDir: tmpRoot,
      visualSweep: true,
      chromePath: browsers[0],
      timestamps: [1.0, 2.0],
    });

    expect(res.visualSweep).toBeDefined();
    expect(res.visualSweep!.sampledTimesSec).toEqual([1.0, 2.0]);
    expect(
      res.visualSweep!.overflowDetections.some((d) => d.hfId === 'clipped-pill'),
    ).toBe(true);
  }, 30_000);
});
