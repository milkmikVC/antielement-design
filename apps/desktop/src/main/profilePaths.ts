import { existsSync } from 'node:fs';
import path from 'node:path';

export interface ResolveDesktopUserDataDirOptions {
  appDataDir: string;
  isPackaged: boolean;
  hasUserDataDirSwitch: boolean;
  envDevUserDataDir?: string;
  pathExists?: (targetPath: string) => boolean;
}

/**
 * Resolves an explicit Electron `userData` / `sessionData` override directory, or `null` when
 * Electron's default (`--user-data-dir` or `<appData>/<productName>`) should be preserved:
 *
 * - If `--user-data-dir` was passed on the command line, return `null` so Chromium/Electron
 *   honors the explicit flag.
 * - When unpackaged (`!isPackaged`, e.g. `pnpm dev:desktop`), isolate the Chromium profile
 *   and `SingletonLock` under `<appData>/@antielement/desktop-dev` (or `ANTIELEMENT_DEV_USER_DATA_DIR`)
 *   so an already-running packaged `vibit.app` / `Antielement Design.app` instance holding the
 *   `<appData>/@antielement/desktop` lock never causes `electron-vite dev` to immediately exit
 *   on `app.requestSingleInstanceLock()`.
 * - When packaged (`isPackaged`), preserve the legacy `<appData>/@antielement/desktop`
 *   profile when present so preferences and the production single-instance lock carry over
 *   across the `Antielement Design` -> `vibit` rename.
 */
export function resolveDesktopUserDataOverride(
  options: ResolveDesktopUserDataDirOptions,
): string | null {
  if (options.hasUserDataDirSwitch) {
    return null;
  }

  if (!options.isPackaged) {
    const customDevDir = options.envDevUserDataDir?.trim();
    return customDevDir
      ? path.resolve(customDevDir)
      : path.join(options.appDataDir, '@antielement', 'desktop-dev');
  }

  const checkExists = options.pathExists ?? existsSync;
  const legacyProfile = path.join(options.appDataDir, '@antielement', 'desktop');
  if (checkExists(legacyProfile)) {
    return legacyProfile;
  }

  return null;
}
