import { describe, expect, it } from 'vitest';
import { paneEnMessages, paneZhCNMessages } from './i18n.js';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('MCP Studio Pane i18n dictionaries', () => {
  it('keeps identical key sets across en and zh-CN', () => {
    expect(Object.keys(paneZhCNMessages).sort()).toEqual(Object.keys(paneEnMessages).sort());
  });

  it('has non-empty translations and matching placeholders for every key', () => {
    for (const [key, enVal] of Object.entries(paneEnMessages)) {
      const zhVal = paneZhCNMessages[key as keyof typeof paneZhCNMessages];
      expect(enVal.trim().length, `en key "${key}" should be non-empty`).toBeGreaterThan(0);
      expect(zhVal.trim().length, `zh-CN key "${key}" should be non-empty`).toBeGreaterThan(0);
      expect(extractPlaceholders(zhVal), `placeholders mismatch on "${key}"`).toEqual(
        extractPlaceholders(enVal),
      );
    }
  });
});
