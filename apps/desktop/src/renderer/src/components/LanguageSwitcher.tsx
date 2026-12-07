import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import {
  LOCALE_OPTIONS,
  SUPPORTED_LOCALES,
  type LocalePreference,
} from '@antielement/shared/i18n';
import { useI18n } from '../i18n';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

interface LanguageSwitcherProps {
  variant?: 'pill' | 'icon';
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({ variant = 'pill' }) => {
  const { locale, preference, systemLocale, setPreference, t } = useI18n();
  const [open, setOpen] = useState(false);

  const currentMeta = LOCALE_OPTIONS[locale];
  const systemLabel = LOCALE_OPTIONS[systemLocale].nativeName;

  const choose = (next: LocalePreference) => {
    setPreference(next);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {variant === 'icon' ? (
          <Button
            variant="ghost"
            size="icon"
            title={`${t('language.switchLabel')}: ${currentMeta.nativeName}`}
            aria-label={t('language.switchLabel')}
            className="h-8.5 w-8.5 rounded-[10px]"
          >
            <Icon icon="lucide:languages" className="h-[17px] w-[17px]" />
          </Button>
        ) : (
          <Button
            variant="default"
            size="default"
            title={`${t('language.switchLabel')}: ${currentMeta.nativeName}`}
            aria-label={t('language.switchLabel')}
            className="h-8.5 rounded-[10px] bg-surface px-2.5 text-[13px] shadow-xs"
          >
            <Icon icon="lucide:languages" className="h-4 w-4 text-muted-foreground" />
            <span>{currentMeta.shortLabel}</span>
          </Button>
        )}
      </PopoverTrigger>

      <PopoverContent align="end" className="w-52 rounded-2xl p-1.5">
        <button
          type="button"
          onClick={() => choose('system')}
          className={`flex w-full cursor-pointer items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-surface-hover ${
            preference === 'system' ? 'font-semibold text-foreground' : 'text-foreground'
          }`}
        >
          <span className="truncate">{t('language.systemOption', { locale: systemLabel })}</span>
          {preference === 'system' ? (
            <Icon icon="heroicons:check" className="h-3.5 w-3.5 shrink-0 text-accent" />
          ) : null}
        </button>

        <div className="my-1 h-px bg-border" />

        {SUPPORTED_LOCALES.map((code) => {
          const opt = LOCALE_OPTIONS[code];
          const selected = preference === code;
          return (
            <button
              key={code}
              type="button"
              onClick={() => choose(code)}
              className={`flex w-full cursor-pointer items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-surface-hover ${
                selected ? 'font-semibold text-foreground' : 'text-foreground'
              }`}
            >
              <span>{opt.nativeName}</span>
              {selected ? (
                <Icon icon="heroicons:check" className="h-3.5 w-3.5 shrink-0 text-accent" />
              ) : null}
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
};
