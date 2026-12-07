export const SUPPORTED_LOCALES = ['en', 'zh-CN'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = 'system' | SupportedLocale;

export const LOCALE_STORAGE_KEY = 'antielement:locale';

export interface LocaleOptionMeta {
  code: SupportedLocale;
  nativeName: string;
  shortLabel: string;
}

export const LOCALE_OPTIONS: Record<SupportedLocale, LocaleOptionMeta> = {
  en: {
    code: 'en',
    nativeName: 'English',
    shortLabel: 'EN',
  },
  'zh-CN': {
    code: 'zh-CN',
    nativeName: '简体中文',
    shortLabel: '中文',
  },
};

export function normalizeLocale(raw?: string | null): SupportedLocale {
  if (!raw || typeof raw !== 'string') {
    return 'en';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'zh' || normalized.startsWith('zh-') || normalized.startsWith('zh_')) {
    return 'zh-CN';
  }
  return 'en';
}

export function parseLocalePreference(raw?: string | null): LocalePreference {
  if (!raw || typeof raw !== 'string') {
    return 'system';
  }
  const trimmed = raw.trim();
  if (trimmed === 'system') {
    return 'system';
  }
  if ((SUPPORTED_LOCALES as readonly string[]).includes(trimmed)) {
    return trimmed as SupportedLocale;
  }
  return 'system';
}

export function resolveLocale(
  preference: LocalePreference,
  systemLocales?: readonly string[] | string | null,
): SupportedLocale {
  if (preference !== 'system') {
    return preference;
  }
  if (typeof systemLocales === 'string') {
    return normalizeLocale(systemLocales);
  }
  if (Array.isArray(systemLocales)) {
    for (const candidate of systemLocales) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return normalizeLocale(candidate);
      }
    }
  }
  return 'en';
}

export function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const val = params[key];
    return val === undefined || val === null ? match : String(val);
  });
}

export type Translator<T extends Record<string, string>> = (
  key: keyof T,
  params?: Record<string, string | number>,
) => string;

export function createTranslator<T extends Record<string, string>>(
  dictionaries: Record<SupportedLocale, T>,
  locale: SupportedLocale,
): Translator<T> {
  const dict = dictionaries[locale] ?? dictionaries.en;
  return (key, params) => {
    const template = dict[key] ?? dictionaries.en[key] ?? String(key);
    return interpolate(template, params);
  };
}
