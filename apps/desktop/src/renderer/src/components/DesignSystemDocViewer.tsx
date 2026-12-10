import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import { useI18n } from '../i18n';
import { renderMarkdownToSafeHtml } from '../lib/markdownRenderer';
import { Button } from './ui/button';

export interface ActiveDesignSystemDoc {
  id: string;
  title: string;
  path: string;
  format: 'markdown' | 'code' | 'html' | 'svg' | 'binary';
  content: string;
  mimeType?: string;
  encoding?: 'utf8' | 'base64';
  frameId?: string;
  isProjectDesignMd?: boolean;
  loading?: boolean;
  error?: string | null;
}

interface DesignSystemDocViewerProps {
  doc: ActiveDesignSystemDoc;
  locked?: boolean;
  onUnlock?: () => void;
  onClose: () => void;
  onJumpToFrame?: (frameId: string) => void;
  onSaveDesignMd?: (nextContent: string) => Promise<void>;
  onRetryLoad?: () => void;
}

export const DesignSystemDocViewer: React.FC<DesignSystemDocViewerProps> = ({
  doc,
  locked = false,
  onUnlock,
  onClose,
  onJumpToFrame,
  onSaveDesignMd,
  onRetryLoad,
}) => {
  const { t } = useI18n();
  const [editMode, setEditMode] = useState(false);
  const [draft, setDraft] = useState(doc.content);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [copied, setCopied] = useState(false);
  const [svgSourceMode, setSvgSourceMode] = useState(false);
  const [frontMatterOpen, setFrontMatterOpen] = useState(false);

  useEffect(() => {
    setEditMode(false);
    setDraft(doc.content);
    setSaveError(null);
    setSaveSuccess(false);
    setSvgSourceMode(false);
    setFrontMatterOpen(false);
  }, [doc.id, doc.path, doc.content]);

  useEffect(() => {
    if (locked && editMode) {
      setEditMode(false);
    }
  }, [locked, editMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editMode) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editMode, onClose]);

  const renderedMd = useMemo(() => {
    if (doc.format !== 'markdown') return null;
    return renderMarkdownToSafeHtml(editMode ? draft : doc.content);
  }, [doc.format, doc.content, draft, editMode]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(editMode ? draft : doc.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  const handleSave = async () => {
    if (!onSaveDesignMd || saving) return;
    setSaving(true);
    setSaveError(null);
    setSaveSuccess(false);
    try {
      await onSaveDesignMd(draft);
      setSaveSuccess(true);
      setEditMode(false);
      window.setTimeout(() => setSaveSuccess(false), 2000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('dsViewer.failedSaveDesignMd'));
    } finally {
      setSaving(false);
    }
  };

  const dirty = Boolean(doc.isProjectDesignMd && editMode && draft !== doc.content);

  return (
    <div className="ae-view-in absolute inset-0 z-20 flex flex-col bg-surface">
      {/* Top Action Bar */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-surface-hover"
          >
            <Icon icon="heroicons:arrow-left" className="h-3.5 w-3.5" />
            <span>{t('dsViewer.canvas')}</span>
          </button>
          <span className="text-subtle-foreground">/</span>
          <span className="truncate text-[13px] font-semibold text-foreground">{doc.title}</span>
          <span className="hidden rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline-block">
            {doc.path}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {doc.frameId && onJumpToFrame ? (
            <Button
              variant="default"
              size="sm"
              className="h-7.5 rounded-lg px-2.5 text-[12px]"
              onClick={() => onJumpToFrame(doc.frameId!)}
            >
              <Icon icon="heroicons:squares-2x2" className="h-3.5 w-3.5" />
              <span>{t('dsViewer.viewOnCanvas')}</span>
            </Button>
          ) : null}

          {doc.format === 'svg' ? (
            <Button
              variant="default"
              size="sm"
              className="h-7.5 rounded-lg px-2.5 text-[12px]"
              onClick={() => setSvgSourceMode((v) => !v)}
            >
              <Icon icon="lucide:code-2" className="h-3.5 w-3.5" />
              <span>{svgSourceMode ? t('dsViewer.previewSvg') : t('dsViewer.viewSource')}</span>
            </Button>
          ) : null}

          {doc.isProjectDesignMd && locked && !doc.loading && !doc.error ? (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.08] px-2.5 py-1 text-[11.5px] font-medium text-amber-800">
              <Icon icon="lucide:lock" className="h-3.5 w-3.5 text-amber-600" />
              <span>{t('common.locked')}</span>
              {onUnlock ? (
                <button
                  type="button"
                  onClick={onUnlock}
                  className="ml-1 cursor-pointer rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-500/25"
                >
                  {t('common.unlock')}
                </button>
              ) : null}
            </div>
          ) : doc.isProjectDesignMd && onSaveDesignMd && !doc.loading && !doc.error ? (
            <>
              <div className="inline-flex items-center rounded-[8px] border border-border bg-black/[0.04] p-0.5">
                <button
                  type="button"
                  onClick={() => setEditMode(false)}
                  className={`cursor-pointer rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium ${
                    !editMode ? 'bg-surface text-foreground shadow-xs' : 'text-muted-foreground'
                  }`}
                >
                  {t('dsViewer.preview')}
                </button>
                <button
                  type="button"
                  onClick={() => setEditMode(true)}
                  className={`cursor-pointer rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium ${
                    editMode ? 'bg-surface text-foreground shadow-xs' : 'text-muted-foreground'
                  }`}
                >
                  {t('dsViewer.edit')}
                </button>
              </div>
              {editMode ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={saving || !dirty}
                  onClick={() => void handleSave()}
                  className="h-7.5 rounded-lg bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
                >
                  {saving ? t('dsViewer.saving') : t('dsViewer.saveDesignMd')}
                </Button>
              ) : null}
            </>
          ) : null}

          {doc.format !== 'binary' && !doc.loading && !doc.error ? (
            <Button
              variant="default"
              size="sm"
              className="h-7.5 rounded-lg px-2.5 text-[12px]"
              onClick={() => void handleCopy()}
            >
              <Icon icon={copied ? 'heroicons:check' : 'heroicons:clipboard'} className="h-3.5 w-3.5" />
              <span>{copied ? t('common.copied') : t('common.copy')}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {saveError ? (
        <div className="flex items-center justify-between gap-2 border-b border-danger/30 bg-danger-soft px-5 py-2 text-[12px] text-danger">
          <span>{saveError}</span>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="cursor-pointer font-semibold underline"
          >
            {t('common.retry')}
          </button>
        </div>
      ) : null}

      {saveSuccess ? (
        <div className="flex items-center gap-2 border-b border-border bg-success-soft px-5 py-2 text-[12px] font-medium text-success">
          <Icon icon="heroicons:check-circle" className="h-4 w-4" />
          <span>{t('dsViewer.savedDesignMd')}</span>
        </div>
      ) : null}

      {/* Content Area */}
      <div className="ae-scroll-y-centered min-h-0 flex-1">
        {doc.loading ? (
          <div className="flex h-full items-center justify-center p-10 text-[13px] text-muted-foreground">
            {t('dsViewer.loadingDoc')}
          </div>
        ) : doc.error ? (
          <div className="mx-auto my-12 max-w-[460px] rounded-2xl border border-danger/30 bg-danger-soft p-5 text-center">
            <div className="text-[13.5px] font-semibold text-danger">
              {t('dsViewer.failedLoadFile')}
            </div>
            <p className="mt-1 text-[12px] text-muted-foreground">{doc.error}</p>
            {onRetryLoad ? (
              <Button variant="default" size="sm" className="mt-3" onClick={onRetryLoad}>
                {t('common.retry')}
              </Button>
            ) : null}
          </div>
        ) : doc.isProjectDesignMd && editMode && !locked ? (
          <div className="mx-auto flex h-full max-w-[920px] flex-col p-6">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              className="h-full min-h-[480px] w-full flex-1 resize-none rounded-xl border border-border bg-surface-elevated p-4 font-mono text-[12.5px] leading-relaxed text-foreground focus:border-accent focus:outline-none"
            />
          </div>
        ) : doc.format === 'markdown' && renderedMd ? (
          <div className="mx-auto max-w-[780px] px-8 py-8">
            {!doc.content.trim() ? (
              <div className="rounded-xl border border-dashed border-border-strong bg-surface-elevated p-6 text-center text-[13px] text-muted-foreground">
                {t('dsViewer.emptyDoc')}
              </div>
            ) : (
              <>
                {renderedMd.frontMatter ? (
                  <div className="mb-6 rounded-xl border border-border bg-surface-elevated">
                    <button
                      type="button"
                      onClick={() => setFrontMatterOpen((v) => !v)}
                      className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-[12px] font-medium text-muted-foreground hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Icon icon="lucide:braces" className="h-3.5 w-3.5" />
                        <span>{t('dsViewer.frontMatterTitle')}</span>
                      </span>
                      <Icon
                        icon={frontMatterOpen ? 'heroicons:chevron-up' : 'heroicons:chevron-down'}
                        className="h-3.5 w-3.5"
                      />
                    </button>
                    {frontMatterOpen ? (
                      <pre className="max-h-[300px] overflow-auto border-t border-border p-3.5 font-mono text-[11.5px] leading-relaxed text-foreground">
                        {renderedMd.frontMatter}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
                <article
                  className="ds-markdown-body"
                  dangerouslySetInnerHTML={{ __html: renderedMd.html }}
                />
              </>
            )}
          </div>
        ) : doc.format === 'svg' && !svgSourceMode ? (
          <div className="mx-auto flex max-w-[780px] flex-col items-center gap-4 px-8 py-10">
            <div className="flex min-h-[220px] w-full items-center justify-center rounded-2xl border border-border bg-surface-elevated p-8">
              <img
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(doc.content)}`}
                alt={doc.title}
                className="max-h-[180px] max-w-[320px] object-contain"
              />
            </div>
            <div className="font-mono text-[11.5px] text-muted-foreground">{doc.path}</div>
          </div>
        ) : doc.format === 'binary' ? (
          <div className="mx-auto flex max-w-[680px] flex-col items-center gap-3 px-8 py-12 text-center">
            {doc.mimeType?.startsWith('image/') && doc.encoding === 'base64' ? (
              <div className="flex min-h-[200px] w-full items-center justify-center rounded-2xl border border-border bg-surface-elevated p-6">
                <img
                  src={`data:${doc.mimeType};base64,${doc.content}`}
                  alt={doc.title}
                  className="max-h-[320px] max-w-full object-contain"
                />
              </div>
            ) : (
              <div className="w-full rounded-2xl border border-border bg-surface-elevated p-8">
                <Icon icon="heroicons:document-text" className="mx-auto h-8 w-8 text-muted-foreground" />
                <div className="mt-2 text-[13.5px] font-semibold text-foreground">{doc.title}</div>
                <div className="mt-1 font-mono text-[12px] text-muted-foreground">
                  {t('dsViewer.binaryFile', {
                    mimeType: doc.mimeType ?? 'application/octet-stream',
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-[920px] p-6">
            <pre className="overflow-auto rounded-xl border border-border bg-surface-elevated p-4 font-mono text-[12px] leading-relaxed text-foreground">
              <code>{doc.content}</code>
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
