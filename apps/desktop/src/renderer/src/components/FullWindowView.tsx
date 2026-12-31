import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { useI18n } from '../i18n';
import { getTitlebarPaddingClass } from '../lib/platform';
import { buildFullWindowHtml } from '../lib/singleCanvasRuntime';
import { usePreviewRecovery } from '../lib/usePreviewRecovery';
import { PreviewRecovery } from './PreviewRecovery';
import { Button } from './ui/button';
import {
  buildBundledBuiltinFontFaceCss,
  getBuiltinCdnStylesheetUrlsForSources,
  mergeStylesheetUrls,
} from '../lib/builtinFontsRuntime';

export type FullWindowFitMode = 'fill' | 'fit';

interface FullWindowViewProps {
  artifactId: string;
  frameId: string | null;
  frameTitle: string;
  frameWidth: number;
  frameHeight: number;
  html: string;
  workspaceFontCss?: string;
  workspaceStylesheetUrls?: string[];
  vendorScripts?: Record<string, string>;
  vendorScriptsReady?: boolean;
  liveTweakEdits?: Record<string, unknown> | null;
  registerIframe?: (iframe: HTMLIFrameElement | null) => void;
  fitMode: FullWindowFitMode;
  onFitModeChange: (mode: FullWindowFitMode) => void;
  onExit: () => void;
  onDownload: () => void;
}

export const FullWindowView: React.FC<FullWindowViewProps> = ({
  artifactId,
  frameId,
  frameTitle,
  frameWidth,
  frameHeight,
  html,
  workspaceFontCss = '',
  workspaceStylesheetUrls = [],
  vendorScripts,
  vendorScriptsReady = true,
  liveTweakEdits = null,
  registerIframe,
  fitMode,
  onFitModeChange,
  onExit,
  onDownload,
}) => {
  const { t } = useI18n();
  const stageRef = useRef<HTMLElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? Math.max(400, window.innerHeight - 54) : 860,
  });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      setStageSize({
        width: el.clientWidth || window.innerWidth,
        height: el.clientHeight || Math.max(400, window.innerHeight - 54),
      });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fontFaceCss = useMemo(() => buildBundledBuiltinFontFaceCss(), []);

  const wrappedHtml = useMemo(
    () =>
      !vendorScriptsReady
        ? ''
        : buildFullWindowHtml(html, frameId, fontFaceCss, {
            workspaceFontCss,
            stylesheetUrls: mergeStylesheetUrls(
              workspaceStylesheetUrls,
              getBuiltinCdnStylesheetUrlsForSources([html]),
            ),
            vendorScripts,
            motionContext: 'playing',
          }),
    [
      artifactId,
      frameId,
      html,
      fontFaceCss,
      workspaceFontCss,
      workspaceStylesheetUrls,
      vendorScripts,
      vendorScriptsReady,
    ],
  );

  const [generation, setGeneration] = useState(0);
  const previewKey = `full-${artifactId}-${frameId ?? 'first'}-${fitMode}-${generation}`;
  const { stopped, recovery } = usePreviewRecovery(iframeRef, wrappedHtml ? previewKey : null, () => {
    setGeneration(n => n + 1);
  });

  const syncFullWindowTweaks = () => {
    if (liveTweakEdits && Object.keys(liveTweakEdits).length > 0) {
      iframeRef.current?.contentWindow?.postMessage(
        { type: '__studio_apply_tweaks', edits: liveTweakEdits },
        '*',
      );
    }
  };

  useEffect(() => {
    syncFullWindowTweaks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveTweakEdits]);

  const handleReplay = () => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: '__studio_canvas_cmd', cmd: 'replay-frame', frameId },
      '*',
    );
  };

  const bindIframeRef = (el: HTMLIFrameElement | null) => {
    iframeRef.current = el;
    registerIframe?.(el);
  };

  const safeW = Math.max(320, frameWidth || 1440);
  const safeH = Math.max(320, frameHeight || 900);
  const availW = Math.max(320, stageSize.width - 64);
  const availH = Math.max(240, stageSize.height - 48);
  const fitScale = Math.min(1, availW / safeW, availH / safeH);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onExit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onExit]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-surface text-foreground">
      <header
        className={`ae-drag-region flex h-[54px] shrink-0 items-center justify-between gap-3 border-b border-border bg-surface ${getTitlebarPaddingClass('pr-4')}`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Button
            variant="ghost"
            size="default"
            className="h-9 gap-1.5 px-2.5 text-[14px] text-foreground"
            onClick={onExit}
          >
            <Icon icon="heroicons:chevron-left" className="h-4.5 w-4.5" />
            <span className="max-w-[300px] truncate font-medium">{frameTitle}</span>
          </Button>
          <span className="rounded-md border border-border bg-black/[0.045] px-2.5 py-0.5 text-[12px] font-medium text-muted-foreground">
            {t('fullWindow.playing')}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="ghost"
            size="default"
            className="h-9 gap-1.5 rounded-[9px] px-2.5 text-[13px]"
            onClick={handleReplay}
            aria-label={t('canvas.replayAria')}
            title={t('canvas.replayTooltip')}
          >
            <Icon icon="heroicons:arrow-path" className="h-4 w-4" />
            <span>{t('canvas.replay')}</span>
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 rounded-[9px]"
            onClick={onDownload}
            aria-label={t('fullWindow.downloadHtml')}
            title={t('fullWindow.downloadHtml')}
          >
            <Icon icon="heroicons:arrow-down-tray" className="h-4 w-4" />
          </Button>

          <div className="flex items-center gap-0.5 rounded-[11px] border border-border bg-black/[0.045] p-[3px]">
            <button
              type="button"
              onClick={() => onFitModeChange('fill')}
              className={`h-8 cursor-pointer rounded-[8px] px-3.5 text-[13px] font-medium transition-all ${
                fitMode === 'fill'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t('canvas.fill')}
            </button>
            <button
              type="button"
              onClick={() => onFitModeChange('fit')}
              className={`h-8 cursor-pointer rounded-[8px] px-3.5 text-[13px] font-medium transition-all ${
                fitMode === 'fit'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t('canvas.fit')}
            </button>
          </div>
        </div>
      </header>

      <main
        ref={stageRef}
        className={`relative min-h-0 flex-1 overflow-hidden ${
          fitMode === 'fill'
            ? 'flex items-stretch justify-stretch bg-surface p-0'
            : 'flex items-center justify-center bg-background p-6'
        }`}
      >
        {stopped || !wrappedHtml ? null : fitMode === 'fill' ? (
          <iframe
            key={previewKey}
            ref={bindIframeRef}
            className="block h-full w-full border-0"
            title={`full-window-${artifactId}`}
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            srcDoc={wrappedHtml}
            onLoad={syncFullWindowTweaks}
          />
        ) : (
          <div
            className="relative shrink-0 overflow-hidden rounded-[14px] border border-border-strong bg-surface shadow-[0_20px_56px_rgba(17,19,24,0.12)]"
            style={{
              width: Math.round(safeW * fitScale),
              height: Math.round(safeH * fitScale),
            }}
          >
            <iframe
              key={previewKey}
              ref={bindIframeRef}
              className="block border-0"
              style={{
                width: safeW,
                height: safeH,
                transform: `scale(${fitScale})`,
                transformOrigin: 'top left',
              }}
              title={`full-window-${artifactId}`}
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
              srcDoc={wrappedHtml}
              onLoad={syncFullWindowTweaks}
            />
          </div>
        )}
        {recovery && <PreviewRecovery {...recovery} />}
      </main>
    </div>
  );
};
