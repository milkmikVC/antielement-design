import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildStandaloneCaptureClientScript,
  deriveCdpBrowserLockKey,
  detectAuthWall,
  findChromeExecutable,
  findMatchingMockRoute,
  redactPasswordInputsInHtml,
  rewriteViewportMediaQueriesToContainer,
} from './capture.js';
import {
  StoreError,
  captureLivePageIntoArtifact,
  captureSnapshotIntoArtifact,
  createProject,
  filterTrustedWorkspaceDirs,
  getArtifact,
  getArtifactLocks,
  getArtifactOutline,
  patchArtifactElement,
  patchArtifactFrame,
  setWorkspaceTrust,
  updateProject,
  upsertArtifact,
  upsertArtifactLocks,
} from './store.js';

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn().catch(() => {});
  }
});

async function startFixtureServer(html: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.url === '/styles.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(`
        :root { --surface-bg: #f5f7f8; --ink: #1c2024; --brand: #339cff; }
        body { margin: 0; background: var(--surface-bg); color: var(--ink); font-family: Inter, sans-serif; }
        .sidebar { position: fixed; left: 0; top: 0; width: 220px; height: 100vh; background: #fff; border-right: 1px solid #e5e7eb; }
        .main { margin-left: 220px; padding: 24px; }
        .card { background: #fff; border-radius: 16px; padding: 20px; border: 1px solid #e5e7eb; }
      `);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/dashboard`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

describe('live page capture + outline inspect + surgical element patch', () => {
  it('captures a running page into locked baseline + editable proposal and patches target element with workspace Tailwind', async () => {
    const chromePath = await findChromeExecutable();
    if (!chromePath) {
      // Skip headless capture test on machines without Chrome/Chromium
      return;
    }

    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-cap-home-'));
    cleanupFns.push(() => fs.rm(tmpHome, { recursive: true, force: true }));

    // Optional Tailwind v4 fixture workspace reusing repo's installed Tailwind v4
    const desktopNodeModules = path.resolve(process.cwd(), 'apps/desktop/node_modules');
    const hasDesktopTw = await fs
      .access(path.join(desktopNodeModules, 'tailwindcss/package.json'))
      .then(() => true)
      .catch(() => false);

    let workspacePath: string | undefined;
    if (hasDesktopTw) {
      const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-cap-ws-'));
      cleanupFns.push(() => fs.rm(wsDir, { recursive: true, force: true }));
      await fs.mkdir(path.join(wsDir, 'src'), { recursive: true });
      await fs.symlink(desktopNodeModules, path.join(wsDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await fs.writeFile(
        path.join(wsDir, 'package.json'),
        JSON.stringify({ name: 'cap-ws', devDependencies: { tailwindcss: '^4.0.0' } }),
      );
      await fs.writeFile(
        path.join(wsDir, 'src/index.css'),
        '@import "tailwindcss";\n@theme { --color-soft-accent: #339CFF; }\n',
      );
      workspacePath = wsDir;
    }

    const fixtureHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Venue Dashboard</title>
  <link rel="stylesheet" href="/styles.css" />
  <style>body { font: 16px/1.5 system-ui } h1 { font-size: 40px }</style>
</head>
<body>
  <div class="session-watermark" style="position:fixed;inset:0;opacity:0.02;pointer-events:none;">SECRET WATERMARK</div>
  <div data-ae-ignore="1" id="ae-picker-stub">SHOULD NOT BE CAPTURED</div>
  <aside class="sidebar" data-testid="left-sidebar">
    <h2>Cues Nav</h2>
    <nav><a href="#">Dashboard</a></nav>
  </aside>
  <main class="main" data-testid="dashboard-main">
    <header data-testid="top-bar">
      <h1>Venue Overview</h1>
      <input id="search-input" type="text" value="" />
    </header>
    <section class="card" data-testid="metrics-slot">
      <h2>Current Metrics</h2>
      <p>Old single metric</p>
      <canvas id="mini-canvas" width="120" height="40"></canvas>
    </section>
  </main>
  <script>
    document.getElementById('search-input').value = 'Shenzhen Museum';
    const ctx = document.getElementById('mini-canvas').getContext('2d');
    ctx.fillStyle = '#339cff';
    ctx.fillRect(0, 10, 100, 20);
  </script>
</body>
</html>`;

    const srv = await startFixtureServer(fixtureHtml);
    cleanupFns.push(srv.close);

    await createProject(
      {
        id: 'cap-proj',
        name: 'Capture Project',
        workspacePath,
      },
      tmpHome,
    );

    const captured = await captureLivePageIntoArtifact(
      'cap-proj',
      'venue-redesign',
      {
        url: srv.url,
        waitMs: 100,
      },
      tmpHome,
    );

    // P1 #3: Untrusted workspace must NOT execute Tailwind compilation until explicitly trusted in Desktop
    if (hasDesktopTw && workspacePath) {
      expect(captured.result.tailwindCompiled).toBe(false);
      expect(captured.result.warnings.some((w) => w.includes('authorize this repository'))).toBe(true);
      await setWorkspaceTrust(workspacePath, true, tmpHome);
    }

    expect(captured.result.baselineFrameId).toBe('baseline');
    expect(captured.result.proposalFrameId).toBe('proposal');
    expect(captured.result.baselineLocked).toBe(true);
    expect(captured.locks.frames).toContain('baseline');
    expect(captured.result.outline.frames.length).toBe(1);
    expect(captured.result.outline.frames[0]?.frameId).toBe('proposal');

    // Verify captured HTML fidelity & sanitization
    const detail = await getArtifact('cap-proj', 'venue-redesign', tmpHome);
    // The 40px heading must inherit a multiplier, not the body's resolved 24px.
    expect(detail.html).toMatch(/<section data-ae-frame="baseline"[^>]*line-height: 1\.5"/);
    expect(detail.html).not.toContain('SECRET WATERMARK');
    expect(detail.html).not.toContain('SHOULD NOT BE CAPTURED');
    expect(detail.html).not.toContain('<script>\n    document.getElementById');
    expect(detail.html).toContain('value="Shenzhen Museum"');
    expect(detail.html).toContain('data:image/png;base64,');
    expect(detail.html).toContain('data-ae-was-fixed="1"');
    expect(detail.html).toContain('data-dc-id="metrics-slot"');

    // Inspect single target element without reading full HTML
    const single = await getArtifactOutline(
      'cap-proj',
      'venue-redesign',
      { frameId: 'proposal', dcId: 'metrics-slot' },
      tmpHome,
    );
    expect(single.element).toBeDefined();
    expect(single.element?.dcId).toBe('metrics-slot');
    expect(single.element?.outerHtml).toContain('Old single metric');

    // Trying to patch locked baseline frame must be rejected with 423 Locked
    await expect(
      patchArtifactElement(
        'cap-proj',
        'venue-redesign',
        'baseline',
        'metrics-slot',
        { mode: 'replace_inner', html: '<p>Illegal edit</p>' },
        tmpHome,
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof StoreError && err.statusCode === 423);

    // Surgically patch proposal's metrics-slot with brand-new Tailwind classes
    const patched = await patchArtifactElement(
      'cap-proj',
      'venue-redesign',
      'proposal',
      'metrics-slot',
      {
        mode: 'replace_inner',
        html: '<div class="grid grid-cols-3 gap-4 bg-soft-accent/10 p-5 rounded-2xl"><h3>Upgraded Charts</h3></div>',
      },
      tmpHome,
    );
    expect(patched.mode).toBe('replace_inner');
    if (hasDesktopTw) {
      expect(patched.tailwindCompiled, `patched.tailwindCssPath=${patched.tailwindCssPath}`).toBe(true);
    }

    const updated = await getArtifact('cap-proj', 'venue-redesign', tmpHome);
    // Proposal updated, baseline preserved 100%, sidebar preserved 100%, new Tailwind compiled
    expect(updated.html).toContain('Upgraded Charts');
    expect(updated.html).toContain('Old single metric'); // still intact inside locked baseline!
    expect(updated.html).toContain('Cues Nav');
    if (hasDesktopTw) {
      expect(updated.html).toContain('.grid-cols-3');
      expect(updated.html).toContain('--color-soft-accent');
    }

    // Query-filtered outline finds matching dcId deeply without dumping unrelated nodes
    const queried = await getArtifactOutline(
      'cap-proj',
      'venue-redesign',
      { frameId: 'proposal', query: 'metrics-slot' },
      tmpHome,
    );
    expect(queried.frames[0]?.nodes.some((n) => JSON.stringify(n).includes('metrics-slot'))).toBe(true);
  }, 30_000);

  it('detects auth walls, matches glob mock routes, and ingests direct browser snapshots', async () => {
    expect(
      detectAuthWall('http://127.0.0.1:39316/venues', {
        finalUrl: 'http://127.0.0.1:39316/login',
        hasPasswordForm: true,
        rootHtml: '<form><input type="password"/></form>',
      }).isAuthWall,
    ).toBe(true);

    expect(
      detectAuthWall('http://127.0.0.1:39316/login', {
        finalUrl: 'http://127.0.0.1:39316/login',
        hasPasswordForm: true,
        rootHtml: '<form><input type="password"/></form>',
      }).isAuthWall,
    ).toBe(false);

    const routes = [
      { urlPattern: '*/api/venues*', method: 'GET', body: { ok: true } },
      { urlPattern: '/api/auth/me', body: { user: 'dev' } },
    ];
    expect(findMatchingMockRoute(routes, 'http://127.0.0.1:29316/api/venues/dashboard', 'GET')).toBe(
      routes[0],
    );
    expect(findMatchingMockRoute(routes, 'http://127.0.0.1:29316/api/venues/dashboard', 'POST')).toBeNull();
    expect(findMatchingMockRoute(routes, 'http://127.0.0.1:29316/api/venues/dashboard', 'OPTIONS')).toBe(
      routes[0],
    );
    expect(findMatchingMockRoute(routes, 'http://127.0.0.1:29316/api/auth/me', 'GET')).toBe(routes[1]);

    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-snap-home-'));
    cleanupFns.push(() => fs.rm(tmpHome, { recursive: true, force: true }));
    await createProject({ id: 'snap-proj', name: 'Snap Project' }, tmpHome);

    const ingested = await captureSnapshotIntoArtifact(
      'snap-proj',
      'from-browser',
      {
        snapshot: {
          pageTitle: 'Live Browser Tab',
          finalUrl: 'http://127.0.0.1:39316/venues',
          viewportWidth: 1440,
          viewportHeight: 900,
          scrollHeight: 1420,
          capturedCss: '.box { color: #111; }',
          rootHtml: '<main data-dc-id="venue-root"><div class="box">Real logged-in tab</div></main>',
        },
      },
      tmpHome,
    );
    expect(ingested.result.baselineLocked).toBe(true);
    expect(ingested.result.proposalFrameId).toBe('proposal');
    const detail = await getArtifact('snap-proj', 'from-browser', tmpHome);
    expect(detail.html).toContain('data-height="1420"');
    expect(detail.html).toContain('Real logged-in tab');
  });

  it('aborts on auth wall by default and succeeds via CDP Fetch mockRoutes without real login', async () => {
    const chromePath = await findChromeExecutable();
    if (!chromePath) return;

    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-mock-home-'));
    cleanupFns.push(() => fs.rm(tmpHome, { recursive: true, force: true }));
    await createProject({ id: 'mock-proj', name: 'Mock Project' }, tmpHome);

    const srv = http.createServer((req, res) => {
      if (req.url === '/api/me' || req.url === '/api/secondary' || req.url === '/api/unmocked-ping') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      if (req.url === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><form><input type="password" /></form></body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>App</title></head><body>
        <div id="app">Loading...</div>
        <script>
          fetch('/api/me').then(r => {
            if (!r.ok) { location.replace('/login'); return null; }
            return r.json();
          }).then(data => {
            if (!data) return;
            fetch('/api/unmocked-ping').catch(() => {});
            // Trigger a delayed secondary fetch (after initial network idle) to verify Fetch stays active through waitForSelector
            setTimeout(() => {
              fetch('/api/secondary').then(r => r.json()).then(sec => {
                document.getElementById('app').innerHTML = '<main data-testid="authed-view"><h1>Welcome ' + data.name + ' · ' + sec.badge + '</h1></main>';
              });
            }, 500);
          });
        </script>
      </body></html>`);
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const addr = srv.address() as AddressInfo;
    cleanupFns.push(
      () =>
        new Promise<void>((resolve) => {
          srv.closeAllConnections?.();
          srv.close(() => resolve());
        }),
    );
    const targetUrl = `http://127.0.0.1:${addr.port}/dashboard`;

    // 1. Without mocks, redirects to /login -> authRequired: true with unmockedApiRequests diagnostics
    const blocked = await captureLivePageIntoArtifact(
      'mock-proj',
      'protected-page',
      { url: targetUrl, waitMs: 250 },
      tmpHome,
    );
    expect(blocked.result.authRequired).toBe(true);
    expect(blocked.manifest).toBeNull();
    expect(
      blocked.result.networkDiagnostics?.unmockedApiRequests?.some((r) => r.url.includes('/api/me')),
    ).toBe(true);

    // 2. With mockRoutes, fulfills both initial /api/me AND delayed /api/secondary during waitForSelector,
    //    and reports /api/unmocked-ping in networkDiagnostics.unmockedApiRequests
    const mocked = await captureLivePageIntoArtifact(
      'mock-proj',
      'protected-page',
      {
        url: targetUrl,
        waitForSelector: '[data-testid="authed-view"]',
        waitMs: 100,
        mockRoutes: [
          { urlPattern: '*/api/me*', body: { name: 'Dev Admin' } },
          { urlPattern: '*/api/secondary*', body: { badge: 'Delayed OK' } },
        ],
      },
      tmpHome,
    );
    expect(mocked.result.authRequired).toBeUndefined();
    expect(mocked.result.mockedRequestCount).toBeGreaterThanOrEqual(2);
    expect(
      mocked.result.networkDiagnostics?.unmockedApiRequests?.some((r) =>
        r.url.includes('/api/unmocked-ping'),
      ),
    ).toBe(true);
    const saved = await getArtifact('mock-proj', 'protected-page', tmpHome);
    expect(saved.html).toContain('Welcome Dev Admin · Delayed OK');
  }, 30_000);

  it('enforces minimal MV3 permissions on packages/browser-extension/manifest.json', async () => {
    const manifestPath = path.resolve(process.cwd(), 'packages/browser-extension/manifest.json');
    const raw = await fs.readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(raw) as {
      manifest_version?: number;
      permissions?: string[];
      host_permissions?: string[];
      background?: { service_worker?: string };
    };
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(['activeTab', 'scripting']);
    expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*']);
    expect(manifest.background?.service_worker).toBe('background.js');

    const builderYml = await fs.readFile(
      path.resolve(process.cwd(), 'apps/desktop/electron-builder.yml'),
      'utf8',
    );
    expect(builderYml).toContain('../../packages/browser-extension');
    expect(builderYml).toContain('to: browser-extension');
  });

  it('enforces lock preservation on repeat capture, project designSystemLocked, password redaction, container queries, and strict element patch validation', async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-reg-home-'));
    cleanupFns.push(() => fs.rm(tmpHome, { recursive: true, force: true }));
    await createProject({ id: 'reg-proj', name: 'Reg Project' }, tmpHome);

    // #3 Password redaction (direct snapshot + HTML defense-in-depth)
    const pwSnap = await captureSnapshotIntoArtifact(
      'reg-proj',
      'pw-check',
      {
        snapshot: {
          pageTitle: 'Form Page',
          finalUrl: 'http://127.0.0.1:3000/settings',
          viewportWidth: 390,
          viewportHeight: 844,
          scrollHeight: 844,
          capturedCss:
            '@media (min-width: 768px) { .desktop-nav { display: flex; } }\n@media print { .no-print { display: none; } }',
          rootHtml:
            '<main data-dc-id="form-root"><input type="password" value="super-secret-123" /><input type="text" value="alice" /></main>',
        },
      },
      tmpHome,
    );
    expect(pwSnap.result.artifactId).toBe('pw-check');
    const pwArt = await getArtifact('reg-proj', 'pw-check', tmpHome);
    expect(pwArt.html).not.toContain('super-secret-123');
    expect(pwArt.html).toContain('value="alice"');
    // #7 Mobile media query rewritten to named @container ae-artboard + container: ae-artboard / inline-size
    expect(pwArt.html).toContain('@container ae-artboard (min-width: 768px)');
    expect(pwArt.html).toContain('@media print');
    expect(pwArt.html).toContain('container: ae-artboard / inline-size');
    expect(redactPasswordInputsInHtml('<input value="abc" type="password">')).not.toContain('abc');
    expect(
      rewriteViewportMediaQueriesToContainer('@media (width >= 48rem) { .x { display: block; } }'),
    ).toContain('@container ae-artboard (width >= 48rem)');

    // #1 Repeat capture with explicit onConflict: 'overwrite' into artifact with locked baseline
    //    must fail 423 even when submitting identical rootHtml with altered CSS/proposal, without mutating HTML/locks
    await patchArtifactElement(
      'reg-proj',
      'pw-check',
      'proposal',
      'form-root',
      { mode: 'replace_inner', html: '<p>Edited proposal copy</p>' },
      tmpHome,
    );
    await upsertArtifactLocks(
      'reg-proj',
      'pw-check',
      {
        frames: ['baseline'],
        elements: [{ frameId: 'proposal', dcId: 'form-root', selector: '[data-dc-id="form-root"]', lockedAt: new Date().toISOString() }],
      },
      tmpHome,
    );
    const beforeHtml = (await getArtifact('reg-proj', 'pw-check', tmpHome)).html;
    expect(beforeHtml).toContain('Edited proposal copy');
    await expect(
      captureSnapshotIntoArtifact(
        'reg-proj',
        'pw-check',
        {
          onConflict: 'overwrite',
          snapshot: {
            pageTitle: 'Form Page',
            finalUrl: 'http://127.0.0.1:3000/settings',
            viewportWidth: 390,
            viewportHeight: 844,
            scrollHeight: 844,
            capturedCss: 'body { color: rgb(255, 0, 0); }',
            rootHtml:
              '<main data-dc-id="form-root"><input type="password" value="super-secret-123" /><input type="text" value="alice" /></main>',
          },
        },
        tmpHome,
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof StoreError && err.statusCode === 423);
    expect((await getArtifact('reg-proj', 'pw-check', tmpHome)).html).toBe(beforeHtml);
    expect((await getArtifactLocks('reg-proj', 'pw-check', tmpHome)).frames).toContain('baseline');

    // #1 Default captureSnapshotIntoArtifact (omitted onConflict) safely uses 'unique' -> allocates pw-check-2 without touching locked pw-check
    expect(buildStandaloneCaptureClientScript('http://127.0.0.1:47821')).toContain(
      "onConflict: opts.onConflict || 'unique'",
    );
    const uniqueSnap = await captureSnapshotIntoArtifact(
      'reg-proj',
      'pw-check',
      {
        snapshot: {
          pageTitle: 'Second Page',
          finalUrl: 'http://127.0.0.1:3000/second',
          viewportWidth: 1440,
          viewportHeight: 900,
          scrollHeight: 900,
          capturedCss: '',
          rootHtml: '<main data-dc-id="second-root">Second</main>',
        },
      },
      tmpHome,
    );
    expect(uniqueSnap.result.artifactId).toBe('pw-check-2');
    expect((await getArtifact('reg-proj', 'pw-check', tmpHome)).html).toBe(beforeHtml);

    // #2 Project-level designSystemLocked blocks patchArtifactElement AND capture overwrite on kind: 'design-system'
    await upsertArtifact(
      'reg-proj',
      'ds-canvas',
      {
        title: 'DS Canvas',
        kind: 'design-system',
        html: '<!doctype html><html><body><section data-ae-frame="main"><h1 data-dc-id="ds-title">Tokens</h1></section></body></html>',
      },
      tmpHome,
    );
    await updateProject('reg-proj', { designSystemLocked: true }, tmpHome);
    await expect(
      patchArtifactElement(
        'reg-proj',
        'ds-canvas',
        'main',
        'ds-title',
        { mode: 'replace_inner', html: 'Hacked' },
        tmpHome,
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof StoreError && err.statusCode === 423);
    await expect(
      captureSnapshotIntoArtifact(
        'reg-proj',
        'ds-canvas',
        {
          onConflict: 'overwrite',
          snapshot: {
            pageTitle: 'Overwrite DS',
            finalUrl: 'http://127.0.0.1:3000/ds',
            viewportWidth: 1440,
            viewportHeight: 900,
            scrollHeight: 900,
            capturedCss: '',
            rootHtml: '<main data-dc-id="x">Overwrite</main>',
          },
        },
        tmpHome,
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof StoreError && err.statusCode === 423);

    // #12 Duplicate data-dc-id returns 409 ambiguity error; #13 replace_outer without html returns 400
    await upsertArtifact(
      'reg-proj',
      'dup-test',
      {
        title: 'Dup Test',
        html: '<!doctype html><html><body><section data-ae-frame="main"><div data-dc-id="dup">A</div><div data-dc-id="dup">B</div><div data-dc-id="single">Solo</div></section></body></html>',
      },
      tmpHome,
    );
    await expect(
      patchArtifactElement(
        'reg-proj',
        'dup-test',
        'main',
        'dup',
        { mode: 'replace_inner', html: 'Edited' },
        tmpHome,
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof StoreError && err.statusCode === 409);
    await expect(
      patchArtifactElement(
        'reg-proj',
        'dup-test',
        'main',
        'single',
        { mode: 'replace_outer', className: 'text-red-500' },
        tmpHome,
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof StoreError && err.statusCode === 400);
    expect((await getArtifact('reg-proj', 'dup-test', tmpHome)).html).toContain('Solo');
  });

  it('isolates headers and localStorage to target origin, redacts live password values, disambiguates data-dc-id, and detects auth walls even when waitForSelector times out', async () => {
    const chromePath = await findChromeExecutable();
    if (!chromePath) return;

    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-sec-home-'));
    cleanupFns.push(() => fs.rm(tmpHome, { recursive: true, force: true }));
    await createProject({ id: 'sec-proj', name: 'Sec Project' }, tmpHome);

    let mainAuthHeader: string | undefined;
    let thirdPartyAuthHeader: string | undefined;
    let thirdPartySawSecretLs = false;

    const thirdPartySrv = http.createServer((req, res) => {
      if (req.url === '/embed') {
        thirdPartyAuthHeader = req.headers.authorization;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body>
          <script>
            if (window.localStorage.getItem('ae_secret_token')) {
              fetch('/leaked-ls');
            }
          </script>
          <p>Third Party Frame</p>
        </body></html>`);
        return;
      }
      if (req.url === '/leaked-ls') {
        thirdPartySawSecretLs = true;
      }
      res.writeHead(204);
      res.end();
    });
    await new Promise<void>((resolve) => thirdPartySrv.listen(0, '127.0.0.1', resolve));
    const tpPort = (thirdPartySrv.address() as AddressInfo).port;
    cleanupFns.push(() => new Promise<void>((resolve) => thirdPartySrv.close(() => resolve())));

    const mainSrv = http.createServer((req, res) => {
      if (req.url === '/app') {
        mainAuthHeader = req.headers.authorization;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Sec App</title></head><body>
          <div data-testid="card" style="width:240px;height:60px;">First Card</div>
          <div data-dc-id="card" style="width:240px;height:60px;">Existing Explicit Card</div>
          <input id="pw-live" type="password" value="init-pw-secret" />
          <iframe src="http://127.0.0.1:${tpPort}/embed" width="200" height="60"></iframe>
          <script>
            document.getElementById('pw-live').value = 'runtime-pw-secret';
          </script>
        </body></html>`);
        return;
      }
      if (req.url === '/protected') {
        res.writeHead(302, { Location: '/login' });
        res.end();
        return;
      }
      if (req.url === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><form><input type="password" /></form></body></html>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mainSrv.listen(0, '127.0.0.1', resolve));
    const mainPort = (mainSrv.address() as AddressInfo).port;
    cleanupFns.push(() => new Promise<void>((resolve) => mainSrv.close(() => resolve())));

    // 1. Origin isolation + password redaction + pre-existing data-dc-id collision prevention
    await captureLivePageIntoArtifact(
      'sec-proj',
      'isolated-app',
      {
        url: `http://127.0.0.1:${mainPort}/app`,
        headers: { Authorization: 'Bearer target-only-token' },
        localStorage: { ae_secret_token: 'target-only-ls' },
        allowAuthPage: true,
        waitMs: 300,
      },
      tmpHome,
    );
    expect(mainAuthHeader).toBe('Bearer target-only-token');
    expect(thirdPartyAuthHeader).toBeUndefined();
    expect(thirdPartySawSecretLs).toBe(false);

    const savedApp = await getArtifact('sec-proj', 'isolated-app', tmpHome);
    expect(savedApp.html).not.toContain('init-pw-secret');
    expect(savedApp.html).not.toContain('runtime-pw-secret');
    // Existing explicit data-dc-id="card" stays unique (first testid node gets "card-2")
    const proposalSlice = savedApp.html.split('data-ae-frame="proposal"')[1] ?? '';
    expect(proposalSlice.match(/data-dc-id="card"/g)?.length).toBe(1);
    expect(proposalSlice).toContain('data-dc-id="card-2"');

    // 2. #14 / R2 #7: selector + waitForSelector on login redirect returns authRequired: true instead of throwing
    const redirected = await captureLivePageIntoArtifact(
      'sec-proj',
      'redirect-app',
      {
        url: `http://127.0.0.1:${mainPort}/protected`,
        selector: '#dashboard-only',
        waitForSelector: '[data-testid="dashboard-only-element"]',
        waitMs: 50,
      },
      tmpHome,
    );
    expect(redirected.result.authRequired).toBe(true);
    expect(redirected.manifest).toBeNull();

    // Missing selector on a normal non-auth page still throws clearly
    await expect(
      captureLivePageIntoArtifact(
        'sec-proj',
        'missing-selector-app',
        {
          url: `http://127.0.0.1:${mainPort}/app`,
          selector: '#definitely-does-not-exist',
          allowAuthPage: true,
          waitMs: 50,
        },
        tmpHome,
      ),
    ).rejects.toThrow(/matched no elements/i);
  }, 45_000);

  it('restores pre-existing localStorage and cookies on cdpUrl (both success and error) and isolates desktop @container ae-artboard from nested narrow containers', async () => {
    const chromePath = await findChromeExecutable();
    if (!chromePath) return;

    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-cdp-restore-home-'));
    const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-cdp-profile-'));
    cleanupFns.push(() => fs.rm(tmpHome, { recursive: true, force: true }));
    cleanupFns.push(() => fs.rm(userDataDir, { recursive: true, force: true }));
    await createProject({ id: 'cdp-proj', name: 'CDP Project' }, tmpHome);

    const srv = http.createServer((req, res) => {
      if (req.url === '/nested-container') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><style>
          .desktop-nav { display: none; }
          @media (min-width: 768px) { .desktop-nav { display: flex; } }
          .narrow-sidebar { width: 280px; container-type: inline-size; }
        </style></head><body>
          <aside class="narrow-sidebar"><nav class="desktop-nav" id="nav-inside-sidebar">Desktop Nav</nav></aside>
        </body></html>`);
        return;
      }
      if (req.url === '/slow-a') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><head><title>Slow A</title></head><body><main id="ok-root">Slow A</main></body></html>');
        }, 350);
        return;
      }
      if (req.url === '/fast-b') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Fast B</title></head><body><main id="ok-root">Fast B</main></body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>CDP App</title></head><body><main id="ok-root">Hello CDP</main></body></html>');
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as AddressInfo).port;
    cleanupFns.push(
      () =>
        new Promise<void>((resolve) => {
          srv.closeAllConnections?.();
          srv.close(() => resolve());
        }),
    );

    // Launch a persistent headless Chrome instance to simulate user's --remote-debugging-port browser
    const proc = spawn(
      chromePath,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    cleanupFns.push(async () => {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    });

    const browserWsUrl = await new Promise<string>((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('CDP launch timeout')), 15_000);
      proc.stderr?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m?.[1]) {
          clearTimeout(timer);
          resolve(m[1].trim());
        }
      });
    });

    const { WebSocket } = await import('ws');
    const cdpCall = async (
      wsUrl: string,
      fn: (send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>) => Promise<void>,
    ) => {
      const ws = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      let seq = 1;
      const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          const p = pending.get(msg.id)!;
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
          else p.resolve(msg.result ?? {});
        }
      });
      const send = (method: string, params: Record<string, unknown> = {}) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const id = seq++;
          pending.set(id, { resolve, reject });
          ws.send(JSON.stringify({ id, method, params }));
        });
      try {
        await fn(send);
      } finally {
        ws.close();
      }
    };

    const pageUrl = `http://127.0.0.1:${port}/app`;
    const hostPort = new URL(browserWsUrl).host;

    const inspectOriginState = async (): Promise<{
      theme: string | null;
      tempKey: string | null;
      tempErrKey: string | null;
      cookies: Array<{ name: string; value: string; path?: string }>;
    }> => {
      let targetId = '';
      let state = {
        theme: null as string | null,
        tempKey: null as string | null,
        tempErrKey: null as string | null,
        cookies: [] as Array<{ name: string; value: string; path?: string }>,
      };
      await cdpCall(browserWsUrl, async (send) => {
        const created = await send('Target.createTarget', { url: 'about:blank' });
        targetId = String(created.targetId);
      });
      try {
        await cdpCall(`ws://${hostPort}/devtools/page/${targetId}`, async (send) => {
          await send('Page.enable');
          await send('Network.enable');
          await send('Page.navigate', { url: pageUrl });
          await new Promise((r) => setTimeout(r, 250));
          const evalRes = await send('Runtime.evaluate', {
            expression: `({
              theme: localStorage.getItem('theme'),
              tempKey: localStorage.getItem('temp_key'),
              tempErrKey: localStorage.getItem('temp_err_key'),
            })`,
            returnByValue: true,
          });
          const val = (evalRes.result as { value?: Record<string, string | null> })?.value ?? {};
          const cResp = await send('Storage.getCookies', {});
          state = {
            theme: val.theme ?? null,
            tempKey: val.tempKey ?? null,
            tempErrKey: val.tempErrKey ?? null,
            cookies: ((cResp.cookies as Array<{ name: string; value: string; path?: string }>) ?? []).map((c) => ({
              name: c.name,
              value: c.value,
              path: c.path,
            })),
          };
        });
      } finally {
        await cdpCall(browserWsUrl, async (send) => {
          await send('Target.closeTarget', { targetId });
        }).catch(() => {});
      }
      return state;
    };

    // Seed pre-existing user localStorage & cookies on BOTH `/` and `/reports` in persistent Chrome
    let seedTargetId = '';
    await cdpCall(browserWsUrl, async (send) => {
      const created = await send('Target.createTarget', { url: 'about:blank' });
      seedTargetId = String(created.targetId);
    });
    await cdpCall(`ws://${hostPort}/devtools/page/${seedTargetId}`, async (send) => {
      await send('Page.enable');
      await send('Network.enable');
      await send('Network.setCookie', { name: 'session_pref', value: 'keep-me', url: pageUrl, path: '/' });
      await send('Network.setCookie', {
        name: 'session_pref',
        value: 'keep-reports-cookie',
        url: `http://127.0.0.1:${port}/reports`,
        path: '/reports',
      });
      await send('Page.navigate', { url: pageUrl });
      await new Promise((r) => setTimeout(r, 250));
      await send('Runtime.evaluate', {
        expression: `localStorage.setItem('theme', 'dark')`,
        returnByValue: true,
      });
    });
    await cdpCall(browserWsUrl, async (send) => {
      await send('Target.closeTarget', { targetId: seedTargetId });
    }).catch(() => {});

    // 1. Success capture via cdpUrl must restore theme='dark', remove temp_key, restore `/` session_pref='keep-me',
    //    remove temp_cookie, AND NEVER delete the same-name cookie on `/reports` (R3 #1)
    await captureLivePageIntoArtifact(
      'cdp-proj',
      'cdp-ok',
      {
        url: pageUrl,
        cdpUrl: browserWsUrl,
        localStorage: { theme: 'light', temp_key: '1' },
        cookies: [
          { name: 'session_pref', value: 'temp-override', url: pageUrl },
          { name: 'temp_cookie', value: 'drop-me', url: pageUrl },
        ],
        waitMs: 50,
      },
      tmpHome,
    );
    const afterSuccess = await inspectOriginState();
    expect(afterSuccess.theme).toBe('dark');
    expect(afterSuccess.tempKey).toBeNull();
    expect(
      afterSuccess.cookies.find((c) => c.name === 'session_pref' && c.path === '/')?.value,
    ).toBe('keep-me');
    expect(
      afterSuccess.cookies.find((c) => c.name === 'session_pref' && c.path === '/reports')?.value,
    ).toBe('keep-reports-cookie');
    expect(afterSuccess.cookies.find((c) => c.name === 'temp_cookie')).toBeUndefined();

    // 1b. R3 #2: Concurrent overlapping cdpUrl captures on the same origin (both completion orders)
    //     must serialize cleanly and leave pre-existing `theme='dark'` untouched after both finish
    await Promise.all([
      captureLivePageIntoArtifact(
        'cdp-proj',
        'cdp-conc-a1',
        {
          url: `http://127.0.0.1:${port}/slow-a`,
          cdpUrl: browserWsUrl,
          localStorage: { theme: 'temp-A' },
          waitMs: 40,
        },
        tmpHome,
      ),
      captureLivePageIntoArtifact(
        'cdp-proj',
        'cdp-conc-b1',
        {
          url: `http://127.0.0.1:${port}/fast-b`,
          cdpUrl: browserWsUrl,
          localStorage: { theme: 'temp-B' },
          waitMs: 40,
        },
        tmpHome,
      ),
    ]);
    expect((await inspectOriginState()).theme).toBe('dark');

    await Promise.all([
      captureLivePageIntoArtifact(
        'cdp-proj',
        'cdp-conc-b2',
        {
          url: `http://127.0.0.1:${port}/fast-b`,
          cdpUrl: browserWsUrl,
          localStorage: { theme: 'temp-B2' },
          waitMs: 40,
        },
        tmpHome,
      ),
      captureLivePageIntoArtifact(
        'cdp-proj',
        'cdp-conc-a2',
        {
          url: `http://127.0.0.1:${port}/slow-a`,
          cdpUrl: browserWsUrl,
          localStorage: { theme: 'temp-A2' },
          waitMs: 40,
        },
        tmpHome,
      ),
    ]);
    expect((await inspectOriginState()).theme).toBe('dark');

    // 1c. R4 #2: Cross-port concurrent cdpUrl captures on the same host (127.0.0.1:port vs 127.0.0.1:portB)
    //     share cookies across ports and MUST serialize cleanly without leaving temp-A or temp-B in Chrome
    const srvB = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Port B</title></head><body><main id="ok-root">Port B</main></body></html>');
    });
    await new Promise<void>((resolve) => srvB.listen(0, '127.0.0.1', resolve));
    const portB = (srvB.address() as AddressInfo).port;
    cleanupFns.push(
      () =>
        new Promise<void>((resolve) => {
          srvB.closeAllConnections?.();
          srvB.close(() => resolve());
        }),
    );

    await Promise.all([
      captureLivePageIntoArtifact(
        'cdp-proj',
        'cdp-xport-a',
        {
          url: `http://127.0.0.1:${port}/slow-a`,
          cdpUrl: browserWsUrl,
          cookies: [{ name: 'session_pref', value: 'temp-A', url: `http://127.0.0.1:${port}/slow-a` }],
          waitMs: 40,
        },
        tmpHome,
      ),
      captureLivePageIntoArtifact(
        'cdp-proj',
        'cdp-xport-b',
        {
          url: `http://127.0.0.1:${portB}/fast-b`,
          cdpUrl: browserWsUrl,
          cookies: [{ name: 'session_pref', value: 'temp-B', url: `http://127.0.0.1:${portB}/fast-b` }],
          waitMs: 40,
        },
        tmpHome,
      ),
    ]);
    const afterCrossPort = await inspectOriginState();
    expect(
      afterCrossPort.cookies.find((c) => c.name === 'session_pref' && c.path === '/')?.value,
    ).toBe('keep-me');
    expect(
      afterCrossPort.cookies.find((c) => c.name === 'session_pref' && c.path === '/reports')?.value,
    ).toBe('keep-reports-cookie');

    // 2. Failed capture via cdpUrl (missing selector) must STILL restore theme='dark' & session_pref='keep-me' and remove temp_err_key
    await expect(
      captureLivePageIntoArtifact(
        'cdp-proj',
        'cdp-fail',
        {
          url: pageUrl,
          cdpUrl: browserWsUrl,
          selector: '#missing-selector-error',
          localStorage: { theme: 'broken', temp_err_key: '2' },
          cookies: [{ name: 'session_pref', value: 'broken-cookie', url: pageUrl }],
          waitMs: 50,
        },
        tmpHome,
      ),
    ).rejects.toThrow(/matched no elements/i);
    const afterFailure = await inspectOriginState();
    expect(afterFailure.theme).toBe('dark');
    expect(afterFailure.tempErrKey).toBeNull();
    expect(
      afterFailure.cookies.find((c) => c.name === 'session_pref' && c.path === '/')?.value,
    ).toBe('keep-me');
    expect(
      afterFailure.cookies.find((c) => c.name === 'session_pref' && c.path === '/reports')?.value,
    ).toBe('keep-reports-cookie');

    // 3. P2 #5: Captured 1200px desktop frame with nested 280px `container-type: inline-size` sidebar
    //    must keep `.desktop-nav` as `display: flex` (evaluated against named `@container ae-artboard`, NOT the 280px sidebar)
    await captureLivePageIntoArtifact(
      'cdp-proj',
      'nested-desktop',
      {
        url: `http://127.0.0.1:${port}/nested-container`,
        cdpUrl: browserWsUrl,
        width: 1200,
        createProposalFrame: false,
        lockBaseline: false,
        waitMs: 50,
      },
      tmpHome,
    );
    const nestedArtifact = await getArtifact('cdp-proj', 'nested-desktop', tmpHome);
    let checkTargetId = '';
    let computedDesktopNav = '';
    let computedMobileNav = '';
    await cdpCall(browserWsUrl, async (send) => {
      const created = await send('Target.createTarget', { url: 'about:blank' });
      checkTargetId = String(created.targetId);
    });
    try {
      await cdpCall(`ws://${hostPort}/devtools/page/${checkTargetId}`, async (send) => {
        await send('Page.enable');
        await send('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const frameTree = await send('Page.getFrameTree');
        const frameId = ((frameTree.frameTree as { frame?: { id?: string } })?.frame?.id) ?? '';
        await send('Page.setDocumentContent', {
          frameId,
          html: nestedArtifact.html,
        });
        await new Promise((r) => setTimeout(r, 100));
        // Constrain the captured frame to its declared 1200px width, then 390px width
        const resDesktop = await send('Runtime.evaluate', {
          expression: `(() => {
            const sec = document.querySelector('[data-ae-frame="baseline"]');
            sec.style.width = '1200px';
            return getComputedStyle(document.getElementById('nav-inside-sidebar')).display;
          })()`,
          returnByValue: true,
        });
        computedDesktopNav = String((resDesktop.result as { value?: string })?.value ?? '');
        const resMobile = await send('Runtime.evaluate', {
          expression: `(() => {
            const sec = document.querySelector('[data-ae-frame="baseline"]');
            sec.style.width = '390px';
            return getComputedStyle(document.getElementById('nav-inside-sidebar')).display;
          })()`,
          returnByValue: true,
        });
        computedMobileNav = String((resMobile.result as { value?: string })?.value ?? '');
      });
    } finally {
      await cdpCall(browserWsUrl, async (send) => {
        await send('Target.closeTarget', { targetId: checkTargetId });
      }).catch(() => {});
    }
    expect(computedDesktopNav).toBe('flex');
    expect(computedMobileNav).toBe('none');

    // 4. R3 #3 & R3 #4: Child workspace revocation overrides parent trust; and editing proposal text
    //    with Tailwind v4 enabled preserves locked baseline's computed letter-spacing (7px), padding-left (17px), and gap (12px)
    const desktopNodeModules = path.resolve(process.cwd(), 'apps/desktop/node_modules');
    const hasDesktopTw = await fs
      .access(path.join(desktopNodeModules, 'tailwindcss/package.json'))
      .then(() => true)
      .catch(() => false);
    if (hasDesktopTw) {
      const parentWs = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-r3-parent-'));
      cleanupFns.push(() => fs.rm(parentWs, { recursive: true, force: true }));
      const childWs = path.join(parentWs, 'apps', 'web');
      await fs.mkdir(path.join(childWs, 'src'), { recursive: true });
      await fs.symlink(desktopNodeModules, path.join(childWs, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await fs.writeFile(
        path.join(childWs, 'package.json'),
        JSON.stringify({ name: 'child-app', devDependencies: { tailwindcss: '^4.0.0' } }),
      );
      await fs.writeFile(
        path.join(childWs, 'src/index.css'),
        '@import "tailwindcss";\n@theme { --color-soft-accent: #339cff; }\n',
      );

      // Trust parent, then explicitly revoke child `apps/web` -> ALL 4 linking modes MUST skip compiling `apps/web` (R4 #1)
      await setWorkspaceTrust(parentWs, true, tmpHome);
      expect(await filterTrustedWorkspaceDirs([childWs], tmpHome)).toEqual([childWs]);
      await setWorkspaceTrust(childWs, false, tmpHome);
      expect(await filterTrustedWorkspaceDirs([childWs], tmpHome)).toEqual([]);
      expect(await filterTrustedWorkspaceDirs([parentWs], tmpHome)).toEqual([parentWs]);

      const snapCss = [
        '/* __AE_SHEET_START__ */',
        '@layer theme{:root{--color-white:#fff;--tracking-hero:7px}}',
        '@layer base{h1.custom-card{padding-left:17px;letter-spacing:var(--tracking-hero)}}',
        '@layer utilities{.flex{display:flex;gap:12px}.gap-4{gap:28px}}',
        '/* __AE_SHEET_END__ */',
      ].join('\n');
      const snapPayload = {
        pageTitle: 'Drift Check',
        finalUrl: 'http://127.0.0.1:3000/drift',
        viewportWidth: 1200,
        viewportHeight: 800,
        scrollHeight: 800,
        capturedCss: snapCss,
        rootHtml:
          '<main data-dc-id="hero-wrap"><h1 data-dc-id="hero-title" class="custom-card flex"><span>Original</span><span>Sub</span></h1><div data-dc-id="gap-box" class="flex gap-4"><span>A</span><span>B</span></div></main>',
      };

      const r4LinkModes: Array<{
        id: string;
        workspacePath?: string;
        workspacePaths?: string[];
        tailwindCssPath?: string;
      }> = [
        { id: 'r4-child-only', workspacePath: childWs },
        { id: 'r4-parent-only', workspacePath: parentWs },
        { id: 'r4-both', workspacePaths: [parentWs, childWs] },
        { id: 'r4-parent-explicit-css', workspacePath: parentWs, tailwindCssPath: 'apps/web/src/index.css' },
      ];
      for (const mode of r4LinkModes) {
        await createProject(
          {
            id: mode.id,
            name: mode.id,
            ...(mode.workspacePath ? { workspacePath: mode.workspacePath } : {}),
            ...(mode.workspacePaths ? { workspacePaths: mode.workspacePaths } : {}),
            ...(mode.tailwindCssPath ? { tailwindCssPath: mode.tailwindCssPath } : {}),
          },
          tmpHome,
        );
        const capRes = await captureSnapshotIntoArtifact(
          mode.id,
          'revoked-check',
          { compileTailwind: true, createProposalFrame: true, lockBaseline: true, snapshot: snapPayload },
          tmpHome,
        );
        expect(capRes.result.tailwindCompiled, `capture mode=${mode.id}`).toBe(false);
        const patchRes = await patchArtifactElement(
          mode.id,
          'revoked-check',
          'proposal',
          'hero-title',
          { mode: 'replace_inner', html: '<span>Revoked Edit</span><span>Sub</span>' },
          tmpHome,
        );
        expect(patchRes.tailwindCompiled, `patch mode=${mode.id}`).toBe(false);
      }

      // Now explicitly trust childWs, capture with compileTailwind: false, then edit ONLY proposal
      // (adding a new Tailwind utility `grid grid-cols-3` too) so workspace Tailwind v4 compiles!
      await setWorkspaceTrust(childWs, true, tmpHome);
      await createProject({ id: 'r3-proj', name: 'R3 Project', workspacePath: childWs }, tmpHome);
      await captureSnapshotIntoArtifact(
        'r3-proj',
        'baseline-drift-check',
        {
          compileTailwind: false,
          createProposalFrame: true,
          lockBaseline: true,
          snapshot: snapPayload,
        },
        tmpHome,
      );
      const trustedPatch = await patchArtifactElement(
        'r3-proj',
        'baseline-drift-check',
        'proposal',
        'hero-title',
        {
          mode: 'replace_inner',
          html: '<span class="grid grid-cols-3 text-soft-accent">Updated Proposal</span><span>Sub</span>',
        },
        tmpHome,
      );
      expect(trustedPatch.tailwindCompiled).toBe(true);

      const afterDriftHtml = (await getArtifact('r3-proj', 'baseline-drift-check', tmpHome)).html;
      let driftTargetId = '';
      let computedCheck = {
        baselineLetterSpacing: '',
        baselinePaddingLeft: '',
        baselineFlexGap: '',
        baselineGap4: '',
        proposalGap4: '',
        proposalNewGridDisplay: '',
      };
      await cdpCall(browserWsUrl, async (send) => {
        const created = await send('Target.createTarget', { url: 'about:blank' });
        driftTargetId = String(created.targetId);
      });
      try {
        await cdpCall(`ws://${hostPort}/devtools/page/${driftTargetId}`, async (send) => {
          await send('Page.enable');
          const frameTree = await send('Page.getFrameTree');
          const frameId = ((frameTree.frameTree as { frame?: { id?: string } })?.frame?.id) ?? '';
          await send('Page.setDocumentContent', { frameId, html: afterDriftHtml });
          await new Promise((r) => setTimeout(r, 100));
          const evalRes = await send('Runtime.evaluate', {
            expression: `(() => {
              const baseH1 = document.querySelector('[data-ae-frame="baseline"] h1.custom-card');
              const baseGap4 = document.querySelector('[data-ae-frame="baseline"] [data-dc-id="gap-box"]');
              const propGap4 = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="gap-box"]');
              const propGrid = document.querySelector('[data-ae-frame="proposal"] .grid-cols-3');
              const csBaseH1 = getComputedStyle(baseH1);
              return {
                baselineLetterSpacing: csBaseH1.letterSpacing,
                baselinePaddingLeft: csBaseH1.paddingLeft,
                baselineFlexGap: csBaseH1.gap,
                baselineGap4: getComputedStyle(baseGap4).gap,
                proposalGap4: getComputedStyle(propGap4).gap,
                proposalNewGridDisplay: getComputedStyle(propGrid).display,
              };
            })()`,
            returnByValue: true,
          });
          computedCheck = ((evalRes.result as { value?: typeof computedCheck })?.value) ?? computedCheck;
        });
      } finally {
        await cdpCall(browserWsUrl, async (send) => {
          await send('Target.closeTarget', { targetId: driftTargetId });
        }).catch(() => {});
      }
      // R3 #4 + R4 #4 + R4 #5: Locked baseline preserves EVERY captured style (7px, 17px, 12px, AND 28px gap-4!)
      expect(computedCheck.baselineLetterSpacing).toBe('7px');
      expect(computedCheck.baselinePaddingLeft).toBe('17px');
      expect(computedCheck.baselineFlexGap).toBe('12px');
      expect(computedCheck.baselineGap4).toBe('28px');
      // Unlocked proposal receives freshly compiled workspace Tailwind (16px gap-4 + newly added grid-cols-3!)
      expect(computedCheck.proposalGap4).toBe('16px');
      expect(computedCheck.proposalNewGridDisplay).toBe('grid');

      // 5. R5 #3: Concurrent cdpUrl captures via `http://localhost:<cdpPort>` vs `http://127.0.0.1:<cdpPort>`
      //    against the SAME Chrome instance MUST serialize through one browser lock key and keep `session_pref='keep-me'`
      const cdpPort = new URL(browserWsUrl).port;
      expect(deriveCdpBrowserLockKey(`ws://localhost:${cdpPort}/devtools/browser/abc-123`)).toBe(
        deriveCdpBrowserLockKey(`ws://127.0.0.1:${cdpPort}/devtools/browser/abc-123`),
      );
      expect(deriveCdpBrowserLockKey(`ws://[::1]:${cdpPort}/custom-cdp`)).toBe(
        deriveCdpBrowserLockKey(`ws://localhost:${cdpPort}/custom-cdp`),
      );
      await Promise.all([
        captureLivePageIntoArtifact(
          'cdp-proj',
          'cdp-alias-localhost',
          {
            url: `http://127.0.0.1:${port}/slow-a`,
            cdpUrl: `http://localhost:${cdpPort}`,
            cookies: [
              { name: 'session_pref', value: 'temp-localhost', url: `http://127.0.0.1:${port}/slow-a` },
            ],
            waitMs: 40,
          },
          tmpHome,
        ),
        captureLivePageIntoArtifact(
          'cdp-proj',
          'cdp-alias-ip',
          {
            url: `http://127.0.0.1:${portB}/fast-b`,
            cdpUrl: `http://127.0.0.1:${cdpPort}`,
            cookies: [
              { name: 'session_pref', value: 'temp-ip', url: `http://127.0.0.1:${portB}/fast-b` },
            ],
            waitMs: 40,
          },
          tmpHome,
        ),
      ]);
      const afterAliasConcurrent = await inspectOriginState();
      expect(
        afterAliasConcurrent.cookies.find((c) => c.name === 'session_pref' && c.path === '/')?.value,
      ).toBe('keep-me');

      // 6. R5 #2: Parent CSS entry importing a revoked subdirectory (`@import "../apps/web/src/theme.css"`)
      //    MUST be blocked both on fresh compile AND on v4 cache hit after later revocation!
      await fs.mkdir(path.join(parentWs, 'src'), { recursive: true });
      await fs.symlink(
        desktopNodeModules,
        path.join(parentWs, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      await fs.writeFile(
        path.join(parentWs, 'package.json'),
        JSON.stringify({ name: 'parent-app', devDependencies: { tailwindcss: '^4.0.0' } }),
      );
      await fs.writeFile(
        path.join(childWs, 'src/theme.css'),
        '@theme { --color-revoked-secret: #ff00aa; }\n',
      );
      await fs.writeFile(
        path.join(parentWs, 'src/index.css'),
        '@import "tailwindcss";\n@import "../apps/web/src/theme.css";\n',
      );

      // Revoke childWs while parentWs stays trusted -> compiling parentWs MUST be skipped (no #ff00aa leak)
      await setWorkspaceTrust(parentWs, true, tmpHome);
      await setWorkspaceTrust(childWs, false, tmpHome);
      await createProject({ id: 'r5-transitive-proj', name: 'R5 Transitive', workspacePath: parentWs }, tmpHome);
      const r5TransitiveHtml =
        '<!doctype html><html><head><meta name="ae-tailwind" content="workspace"></head><body><section data-ae-frame="main"><div class="text-revoked-secret p-4">Hello</div></section></body></html>';
      const blockedTransitive = await upsertArtifact(
        'r5-transitive-proj',
        'blocked-import',
        { html: r5TransitiveHtml, compileTailwind: true },
        tmpHome,
      );
      expect(blockedTransitive.tailwindCompiled).toBe(false);
      expect((await getArtifact('r5-transitive-proj', 'blocked-import', tmpHome)).html).not.toContain(
        '#ff00aa',
      );

      // Now trust childWs -> compiles cleanly and populates v4OutputCache
      await setWorkspaceTrust(childWs, true, tmpHome);
      const allowedTransitive = await upsertArtifact(
        'r5-transitive-proj',
        'allowed-import',
        { html: r5TransitiveHtml, compileTailwind: true },
        tmpHome,
      );
      expect(allowedTransitive.tailwindCompiled).toBe(true);
      expect((await getArtifact('r5-transitive-proj', 'allowed-import', tmpHome)).html).toContain(
        '#ff00aa',
      );

      // Revoke childWs again and re-save IDENTICAL HTML/candidates -> v4OutputCache MUST NOT bypass trust check!
      await setWorkspaceTrust(childWs, false, tmpHome);
      const revokedAfterCache = await upsertArtifact(
        'r5-transitive-proj',
        'revoked-after-cache',
        { html: r5TransitiveHtml, compileTailwind: true },
        tmpHome,
      );
      expect(revokedAfterCache.tailwindCompiled).toBe(false);
      expect((await getArtifact('r5-transitive-proj', 'revoked-after-cache', tmpHome)).html).not.toContain(
        '#ff00aa',
      );

      // Re-trust childWs for R5 #1 and R5 #4 Chrome visual checks
      await setWorkspaceTrust(childWs, true, tmpHome);

      // 7. R5 #1: Locking an edited proposal frame MUST preserve its compiled Tailwind styles
      //    across identical upsertArtifact re-saves AND adding a new sibling frame!
      const proposalEditRes = await patchArtifactElement(
        'r3-proj',
        'baseline-drift-check',
        'proposal',
        'hero-title',
        {
          mode: 'replace_inner',
          html: '<div data-dc-id="r5-grid" class="grid grid-cols-3 p-4 gap-4 bg-red-500"><span>1</span><span>2</span><span>3</span></div>',
        },
        tmpHome,
      );
      expect(proposalEditRes.tailwindCompiled).toBe(true);

      // Lock BOTH baseline and proposal
      await upsertArtifactLocks(
        'r3-proj',
        'baseline-drift-check',
        { frames: ['baseline', 'proposal'], elements: [] },
        tmpHome,
      );

      // Case 7a: Identical upsertArtifact re-save
      const htmlBeforeResave = (await getArtifact('r3-proj', 'baseline-drift-check', tmpHome)).html;
      const resaveRes = await upsertArtifact(
        'r3-proj',
        'baseline-drift-check',
        { html: htmlBeforeResave, compileTailwind: true },
        tmpHome,
      );
      expect(resaveRes.tailwindCompiled).toBe(true);

      // Case 7b: Adding a brand new frame `proposal-2`
      const addFrameRes = await patchArtifactFrame(
        'r3-proj',
        'baseline-drift-check',
        'proposal-2',
        {
          html: '<section data-ae-frame="proposal-2" data-title="Proposal 2"><div data-dc-id="p2-box" class="p-8 bg-blue-500">New Frame</div></section>',
          createIfMissing: true,
          compileTailwind: true,
        },
        tmpHome,
      );
      expect(addFrameRes.tailwindCompiled).toBe(true);
      const lockedProposalHtml = (await getArtifact('r3-proj', 'baseline-drift-check', tmpHome)).html;
      expect(lockedProposalHtml).toContain('data-ae-tailwind-frozen-frame="proposal"');

      let r5TargetId = '';
      let r5FrameCheck = {
        proposalDisplay: '',
        proposalPaddingTop: '',
        proposalGap: '',
        proposalBg: '',
        baselineGap4: '',
        p2PaddingTop: '',
      };
      await cdpCall(browserWsUrl, async (send) => {
        const created = await send('Target.createTarget', { url: 'about:blank' });
        r5TargetId = String(created.targetId);
      });
      try {
        await cdpCall(`ws://${hostPort}/devtools/page/${r5TargetId}`, async (send) => {
          await send('Page.enable');
          const frameTree = await send('Page.getFrameTree');
          const frameId = ((frameTree.frameTree as { frame?: { id?: string } })?.frame?.id) ?? '';
          await send('Page.setDocumentContent', { frameId, html: lockedProposalHtml });
          await new Promise((r) => setTimeout(r, 100));
          const evalRes = await send('Runtime.evaluate', {
            expression: `(() => {
              const grid = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r5-grid"]');
              const baseGap = document.querySelector('[data-ae-frame="baseline"] [data-dc-id="gap-box"]');
              const p2Box = document.querySelector('[data-ae-frame="proposal-2"] [data-dc-id="p2-box"]');
              const csGrid = getComputedStyle(grid);
              return {
                proposalDisplay: csGrid.display,
                proposalPaddingTop: csGrid.paddingTop,
                proposalGap: csGrid.gap,
                proposalBg: csGrid.backgroundColor,
                baselineGap4: getComputedStyle(baseGap).gap,
                p2PaddingTop: getComputedStyle(p2Box).paddingTop,
              };
            })()`,
            returnByValue: true,
          });
          r5FrameCheck =
            (evalRes.result as { value?: typeof r5FrameCheck })?.value ?? r5FrameCheck;
        });
      } finally {
        await cdpCall(browserWsUrl, async (send) => {
          await send('Target.closeTarget', { targetId: r5TargetId });
        }).catch(() => {});
      }
      expect(r5FrameCheck.proposalDisplay).toBe('grid');
      expect(r5FrameCheck.proposalPaddingTop).toBe('16px');
      expect(r5FrameCheck.proposalGap).toBe('16px');
      expect(r5FrameCheck.proposalBg).not.toBe('rgba(0, 0, 0, 0)');
      expect(r5FrameCheck.baselineGap4).toBe('28px');
      expect(r5FrameCheck.p2PaddingTop).toBe('32px');

      // Unlock `proposal` and edit it -> frozen style tag for `proposal` is cleanly removed
      await upsertArtifactLocks(
        'r3-proj',
        'baseline-drift-check',
        { frames: ['baseline'], elements: [] },
        tmpHome,
      );
      await patchArtifactElement(
        'r3-proj',
        'baseline-drift-check',
        'proposal',
        'hero-title',
        {
          mode: 'replace_inner',
          html: '<div data-dc-id="r5-grid" class="grid grid-cols-2 p-6 gap-4 bg-red-500"><span>1</span><span>2</span></div>',
        },
        tmpHome,
      );
      const afterUnlockHtml = (await getArtifact('r3-proj', 'baseline-drift-check', tmpHome)).html;
      expect(afterUnlockHtml).not.toContain('data-ae-tailwind-frozen-frame="proposal"');

      // 8. R5 #4: Locking an element inside an editable frame MUST protect both direct utility rules
      //    (`.gap-4 { gap: 28px }`) AND inherited `:root` CSS variables (`--spacing: 7px` -> `p-4` = 28px)
      //    when editing a sibling heading!
      const elLockCss = [
        '/* __AE_SHEET_START__ */',
        '@layer theme{:root{--spacing:7px}}',
        '@layer utilities{.flex{display:flex}.gap-4{gap:28px}.p-4{padding:calc(var(--spacing) * 4)}}',
        '/* __AE_SHEET_END__ */',
      ].join('\n');
      await captureSnapshotIntoArtifact(
        'r3-proj',
        'el-lock-drift-check',
        {
          compileTailwind: false,
          createProposalFrame: true,
          lockBaseline: true,
          snapshot: {
            pageTitle: 'Element Lock Drift',
            finalUrl: 'http://127.0.0.1:3000/el-lock',
            viewportWidth: 1200,
            viewportHeight: 800,
            scrollHeight: 800,
            capturedCss: elLockCss,
            rootHtml:
              '<main data-dc-id="board"><h1 data-dc-id="sibling-title" class="p-4">Old Heading</h1><div data-dc-id="locked-grid" class="flex gap-4 p-4"><span>Item 1</span><span>Item 2</span></div></main>',
          },
        },
        tmpHome,
      );
      await upsertArtifactLocks(
        'r3-proj',
        'el-lock-drift-check',
        {
          frames: ['baseline'],
          elements: [
            {
              frameId: 'proposal',
              dcId: 'locked-grid',
              selector: '[data-dc-id="locked-grid"]',
            },
          ],
        },
        tmpHome,
      );
      const siblingPatch = await patchArtifactElement(
        'r3-proj',
        'el-lock-drift-check',
        'proposal',
        'sibling-title',
        {
          mode: 'replace_outer',
          html: '<h1 data-dc-id="sibling-title" class="p-4 text-soft-accent">Updated Heading</h1>',
        },
        tmpHome,
      );
      expect(siblingPatch.tailwindCompiled).toBe(true);
      const elLockHtml = (await getArtifact('r3-proj', 'el-lock-drift-check', tmpHome)).html;

      let elTargetId = '';
      let elCheck = {
        lockedGap: '',
        lockedPaddingTop: '',
        siblingPaddingTop: '',
        baselineGap: '',
        baselinePaddingTop: '',
      };
      await cdpCall(browserWsUrl, async (send) => {
        const created = await send('Target.createTarget', { url: 'about:blank' });
        elTargetId = String(created.targetId);
      });
      try {
        await cdpCall(`ws://${hostPort}/devtools/page/${elTargetId}`, async (send) => {
          await send('Page.enable');
          const frameTree = await send('Page.getFrameTree');
          const frameId = ((frameTree.frameTree as { frame?: { id?: string } })?.frame?.id) ?? '';
          await send('Page.setDocumentContent', { frameId, html: elLockHtml });
          await new Promise((r) => setTimeout(r, 100));
          const evalRes = await send('Runtime.evaluate', {
            expression: `(() => {
              const lockedEl = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="locked-grid"]');
              const siblingEl = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="sibling-title"]');
              const baseEl = document.querySelector('[data-ae-frame="baseline"] [data-dc-id="locked-grid"]');
              const csLocked = getComputedStyle(lockedEl);
              const csBase = getComputedStyle(baseEl);
              return {
                lockedGap: csLocked.gap,
                lockedPaddingTop: csLocked.paddingTop,
                siblingPaddingTop: getComputedStyle(siblingEl).paddingTop,
                baselineGap: csBase.gap,
                baselinePaddingTop: csBase.paddingTop,
              };
            })()`,
            returnByValue: true,
          });
          elCheck = (evalRes.result as { value?: typeof elCheck })?.value ?? elCheck;
        });
      } finally {
        await cdpCall(browserWsUrl, async (send) => {
          await send('Target.closeTarget', { targetId: elTargetId });
        }).catch(() => {});
      }
      // Locked element keeps exact 28px gap & 28px padding (never overwritten to 16px!)
      expect(elCheck.lockedGap).toBe('28px');
      expect(elCheck.lockedPaddingTop).toBe('28px');
      // Unlocked sibling receives freshly compiled workspace Tailwind (`p-4` = 16px)
      expect(elCheck.siblingPaddingTop).toBe('16px');
      // Locked baseline also stays 28px
      expect(elCheck.baselineGap).toBe('28px');
      expect(elCheck.baselinePaddingTop).toBe('28px');

      // 9. R6 #1 (P1): Locking an ALREADY-COMPILED element (not the whole frame), then adding another frame
      //    MUST preserve styles on BOTH the locked element itself (grid/16px padding/16px gap/red bg)
      //    AND its descendants (8px padding/blue bg)!
      await captureSnapshotIntoArtifact(
        'r3-proj',
        'r6-compiled-el-lock',
        {
          compileTailwind: true,
          createProposalFrame: true,
          lockBaseline: true,
          snapshot: snapPayload,
        },
        tmpHome,
      );
      const r6ElEdit = await patchArtifactElement(
        'r3-proj',
        'r6-compiled-el-lock',
        'proposal',
        'hero-title',
        {
          mode: 'replace_inner',
          html: '<div data-dc-id="r6-grid" class="grid grid-cols-3 p-4 gap-4 bg-red-500"><span data-dc-id="r6-child" class="p-2 bg-blue-500">Item 1</span><span>Item 2</span><span>Item 3</span></div>',
        },
        tmpHome,
      );
      expect(r6ElEdit.tailwindCompiled).toBe(true);
      await upsertArtifactLocks(
        'r3-proj',
        'r6-compiled-el-lock',
        {
          frames: ['baseline'],
          elements: [
            {
              frameId: 'proposal',
              dcId: 'r6-grid',
              selector: '[data-dc-id="r6-grid"]',
            },
          ],
        },
        tmpHome,
      );
      const r6AddFrame = await patchArtifactFrame(
        'r3-proj',
        'r6-compiled-el-lock',
        'proposal-r6',
        {
          html: '<section data-ae-frame="proposal-r6" data-title="Proposal R6"><div data-dc-id="r6-p2" class="p-8 bg-emerald-500">Other Frame</div></section>',
          createIfMissing: true,
          compileTailwind: true,
        },
        tmpHome,
      );
      expect(r6AddFrame.tailwindCompiled).toBe(true);
      const r6ElHtml = (await getArtifact('r3-proj', 'r6-compiled-el-lock', tmpHome)).html;

      // 10. R6 #2 (P2): Directly after locking an edited frame (before any frozen tag exists on disk),
      //     a full-page `upsertArtifact` that OMITS `<style data-ae-tailwind="1">` MUST still freeze
      //     and preserve the locked frame's layout from the previous on-disk compiled Tailwind styles!
      await captureSnapshotIntoArtifact(
        'r3-proj',
        'r6-omit-tw-save',
        {
          compileTailwind: true,
          createProposalFrame: true,
          lockBaseline: true,
          snapshot: snapPayload,
        },
        tmpHome,
      );
      await patchArtifactElement(
        'r3-proj',
        'r6-omit-tw-save',
        'proposal',
        'hero-title',
        {
          mode: 'replace_inner',
          html: '<div data-dc-id="r6-omit-grid" class="grid grid-cols-3 p-4 gap-4 bg-red-500"><span>A</span><span>B</span><span>C</span></div>',
        },
        tmpHome,
      );
      await upsertArtifactLocks(
        'r3-proj',
        'r6-omit-tw-save',
        { frames: ['baseline', 'proposal'], elements: [] },
        tmpHome,
      );
      const htmlWithoutAutoTw = (await getArtifact('r3-proj', 'r6-omit-tw-save', tmpHome)).html.replace(
        /<style\b[^>]*\bdata-ae-tailwind=["']1["'][^>]*>[\s\S]*?<\/style>\n?/gi,
        '',
      );
      expect(htmlWithoutAutoTw).not.toContain('data-ae-tailwind="1"');
      const r6OmitSave = await upsertArtifact(
        'r3-proj',
        'r6-omit-tw-save',
        { html: htmlWithoutAutoTw },
        tmpHome,
      );
      expect(r6OmitSave.tailwindCompiled).toBe(true);
      const r6OmitHtml = (await getArtifact('r3-proj', 'r6-omit-tw-save', tmpHome)).html;
      expect(r6OmitHtml).toContain('data-ae-tailwind-frozen-frame="proposal"');

      // 11. R6 #3 (P2): Captured page with custom `@layer theme, base, utilities, components;`
      //     (where `components` intentionally overrides `utilities`: 31px vs 28px) MUST keep 31px
      //     on locked baseline after workspace Tailwind compiles for `proposal`!
      const customLayerCss = [
        '/* __AE_SHEET_START__ */',
        '@layer theme, base, utilities, components;',
        '@layer theme { :root { --spacing: 7px; } }',
        '@layer utilities { .flex { display: flex; } .gap-4 { gap: 28px; } .p-4 { padding: 28px; } }',
        '@layer components { .priority-card { gap: 31px; padding: 31px; } }',
        '/* __AE_SHEET_END__ */',
      ].join('\n');
      await captureSnapshotIntoArtifact(
        'r3-proj',
        'r6-layer-order',
        {
          compileTailwind: false,
          createProposalFrame: true,
          lockBaseline: true,
          snapshot: {
            pageTitle: 'Custom Layer Order',
            finalUrl: 'http://127.0.0.1:3000/layers',
            viewportWidth: 1200,
            viewportHeight: 800,
            scrollHeight: 800,
            capturedCss: customLayerCss,
            rootHtml:
              '<main data-dc-id="board"><h1 data-dc-id="layer-title">Title</h1><div data-dc-id="layer-card" class="flex priority-card gap-4 p-4"><span>1</span><span>2</span></div></main>',
          },
        },
        tmpHome,
      );
      const r6LayerPatch = await patchArtifactElement(
        'r3-proj',
        'r6-layer-order',
        'proposal',
        'layer-title',
        {
          mode: 'replace_outer',
          html: '<h1 data-dc-id="layer-title" class="text-soft-accent p-4">New Title</h1>',
        },
        tmpHome,
      );
      expect(r6LayerPatch.tailwindCompiled).toBe(true);
      const r6LayerHtml = (await getArtifact('r3-proj', 'r6-layer-order', tmpHome)).html;
      expect(r6LayerHtml).not.toContain('data-ae-layer-order="1"');

      let r6TargetId = '';
      let r6ElRes = {
        gridDisplay: '',
        gridPaddingTop: '',
        gridGap: '',
        gridBg: '',
        childPaddingTop: '',
        childBg: '',
        p2PaddingTop: '',
      };
      let r6OmitRes = {
        display: '',
        paddingTop: '',
        gap: '',
        bg: '',
      };
      let r6LayerRes = {
        baselineGap: '',
        baselinePaddingTop: '',
      };
      await cdpCall(browserWsUrl, async (send) => {
        const created = await send('Target.createTarget', { url: 'about:blank' });
        r6TargetId = String(created.targetId);
      });
      try {
        await cdpCall(`ws://${hostPort}/devtools/page/${r6TargetId}`, async (send) => {
          await send('Page.enable');
          const frameTree = await send('Page.getFrameTree');
          const frameId = ((frameTree.frameTree as { frame?: { id?: string } })?.frame?.id) ?? '';

          // Verify R6 #1 in Chrome
          await send('Page.setDocumentContent', { frameId, html: r6ElHtml });
          await new Promise((r) => setTimeout(r, 80));
          const eval1 = await send('Runtime.evaluate', {
            expression: `(() => {
              const grid = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r6-grid"]');
              const child = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r6-child"]');
              const p2 = document.querySelector('[data-ae-frame="proposal-r6"] [data-dc-id="r6-p2"]');
              const csGrid = getComputedStyle(grid);
              const csChild = getComputedStyle(child);
              return {
                gridDisplay: csGrid.display,
                gridPaddingTop: csGrid.paddingTop,
                gridGap: csGrid.gap,
                gridBg: csGrid.backgroundColor,
                childPaddingTop: csChild.paddingTop,
                childBg: csChild.backgroundColor,
                p2PaddingTop: getComputedStyle(p2).paddingTop,
              };
            })()`,
            returnByValue: true,
          });
          r6ElRes = (eval1.result as { value?: typeof r6ElRes })?.value ?? r6ElRes;

          // Verify R6 #2 in Chrome
          await send('Page.setDocumentContent', { frameId, html: r6OmitHtml });
          await new Promise((r) => setTimeout(r, 80));
          const eval2 = await send('Runtime.evaluate', {
            expression: `(() => {
              const grid = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r6-omit-grid"]');
              const cs = getComputedStyle(grid);
              return {
                display: cs.display,
                paddingTop: cs.paddingTop,
                gap: cs.gap,
                bg: cs.backgroundColor,
              };
            })()`,
            returnByValue: true,
          });
          r6OmitRes = (eval2.result as { value?: typeof r6OmitRes })?.value ?? r6OmitRes;

          // Verify R6 #3 in Chrome
          await send('Page.setDocumentContent', { frameId, html: r6LayerHtml });
          await new Promise((r) => setTimeout(r, 80));
          const eval3 = await send('Runtime.evaluate', {
            expression: `(() => {
              const card = document.querySelector('[data-ae-frame="baseline"] [data-dc-id="layer-card"]');
              const cs = getComputedStyle(card);
              return {
                baselineGap: cs.gap,
                baselinePaddingTop: cs.paddingTop,
              };
            })()`,
            returnByValue: true,
          });
          r6LayerRes = (eval3.result as { value?: typeof r6LayerRes })?.value ?? r6LayerRes;
        });
      } finally {
        await cdpCall(browserWsUrl, async (send) => {
          await send('Target.closeTarget', { targetId: r6TargetId });
        }).catch(() => {});
      }

      expect(r6ElRes.gridDisplay).toBe('grid');
      expect(r6ElRes.gridPaddingTop).toBe('16px');
      expect(r6ElRes.gridGap).toBe('16px');
      expect(r6ElRes.gridBg).not.toBe('rgba(0, 0, 0, 0)');
      expect(r6ElRes.childPaddingTop).toBe('8px');
      expect(r6ElRes.childBg).not.toBe('rgba(0, 0, 0, 0)');
      expect(r6ElRes.p2PaddingTop).toBe('32px');

      expect(r6OmitRes.display).toBe('grid');
      expect(r6OmitRes.paddingTop).toBe('16px');
      expect(r6OmitRes.gap).toBe('16px');
      expect(r6OmitRes.bg).not.toBe('rgba(0, 0, 0, 0)');

      expect(r6LayerRes.baselineGap).toBe('31px');
      expect(r6LayerRes.baselinePaddingTop).toBe('31px');

      // 12. R7 #1 (P1) + R7 #2 (P2):
      //     (a) Lock element, immediately lock its parent frame (no save between locks), add another frame,
      //         then unlock ONLY the parent frame (keeping element lock) and edit the other frame ->
      //         locked element MUST keep 3-col grid, 16px padding/gap, and red bg!
      //     (b) Locked element nested inside `font-mono text-2xl leading-10` MUST inherit parent's
      //         monospace font-family, 40px line-height, and 72px height (never overridden to 36px/68px
      //         by Tailwind Preflight's `html, :host { font-family; line-height: 1.5 }`)!
      await captureSnapshotIntoArtifact(
        'r3-proj',
        'r7-unlock-handoff',
        {
          compileTailwind: true,
          createProposalFrame: true,
          lockBaseline: true,
          snapshot: snapPayload,
        },
        tmpHome,
      );
      await patchArtifactElement(
        'r3-proj',
        'r7-unlock-handoff',
        'proposal',
        'hero-title',
        {
          mode: 'replace_inner',
          html: '<div data-dc-id="r7-typo-parent" class="font-mono text-2xl leading-10"><div data-dc-id="r7-grid" class="grid grid-cols-3 p-4 gap-4 bg-red-500"><span data-dc-id="r7-cell">Cell 1</span><span>Cell 2</span><span>Cell 3</span></div></div>',
        },
        tmpHome,
      );
      // Lock element first, then immediately lock parent frame (no HTML write in between)
      await upsertArtifactLocks(
        'r3-proj',
        'r7-unlock-handoff',
        {
          frames: ['baseline'],
          elements: [{ frameId: 'proposal', dcId: 'r7-grid', selector: '[data-dc-id="r7-grid"]' }],
        },
        tmpHome,
      );
      await upsertArtifactLocks(
        'r3-proj',
        'r7-unlock-handoff',
        {
          frames: ['baseline', 'proposal'],
          elements: [{ frameId: 'proposal', dcId: 'r7-grid', selector: '[data-dc-id="r7-grid"]' }],
        },
        tmpHome,
      );
      // Add another frame while both frame & element are locked -> creates frozen-frame for `proposal`
      await patchArtifactFrame(
        'r3-proj',
        'r7-unlock-handoff',
        'proposal-r7',
        {
          html: '<section data-ae-frame="proposal-r7" data-title="Proposal R7"><div data-dc-id="r7-other" class="p-4">V1</div></section>',
          createIfMissing: true,
          compileTailwind: true,
        },
        tmpHome,
      );
      // Unlock ONLY `proposal` frame, keeping element lock on `r7-grid`
      await upsertArtifactLocks(
        'r3-proj',
        'r7-unlock-handoff',
        {
          frames: ['baseline'],
          elements: [{ frameId: 'proposal', dcId: 'r7-grid', selector: '[data-dc-id="r7-grid"]' }],
        },
        tmpHome,
      );
      // Edit the other frame -> `proposal`'s frozen-frame is removed and handed off to `r7-grid` snapshot
      await patchArtifactFrame(
        'r3-proj',
        'r7-unlock-handoff',
        'proposal-r7',
        {
          html: '<section data-ae-frame="proposal-r7" data-title="Proposal R7"><div data-dc-id="r7-other" class="p-8 bg-blue-500">V2</div></section>',
          compileTailwind: true,
        },
        tmpHome,
      );
      const r7HandoffHtml = (await getArtifact('r3-proj', 'r7-unlock-handoff', tmpHome)).html;

      // 13. R7 #3 (P2): Revoke workspace trust BEFORE first full-page save after locking a frame;
      //     `upsertArtifact` omitting `<style data-ae-tailwind="1">` MUST still preserve locked frame
      //     styles purely from old on-disk CSS without accessing the revoked workspace!
      await captureSnapshotIntoArtifact(
        'r3-proj',
        'r7-revoked-omit-save',
        {
          compileTailwind: true,
          createProposalFrame: true,
          lockBaseline: true,
          snapshot: snapPayload,
        },
        tmpHome,
      );
      await patchArtifactElement(
        'r3-proj',
        'r7-revoked-omit-save',
        'proposal',
        'hero-title',
        {
          mode: 'replace_inner',
          html: '<div data-dc-id="r7-revoked-grid" class="grid grid-cols-3 p-4 gap-4 bg-red-500"><span>1</span><span>2</span><span>3</span></div>',
        },
        tmpHome,
      );
      await upsertArtifactLocks(
        'r3-proj',
        'r7-revoked-omit-save',
        { frames: ['baseline', 'proposal'], elements: [] },
        tmpHome,
      );
      await setWorkspaceTrust(childWs, false, tmpHome);
      const htmlRevokedWithoutTw = (
        await getArtifact('r3-proj', 'r7-revoked-omit-save', tmpHome)
      ).html.replace(/<style\b[^>]*\bdata-ae-tailwind=["']1["'][^>]*>[\s\S]*?<\/style>\n?/gi, '');
      const r7RevokedSave = await upsertArtifact(
        'r3-proj',
        'r7-revoked-omit-save',
        { html: htmlRevokedWithoutTw },
        tmpHome,
      );
      expect(r7RevokedSave.tailwindCompiled).toBe(false);
      const r7RevokedHtml = (await getArtifact('r3-proj', 'r7-revoked-omit-save', tmpHome)).html;
      expect(r7RevokedHtml).toContain('data-ae-tailwind-frozen-frame="proposal"');
      await setWorkspaceTrust(childWs, true, tmpHome);

      let r7TargetId = '';
      let r7HandoffRes = {
        display: '',
        paddingTop: '',
        gap: '',
        bg: '',
        parentFont: '',
        gridFont: '',
        cellFont: '',
        gridLineHeight: '',
        cellLineHeight: '',
        gridHeight: 0,
      };
      let r7RevokedRes = {
        display: '',
        paddingTop: '',
        gap: '',
        bg: '',
      };
      await cdpCall(browserWsUrl, async (send) => {
        const created = await send('Target.createTarget', { url: 'about:blank' });
        r7TargetId = String(created.targetId);
      });
      try {
        await cdpCall(`ws://${hostPort}/devtools/page/${r7TargetId}`, async (send) => {
          await send('Page.enable');
          const frameTree = await send('Page.getFrameTree');
          const frameId = ((frameTree.frameTree as { frame?: { id?: string } })?.frame?.id) ?? '';

          // Verify R7 #1 & R7 #2 in Chrome
          await send('Page.setDocumentContent', { frameId, html: r7HandoffHtml });
          await new Promise((r) => setTimeout(r, 80));
          const eval1 = await send('Runtime.evaluate', {
            expression: `(() => {
              const parent = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r7-typo-parent"]');
              const grid = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r7-grid"]');
              const cell = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r7-cell"]');
              const csParent = getComputedStyle(parent);
              const csGrid = getComputedStyle(grid);
              const csCell = getComputedStyle(cell);
              return {
                display: csGrid.display,
                paddingTop: csGrid.paddingTop,
                gap: csGrid.gap,
                bg: csGrid.backgroundColor,
                parentFont: csParent.fontFamily,
                gridFont: csGrid.fontFamily,
                cellFont: csCell.fontFamily,
                gridLineHeight: csGrid.lineHeight,
                cellLineHeight: csCell.lineHeight,
                gridHeight: Math.round(grid.getBoundingClientRect().height),
              };
            })()`,
            returnByValue: true,
          });
          r7HandoffRes =
            (eval1.result as { value?: typeof r7HandoffRes })?.value ?? r7HandoffRes;

          // Verify R7 #3 in Chrome
          await send('Page.setDocumentContent', { frameId, html: r7RevokedHtml });
          await new Promise((r) => setTimeout(r, 80));
          const eval2 = await send('Runtime.evaluate', {
            expression: `(() => {
              const grid = document.querySelector('[data-ae-frame="proposal"] [data-dc-id="r7-revoked-grid"]');
              const cs = getComputedStyle(grid);
              return {
                display: cs.display,
                paddingTop: cs.paddingTop,
                gap: cs.gap,
                bg: cs.backgroundColor,
              };
            })()`,
            returnByValue: true,
          });
          r7RevokedRes =
            (eval2.result as { value?: typeof r7RevokedRes })?.value ?? r7RevokedRes;
        });
      } finally {
        await cdpCall(browserWsUrl, async (send) => {
          await send('Target.closeTarget', { targetId: r7TargetId });
        }).catch(() => {});
      }

      // R7 #1: Handoff from unlocked parent frame preserves locked element's layout & bg
      expect(r7HandoffRes.display).toBe('grid');
      expect(r7HandoffRes.paddingTop).toBe('16px');
      expect(r7HandoffRes.gap).toBe('16px');
      expect(r7HandoffRes.bg).not.toBe('rgba(0, 0, 0, 0)');
      // R7 #2: Inherited monospace font, 40px line-height, and 72px total height preserved!
      expect(r7HandoffRes.gridFont).toBe(r7HandoffRes.parentFont);
      expect(r7HandoffRes.cellFont).toBe(r7HandoffRes.parentFont);
      expect(r7HandoffRes.gridLineHeight).toBe('40px');
      expect(r7HandoffRes.cellLineHeight).toBe('40px');
      expect(r7HandoffRes.gridHeight).toBe(72);

      // R7 #3: Revoked workspace full-page save omitting auto-generated Tailwind still preserves locked frame!
      expect(r7RevokedRes.display).toBe('grid');
      expect(r7RevokedRes.paddingTop).toBe('16px');
      expect(r7RevokedRes.gap).toBe('16px');
      expect(r7RevokedRes.bg).not.toBe('rgba(0, 0, 0, 0)');
    }
  }, 90_000);
});
