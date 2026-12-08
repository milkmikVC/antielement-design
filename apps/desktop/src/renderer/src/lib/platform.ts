export function getDesktopPlatform(overridePlatform?: string): string {
  if (overridePlatform) {
    return overridePlatform;
  }
  if (typeof window !== 'undefined') {
    const bridgePlatform = window.antielement?.platform;
    if (bridgePlatform) {
      return bridgePlatform;
    }
    if (typeof navigator !== 'undefined') {
      const ua = `${navigator.userAgent || ''} ${navigator.platform || ''}`.toLowerCase();
      if (ua.includes('win')) {
        return 'win32';
      }
      if (ua.includes('mac')) {
        return 'darwin';
      }
      if (ua.includes('linux')) {
        return 'linux';
      }
    }
  }
  return 'darwin';
}

export function isMacPlatform(overridePlatform?: string): boolean {
  return getDesktopPlatform(overridePlatform) === 'darwin';
}

export function isWindowsPlatform(overridePlatform?: string): boolean {
  return getDesktopPlatform(overridePlatform) === 'win32';
}

/**
 * Returns horizontal padding classes for topbars so macOS clears left traffic lights
 * (`pl-[84px]`) and Windows clears right `titleBarOverlay` caption buttons (`pr-[144px]`).
 */
export function getTitlebarPaddingClass(
  macRightClass: 'pr-4' | 'pr-5' = 'pr-5',
  overridePlatform?: string,
): string {
  const platform = getDesktopPlatform(overridePlatform);
  if (platform === 'darwin') {
    return `pl-[84px] ${macRightClass}`;
  }
  const leftClass = macRightClass === 'pr-4' ? 'pl-4' : 'pl-5';
  if (platform === 'win32') {
    return `${leftClass} pr-[144px]`;
  }
  return `${leftClass} ${macRightClass}`;
}

/**
 * Converts macOS shortcut notation (e.g. `⌘Z`, `⇧ ⌘ C`, `⌥ ⌘ V`, `⌘⇧H`, `Cmd+Enter`, `⌫`)
 * into platform-native display text.
 */
export function formatShortcut(macCombo: string, overridePlatform?: string): string {
  if (isMacPlatform(overridePlatform)) {
    return macCombo;
  }

  let normalized = macCombo.trim();
  if (!normalized) {
    return normalized;
  }

  if (normalized === '⌫') {
    return 'Del';
  }

  // Handle explicit text combos such as "Cmd+Enter".
  if (/^cmd\+/i.test(normalized)) {
    return normalized.replace(/^cmd\+/i, 'Ctrl+');
  }

  const parts: string[] = [];
  let rest = normalized.replace(/\s+/g, '');

  // Extract modifier symbols in canonical Windows/Linux display order: Ctrl -> Alt -> Shift.
  const hasCmd = rest.includes('⌘');
  const hasAlt = rest.includes('⌥');
  const hasShift = rest.includes('⇧');

  rest = rest.replace(/[⌘⌥⇧]/g, '');
  if (rest === '⌫') {
    rest = 'Del';
  }

  if (hasCmd) parts.push('Ctrl');
  if (hasAlt) parts.push('Alt');
  if (hasShift) parts.push('Shift');
  if (rest) parts.push(rest);

  return parts.join('+');
}

export type ShortcutActionKey = 'backToHome' | 'undo' | 'redo' | 'pinComment';

export function getShortcutLabel(action: ShortcutActionKey, overridePlatform?: string): string {
  const mac = isMacPlatform(overridePlatform);
  switch (action) {
    case 'backToHome':
      return mac ? '⌘⇧H' : 'Ctrl+Shift+H';
    case 'undo':
      return mac ? '⌘Z' : 'Ctrl+Z';
    case 'redo':
      return mac ? '⇧⌘Z' : 'Ctrl+Y';
    case 'pinComment':
      return mac ? 'Cmd+Enter' : 'Ctrl+Enter';
  }
}
