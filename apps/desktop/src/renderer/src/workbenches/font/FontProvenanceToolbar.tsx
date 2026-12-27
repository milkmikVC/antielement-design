import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { useWorkbenchText } from '../workbenchMessages';
import {
  buildDynamicFontFaceCss,
  resolveCandidateFontUrls,
  type FontLicenseAuditInfo,
  type NormalizedFontPayload,
} from './fontHelpers';

export function useDynamicFontFace(
  payload: NormalizedFontPayload,
  projectId: string,
  artifactId: string,
  daemonBaseUrl?: string,
  daemonSessionToken?: string,
): string {
  const [blobUrlsByStyleId, setBlobUrlsByStyleId] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!daemonBaseUrl || payload.styles.length === 0) {
      setBlobUrlsByStyleId({});
      return;
    }
    let cancelled = false;
    const createdObjectUrls: string[] = [];

    const hydrateFonts = async () => {
      const nextMap: Record<string, string> = {};
      for (const st of payload.styles) {
        if (st.dataUri) continue;
        const candidates = resolveCandidateFontUrls(st, projectId, artifactId, daemonBaseUrl);
        for (const candidateUrl of candidates) {
          try {
            const res = await fetch(candidateUrl, {
              headers: daemonSessionToken
                ? { 'X-Antielement-Token': daemonSessionToken }
                : undefined,
            });
            if (res.ok) {
              const blob = await res.blob();
              if (blob.size > 0) {
                const objUrl = URL.createObjectURL(blob);
                createdObjectUrls.push(objUrl);
                nextMap[st.id] = objUrl;
                break;
              }
            }
          } catch {
            // Fall back to direct @font-face URL.
          }
        }
      }
      if (!cancelled) {
        setBlobUrlsByStyleId(nextMap);
      }
    };

    void hydrateFonts();

    return () => {
      cancelled = true;
      for (const url of createdObjectUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [artifactId, daemonBaseUrl, daemonSessionToken, payload.styles, projectId]);

  const fontFaceBundle = useMemo(
    () =>
      buildDynamicFontFaceCss(
        payload,
        projectId,
        artifactId,
        daemonBaseUrl,
        blobUrlsByStyleId,
      ),
    [artifactId, blobUrlsByStyleId, daemonBaseUrl, payload, projectId],
  );

  useEffect(() => {
    if (typeof document === 'undefined' || !fontFaceBundle.css.trim()) {
      return;
    }
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-ae-font-workbench', artifactId);
    styleEl.textContent = fontFaceBundle.css;
    document.head.appendChild(styleEl);
    return () => {
      styleEl.remove();
    };
  }, [artifactId, fontFaceBundle.css]);

  return useMemo(() => {
    const escapedFamily = payload.family.replace(/"/g, '\\"');
    return `"${fontFaceBundle.previewFamily}", "${escapedFamily}", var(--font-sans)`;
  }, [fontFaceBundle.previewFamily, payload.family]);
}

interface FontProvenanceToolbarProps {
  family: string;
  licenseAudit: FontLicenseAuditInfo;
  copiedPrompt: boolean;
  isEmpty: boolean;
  locked: boolean;
  busy: boolean;
  onCopyPrompt: () => void;
  onImportFont: () => void;
  onExportPack: () => void;
}

export const FontProvenanceToolbar: React.FC<FontProvenanceToolbarProps> = ({
  family,
  licenseAudit,
  copiedPrompt,
  isEmpty,
  locked,
  busy,
  onCopyPrompt,
  onImportFont,
  onExportPack,
}) => {
  const { wt } = useWorkbenchText();

  const licenseBadge = useMemo(() => {
    if (licenseAudit.status === 'commercial-risk') {
      return {
        label: wt('wb.font.licenseRisk'),
        className: 'border-danger/35 bg-danger-soft text-danger',
        icon: 'heroicons:exclamation-triangle',
      };
    }
    if (licenseAudit.status === 'unknown') {
      return {
        label: wt('wb.font.licenseUnknown'),
        className: 'border-border-strong bg-surface-elevated text-muted-foreground',
        icon: 'heroicons:information-circle',
      };
    }
    return {
      label: wt('wb.font.licenseOpen'),
      className: 'border-success/35 bg-success-soft text-success',
      icon: 'heroicons:check-circle',
    };
  }, [licenseAudit.status, wt]);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-surface/90 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-[14px] font-semibold tracking-tight text-foreground">
          {family}
        </span>

        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium ${licenseBadge.className}`}
            >
              <Icon icon={licenseBadge.icon} className="h-3.5 w-3.5" />
              <span>{licenseBadge.label}</span>
              <Icon icon="heroicons:chevron-down" className="h-3 w-3 opacity-70" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 space-y-2 text-[12px]">
            <div className="font-semibold text-foreground">{wt('wb.font.provenanceTitle')}</div>
            {licenseAudit.detectedLicense ? (
              <div className="rounded-lg border border-border bg-surface-elevated p-2 font-mono text-[11px] text-foreground">
                {licenseAudit.detectedLicense}
              </div>
            ) : null}
            {licenseAudit.skeletonLineage.length > 0 ? (
              <div>
                <div className="text-[11px] font-medium text-muted-foreground">
                  {wt('wb.font.skeletonLineage')}
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {licenseAudit.skeletonLineage.map((lin) => (
                    <span
                      key={lin}
                      className="rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-foreground"
                    >
                      {lin}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            {licenseAudit.copyright ? (
              <p className="text-[11px] text-muted-foreground">{licenseAudit.copyright}</p>
            ) : null}
          </PopoverContent>
        </Popover>

        {licenseAudit.skeletonLineage.length > 0 ? (
          <span className="hidden rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline-block">
            {wt('wb.font.skeletonLineage')}: {licenseAudit.skeletonLineage.join(' + ')}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onCopyPrompt}>
          <Icon
            icon={copiedPrompt ? 'heroicons:check' : 'lucide:sparkles'}
            className="h-3.5 w-3.5 text-accent"
          />
          {copiedPrompt ? wt('wb.common.copiedPrompt') : wt('wb.common.copyPrompt')}
        </Button>

        <Button
          variant="default"
          size="sm"
          disabled={locked || busy}
          onClick={onImportFont}
        >
          <Icon icon="heroicons:arrow-up-tray" className="h-3.5 w-3.5" />
          {wt('wb.font.importFont')}
        </Button>

        <Button
          variant="default"
          size="sm"
          disabled={busy || isEmpty}
          onClick={onExportPack}
        >
          <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
          {wt('wb.font.exportPack')}
        </Button>
      </div>
    </div>
  );
};
