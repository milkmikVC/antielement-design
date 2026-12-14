import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectAuthWall,
  findChromeExecutable,
  findMatchingMockRoute,
} from './capture.js';
import {
  StoreError,
  captureLivePageIntoArtifact,
  captureSnapshotIntoArtifact,
  createProject,
  getArtifact,
  getArtifactOutline,
  patchArtifactElement,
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
      await fs.symlink(desktopNodeModules, path.join(wsDir, 'node_modules'));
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

    expect(captured.result.baselineFrameId).toBe('baseline');
    expect(captured.result.proposalFrameId).toBe('proposal');
    expect(captured.result.baselineLocked).toBe(true);
    expect(captured.locks.frames).toContain('baseline');
    expect(captured.result.outline.frames.length).toBe(1);
    expect(captured.result.outline.frames[0]?.frameId).toBe('proposal');

    // Verify captured HTML fidelity & sanitization
    const detail = await getArtifact('cap-proj', 'venue-redesign', tmpHome);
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
      expect(patched.tailwindCompiled).toBe(true);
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
    cleanupFns.push(() => new Promise<void>((resolve) => srv.close(() => resolve())));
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
});
