import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Textarea } from '../../components/ui/textarea';
import {
  triggerBrowserDownload,
  type ExtendedCommentItem,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText } from '../workbenchMessages';
import { formatOklchCss } from './paletteColorMath';
import {
  exportPaletteAsCssVariables,
  serializePalettePayload,
  type NormalizedPalettePayload,
} from './paletteHelpers';

interface PaletteStudioToolbarProps {
  artifactId: string;
  payload: NormalizedPalettePayload;
  colorFormat: 'hex' | 'oklch';
  copiedPrompt: boolean;
  locked: boolean;
  busy: boolean;
  onChangeColorFormat: (fmt: 'hex' | 'oklch') => void;
  onCopyPrompt: () => void;
  onClickImport: () => void;
  onCopyCssVars: () => void;
  onCopyTailwindTheme: () => void;
  onExportZip: () => void;
}

export const PaletteStudioToolbar: React.FC<PaletteStudioToolbarProps> = ({
  artifactId,
  payload,
  colorFormat,
  copiedPrompt,
  locked,
  busy,
  onChangeColorFormat,
  onCopyPrompt,
  onClickImport,
  onCopyCssVars,
  onCopyTailwindTheme,
  onExportZip,
}) => {
  const { wt } = useWorkbenchText();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-surface/90 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center rounded-lg border border-border bg-surface-elevated p-0.5 font-mono text-[11.5px]">
          <button
            type="button"
            onClick={() => onChangeColorFormat('hex')}
            className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
              colorFormat === 'hex'
                ? 'bg-surface text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            HEX
          </button>
          <button
            type="button"
            onClick={() => onChangeColorFormat('oklch')}
            className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
              colorFormat === 'oklch'
                ? 'bg-surface text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            OKLCH
          </button>
        </div>

        <Button variant="ghost" size="sm" onClick={onCopyPrompt}>
          <Icon
            icon={copiedPrompt ? 'heroicons:check' : 'lucide:sparkles'}
            className="h-3.5 w-3.5 text-accent"
          />
          {copiedPrompt ? wt('wb.common.copiedPrompt') : wt('wb.common.copyPrompt')}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="default"
          size="sm"
          disabled={locked || busy}
          onClick={onClickImport}
        >
          <Icon icon="heroicons:arrow-up-tray" className="h-3.5 w-3.5" />
          {wt('wb.palette.importTokens')}
        </Button>

        <Button
          variant="outline"
          size="sm"
          disabled={!payload.hasExplicitContent}
          onClick={onCopyCssVars}
        >
          <Icon icon="lucide:copy" className="h-3.5 w-3.5" />
          {wt('wb.palette.copyCssVars')}
        </Button>

        <Button
          variant="outline"
          size="sm"
          disabled={!payload.hasExplicitContent}
          onClick={onCopyTailwindTheme}
        >
          <Icon icon="lucide:code-xml" className="h-3.5 w-3.5" />
          {wt('wb.palette.copyTailwind')}
        </Button>

        <Popover>
          <PopoverTrigger asChild>
            <Button variant="default" size="sm" disabled={!payload.hasExplicitContent || busy}>
              <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
              {wt('wb.palette.exportMenu')}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-60 space-y-1 p-2">
            <button
              type="button"
              onClick={() =>
                triggerBrowserDownload(
                  `${artifactId}-tokens.css`,
                  exportPaletteAsCssVariables(payload),
                  'text/css;charset=utf-8',
                )
              }
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] text-foreground hover:bg-surface-hover"
            >
              <Icon icon="lucide:code-xml" className="h-3.5 w-3.5 text-muted-foreground" />
              {wt('wb.palette.downloadCss')}
            </button>
            <button
              type="button"
              onClick={() =>
                triggerBrowserDownload(
                  `${artifactId}-tokens.json`,
                  JSON.stringify(serializePalettePayload(payload), null, 2),
                  'application/json;charset=utf-8',
                )
              }
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] text-foreground hover:bg-surface-hover"
            >
              <Icon icon="lucide:braces" className="h-3.5 w-3.5 text-muted-foreground" />
              {wt('wb.palette.downloadJson')}
            </button>
            <button
              type="button"
              onClick={onExportZip}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] text-foreground hover:bg-surface-hover"
            >
              <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5 text-muted-foreground" />
              {wt('wb.common.exportZip')}
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
};

export const SwatchInspectorBar: React.FC<{
  swatch: { itemKey: string; label: string; hex: string };
  isLocked: boolean;
  comments: ExtendedCommentItem[];
  highlightedCommentId?: string | null;
  locked: boolean;
  busy: boolean;
  onToggleLock: () => Promise<void>;
  onAddComment: (text: string) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
}> = ({
  swatch,
  isLocked,
  comments,
  highlightedCommentId,
  locked,
  busy,
  onToggleLock,
  onAddComment,
  onOpenCommentsDrawer,
}) => {
  const { wt } = useWorkbenchText();
  const [commentDraft, setCommentDraft] = useState('');

  return (
    <section className="rounded-2xl border border-accent/35 bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            className="h-9 w-9 rounded-xl border border-black/15 shadow-xs"
            style={{ backgroundColor: swatch.hex }}
          />
          <div>
            <div className="text-[12.5px] font-semibold text-foreground">
              {wt('wb.palette.swatchInspector')}: {swatch.label}
            </div>
            <div className="font-mono text-[11.5px] text-muted-foreground">
              {swatch.hex} · {formatOklchCss(swatch.hex)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant={isLocked ? 'active' : 'outline'}
            size="xs"
            disabled={locked || busy}
            onClick={() => void onToggleLock()}
          >
            <Icon icon={isLocked ? 'lucide:lock' : 'lucide:lock-open'} className="h-3.5 w-3.5" />
            {isLocked ? wt('wb.common.lockedBadge') : wt('wb.common.lockItem')}
          </Button>
          {onOpenCommentsDrawer && comments.length > 0 ? (
            <Button variant="ghost" size="xs" onClick={onOpenCommentsDrawer}>
              {wt('wb.common.openDrawer')} ({comments.length})
            </Button>
          ) : null}
        </div>
      </div>

      {comments.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {comments.map((c) => (
            <div
              key={c.id}
              className={`rounded-lg border px-2.5 py-1.5 text-[12px] ${
                c.id === highlightedCommentId
                  ? 'border-accent bg-accent-soft'
                  : 'border-border bg-surface-elevated/60'
              }`}
            >
              {c.body}
            </div>
          ))}
        </div>
      ) : null}

      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const text = commentDraft.trim();
          if (!text || busy) return;
          await onAddComment(text);
          setCommentDraft('');
        }}
        className="mt-3 flex flex-col gap-2 sm:flex-row"
      >
        <Textarea
          rows={1}
          value={commentDraft}
          onChange={(e) => setCommentDraft(e.target.value)}
          placeholder={wt('wb.common.commentPlaceholder')}
          className="min-h-8 flex-1 py-1.5"
        />
        <Button type="submit" variant="default" size="sm" disabled={!commentDraft.trim() || busy}>
          <Icon icon="lucide:message-circle-more" className="h-3.5 w-3.5" />
          {wt('wb.common.addComment')}
        </Button>
      </form>
    </section>
  );
};
