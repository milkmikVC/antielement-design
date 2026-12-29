import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  DaemonWsEvent,
  MotionInspectResult,
  MotionToolchainStatus,
} from '@antielement/shared';
import { WebSocket } from 'ws';
import { startDaemon, type DaemonInstance } from '../server.js';
import type {
  MotionEngineDriver,
  MotionEngineRenderOptions,
  MotionEngineRenderResult,
} from './engineDriver.js';

export interface MotionTestHarness {
  tmpHome: string;
  daemon: DaemonInstance;
  baseUrl: string;
  token: string;
  wsEvents: DaemonWsEvent[];
  setTierBReady: (ready: boolean) => void;
  setRenderImpl: (
    fn: (opts: MotionEngineRenderOptions) => Promise<MotionEngineRenderResult>,
  ) => void;
  cleanup: () => Promise<void>;
}

export async function createMotionTestHarness(): Promise<MotionTestHarness> {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-motion-daemon-test-'));
  let tierBReady = false;

  let renderImpl = async (
    opts: MotionEngineRenderOptions,
  ): Promise<MotionEngineRenderResult> => {
    opts.onProgress?.({ progressRatio: 0.5, renderedFrames: 45, totalFrames: 90 });
    const fakeMp4 = Buffer.from(`FAKE_RENDERED_VIDEO:${opts.format}:${opts.quality}`);
    await fs.mkdir(path.dirname(opts.outputFilePath), { recursive: true });
    await fs.writeFile(opts.outputFilePath, fakeMp4);
    opts.onProgress?.({ progressRatio: 1, renderedFrames: 90, totalFrames: 90 });
    return {
      outputFilePath: opts.outputFilePath,
      outputBytes: fakeMp4.byteLength,
      durationMs: 12,
      renderedFrames: 90,
    };
  };

  const buildStatus = (): MotionToolchainStatus => ({
    tierAReady: true,
    tierBReady,
    state: tierBReady ? 'ready' : 'not-installed',
    toolchainsDir: path.join(tmpHome, 'toolchains', 'motion'),
    companionFilesVerified: true,
    ffmpeg: tierBReady
      ? { installed: true, executablePath: '/mock/ffmpeg', version: '7.1' }
      : { installed: false },
    ffprobe: tierBReady
      ? { installed: true, executablePath: '/mock/ffprobe', version: '7.1' }
      : { installed: false },
    headlessBrowser: tierBReady
      ? { installed: true, executablePath: '/mock/Chrome.app' }
      : { installed: false },
    checkedAt: new Date().toISOString(),
  });

  const driver: MotionEngineDriver = {
    toolchain: {
      async getStatus() {
        return buildStatus();
      },
      async ensureInstalled(opts) {
        opts?.onProgress?.(0.5);
        tierBReady = true;
        opts?.onProgress?.(1);
        return buildStatus();
      },
    },
    async inspectProject(opts): Promise<MotionInspectResult> {
      return {
        ok: true,
        revision: 1,
        issues: [],
        editabilitySummary: {
          directCount: 0,
          splittableCount: 0,
          scriptBoundCount: 0,
        },
        ...(opts.visualSweep
          ? {
              visualSweep: {
                sampledTimesSec: opts.timestamps ?? [0.5, 2.5],
                overflowDetections: [],
              },
            }
          : {}),
      };
    },
    async renderProject(opts) {
      return renderImpl(opts);
    },
  };

  const daemon = await startDaemon({
    port: 0,
    host: '127.0.0.1',
    homeDir: tmpHome,
    motionEngineDriver: driver,
  });

  const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;
  const token = daemon.info.sessionToken ?? '';
  const wsEvents: DaemonWsEvent[] = [];

  const ws = new WebSocket(`ws://${daemon.info.host}:${daemon.info.port}/ws`);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.on('message', (raw) => {
    try {
      wsEvents.push(JSON.parse(String(raw)) as DaemonWsEvent);
    } catch {
      // Ignore malformed messages
    }
  });

  return {
    tmpHome,
    daemon,
    baseUrl,
    token,
    wsEvents,
    setTierBReady: (ready) => {
      tierBReady = ready;
    },
    setRenderImpl: (fn) => {
      renderImpl = fn;
    },
    cleanup: async () => {
      ws.close();
      await daemon.close();
      await fs.rm(tmpHome, { recursive: true, force: true });
    },
  };
}

export async function apiJson<T = Record<string, unknown>>(
  harness: MotionTestHarness,
  method: string,
  pathname: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${harness.baseUrl}${pathname}`, {
    method,
    headers: {
      'X-Antielement-Token': harness.token,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(extraHeaders ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

export function buildTwoSceneGsapFixtureFiles(params?: {
  introDurationSec?: number;
  scene2StartSec?: number;
  includeScene2?: boolean;
  includeScene2Title?: boolean;
}): Record<string, string> {
  const introDur = params?.introDurationSec ?? 5;
  const s2Start = params?.scene2StartSec ?? introDur;
  const includeScene2 = params?.includeScene2 !== false;
  const includeScene2Title = params?.includeScene2Title !== false;
  const totalDur = includeScene2 ? s2Start + 7 : introDur;

  const indexHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Two Scene Launch</title>
    <link rel="stylesheet" href="assets/brand/brand-tokens.css" />
  </head>
  <body>
    <div id="root" data-hf-id="root" data-composition-id="root" data-start="0" data-duration="${totalDur}" data-width="1920" data-height="1080">
      <div id="clip-s1" data-hf-id="clip-s1" data-composition-id="scene-01" data-composition-src="compositions/scene-01.html" data-start="0" data-duration="${introDur}" data-track-index="0" data-width="1920" data-height="1080"></div>
      ${
        includeScene2
          ? `<div id="clip-s2" data-hf-id="clip-s2" data-composition-id="scene-02" data-composition-src="compositions/scene-02.html" data-start="${s2Start}" data-duration="7" data-track-index="0" data-width="1920" data-height="1080"></div>`
          : ''
      }
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = { duration: function () { return ${totalDur}; }, seek: function () {}, pause: function () {} };
      </script>
    </div>
  </body>
</html>`;

  const scene1Html = `<template id="scene-01-tpl">
  <div id="s1-root" data-hf-id="s1-root" data-composition-id="scene-01" data-start="0" data-duration="${introDur}" data-width="1920" data-height="1080">
    <h1 id="s1-title" data-hf-id="s1-title" data-start="0" data-duration="${introDur}" data-track-index="0">Intro Hook</h1>
    <p id="s1-sub" data-hf-id="s1-sub" data-start="0.5" data-duration="4" data-track-index="1">Subtitle</p>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      tl.from("#s1-title", { opacity: 0, y: 40, duration: 0.5 }, 0);
      tl.from("#s1-sub", { opacity: 0, y: 20, duration: 0.4 }, 0.5);
      window.__timelines["scene-01"] = tl;
    </script>
  </div>
</template>`;

  const scene2Html = `<template id="scene-02-tpl">
  <div id="s2-root" data-hf-id="s2-root" data-composition-id="scene-02" data-start="0" data-duration="7" data-width="1920" data-height="1080">
    ${
      includeScene2Title
        ? `<h1 id="s2-title" data-hf-id="hf-s2-title" data-start="1" data-duration="5" data-track-index="0">三秒筛出核心资产</h1>`
        : ''
    }
    <div id="shared-a" data-hf-id="hf-shared-a" data-start="2" data-duration="4" data-track-index="1">Card A</div>
    <div id="shared-b" data-hf-id="hf-shared-b" data-start="2" data-duration="4" data-track-index="2">Card B</div>
    <canvas id="s2-shader" data-hf-id="hf-s2-shader" width="400" height="200" data-start="0" data-duration="7" data-track-index="3"></canvas>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${
        includeScene2Title
          ? `tl.from("#s2-title", { opacity: 0, y: 48, duration: 0.6 }, 1);`
          : ''
      }
      tl.from("#shared-a, #shared-b", { opacity: 0, y: 24, duration: 0.5 }, 2);
      window.__timelines["scene-02"] = tl;
    </script>
  </div>
</template>`;

  const out: Record<string, string> = {
    'index.html': indexHtml,
    'compositions/scene-01.html': scene1Html,
  };
  if (includeScene2) {
    out['compositions/scene-02.html'] = scene2Html;
  }
  return out;
}
