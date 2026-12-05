import React, { useEffect, useRef } from 'react';
import { Icon } from '@iconify/react';
import type { ExportFormat, ExportProgressEvent } from '@antielement/shared';

export interface ArtboardExportTarget {
  frameId: string;
  title: string;
  width: number;
  height: number;
  x: number;
  y: number;
}

interface ArtboardExportMenuProps {
  target: ArtboardExportTarget;
  totalFrames: number;
  stageWidth: number;
  stageHeight: number;
  exporting: boolean;
  progress: ExportProgressEvent | null;
  onSelectFormat: (format: ExportFormat, frameId: string) => void;
  onClose: () => void;
}

export const ArtboardExportMenu: React.FC<ArtboardExportMenuProps> = ({
  target,
  totalFrames,
  stageWidth,
  stageHeight,
  exporting,
  progress,
  onSelectFormat,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [onClose]);

  const width = Math.max(240, Math.round(target.width || 1440));
  const menuW = 318;
  const estH = totalFrames > 1 ? 412 : 292;
  const left = Math.max(12, Math.min(Math.max(12, stageWidth - menuW - 12), target.x - menuW));
  const top = Math.max(12, Math.min(Math.max(12, stageHeight - estH - 12), target.y + 8));

  const itemClass =
    'flex w-full cursor-pointer flex-col items-start rounded-[10px] px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-55';

  return (
    <>
      <div
        aria-hidden="true"
        className="fixed inset-0 z-40 bg-transparent"
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px` }}
        className="ae-pop-in absolute z-50 rounded-2xl border border-border-strong bg-surface p-1.5 text-foreground shadow-[0_14px_40px_rgba(17,19,24,0.16)] outline-none"
      >
      <div className="mb-1 flex items-center justify-between gap-2 px-3 pt-1.5 pb-1">
        <span className="truncate text-[12px] font-semibold text-muted-foreground">
          {target.title}
        </span>
        {exporting ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-accent">
            <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5 animate-spin" />
            <span>
              {progress && progress.total > 1
                ? `${progress.current}/${progress.total}`
                : 'Exporting...'}
            </span>
          </span>
        ) : null}
      </div>

      <button
        type="button"
        disabled={exporting}
        onClick={() => onSelectFormat('frame-png-1x', target.frameId)}
        className={itemClass}
      >
        <span className="text-[13.5px] font-medium text-foreground">PNG 1×</span>
        <span className="text-[12px] text-muted-foreground">
          {width} px wide, full length
        </span>
      </button>

      <button
        type="button"
        disabled={exporting}
        onClick={() => onSelectFormat('frame-png-2x', target.frameId)}
        className={itemClass}
      >
        <span className="text-[13.5px] font-medium text-foreground">PNG 2×</span>
        <span className="text-[12px] text-muted-foreground">
          {width * 2} px wide, full length
        </span>
      </button>

      <button
        type="button"
        disabled={exporting}
        onClick={() => onSelectFormat('frame-pdf', target.frameId)}
        className={itemClass}
      >
        <span className="text-[13.5px] font-medium text-foreground">PDF</span>
        <span className="text-[12px] text-muted-foreground">
          One page, full artboard (.pdf)
        </span>
      </button>

      <button
        type="button"
        disabled={exporting}
        onClick={() => onSelectFormat('frame-html', target.frameId)}
        className={itemClass}
      >
        <span className="text-[13.5px] font-medium text-foreground">HTML</span>
        <span className="text-[12px] text-muted-foreground">
          Standalone web page (.html)
        </span>
      </button>

      {totalFrames > 1 ? (
        <>
          <div className="my-1.5 h-px bg-border" />
          <button
            type="button"
            disabled={exporting}
            onClick={() => onSelectFormat('all-pdf', target.frameId)}
            className={itemClass}
          >
            <span className="text-[13.5px] font-medium text-foreground">All artboards</span>
            <span className="text-[12px] text-muted-foreground">
              All {totalFrames} artboards in order (.pdf)
            </span>
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => onSelectFormat('all-png-zip-2x', target.frameId)}
            className={itemClass}
          >
            <span className="text-[13.5px] font-medium text-foreground">All artboards</span>
            <span className="text-[12px] text-muted-foreground">
              All {totalFrames} artboards on this page (.png in a .zip)
            </span>
          </button>
        </>
      ) : null}

      <div className="my-1.5 h-px bg-border" />

      <button
        type="button"
        disabled={exporting}
        onClick={() => onSelectFormat('artifact-zip', target.frameId)}
        className={itemClass}
      >
        <span className="text-[13.5px] font-medium text-foreground">Entire artifact</span>
        <span className="text-[12px] text-muted-foreground">
          Source HTML, artboards & DESIGN.md (.zip)
        </span>
      </button>
      </div>
    </>
  );
};
