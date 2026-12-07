import { describe, expect, it } from 'vitest';
import {
  createTranslator,
  interpolate,
  normalizeLocale,
  parseLocalePreference,
  resolveLocale,
} from './i18n.js';

describe('shared i18n utilities', () => {
  it('normalizes Chinese locales to zh-CN and others to en', () => {
    expect(normalizeLocale('zh')).toBe('zh-CN');
    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeLocale('zh_TW')).toBe('zh-CN');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('fr-FR')).toBe('en');
    expect(normalizeLocale(null)).toBe('en');
    expect(normalizeLocale(undefined)).toBe('en');
  });

  it('parses locale preferences safely', () => {
    expect(parseLocalePreference('en')).toBe('en');
    expect(parseLocalePreference('zh-CN')).toBe('zh-CN');
    expect(parseLocalePreference('system')).toBe('system');
    expect(parseLocalePreference('invalid')).toBe('system');
    expect(parseLocalePreference(null)).toBe('system');
  });

  it('resolves explicit preference or falls back to system locales', () => {
    expect(resolveLocale('en', ['zh-CN'])).toBe('en');
    expect(resolveLocale('zh-CN', ['en-US'])).toBe('zh-CN');
    expect(resolveLocale('system', ['zh-CN', 'en-US'])).toBe('zh-CN');
    expect(resolveLocale('system', 'zh-Hans')).toBe('zh-CN');
    expect(resolveLocale('system', ['en-GB'])).toBe('en');
    expect(resolveLocale('system', [])).toBe('en');
  });

  it('interpolates template variables and preserves missing keys', () => {
    expect(interpolate('Hello {name}, {count} items', { name: 'Studio', count: 3 })).toBe(
      'Hello Studio, 3 items',
    );
    expect(interpolate('Keep {missing}', {})).toBe('Keep {missing}');
  });

  it('creates translators with English fallback', () => {
    const dicts = {
      en: { greeting: 'Hello {name}', onlyEn: 'English fallback' },
      'zh-CN': { greeting: '你好 {name}', onlyEn: '' },
    };
    const tZh = createTranslator(
      {
        en: dicts.en,
        'zh-CN': { greeting: '你好 {name}', onlyEn: undefined as unknown as string },
      },
      'zh-CN',
    );
    expect(tZh('greeting', { name: '世界' })).toBe('你好 世界');
    expect(tZh('onlyEn')).toBe('English fallback');
  });
});
