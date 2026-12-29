import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDesktopUserDataOverride } from './profilePaths.js';

describe('resolveDesktopUserDataOverride', () => {
  const appDataDir = '/Users/alice/Library/Application Support';
  const legacyProdDir = path.join(appDataDir, '@antielement', 'desktop');
  const defaultDevDir = path.join(appDataDir, '@antielement', 'desktop-dev');

  it('isolates unpackaged dev sessions into @antielement/desktop-dev even when legacy production profile exists', () => {
    const resolved = resolveDesktopUserDataOverride({
      appDataDir,
      isPackaged: false,
      hasUserDataDirSwitch: false,
      pathExists: () => true,
    });
    expect(resolved).toBe(defaultDevDir);
    expect(resolved).not.toBe(legacyProdDir);
  });

  it('honors ANTIELEMENT_DEV_USER_DATA_DIR override in unpackaged dev mode', () => {
    const resolved = resolveDesktopUserDataOverride({
      appDataDir,
      isPackaged: false,
      hasUserDataDirSwitch: false,
      envDevUserDataDir: '  /tmp/vibit-custom-dev-profile  ',
    });
    expect(resolved).toBe(path.resolve('/tmp/vibit-custom-dev-profile'));
  });

  it('respects explicit --user-data-dir CLI switch in both dev and packaged modes', () => {
    expect(
      resolveDesktopUserDataOverride({
        appDataDir,
        isPackaged: false,
        hasUserDataDirSwitch: true,
        envDevUserDataDir: '/tmp/ignored',
        pathExists: () => true,
      }),
    ).toBeNull();

    expect(
      resolveDesktopUserDataOverride({
        appDataDir,
        isPackaged: true,
        hasUserDataDirSwitch: true,
        pathExists: () => true,
      }),
    ).toBeNull();
  });

  it('reuses legacy @antielement/desktop profile in packaged mode when present', () => {
    const resolved = resolveDesktopUserDataOverride({
      appDataDir,
      isPackaged: true,
      hasUserDataDirSwitch: false,
      pathExists: (candidate) => candidate === legacyProdDir,
    });
    expect(resolved).toBe(legacyProdDir);
  });

  it('returns null in packaged mode on fresh installs without legacy profile', () => {
    const resolved = resolveDesktopUserDataOverride({
      appDataDir,
      isPackaged: true,
      hasUserDataDirSwitch: false,
      pathExists: () => false,
    });
    expect(resolved).toBeNull();
  });
});
