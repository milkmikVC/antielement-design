import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCALE_STORAGE_KEY,
  VENDOR_LIB_CATALOG,
  type SupportedLocale,
  type VendorLibStatus,
} from '@antielement/shared';
import { DaemonHttpError, createDaemonClient } from '../api/daemonClient';
import '../lib/icons';
import { I18nProvider } from '../i18n';
import { MissingVendorLibBanner, formatApproxBytes } from './MissingVendorLibBanner';

const originalWindow = (globalThis as { window?: unknown }).window;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function renderWithLocale(element: React.ReactElement, locale: SupportedLocale = 'en'): string {
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => (key === LOCALE_STORAGE_KEY ? locale : null),
      setItem: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return renderToStaticMarkup(React.createElement(I18nProvider, null, element));
}

const uninstalledThree: VendorLibStatus = {
  id: 'three',
  name: VENDOR_LIB_CATALOG.three.name,
  tier: 'downloadable',
  version: VENDOR_LIB_CATALOG.three.version,
  globalName: VENDOR_LIB_CATALOG.three.globalName,
  installed: false,
  approxBytes: VENDOR_LIB_CATALOG.three.approxBytes,
  license: VENDOR_LIB_CATALOG.three.license,
  sha256: VENDOR_LIB_CATALOG.three.sha256,
};

describe('MissingVendorLibBanner 4 states & byte formatting', () => {
  it('formats approxBytes into human-readable sizes (~654 KB for Three.js)', () => {
    expect(formatApproxBytes(669_884)).toBe('~654 KB');
    expect(formatApproxBytes(512)).toBe('~512 B');
    expect(formatApproxBytes(1_572_864)).toBe('~1.5 MB');
    expect(formatApproxBytes(0)).toBe('~0 KB');
  });

  it('State 1 (Prompt): displays library name, purpose, ~654 KB size, offline cache note, Download & Enable, and dismiss', () => {
    const enHtml = renderWithLocale(
      React.createElement(MissingVendorLibBanner, {
        missingLibs: [uninstalledThree],
        onInstallLib: async () => {},
      }),
      'en',
    );

    expect(enHtml).toContain('data-banner-state="prompt"');
    expect(enHtml).toContain('Three.js');
    expect(enHtml).toContain('~654 KB');
    expect(enHtml).toContain('v0.160.0 · MIT');
    expect(enHtml).toContain('window.THREE');
    expect(enHtml).toContain('Cached offline after one-time download');
    expect(enHtml).toContain('Download &amp; Enable');
    expect(enHtml).toContain('Dismiss Three.js download banner');

    const zhHtml = renderWithLocale(
      React.createElement(MissingVendorLibBanner, {
        missingLibs: [uninstalledThree],
        onInstallLib: async () => {},
      }),
      'zh-CN',
    );
    expect(zhHtml).toContain('当前原型使用了 Three.js（~654 KB）');
    expect(zhHtml).toContain('下载并启用');
  });

  it('State 2 (Downloading): renders spinner, progress status, and disabled button preventing double-submit', () => {
    const html = renderWithLocale(
      React.createElement(MissingVendorLibBanner, {
        missingLibs: [uninstalledThree],
        installingLibIds: ['three'],
        onInstallLib: async () => {},
      }),
      'en',
    );

    expect(html).toContain('data-banner-state="downloading"');
    expect(html).toContain('animate-spin');
    expect(html).toContain('Downloading Three.js…');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('Dismiss Three.js download banner');
  });

  it('State 3 (Error): renders clear error reason and Retry button', () => {
    const html = renderWithLocale(
      React.createElement(MissingVendorLibBanner, {
        missingLibs: [uninstalledThree],
        installErrors: { three: 'SHA-256 checksum mismatch for three@0.160.0' },
        onInstallLib: async () => {},
      }),
      'en',
    );

    expect(html).toContain('data-banner-state="error"');
    expect(html).toContain('Failed to download Three.js');
    expect(html).toContain('SHA-256 checksum mismatch for three@0.160.0');
    expect(html).toContain('Retry');
  });

  it('State 4 (Installed / Empty): auto-hides cleanly when empty or already installed', () => {
    const emptyHtml = renderWithLocale(
      React.createElement(MissingVendorLibBanner, {
        missingLibs: [],
        onInstallLib: async () => {},
      }),
      'en',
    );
    expect(emptyHtml).toBe('');

    const installedHtml = renderWithLocale(
      React.createElement(MissingVendorLibBanner, {
        missingLibs: [{ ...uninstalledThree, installed: true }],
        onInstallLib: async () => {},
      }),
      'en',
    );
    expect(installedHtml).toBe('');
  });
});

describe('daemonClient vendor library endpoints', () => {
  const daemonInfo = {
    pid: 1234,
    port: 29315,
    host: '127.0.0.1',
    startedAt: '2026-12-29T12:00:00.000Z',
    version: '0.3.0',
    sessionToken: 'tok-vendor',
  };

  it('lists vendor libs, fetches raw/JSON scripts (returning null on 404), and installs Tier 2 libs', async () => {
    const client = createDaemonClient(daemonInfo);

    // 1. listVendorLibs
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ libs: [uninstalledThree] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const listed = await client.listVendorLibs();
    expect(listed.libs).toHaveLength(1);
    expect(listed.libs[0]?.id).toBe('three');

    // 2. getVendorLibScript -> 200 raw JS
    globalThis.fetch = vi.fn(async () => {
      return new Response('window.aeCanvas = {};', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
      });
    }) as typeof fetch;
    expect(await client.getVendorLibScript('ae-canvas')).toBe('window.aeCanvas = {};');

    // 3. getVendorLibScript -> 404 returns null cleanly
    globalThis.fetch = vi.fn(async () => {
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;
    expect(await client.getVendorLibScript('three')).toBeNull();

    // 4. getVendorLibScript -> 500 throws DaemonHttpError
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'Disk read failure' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    await expect(client.getVendorLibScript('motion')).rejects.toBeInstanceOf(DaemonHttpError);

    // 5. installVendorLib -> POST /api/vendor-libs/three/install
    let installBody = '';
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      installBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({ lib: { ...uninstalledThree, installed: true } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    const installed = await client.installVendorLib('three', {
      projectId: 'proj-1',
      artifactId: 'art-3d',
    });
    expect(installed.lib.installed).toBe(true);
    expect(JSON.parse(installBody)).toEqual({ projectId: 'proj-1', artifactId: 'art-3d' });
  });
});
