import { spawn, type ChildProcess } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startDaemon, type DaemonInstance } from '@antielement/daemon';
import {
  extractEditModeDefaults,
  getArtifactHtmlPath,
  getArtifactTweaksPath,
  getArtifactVendorDir,
} from '@antielement/shared';
import { buildStaticMotionSettleScript } from './main/staticMotionSettle';
import { DaemonTweakConflictError, createDaemonClient } from './renderer/src/api/daemonClient';
import { buildFullWindowHtml, buildThumbnailHtml } from './renderer/src/lib/singleCanvasRuntime';
import { createArtifactTweaksSession } from './renderer/src/lib/useArtifactTweaksController';
import {
  inlineVendorScriptsForStandaloneHtml,
  invalidateVendorScriptCache,
  resolveVendorScriptsForHtml,
} from './renderer/src/lib/vendorScriptCache';

const tempDirs: string[] = [];
const daemons: DaemonInstance[] = [];
const childProcs: ChildProcess[] = [];
const httpServers: http.Server[] = [];

function findChromiumBinary(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ].filter((p): p is string => Boolean(p));
  return candidates.find((c) => fsSync.existsSync(c)) ?? null;
}

interface HeadlessPageHandle {
  evaluate<T = unknown>(expression: string): Promise<T>;
  close(): Promise<void>;
}

async function serveHtmlAndOpenInChromium(
  chromeBinary: string,
  htmlContent: string,
): Promise<HeadlessPageHandle> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlContent);
  });
  httpServers.push(server);
  const pagePort = await new Promise<number>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('Failed to bind local HTML server'));
    });
  });

  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-chrome-e2e-'));
  tempDirs.push(profileDir);
  const proc = spawn(
    chromeBinary,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  childProcs.push(proc);

  const debugPort = await new Promise<number>((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for Chrome DevTools: ${stderrBuf}`)),
      8000,
    );
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (${code}): ${stderrBuf}`));
    });
  });

  let pageWsUrl = '';
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const targets = (await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) =>
      r.json(),
    )) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const found = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (found?.webSocketDebuggerUrl) {
      pageWsUrl = found.webSocketDebuggerUrl;
      break;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  if (!pageWsUrl) throw new Error('Could not find Chromium page CDP target.');

  const ws = new WebSocket(pageWsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket connection error')), {
      once: true,
    });
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let loadResolve: (() => void) | null = null;
  const loadPromise = new Promise<void>((r) => {
    loadResolve = r;
  });
  ws.addEventListener('message', (ev: MessageEvent) => {
    const msg = JSON.parse(String(ev.data)) as {
      id?: number;
      method?: string;
      result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } };
      error?: { message?: string };
    };
    if (msg.method === 'Page.loadEventFired') {
      loadResolve?.();
      return;
    }
    if (typeof msg.id !== 'number') return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
    else if (msg.result?.exceptionDetails) {
      entry.reject(new Error(msg.result.exceptionDetails.text || 'Runtime exception in Chromium'));
    } else entry.resolve(msg.result?.result?.value);
  });

  const cdpSend = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await cdpSend('Page.enable');
  await cdpSend('Runtime.enable');
  await cdpSend('Page.navigate', { url: `http://127.0.0.1:${pagePort}/` });
  await Promise.race([loadPromise, new Promise<void>((r) => setTimeout(r, 4000))]);

  return {
    async evaluate<T = unknown>(expression: string): Promise<T> {
      return (await cdpSend('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })) as T;
    },
    async close() {
      ws.close();
      proc.kill('SIGKILL');
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

afterEach(async () => {
  invalidateVendorScriptCache();
  for (const proc of childProcs.splice(0)) {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  }
  for (const srv of httpServers.splice(0)) {
    await new Promise<void>((r) => srv.close(() => r()));
  }
  while (daemons.length > 0) await daemons.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Section 5 Motion Architecture End-to-End Verification', () => {
  it('proves 3-layer Tweaks lifecycle (160->240->200->Reset=>200), 409 conflicts, decoupled ae-canvas.js, and zero MCP/detail script bloat', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-motion-daemon-e2e-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ homeDir, port: 0 });
    daemons.push(daemon);
    const client = createDaemonClient(daemon.info);
    await client.createProject({ id: 'motion-e2e', name: 'Motion E2E' });

    const pureCssHtml = `<!doctype html><html><head></head><body>
      <section data-ae-frame="hero" data-title="Hero">
        <div id="card" data-ae-enter>Pure CSS + aeCanvas</div>
      </section>
      <script>
        const TWEAKS = /*EDITMODE-BEGIN*/{"menuDuration": 160, "cardRadius": 8, "legacyGlow": true}/*EDITMODE-END*/;
        window.aeCanvas.onReplay('hero', function () {});
      </script>
    </body></html>`;

    await client.upsertArtifact('motion-e2e', 'pure-bridge', {
      title: 'Pure CSS Bridge Prototype',
      html: pureCssHtml,
    });

    // 1. Decoupled _vendor/ae-canvas.js persisted on disk with zero third-party vendor libs
    const vendorFiles = await fs.readdir(getArtifactVendorDir('motion-e2e', 'pure-bridge', homeDir));
    expect(vendorFiles).toEqual(['ae-canvas.js']);

    const initialDetail = await client.getArtifact('motion-e2e', 'pure-bridge');
    expect(initialDetail.vendorLibs).toEqual([]);
    expect(JSON.stringify(initialDetail)).not.toContain('__aeWaitStaticReady');
    expect(initialDetail.tweakState?.designDefaults).toEqual({
      menuDuration: 160,
      cardRadius: 8,
      legacyGlow: true,
    });

    const standalone = inlineVendorScriptsForStandaloneHtml(initialDetail.html, {});
    expect(standalone).toContain('data-ae-canvas-bridge="1"');
    expect(standalone).toContain('window.aeCanvas');

    // 2. User tunes menuDuration 160 -> 240
    const userTuned = await client.patchArtifactEditMode('motion-e2e', 'pure-bridge', {
      op: 'set',
      edits: { menuDuration: 240 },
      baseUpdatedAt: initialDetail.meta.updatedAt,
      baseDesignDefaults: initialDetail.tweakState?.designDefaults,
      baseUserOverrides: initialDetail.tweakState?.userOverrides,
    });
    expect(userTuned.tweakState.designDefaults.menuDuration).toBe(160);
    expect(userTuned.tweakState.userOverrides).toEqual({ menuDuration: 240 });
    expect(userTuned.tweakState.effectiveValues.menuDuration).toBe(240);

    // 3. Agent redesigns: menuDuration -> 200, cardRadius -> 12, removes legacyGlow
    const redesignedHtml = pureCssHtml.replace(
      /\/\*EDITMODE-BEGIN\*\/[\s\S]*?\/\*EDITMODE-END\*\//,
      '/*EDITMODE-BEGIN*/{"menuDuration": 200, "cardRadius": 12}/*EDITMODE-END*/',
    );
    await client.upsertArtifact('motion-e2e', 'pure-bridge', {
      title: 'Pure CSS Bridge Prototype',
      html: redesignedHtml,
    });

    const afterRedesign = await client.getArtifact('motion-e2e', 'pure-bridge');
    expect(afterRedesign.tweakState?.designDefaults).toEqual({ menuDuration: 200, cardRadius: 12 });
    expect(afterRedesign.tweakState?.userOverrides).toEqual({ menuDuration: 240 });
    expect(afterRedesign.tweakState?.effectiveValues).toEqual({ menuDuration: 240, cardRadius: 12 });
    const diskHtml = await fs.readFile(getArtifactHtmlPath('motion-e2e', 'pure-bridge', homeDir), 'utf8');
    expect(diskHtml).toContain('"menuDuration": 240');
    expect(diskHtml).toContain('"cardRadius": 12');

    // 4. Reset menuDuration -> returns to latest designDefault 200ms (not 160ms!)
    const afterReset = await client.patchArtifactEditMode('motion-e2e', 'pure-bridge', {
      op: 'reset',
      keys: ['menuDuration'],
      baseUpdatedAt: afterRedesign.meta.updatedAt,
      baseDesignDefaults: afterRedesign.tweakState?.designDefaults,
      baseUserOverrides: afterRedesign.tweakState?.userOverrides,
    });
    expect(afterReset.tweakState.userOverrides).toEqual({});
    expect(afterReset.tweakState.effectiveValues).toEqual({ menuDuration: 200, cardRadius: 12 });
    const tweaksOnDisk = JSON.parse(
      await fs.readFile(getArtifactTweaksPath('motion-e2e', 'pure-bridge', homeDir), 'utf8'),
    ) as { designDefaults: Record<string, unknown>; userOverrides: Record<string, unknown> };
    expect(tweaksOnDisk.designDefaults.menuDuration).toBe(200);
    expect(tweaksOnDisk.userOverrides).toEqual({});

    // 5. Concurrent same-key & deleted-key edit triggers 409 TWEAK_CONFLICT
    let caughtConflict: DaemonTweakConflictError | null = null;
    try {
      await client.patchArtifactEditMode('motion-e2e', 'pure-bridge', {
        op: 'set',
        edits: { menuDuration: 320, legacyGlow: false },
        baseUpdatedAt: initialDetail.meta.updatedAt,
        baseDesignDefaults: initialDetail.tweakState?.designDefaults,
        baseUserOverrides: initialDetail.tweakState?.userOverrides,
      });
    } catch (err) {
      if (err instanceof DaemonTweakConflictError) caughtConflict = err;
      else throw err;
    }
    expect(caughtConflict?.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'menuDuration', localValue: 320, remoteDesignDefault: 200, deleted: false }),
        expect.objectContaining({ key: 'legacyGlow', localValue: false, deleted: true }),
      ]),
    );
  });

  const chromeBinary = findChromiumBinary();

  it.skipIf(!chromeBinary)(
    'executes static-output settling and non-destructive Replay in real headless Chromium DOM',
    async () => {
      const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-motion-browser-e2e-'));
      tempDirs.push(homeDir);
      const daemon = await startDaemon({ homeDir, port: 0 });
      daemons.push(daemon);
      const client = createDaemonClient(daemon.info);
      await client.createProject({ id: 'browser-e2e', name: 'Browser E2E' });

      const motionArtifactHtml = `<!doctype html><html><head>
        <script data-ae-lib="motion"></script>
        <style>
          @keyframes heroFadeUp { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0px); } }
          [data-ae-enter] { animation: heroFadeUp 70ms ease-out; }
          #hover-btn { transition: transform 400ms ease; transform: scale(1); }
          #hover-btn.hovered { transform: scale(1.06); }
        </style>
      </head><body>
        <section data-ae-frame="hero" data-title="Hero" data-width="1280" data-height="800">
          <h1 id="hero-heading" data-ae-enter>Realtime Revenue</h1>
          <div id="kpi-counter">0</div>
          <div id="ambient-orb">Orb</div>
          <div id="visible-toast" style="opacity: 1">Saved successfully</div>
          <div id="running-fadeout-banner" style="opacity: 1">Auto-dismiss notice</div>
          <dialog id="closed-modal"><p>Hidden modal</p></dialog>
          <div id="closed-menu" data-state="closed" style="display: none">Hidden dropdown</div>
          <input id="search-box" value="initial" />
          <button id="hover-btn" type="button">Action</button>
        </section>
        <script>
          const TWEAKS = /*EDITMODE-BEGIN*/{"menuDuration": 160}/*EDITMODE-END*/;
          window.__cssStartCount = 0;
          window.__replayCbCount = 0;
          window.__motionLoaded = Boolean(window.Motion && typeof window.Motion.animate === 'function');
          document.getElementById('hero-heading').addEventListener('animationstart', function () {
            window.__cssStartCount += 1;
          });
          window.__orbAnim = document.getElementById('ambient-orb').animate(
            [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
            { duration: 2000, iterations: Infinity }
          );
          window.__dormantExitAnim = document.getElementById('visible-toast').animate(
            [{ opacity: 1 }, { opacity: 0 }],
            { duration: 2000, fill: 'forwards' }
          );
          window.__dormantExitAnim.pause();
          window.__runningExitAnim = document.getElementById('running-fadeout-banner').animate(
            [{ opacity: 1 }, { opacity: 0 }],
            { duration: 60000, fill: 'forwards' }
          );
          const doneCounter = window.aeCanvas.registerPendingTask('kpi-counter');
          setTimeout(function () {
            document.getElementById('kpi-counter').textContent = '88';
            doneCounter();
          }, 110);
          window.aeCanvas.onReplay('hero', function () { window.__replayCbCount += 1; });
        </script>
      </body></html>`;

      await client.upsertArtifact('browser-e2e', 'dashboard', { title: 'Dashboard Motion', html: motionArtifactHtml });
      const detail = await client.getArtifact('browser-e2e', 'dashboard');
      expect(JSON.stringify(detail)).not.toContain('MotionDom');

      const vendorScripts = await resolveVendorScriptsForHtml(client.baseUrl, detail.html, client.sessionToken);
      expect(vendorScripts.motion?.length).toBeGreaterThan(10_000);

      // Part A: Static Output Capture in Real Chromium
      const staticPage = await serveHtmlAndOpenInChromium(
        chromeBinary!,
        buildThumbnailHtml(detail.html, '', { vendorScripts }).html,
      );
      try {
        const settleSummary = await staticPage.evaluate<{ ready: boolean; timedOut: boolean }>(
          buildStaticMotionSettleScript({ readyTimeoutMs: 1200 }),
        );
        const snap = await staticPage.evaluate<{
          context: string | null; motionLoaded: boolean; counterText: string; orbPlayState: string;
          orbCurrentTime: number; toastOpacity: number; runningFadeoutOpacity: number; modalOpen: boolean; menuDisplay: string;
        }>(`({
          context: document.documentElement.getAttribute('data-ae-context'),
          motionLoaded: Boolean(window.__motionLoaded),
          counterText: document.getElementById('kpi-counter').textContent,
          orbPlayState: window.__orbAnim.playState,
          orbCurrentTime: Math.round(Number(window.__orbAnim.currentTime)),
          toastOpacity: Number(getComputedStyle(document.getElementById('visible-toast')).opacity),
          runningFadeoutOpacity: Number(getComputedStyle(document.getElementById('running-fadeout-banner')).opacity),
          modalOpen: Boolean(document.getElementById('closed-modal').open),
          menuDisplay: getComputedStyle(document.getElementById('closed-menu')).display
        })`);

        expect(settleSummary).toMatchObject({ ready: true, timedOut: false });
        expect(snap.context).toBe('static-output');
        expect(snap.motionLoaded).toBe(true);
        expect(snap.counterText).toBe('88');
        expect(snap.orbPlayState).toBe('paused');
        expect(snap.orbCurrentTime).toBe(700); // Exact 35% of 2000ms, never 0%!
        expect(snap.toastOpacity).toBe(1);
        expect(snap.runningFadeoutOpacity).toBeGreaterThan(0.95);
        expect(snap.modalOpen).toBe(false);
        expect(snap.menuDisplay).toBe('none');
      } finally {
        await staticPage.close();
      }

      // Part B: Playing Context & Non-Destructive Replay After CSS Animation Ended (getAnimations().length === 0)
      const playPage = await serveHtmlAndOpenInChromium(
        chromeBinary!,
        buildFullWindowHtml(detail.html, 'hero', '', { vendorScripts, motionContext: 'playing' }),
      );
      try {
        await new Promise((r) => setTimeout(r, 220));
        const before = await playPage.evaluate<{ anims: number; starts: number }>(`({
          anims: document.getElementById('hero-heading').getAnimations().length,
          starts: window.__cssStartCount
        })`);
        expect(before).toEqual({ starts: 1, anims: 0 });

        const after = await playPage.evaluate<{
          starts: number; replays: number; inputVal: string; tweakVar: string; hovered: boolean;
        }>(`(async function () {
          const input = document.getElementById('search-box');
          input.value = 'enterprise-q4';
          window.postMessage({ type: '__studio_apply_tweaks', edits: { menuDuration: 240 } }, '*');
          const btn = document.getElementById('hover-btn');
          btn.classList.add('hovered');
          void getComputedStyle(btn).transform;
          window.postMessage({ type: '__studio_canvas_cmd', cmd: 'replay-frame', frameId: 'hero' }, '*');
          await new Promise(function (r) { setTimeout(r, 60); });
          return {
            starts: window.__cssStartCount,
            replays: window.__replayCbCount,
            inputVal: input.value,
            tweakVar: document.documentElement.style.getPropertyValue('--tweak-menuDuration'),
            hovered: btn.classList.contains('hovered')
          };
        })()`);

        expect(after).toEqual({
          starts: 2,
          replays: 1,
          inputVal: 'enterprise-q4',
          tweakVar: '240',
          hovered: true,
        });
      } finally {
        await playPage.close();
      }
    },
    25_000,
  );

  it('preserves unconflicted tweaks across real Daemon HTTP 409 (accept-remote & keep-local) and guards basic type changes (460 -> "slow")', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-motion-conflict-e2e-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ homeDir, port: 0 });
    daemons.push(daemon);
    const client = createDaemonClient(daemon.info);
    await client.createProject({ id: 'tweaks-e2e', name: 'Tweaks Conflict & Type E2E' });

    const makeHtml = (defaults: Record<string, unknown>) =>
      `<!doctype html><html><body><section data-ae-frame="main"><p>Card</p></section><script>const T = /*EDITMODE-BEGIN*/${JSON.stringify(defaults)}/*EDITMODE-END*/;</script></body></html>`;

    for (const choice of ['accept-remote', 'keep-local'] as const) {
      const artifactId = `card-${choice}`;
      await client.upsertArtifact('tweaks-e2e', artifactId, {
        title: artifactId,
        html: makeHtml({ duration: 160, radius: 8, obsolete: 1 }),
      });

      const initial = await client.getArtifact('tweaks-e2e', artifactId);
      const liveCalls: Array<Record<string, unknown>> = [];
      const session = createArtifactTweaksSession({
        getClient: () => client,
        beginSelfMutation: () => `mut-${choice}`,
        onApplyLiveTweaks: (edits) => liveCalls.push(edits),
        debounceMs: 5,
      });

      session.syncContext({
        projectId: 'tweaks-e2e',
        artifactId,
        artifactDetail: initial,
        artifactLocked: false,
      });

      // Agent concurrently updates duration -> 360, keeps radius -> 8, deletes obsolete
      await client.upsertArtifact('tweaks-e2e', artifactId, {
        title: artifactId,
        html: makeHtml({ duration: 360, radius: 8 }),
      });

      // User edits duration -> 240, radius -> 18, obsolete -> 2 in same debounced batch
      session.setTweaks({ duration: 240 });
      session.setTweaks({ radius: 18, obsolete: 2 });
      await session.flushPendingTweaks();

      expect(session.tweakConflicts.map((c) => c.key).sort()).toEqual(['duration', 'obsolete']);
      expect(session.tweakState?.effectiveValues).toEqual({ duration: 360, radius: 18 });

      session.dismissDeletedConflict('obsolete');
      session.resolveConflict('duration', choice);
      await session.flushPendingTweaks();

      const expectedDuration = choice === 'accept-remote' ? 360 : 240;
      const expectedOverrides =
        choice === 'accept-remote' ? { radius: 18 } : { radius: 18, duration: 240 };

      expect(session.tweakState?.effectiveValues).toEqual({
        duration: expectedDuration,
        radius: 18,
      });
      expect(liveCalls[liveCalls.length - 1]).toEqual({
        duration: expectedDuration,
        radius: 18,
      });

      const diskHtml = await fs.readFile(
        getArtifactHtmlPath('tweaks-e2e', artifactId, homeDir),
        'utf8',
      );
      expect(extractEditModeDefaults(diskHtml)).toEqual({
        duration: expectedDuration,
        radius: 18,
      });

      const diskTweaks = JSON.parse(
        await fs.readFile(getArtifactTweaksPath('tweaks-e2e', artifactId, homeDir), 'utf8'),
      );
      expect(diskTweaks.designDefaults).toEqual({ duration: 360, radius: 8 });
      expect(diskTweaks.userOverrides).toEqual(expectedOverrides);

      const reopened = await client.getArtifact('tweaks-e2e', artifactId);
      expect(reopened.tweakState).toMatchObject({
        designDefaults: { duration: 360, radius: 8 },
        userOverrides: expectedOverrides,
        effectiveValues: { duration: expectedDuration, radius: 18 },
      });

      session.dispose();
    }

    // Basic parameter type change: user overrides duration = 460, Agent changes duration -> "slow"
    await client.upsertArtifact('tweaks-e2e', 'type-change', {
      title: 'Type Change',
      html: makeHtml({ duration: 160, radius: 8 }),
    });
    await client.patchArtifactEditMode('tweaks-e2e', 'type-change', {
      op: 'set',
      edits: { duration: 460 },
    });
    await client.upsertArtifact('tweaks-e2e', 'type-change', {
      title: 'Type Change',
      html: makeHtml({ duration: 'slow', radius: 8 }),
    });

    const afterTypeChange = await client.getArtifact('tweaks-e2e', 'type-change');
    expect(afterTypeChange.tweakState).toMatchObject({
      designDefaults: { duration: 'slow', radius: 8 },
      userOverrides: {},
      incompatibleOverrides: { duration: 460 },
      effectiveValues: { duration: 'slow', radius: 8 },
    });
    const typeHtml = await fs.readFile(
      getArtifactHtmlPath('tweaks-e2e', 'type-change', homeDir),
      'utf8',
    );
    expect(extractEditModeDefaults(typeHtml)).toEqual({ duration: 'slow', radius: 8 });

    // Dismissing incompatible notice clears it on disk via real Daemon HTTP
    const typeSession = createArtifactTweaksSession({
      getClient: () => client,
      beginSelfMutation: () => 'mut-dismiss-incompat',
      onApplyLiveTweaks: () => {},
    });
    typeSession.syncContext({
      projectId: 'tweaks-e2e',
      artifactId: 'type-change',
      artifactDetail: afterTypeChange,
      artifactLocked: false,
    });
    typeSession.dismissIncompatibleOverride('duration');
    await new Promise((r) => setTimeout(r, 30));

    const afterDismiss = await client.getArtifact('tweaks-e2e', 'type-change');
    expect(afterDismiss.tweakState?.incompatibleOverrides).toBeUndefined();
    expect(afterDismiss.tweakState?.effectiveValues).toEqual({ duration: 'slow', radius: 8 });
    typeSession.dispose();
  });

  it('persists A (220/18) and B (320/8) in real HTTP Daemon across delayed first response during cross-artifact switch while preserving 409 version checks', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-motion-switch-e2e-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ homeDir, port: 0 });
    daemons.push(daemon);
    const rawClient = createDaemonClient(daemon.info);
    await rawClient.createProject({ id: 'switch-e2e', name: 'Cross-Artifact Switch E2E' });

    const makeHtml = (defaults: Record<string, unknown>) =>
      `<!doctype html><html><body><section data-ae-frame="main"><p>Motion</p></section><script>const T = /*EDITMODE-BEGIN*/${JSON.stringify(defaults)}/*EDITMODE-END*/;</script></body></html>`;

    await rawClient.upsertArtifact('switch-e2e', 'alpha', {
      title: 'Alpha',
      html: makeHtml({ duration: 160, radius: 8 }),
    });
    await rawClient.upsertArtifact('switch-e2e', 'beta', {
      title: 'Beta',
      html: makeHtml({ duration: 160, radius: 8 }),
    });

    const initialAlpha = await rawClient.getArtifact('switch-e2e', 'alpha');
    const initialBeta = await rawClient.getArtifact('switch-e2e', 'beta');

    let firstPatchWrittenOnServerResolve: (() => void) | null = null;
    const firstPatchWrittenOnServer = new Promise<void>((r) => {
      firstPatchWrittenOnServerResolve = r;
    });
    let releaseFirstResponse: (() => void) | null = null;
    const firstResponseGate = new Promise<void>((r) => {
      releaseFirstResponse = r;
    });
    let patchCallCount = 0;

    const delayedClient: typeof rawClient = {
      ...rawClient,
      async patchArtifactEditMode(targetProj, targetArt, input, opts) {
        patchCallCount += 1;
        const callIndex = patchCallCount;
        const res = await rawClient.patchArtifactEditMode(targetProj, targetArt, input, opts);
        if (callIndex === 1) {
          firstPatchWrittenOnServerResolve?.();
          await firstResponseGate;
        }
        return res;
      },
    };

    const session = createArtifactTweaksSession({
      getClient: () => delayedClient,
      beginSelfMutation: () => `mut-switch-real-${patchCallCount}`,
      onApplyLiveTweaks: () => {},
      debounceMs: 25,
    });

    // 1. Open alpha (160/8), change duration -> 220, wait until real Daemon writes PATCH #1 but hold response
    session.syncContext({
      projectId: 'switch-e2e',
      artifactId: 'alpha',
      artifactDetail: initialAlpha,
      artifactLocked: false,
    });
    session.setTweaks({ duration: 220 });
    await firstPatchWrittenOnServer;
    expect(patchCallCount).toBe(1);

    // 2. Change alpha radius -> 18, verify panel state is 220/18, immediately switch to beta
    session.setTweaks({ radius: 18 });
    expect(session.tweakState?.effectiveValues).toEqual({ duration: 220, radius: 18 });
    session.syncContext({
      projectId: 'switch-e2e',
      artifactId: 'beta',
      artifactDetail: initialBeta,
      artifactLocked: false,
    });

    // 3. Before releasing PATCH #1's response, change beta duration -> 320, then release PATCH #1
    session.setTweaks({ duration: 320 });
    expect(session.tweakState?.effectiveValues).toEqual({ duration: 320, radius: 8 });
    releaseFirstResponse!();

    // Let beta's own debounce timer fire naturally (must NOT have been cancelled by alpha's queued flush!)
    await new Promise((r) => setTimeout(r, 90));
    await session.flushPendingTweaks();

    expect(patchCallCount).toBe(3);

    // 4. Re-read both artifacts from real HTTP Daemon and disk
    const rereadAlpha = await rawClient.getArtifact('switch-e2e', 'alpha');
    const rereadBeta = await rawClient.getArtifact('switch-e2e', 'beta');
    expect(rereadAlpha.tweakState).toMatchObject({
      designDefaults: { duration: 160, radius: 8 },
      userOverrides: { duration: 220, radius: 18 },
      effectiveValues: { duration: 220, radius: 18 },
    });
    expect(rereadBeta.tweakState).toMatchObject({
      designDefaults: { duration: 160, radius: 8 },
      userOverrides: { duration: 320 },
      effectiveValues: { duration: 320, radius: 8 },
    });
    expect(
      extractEditModeDefaults(
        await fs.readFile(getArtifactHtmlPath('switch-e2e', 'alpha', homeDir), 'utf8'),
      ),
    ).toEqual({ duration: 220, radius: 18 });
    expect(
      extractEditModeDefaults(
        await fs.readFile(getArtifactHtmlPath('switch-e2e', 'beta', homeDir), 'utf8'),
      ),
    ).toEqual({ duration: 320, radius: 8 });

    // 5. Also verify real HTTP Daemon 409 version-check continuity on queued patch after switching away
    let conflictWrittenResolve: (() => void) | null = null;
    const conflictWrittenOnServer = new Promise<void>((r) => {
      conflictWrittenResolve = r;
    });
    let releaseConflictResponse: (() => void) | null = null;
    const conflictResponseGate = new Promise<void>((r) => {
      releaseConflictResponse = r;
    });
    let conflictCallCount = 0;

    const delayedConflictClient: typeof rawClient = {
      ...rawClient,
      async patchArtifactEditMode(targetProj, targetArt, input, opts) {
        conflictCallCount += 1;
        const idx = conflictCallCount;
        const res = await rawClient.patchArtifactEditMode(targetProj, targetArt, input, opts);
        if (idx === 1) {
          conflictWrittenResolve?.();
          await conflictResponseGate;
        }
        return res;
      },
    };

    const conflictSession = createArtifactTweaksSession({
      getClient: () => delayedConflictClient,
      beginSelfMutation: () => `mut-switch-409-real-${conflictCallCount}`,
      onApplyLiveTweaks: () => {},
      debounceMs: 25,
    });
    conflictSession.syncContext({
      projectId: 'switch-e2e',
      artifactId: 'alpha',
      artifactDetail: rereadAlpha,
      artifactLocked: false,
    });
    conflictSession.setTweaks({ duration: 260 });
    await conflictWrittenOnServer;

    // User queues radius -> 30 on alpha and switches to beta while Agent concurrently changes alpha radius -> 24
    conflictSession.setTweaks({ radius: 30 });
    conflictSession.syncContext({
      projectId: 'switch-e2e',
      artifactId: 'beta',
      artifactDetail: rereadBeta,
      artifactLocked: false,
    });
    await rawClient.upsertArtifact('switch-e2e', 'alpha', {
      title: 'Alpha',
      html: makeHtml({ duration: 160, radius: 24 }),
    });
    conflictSession.setTweaks({ duration: 340 });
    releaseConflictResponse!();
    await new Promise((r) => setTimeout(r, 90));
    await conflictSession.flushPendingTweaks();

    // Beta still persisted 340/8 cleanly, while alpha's radius=30 hit real HTTP 409
    // (rejecting 30 and preserving Agent's designDefault 24 + prior userOverride 18 + new duration 260)
    const alphaAfter409 = await rawClient.getArtifact('switch-e2e', 'alpha');
    const betaAfter409 = await rawClient.getArtifact('switch-e2e', 'beta');
    expect(alphaAfter409.tweakState).toMatchObject({
      designDefaults: { duration: 160, radius: 24 },
      userOverrides: { duration: 260, radius: 18 },
      effectiveValues: { duration: 260, radius: 18 },
    });
    expect(betaAfter409.tweakState?.effectiveValues).toEqual({ duration: 340, radius: 8 });

    conflictSession.syncContext({
      projectId: 'switch-e2e',
      artifactId: 'alpha',
      artifactDetail: alphaAfter409,
      artifactLocked: false,
    });
    expect(conflictSession.tweakConflicts).toEqual([
      expect.objectContaining({
        key: 'radius',
        localValue: 30,
        remoteDesignDefault: 24,
        remoteEffectiveValue: 18,
      }),
    ]);

    conflictSession.dispose();
    session.dispose();
  });
});
