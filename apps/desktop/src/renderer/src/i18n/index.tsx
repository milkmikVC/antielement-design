import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  LOCALE_STORAGE_KEY,
  createTranslator,
  parseLocalePreference,
  resolveLocale,
  type LocalePreference,
  type SupportedLocale,
  type Translator,
} from '@antielement/shared/i18n';
import { enMessages, type DesktopMessages } from './messages/en';
import { zhCNMessages } from './messages/zh-CN';

export const DESKTOP_DICTIONARIES: Record<SupportedLocale, DesktopMessages> = {
  en: enMessages,
  'zh-CN': zhCNMessages,
};

function readSystemLocales(): readonly string[] {
  if (typeof navigator === 'undefined') {
    return ['en'];
  }
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : ['en'];
}

function readStoredPreference(): LocalePreference {
  try {
    return parseLocalePreference(window.localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

function writeStoredPreference(preference: LocalePreference): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, preference);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

export function getCurrentDesktopLocale(): SupportedLocale {
  return resolveLocale(readStoredPreference(), readSystemLocales());
}

export function createDesktopTranslator(locale: SupportedLocale): Translator<DesktopMessages> {
  return createTranslator(DESKTOP_DICTIONARIES, locale);
}

interface I18nContextValue {
  locale: SupportedLocale;
  preference: LocalePreference;
  systemLocale: SupportedLocale;
  setPreference: (next: LocalePreference) => void;
  t: Translator<DesktopMessages>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [preference, setPreferenceState] = useState<LocalePreference>(() => readStoredPreference());
  const [systemLocales, setSystemLocales] = useState<readonly string[]>(() => readSystemLocales());

  useEffect(() => {
    const handleLanguageChange = () => {
      setSystemLocales(readSystemLocales());
    };
    window.addEventListener('languagechange', handleLanguageChange);
    return () => window.removeEventListener('languagechange', handleLanguageChange);
  }, []);

  const systemLocale = useMemo(() => resolveLocale('system', systemLocales), [systemLocales]);
  const locale = useMemo(
    () => resolveLocale(preference, systemLocales),
    [preference, systemLocales],
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setPreference = useCallback((next: LocalePreference) => {
    setPreferenceState(next);
    writeStoredPreference(next);
  }, []);

  const t = useMemo(() => createDesktopTranslator(locale), [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({ locale, preference, systemLocale, setPreference, t }),
    [locale, preference, systemLocale, setPreference, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}

export type { DesktopMessageKey, DesktopMessages } from './messages/en';
