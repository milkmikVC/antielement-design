import { describe, expect, it } from 'vitest';
import {
  formatShortcut,
  getShortcutLabel,
  getTitlebarPaddingClass,
  isMacPlatform,
  isWindowsPlatform,
} from './platform.js';

describe('platform helpers', () => {
  it('detects macOS and Windows platforms cleanly', () => {
    expect(isMacPlatform('darwin')).toBe(true);
    expect(isWindowsPlatform('darwin')).toBe(false);
    expect(isMacPlatform('win32')).toBe(false);
    expect(isWindowsPlatform('win32')).toBe(true);
  });

  it('computes titlebar padding classes per platform', () => {
    expect(getTitlebarPaddingClass('pr-5', 'darwin')).toBe('pl-[84px] pr-5');
    expect(getTitlebarPaddingClass('pr-4', 'darwin')).toBe('pl-[84px] pr-4');
    expect(getTitlebarPaddingClass('pr-5', 'win32')).toBe('pl-5 pr-[144px]');
    expect(getTitlebarPaddingClass('pr-4', 'win32')).toBe('pl-4 pr-[144px]');
    expect(getTitlebarPaddingClass('pr-5', 'linux')).toBe('pl-5 pr-5');
  });

  it('formats shortcut labels for macOS vs Windows', () => {
    expect(formatShortcut('⌘ L', 'darwin')).toBe('⌘ L');
    expect(formatShortcut('⌘ L', 'win32')).toBe('Ctrl+L');
    expect(formatShortcut('⇧ ⌘ C', 'win32')).toBe('Ctrl+Shift+C');
    expect(formatShortcut('⌥ ⌘ C', 'win32')).toBe('Ctrl+Alt+C');
    expect(formatShortcut('⇧ H', 'win32')).toBe('Shift+H');
    expect(formatShortcut('⌫', 'win32')).toBe('Del');
    expect(formatShortcut('Cmd+Enter', 'win32')).toBe('Ctrl+Enter');

    expect(getShortcutLabel('backToHome', 'darwin')).toBe('⌘⇧H');
    expect(getShortcutLabel('backToHome', 'win32')).toBe('Ctrl+Shift+H');
    expect(getShortcutLabel('undo', 'win32')).toBe('Ctrl+Z');
    expect(getShortcutLabel('redo', 'darwin')).toBe('⇧⌘Z');
    expect(getShortcutLabel('redo', 'win32')).toBe('Ctrl+Y');
    expect(getShortcutLabel('pinComment', 'win32')).toBe('Ctrl+Enter');
  });
});
