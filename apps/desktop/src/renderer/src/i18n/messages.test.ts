import { describe, expect, it } from 'vitest';
import { enMessages } from './messages/en.js';
import { zhCNMessages } from './messages/zh-CN.js';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('desktop i18n message dictionaries', () => {
  it('keeps identical key sets across en and zh-CN', () => {
    const enKeys = Object.keys(enMessages).sort();
    const zhKeys = Object.keys(zhCNMessages).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it('has non-empty translations and matching placeholders for every key', () => {
    for (const [key, enVal] of Object.entries(enMessages)) {
      const zhVal = zhCNMessages[key as keyof typeof zhCNMessages];
      expect(enVal.trim().length, `en key "${key}" should be non-empty`).toBeGreaterThan(0);
      expect(zhVal.trim().length, `zh-CN key "${key}" should be non-empty`).toBeGreaterThan(0);
      expect(extractPlaceholders(zhVal), `placeholders mismatch on "${key}"`).toEqual(
        extractPlaceholders(enVal),
      );
    }
  });
});
