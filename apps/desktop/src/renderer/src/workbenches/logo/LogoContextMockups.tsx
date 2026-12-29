import React from 'react';
import { Icon } from '@iconify/react';
import { useWorkbenchText } from '../workbenchMessages';
import {
  pickBestMockupSvg,
  type NormalizedLogoPayload,
} from './logoHelpers';

interface LogoContextMockupsProps {
  payload: NormalizedLogoPayload;
}

const InlineSvgSlot: React.FC<{
  svg: string;
  fallbackText: string;
  className?: string;
}> = ({ svg, fallbackText, className = '' }) => {
  if (!svg) {
    return (
      <span className={`inline-flex items-center justify-center font-semibold ${className}`}>
        {fallbackText}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center justify-center [&>svg]:max-h-full [&>svg]:max-w-full [&>svg]:h-full [&>svg]:w-auto ${className}`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

export const LogoContextMockups: React.FC<LogoContextMockupsProps> = ({ payload }) => {
  const { wt } = useWorkbenchText();

  const faviconSvg = pickBestMockupSvg(
    payload,
    ['favicon', 'mark'],
    ['full', 'mono-dark', 'mono-light'],
  );
  const appIconLightSvg = pickBestMockupSvg(
    payload,
    ['mark', 'favicon'],
    ['full', 'mono-dark'],
  );
  const appIconDarkSvg = pickBestMockupSvg(
    payload,
    ['mark', 'favicon'],
    ['mono-light', 'full'],
  );
  const navbarLightSvg = pickBestMockupSvg(
    payload,
    ['horizontal', 'wordmark', 'mark'],
    ['full', 'mono-dark'],
  );
  const navbarDarkSvg = pickBestMockupSvg(
    payload,
    ['horizontal', 'wordmark', 'mark'],
    ['mono-light', 'full'],
  );

  const initial = (payload.brandName.trim().charAt(0) || 'B').toUpperCase();
  const domainSlug =
    payload.brandName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 18) || 'brand';

  return (
    <section className="rounded-2xl border border-border bg-surface p-4">
      <div className="mb-3 flex items-center gap-2">
        <Icon icon="lucide:eye" className="h-4 w-4 text-accent" />
        <span className="text-[13px] font-semibold text-foreground">
          {wt('wb.logo.mockupsTitle')}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-3">
        {/* (a) Browser Tab 16x16 Favicon Bar */}
        <div className="flex flex-col justify-between rounded-xl border border-border bg-surface-elevated/50 p-3.5">
          <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {wt('wb.logo.mockupBrowser')}
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-[#e6e8ec] text-[#111318] shadow-2xs">
            <div className="flex items-center gap-2 px-3 pt-2">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
              </div>

              <div className="ml-1 flex max-w-[196px] items-center gap-2 rounded-t-lg bg-white px-3 py-1.5 shadow-2xs">
                <InlineSvgSlot
                  svg={faviconSvg}
                  fallbackText={initial}
                  className="h-4 w-4 shrink-0 text-[10px]"
                />
                <span className="truncate text-[11.5px] font-medium text-[#111318]">
                  {payload.brandName} — Studio
                </span>
              </div>
            </div>

            <div className="border-t border-black/[0.06] bg-white px-3 py-2">
              <div className="flex items-center gap-1.5 rounded-md bg-[#f3f4f6] px-2.5 py-1 font-mono text-[10.5px] text-[#6b7280]">
                <Icon icon="lucide:lock" className="h-2.5 w-2.5 text-[#16804d]" />
                <span>https://{domainSlug}.design</span>
              </div>
            </div>
          </div>
        </div>

        {/* (b) macOS / iOS Squircle App Icon */}
        <div className="flex flex-col justify-between rounded-xl border border-border bg-surface-elevated/50 p-3.5">
          <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {wt('wb.logo.mockupAppIcon')}
          </div>

          <div className="flex items-center justify-around gap-3 rounded-xl border border-border bg-background/75 px-3 py-3">
            {/* Light Squircle */}
            <div className="flex flex-col items-center gap-1.5">
              <div className="flex h-16 w-16 items-center justify-center rounded-[18px] border border-black/10 bg-white p-3 text-[#111318] shadow-[0_8px_20px_rgba(17,19,24,0.12)]">
                <InlineSvgSlot
                  svg={appIconLightSvg}
                  fallbackText={initial}
                  className="h-9 w-9 text-[18px]"
                />
              </div>
              <span className="text-[10.5px] text-muted-foreground">64pt Light</span>
            </div>

            {/* Dark Obsidian Squircle */}
            <div className="flex flex-col items-center gap-1.5">
              <div className="flex h-16 w-16 items-center justify-center rounded-[18px] border border-white/15 bg-[#12141a] p-3 text-white shadow-[0_10px_22px_rgba(0,0,0,0.34)]">
                <InlineSvgSlot
                  svg={appIconDarkSvg}
                  fallbackText={initial}
                  className="h-9 w-9 text-[18px]"
                />
              </div>
              <span className="text-[10.5px] text-muted-foreground">64pt Dark</span>
            </div>

            {/* Dock Mini Squircle */}
            <div className="flex flex-col items-center gap-1.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-[11px] border border-black/10 bg-white p-2 text-[#111318] shadow-sm">
                <InlineSvgSlot
                  svg={appIconLightSvg}
                  fallbackText={initial}
                  className="h-6 w-6 text-[13px]"
                />
              </div>
              <span className="text-[10.5px] text-muted-foreground">40pt Dock</span>
            </div>
          </div>
        </div>

        {/* (c) Website Top Navbar (Light & Dark Mode) */}
        <div className="flex flex-col justify-between rounded-xl border border-border bg-surface-elevated/50 p-3.5">
          <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {wt('wb.logo.mockupNavbar')}
          </div>

          <div className="space-y-2">
            {/* Light Navbar */}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-black/[0.08] bg-white px-3 py-2 text-[#111318] shadow-2xs">
              <div className="flex h-6 max-w-[120px] items-center">
                <InlineSvgSlot
                  svg={navbarLightSvg}
                  fallbackText={payload.brandName}
                  className="h-5 text-[12px]"
                />
              </div>
              <div className="flex items-center gap-2.5 text-[10.5px] text-[#5e6470]">
                <span>Product</span>
                <span>Docs</span>
                <span className="rounded-md bg-[#111318] px-2 py-0.5 font-medium text-white">
                  Start
                </span>
              </div>
            </div>

            {/* Dark Navbar */}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#111318] px-3 py-2 text-[#f3f5f8] shadow-2xs">
              <div className="flex h-6 max-w-[120px] items-center">
                <InlineSvgSlot
                  svg={navbarDarkSvg}
                  fallbackText={payload.brandName}
                  className="h-5 text-[12px]"
                />
              </div>
              <div className="flex items-center gap-2.5 text-[10.5px] text-[#949cab]">
                <span>Product</span>
                <span>Docs</span>
                <span className="rounded-md bg-white px-2 py-0.5 font-medium text-[#111318]">
                  Start
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
