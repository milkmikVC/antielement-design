import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { DEFAULT_DAEMON_PORT } from '@antielement/shared';
import { useI18n } from '../i18n';
import { Button } from './ui/button';

interface BrowserCaptureDialogProps {
  open: boolean;
  daemonPort?: number;
  onClose: () => void;
}

type CaptureTab = 'bookmarklet' | 'extension';

export const BrowserCaptureDialog: React.FC<BrowserCaptureDialogProps> = ({
  open,
  daemonPort,
  onClose,
}) => {
  const { t } = useI18n();
  const [tab, setTab] = useState<CaptureTab>('bookmarklet');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [extDir, setExtDir] = useState<string | null>(null);
  const [extLoading, setExtLoading] = useState(false);
  const [extOpening, setExtOpening] = useState(false);
  const [extError, setExtError] = useState<string | null>(null);
  const dragLinkRef = useRef<HTMLAnchorElement | null>(null);

  const port = daemonPort ?? DEFAULT_DAEMON_PORT;
  const pickerUrl = `http://127.0.0.1:${port}/capture-picker.js`;
  const bookmarkletCode = `javascript:(()=>{const s=document.createElement('script');s.src='${pickerUrl}?t='+Date.now();document.head.appendChild(s);})();`;
  const consoleSnippet = `fetch('${pickerUrl}').then(r=>r.text()).then(t=>new Function(t)())`;

  const loadExtensionDir = async () => {
    const getDir = window.antielement?.getBrowserExtensionDir;
    if (!getDir) {
      setExtDir('packages/browser-extension');
      return;
    }
    setExtLoading(true);
    setExtError(null);
    try {
      const res = await getDir();
      if (res.ok && res.dir) {
        setExtDir(res.dir);
      } else {
        setExtError(res.error || t('captureDialog.extLoadError'));
      }
    } catch (err) {
      setExtError(err instanceof Error ? err.message : t('captureDialog.extLoadError'));
    } finally {
      setExtLoading(false);
    }
  };

  useEffect(() => {
    if (!open) {
      setCopiedId(null);
      setExtError(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (open && tab === 'extension' && !extDir && !extLoading) {
      void loadExtensionDir();
    }
  }, [open, tab]);

  useEffect(() => {
    if (open && tab === 'bookmarklet' && dragLinkRef.current) {
      dragLinkRef.current.setAttribute('href', bookmarkletCode);
    }
  }, [open, tab, bookmarkletCode]);

  if (!open) {
    return null;
  }

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleOpenExtensionDir = async () => {
    const openDir = window.antielement?.openBrowserExtensionDir;
    if (!openDir || extOpening) {
      return;
    }
    setExtOpening(true);
    setExtError(null);
    try {
      const res = await openDir();
      if (res.dir) {
        setExtDir(res.dir);
      }
      if (!res.ok) {
        setExtError(res.error || t('captureDialog.extLoadError'));
      }
    } catch (err) {
      setExtError(err instanceof Error ? err.message : t('captureDialog.extLoadError'));
    } finally {
      setExtOpening(false);
    }
  };

  const displayExtDir = extDir ?? 'packages/browser-extension';

  return (
    <div
      className="ae-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={t('captureDialog.title')}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px] overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-border px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-foreground">
              {t('captureDialog.title')}
            </h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">
              {t('captureDialog.subtitle')}
            </p>
          </div>
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onClose}
            className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 pt-4">
          <div className="inline-flex rounded-[10px] border border-border bg-black/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => setTab('bookmarklet')}
              className={`cursor-pointer rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                tab === 'bookmarklet'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t('captureDialog.tabBookmarklet')}
            </button>
            <button
              type="button"
              onClick={() => setTab('extension')}
              className={`cursor-pointer rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                tab === 'extension'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t('captureDialog.tabExtension')}
            </button>
          </div>
        </div>

        <div className="space-y-4 px-5 py-4 text-[13px] text-foreground">
          {tab === 'bookmarklet' ? (
            <>
              <div className="rounded-xl border border-border bg-black/[0.02] p-4">
                <div className="text-[12.5px] text-muted-foreground">
                  {t('captureDialog.dragHint')}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2.5">
                  <a
                    ref={dragLinkRef}
                    draggable
                    onClick={(e) => e.preventDefault()}
                    className="inline-flex cursor-grab items-center gap-2 rounded-full border border-border-strong bg-foreground px-4 py-1.5 text-[12.5px] font-medium text-background shadow-xs active:cursor-grabbing"
                  >
                    <Icon icon="lucide:scan" className="h-3.5 w-3.5" />
                    <span>{t('captureDialog.bookmarkLabel')}</span>
                  </a>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => void copyText('bookmarklet', bookmarkletCode)}
                  >
                    <Icon
                      icon={copiedId === 'bookmarklet' ? 'heroicons:check' : 'lucide:copy'}
                      className="h-3.5 w-3.5"
                    />
                    <span>
                      {copiedId === 'bookmarklet'
                        ? t('captureDialog.copied')
                        : t('captureDialog.copyBookmarklet')}
                    </span>
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-muted-foreground">
                    {t('captureDialog.consoleLabel')}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText('console', consoleSnippet)}
                    className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-muted-foreground hover:text-foreground"
                  >
                    <Icon
                      icon={copiedId === 'console' ? 'heroicons:check' : 'lucide:copy'}
                      className="h-3.5 w-3.5"
                    />
                    <span>
                      {copiedId === 'console'
                        ? t('captureDialog.copied')
                        : t('captureDialog.copySnippet')}
                    </span>
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-border bg-black/[0.025] px-3 py-2 font-mono text-[11.5px] text-foreground">
                  {consoleSnippet}
                </pre>
              </div>

              <p className="text-[12px] leading-relaxed text-muted-foreground">
                {t('captureDialog.bookmarkletLimit')}
              </p>
            </>
          ) : (
            <div className="space-y-3 rounded-xl border border-border bg-black/[0.02] p-4">
              <ol className="list-decimal space-y-2 pl-4 text-[12.5px] leading-relaxed text-foreground">
                <li>{t('captureDialog.extStep1')}</li>
                <li>{t('captureDialog.extStep2')}</li>
                <li>{t('captureDialog.extStep3')}</li>
              </ol>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                  <code
                    title={displayExtDir}
                    className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground"
                  >
                    {extLoading ? t('captureDialog.extPreparing') : displayExtDir}
                  </code>
                  <button
                    type="button"
                    disabled={extLoading}
                    onClick={() => void copyText('ext-dir', displayExtDir)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[12px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    <Icon
                      icon={copiedId === 'ext-dir' ? 'heroicons:check' : 'lucide:copy'}
                      className="h-3.5 w-3.5"
                    />
                    <span>
                      {copiedId === 'ext-dir'
                        ? t('captureDialog.copied')
                        : t('captureDialog.copyPath')}
                    </span>
                  </button>
                </div>
                {window.antielement?.openBrowserExtensionDir ? (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="default"
                      size="sm"
                      disabled={extLoading || extOpening}
                      onClick={() => void handleOpenExtensionDir()}
                    >
                      <Icon icon="lucide:folder-open" className="h-3.5 w-3.5" />
                      <span>
                        {extOpening
                          ? t('captureDialog.extOpening')
                          : t('captureDialog.openFolder')}
                      </span>
                    </Button>
                  </div>
                ) : null}
                {extError ? (
                  <div className="flex items-center justify-between gap-2 text-[12px] text-red-600">
                    <span className="min-w-0 flex-1 truncate" title={extError}>
                      {extError}
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadExtensionDir()}
                      className="shrink-0 cursor-pointer font-medium underline"
                    >
                      {t('common.retry')}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-border pt-3 text-[11.5px] text-muted-foreground">
            <span className="font-mono tabular-nums">
              {t('captureDialog.daemonEndpoint', { port: String(port) })}
            </span>
            <Button variant="default" size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
