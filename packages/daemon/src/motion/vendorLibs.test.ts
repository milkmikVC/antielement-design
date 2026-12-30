import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  StoreError,
  VENDOR_LIB_CATALOG,
  getArtifactVendorDir,
  getVendorLibCacheDir,
} from '@antielement/shared';
import { createProject, getArtifact, upsertArtifact } from '../store.js';
import {
  VendorLibInstallError,
  getVendorLibScript,
  installVendorLib,
  listVendorLibs,
  normalizeArtifactMotionHtml,
  syncArtifactVendorFiles,
} from './vendorLibs.js';

const tempDirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-vendor-libs-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function createBrowserSandbox(options?: {
  staticOutput?: boolean;
  posterTimeAttr?: string | null;
}) {
  let nextRafId = 1;
  const rafCallbacks = new Map<number, (t: number) => void>();
  const activeListeners: Array<(active: boolean, meta: Record<string, unknown>) => void> = [];
  let pendingTaskCount = 0;
  let pendingFinishedCount = 0;
  const glUniform1fCalls: Array<{ loc: unknown; value: number }> = [];
  let lastGlContextAttrs: Record<string, unknown> | undefined;
  let drawArraysCount = 0;

  const mockGl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    MEDIUM_FLOAT: 0x8df1,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    COLOR_BUFFER_BIT: 0x4000,
    TRIANGLES: 0x0004,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    NO_ERROR: 0,
    canvas: { width: 800, height: 600 },
    pixelStorei() {},
    getShaderPrecisionFormat: () => ({ precision: 23 }),
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader() {},
    createProgram: () => ({}),
    attachShader() {},
    linkProgram() {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    detachShader() {},
    deleteProgram() {},
    useProgram() {},
    getAttribLocation: () => 0,
    createBuffer: () => ({}),
    bindBuffer() {},
    bufferData() {},
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    getUniformLocation: (_prog: unknown, name: string) => ({ name }),
    uniform1f(loc: unknown, value: number) {
      glUniform1fCalls.push({ loc, value });
    },
    uniform2f() {},
    uniform3f() {},
    uniform4f() {},
    uniform1fv() {},
    uniform2fv() {},
    uniform3fv() {},
    uniform4fv() {},
    uniform1i() {},
    viewport() {},
    clear() {},
    drawArrays() {
      drawArraysCount += 1;
    },
    activeTexture() {},
    createTexture: () => ({}),
    bindTexture() {},
    texParameteri() {},
    texImage2D() {},
    generateMipmap() {},
    deleteTexture() {},
    deleteBuffer() {},
    bindRenderbuffer() {},
    bindFramebuffer() {},
    getParameter: () => 8,
    getExtension: () => ({ loseContext() {} }),
    getError: () => 0,
  };

  function makeMockElement(tag: string) {
    const attrs = new Map<string, string>();
    if (options?.posterTimeAttr !== undefined && options.posterTimeAttr !== null) {
      attrs.set('data-ae-poster-time', options.posterTimeAttr);
    }
    const children: unknown[] = [];
    const el: Record<string, unknown> = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      style: {},
      clientWidth: 800,
      clientHeight: 600,
      width: 800,
      height: 600,
      children,
      ownerDocument: null as unknown,
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      getAttribute(k: string) {
        return attrs.has(k) ? attrs.get(k)! : null;
      },
      hasAttribute(k: string) {
        return attrs.has(k);
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      appendChild(child: Record<string, unknown>) {
        children.push(child);
        if (child && typeof child === 'object') {
          child.parentElement = el;
        }
        return child;
      },
      prepend(child: Record<string, unknown>) {
        children.unshift(child);
        return child;
      },
      removeChild(child: unknown) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
      },
      remove() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
      }),
      getContext(kind: string, glAttrs?: Record<string, unknown>) {
        if (kind === 'webgl2' || kind === 'webgl') {
          lastGlContextAttrs = glAttrs;
          mockGl.canvas = el as unknown as { width: number; height: number };
          return mockGl;
        }
        return null;
      },
    };
    return el;
  }

  const docEl = makeMockElement('html');
  if (options?.staticOutput) {
    (docEl.setAttribute as (k: string, v: string) => void)('data-ae-context', 'static-output');
  }
  const headEl = makeMockElement('head');
  const bodyEl = makeMockElement('body');

  const documentObj: Record<string, unknown> = {
    readyState: 'complete',
    hidden: false,
    documentElement: docEl,
    head: headEl,
    body: bodyEl,
    defaultView: null as unknown,
    createElement(tag: string) {
      const created = makeMockElement(tag);
      created.ownerDocument = documentObj;
      return created;
    },
    createElementNS(_ns: string, tag: string) {
      const created = makeMockElement(tag);
      created.ownerDocument = documentObj;
      return created;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  docEl.ownerDocument = documentObj;
  headEl.ownerDocument = documentObj;
  bodyEl.ownerDocument = documentObj;

  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  class MockIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Symbol,
    RegExp,
    Error,
    TypeError,
    Float32Array,
    Uint8Array,
    Int32Array,
    isFinite,
    parseFloat,
    parseInt,
    isNaN,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    outerWidth: 1440,
    visualViewport: { scale: 1, width: 1440, addEventListener() {}, removeEventListener() {} },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/130.0.0.0' },
    performance: { now: () => 1000 },
    ResizeObserver: MockResizeObserver,
    IntersectionObserver: MockIntersectionObserver,
    HTMLElement: function HTMLElement() {},
    HTMLImageElement: function HTMLImageElement() {},
    SVGElement: function SVGElement() {},
    Element: function Element() {},
    Node: function Node() {},
    CustomEvent: class CustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame(cb: (t: number) => void) {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafCallbacks.delete(id);
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
    document: documentObj,
    aeCanvas: {
      __aeBridgeVersion: 1,
      getContext: () => (options?.staticOutput ? 'static-output' : 'playing'),
      isStaticOutput: () => Boolean(options?.staticOutput),
      prefersReducedMotion: () => false,
      registerPendingTask: () => {
        pendingTaskCount += 1;
        let done = false;
        return () => {
          if (!done) {
            done = true;
            pendingFinishedCount += 1;
          }
        };
      },
      onActiveChange: (_el: unknown, cb: (active: boolean, meta: Record<string, unknown>) => void) => {
        activeListeners.push(cb);
        cb(!options?.staticOutput, {
          context: options?.staticOutput ? 'static-output' : 'playing',
        });
        return () => {
          const idx = activeListeners.indexOf(cb);
          if (idx >= 0) activeListeners.splice(idx, 1);
        };
      },
    },
  };

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  documentObj.defaultView = sandbox;

  return {
    sandbox,
    makeMockElement: (tag: string) => {
      const el = makeMockElement(tag);
      el.ownerDocument = documentObj;
      return el;
    },
    rafCallbacks,
    emitActiveChange(active: boolean) {
      for (const fn of [...activeListeners]) {
        fn(active, { context: active ? 'playing' : 'overview-edit' });
      }
    },
    getStats: () => ({
      pendingTaskCount,
      pendingFinishedCount,
      glUniform1fCalls,
      lastGlContextAttrs,
      drawArraysCount,
      activeListenerCount: activeListeners.length,
    }),
  };
}

describe('vendorLibs Tier 1 offline bundles, decoupled ae-canvas.js, & Tier 2 SHA-256 installer', () => {
  it('executes bundled motion, gsap, and paper-shaders offline with aeCanvas static-output & onActiveChange integration', async () => {
    const [motionBundle, gsapBundle, paperBundle, bridgeBundle] = await Promise.all([
      getVendorLibScript('motion'),
      getVendorLibScript('gsap'),
      getVendorLibScript('paper-shaders'),
      getVendorLibScript('ae-canvas'),
    ]);

    expect(motionBundle.byteLength).toBeGreaterThan(20_000);
    expect(gsapBundle.byteLength).toBeGreaterThan(20_000);
    expect(paperBundle.byteLength).toBeGreaterThan(20_000);
    expect(bridgeBundle.script).toContain('window.aeCanvas');

    // 1. Verify Motion & GSAP execute offline in browser VM
    const liveEnv = createBrowserSandbox({ staticOutput: false });
    vm.runInNewContext(motionBundle.script, liveEnv.sandbox);
    vm.runInNewContext(gsapBundle.script, liveEnv.sandbox);

    const Motion = liveEnv.sandbox.Motion as Record<string, unknown>;
    expect(Motion).toBeDefined();
    expect(typeof Motion.animate).toBe('function');
    expect(typeof Motion.spring).toBe('function');
    expect(typeof Motion.stagger).toBe('function');
    expect(typeof Motion.scroll).toBe('function');
    expect(typeof Motion.inView).toBe('function');
    const staggerFn = (Motion.stagger as (n: number) => (i: number, total: number) => number)(0.05);
    expect(staggerFn(3, 5)).toBeCloseTo(0.15, 5);

    const gsap = liveEnv.sandbox.gsap as {
      version: string;
      to: (target: Record<string, number>, vars: Record<string, unknown>) => void;
      timeline: () => unknown;
    };
    expect(gsap).toBeDefined();
    expect(gsap.version).toBe(VENDOR_LIB_CATALOG.gsap.version);
    const tweenTarget = { value: 0 };
    gsap.to(tweenTarget, { value: 88, duration: 0 });
    expect(tweenTarget.value).toBe(88);
    expect(typeof gsap.timeline).toBe('function');

    // 2. Verify PaperShaders live rAF loop pauses when onActiveChange(false) fires and resumes on true
    const paperEnv = createBrowserSandbox({ staticOutput: false });
    vm.runInNewContext(paperBundle.script, paperEnv.sandbox);
    const PaperShaders = paperEnv.sandbox.PaperShaders as {
      mount: (el: unknown, preset?: string, opts?: Record<string, unknown>) => {
        dispose: () => void;
        setSpeed: (s: number) => void;
      };
      ShaderMount: unknown;
      meshGradientFragmentShader: string;
    };
    expect(PaperShaders).toBeDefined();
    expect(typeof PaperShaders.mount).toBe('function');
    expect(typeof PaperShaders.ShaderMount).toBe('function');
    expect(PaperShaders.meshGradientFragmentShader).toContain('void main');

    const liveContainer = paperEnv.makeMockElement('div');
    const liveMount = PaperShaders.mount(liveContainer, 'mesh-gradient', { speed: 1 });
    expect(paperEnv.rafCallbacks.size).toBeGreaterThan(0);

    // Pausing canvas activity cancels rAF loop immediately
    paperEnv.emitActiveChange(false);
    expect(paperEnv.rafCallbacks.size).toBe(0);

    // Resuming canvas activity restarts rAF loop
    paperEnv.emitActiveChange(true);
    expect(paperEnv.rafCallbacks.size).toBeGreaterThan(0);

    liveMount.dispose();
    expect(paperEnv.getStats().activeListenerCount).toBe(0);

    // 3. Verify PaperShaders in static-output renders single representative poster frame & stops rAF
    const staticEnv = createBrowserSandbox({ staticOutput: true, posterTimeAttr: '2400' });
    vm.runInNewContext(paperBundle.script, staticEnv.sandbox);
    const StaticPS = staticEnv.sandbox.PaperShaders as typeof PaperShaders;
    const staticContainer = staticEnv.makeMockElement('div');
    const staticMount = StaticPS.mount(staticContainer, 'mesh-gradient', { speed: 1.5 });

    // Let microtask resolve pending static task
    await Promise.resolve();
    const stats = staticEnv.getStats();
    expect(stats.lastGlContextAttrs).toMatchObject({ preserveDrawingBuffer: true });
    expect(stats.drawArraysCount).toBeGreaterThanOrEqual(1);
    expect(stats.pendingTaskCount).toBe(1);
    expect(stats.pendingFinishedCount).toBe(1);
    // Representative poster frame u_time === 2.4s (2400ms * 1e-3), NOT 0!
    const timeUniforms = stats.glUniform1fCalls.filter(
      (c) => (c.loc as { name?: string })?.name === 'u_time',
    );
    expect(timeUniforms.some((c) => Math.abs(c.value - 2.4) < 1e-3)).toBe(true);
    // Zero recurring rAF loops even if caller calls setSpeed(2)
    staticMount.setSpeed(2);
    expect(staticEnv.rafCallbacks.size).toBe(0);
    staticMount.dispose();
  });

  it('persists decoupled _vendor/ae-canvas.js when needsAeCanvasBridge is true with zero data-ae-lib, and creates zero _vendor files for plain static HTML', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-bridge', name: 'Bridge Project' }, homeDir);

    // 1. Plain static HTML -> zero _vendor directory or files
    await upsertArtifact(
      'proj-bridge',
      'plain-poster',
      {
        title: 'Plain Poster',
        html: '<!doctype html><html><head><title>Poster</title></head><body><h1>Static</h1></body></html>',
      },
      homeDir,
    );
    await expect(
      fs.access(getArtifactVendorDir('proj-bridge', 'plain-poster', homeDir)),
    ).rejects.toThrow();

    // 2. Pure CSS / vanilla JS motion artifact using [data-ae-enter] and window.aeCanvas (NO data-ae-lib!)
    const pureBridgeHtml = `<!doctype html>
<html>
<head><title>CSS Entrance</title></head>
<body>
  <section data-ae-frame="hero" data-title="Hero" data-width="1440" data-height="900">
    <div class="hero-card" data-ae-enter="1">Pure CSS + aeCanvas</div>
  </section>
  <script>
    window.aeCanvas.onReplay('hero', () => window.aeCanvas.replayCss('#hero'));
  </script>
</body>
</html>`;
    await upsertArtifact('proj-bridge', 'css-only-motion', { html: pureBridgeHtml }, homeDir);

    const detail = await getArtifact('proj-bridge', 'css-only-motion', homeDir);
    expect(detail.vendorLibs).toEqual([]);
    expect(detail.html).toContain(
      '<script data-ae-canvas-bridge="1" src="./_vendor/ae-canvas.js"></script>',
    );

    const vendorDir = getArtifactVendorDir('proj-bridge', 'css-only-motion', homeDir);
    const vendorFiles = (await fs.readdir(vendorDir)).sort();
    expect(vendorFiles).toEqual(['ae-canvas.js']);
    const persistedBridge = await fs.readFile(path.join(vendorDir, 'ae-canvas.js'), 'utf8');
    expect(persistedBridge).toContain('window.aeCanvas');

    // 3. Downgrading artifact to plain static HTML cleans up _vendor completely
    await upsertArtifact(
      'proj-bridge',
      'css-only-motion',
      { html: '<!doctype html><html><head></head><body><p>Now plain</p></body></html>' },
      homeDir,
    );
    await expect(fs.access(vendorDir)).rejects.toThrow();
  });

  it('normalizes data-ae-lib tags, writes Tier 1 scripts + Apache-2.0 / MIT / GSAP notices, and never leaks script code into ArtifactDetail', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-tier1', name: 'Tier 1 Project' }, homeDir);

    const html = `<!doctype html>
<html>
<head>
  <script data-ae-lib="motion" src="https://cdn.example.com/motion.js"></script>
  <script data-ae-lib="paper-shaders"></script>
  <script data-ae-lib="gsap" defer></script>
</head>
<body>
  <section data-ae-frame="stage" data-title="Stage" data-width="1440" data-height="900">
    <div id="shader-bg"></div>
  </section>
</body>
</html>`;

    await upsertArtifact('proj-tier1', 'rich-stage', { html }, homeDir);
    const detail = await getArtifact('proj-tier1', 'rich-stage', homeDir);

    // Bridge tag must be injected in <head> BEFORE the first data-ae-lib script
    const bridgeIdx = detail.html.indexOf('data-ae-canvas-bridge="1"');
    const motionIdx = detail.html.indexOf('data-ae-lib="motion"');
    expect(bridgeIdx).toBeGreaterThan(-1);
    expect(bridgeIdx).toBeLessThan(motionIdx);
    expect(detail.html).toContain('<script data-ae-lib="motion" src="./_vendor/motion.js"></script>');
    expect(detail.html).toContain(
      '<script data-ae-lib="paper-shaders" src="./_vendor/paper-shaders.js"></script>',
    );
    expect(detail.html).toContain('<script data-ae-lib="gsap" src="./_vendor/gsap.js"></script>');
    expect(detail.html).not.toContain('https://cdn.example.com/motion.js');

    // ArtifactDetail.vendorLibs has lightweight metadata ONLY — zero raw script strings!
    expect(detail.vendorLibs).toHaveLength(3);
    expect(detail.vendorLibs?.map((v) => ({ id: v.id, license: v.license, installed: v.installed }))).toEqual([
      { id: 'motion', license: 'MIT', installed: true },
      { id: 'paper-shaders', license: 'Apache-2.0', installed: true },
      { id: 'gsap', license: 'GSAP Standard No-Charge License', installed: true },
    ]);
    const serializedDetail = JSON.stringify(detail);
    expect(serializedDetail.length).toBeLessThan(10_000);
    expect(serializedDetail).not.toContain('AeShaderMount');
    expect(serializedDetail).not.toContain('GreenSockGlobals');

    // Verify _vendor/ files and THIRD_PARTY_NOTICES.txt license accuracy (Apache-2.0 for paper-shaders!)
    const vendorDir = getArtifactVendorDir('proj-tier1', 'rich-stage', homeDir);
    const files = (await fs.readdir(vendorDir)).sort();
    expect(files).toEqual([
      'THIRD_PARTY_NOTICES.txt',
      'ae-canvas.js',
      'gsap.js',
      'motion.js',
      'paper-shaders.js',
    ]);

    const notices = await fs.readFile(path.join(vendorDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
    expect(notices).toContain('Paper Shaders (paper-shaders@0.0.84)');
    expect(notices).toContain('License: Apache-2.0');
    expect(notices).toContain('Apache License');
    expect(notices).toContain('Version 2.0, January 2004');
    expect(notices).toContain('Powered by Paper Shaders:');
    expect(notices).toContain('The MIT License (MIT)');
    expect(notices).toContain('GSAP Standard "No-Charge" License');
  });

  it('verifies exact SHA-256 on Tier 2 three installer, deletes tampered downloads, caches atomically, and backfills target artifacts', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-three', name: 'Three Project' }, homeDir);

    // 1. Artifact declaring data-ae-lib="three" before install does NOT auto-download three.js
    const threeHtml = normalizeArtifactMotionHtml(`<!doctype html>
<html>
<head><script data-ae-lib="three"></script></head>
<body><section data-ae-frame="scene" data-width="1440" data-height="900"><canvas></canvas></section></body>
</html>`);
    await upsertArtifact('proj-three', 'webgl-scene', { html: threeHtml }, homeDir);

    const beforeCatalog = await listVendorLibs(homeDir);
    expect(beforeCatalog.find((l) => l.id === 'three')?.installed).toBe(false);
    await expect(getVendorLibScript('three', homeDir)).rejects.toThrow(StoreError);

    const vendorDir = getArtifactVendorDir('proj-three', 'webgl-scene', homeDir);
    expect(await fs.readdir(vendorDir)).toEqual(['ae-canvas.js']);

    // 2. Tampered download against real VENDOR_LIB_CATALOG.three.sha256 MUST abort & leave zero cached/temp files
    const tamperedFetch: typeof fetch = async () =>
      new Response('window.THREE = { tampered: true };', { status: 200 });

    await expect(
      installVendorLib('three', { homeDir, fetchImpl: tamperedFetch }),
    ).rejects.toMatchObject({
      name: 'VendorLibInstallError',
      statusCode: 502,
      code: 'VENDOR_LIB_CHECKSUM_MISMATCH',
    } satisfies Partial<VendorLibInstallError>);

    const cacheDir = getVendorLibCacheDir('three', VENDOR_LIB_CATALOG.three.version, homeDir);
    const leftoverFiles = await fs.readdir(cacheDir).catch(() => []);
    expect(leftoverFiles).toEqual([]);

    // 3. Multi-CDN fallback (mirror 1 HTTP 503 -> mirror 2 returns SHA-256 verified payload) caches & backfills!
    const validThreeFixture = '/* Three.js r160 fixture */\nwindow.THREE = { REVISION: "160" };\n';
    const fixtureSha256 = crypto.createHash('sha256').update(validThreeFixture, 'utf8').digest('hex');
    let attempt = 0;
    const resilientFetch: typeof fetch = async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(validThreeFixture, { status: 200 });
    };

    const installed = await installVendorLib('three', {
      projectId: 'proj-three',
      artifactId: 'webgl-scene',
      homeDir,
      fetchImpl: resilientFetch,
      expectedSha256Override: fixtureSha256,
    });

    expect(attempt).toBe(2);
    expect(installed.alreadyInstalled).toBe(false);
    expect(installed.lib.installed).toBe(true);
    expect(installed.backfilledArtifacts).toEqual(['webgl-scene']);

    // Cached in global cache dir AND backfilled into artifacts/webgl-scene/_vendor/three.js + MIT notice
    const cachedScript = await fs.readFile(path.join(cacheDir, 'three.js'), 'utf8');
    expect(cachedScript).toBe(validThreeFixture);

    const backfilledFiles = (await fs.readdir(vendorDir)).sort();
    expect(backfilledFiles).toEqual(['THIRD_PARTY_NOTICES.txt', 'ae-canvas.js', 'three.js']);
    expect(await fs.readFile(path.join(vendorDir, 'three.js'), 'utf8')).toBe(validThreeFixture);
    expect(await fs.readFile(path.join(vendorDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8')).toContain(
      'Three.js (three@0.160.0)',
    );
    await syncArtifactVendorFiles('proj-three', 'webgl-scene', threeHtml, homeDir, {
      three: fixtureSha256,
    });
  });
});
