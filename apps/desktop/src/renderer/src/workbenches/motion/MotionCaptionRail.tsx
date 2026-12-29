import React, { useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { useI18n } from '../../i18n';
import { formatMotionTimecode } from './motionModelHelpers';
import type { MotionCaptionSegmentItem } from './motionTypes';

export interface MotionCaptionRailProps {
  segments: readonly MotionCaptionSegmentItem[];
  durationSec: number;
  fps: number;
  currentTimeSec: number;
  locked: boolean;
  busy: boolean;
  onSeek: (timeSec: number) => void;
  onImportCaptionsFile: (file: File) => Promise<void>;
  onUpdateSegmentText: (segmentId: string, nextText: string) => Promise<void>;
}

export const MotionCaptionRail: React.FC<MotionCaptionRailProps> = ({
  segments,
  durationSec,
  fps,
  currentTimeSec,
  locked,
  busy,
  onSeek,
  onImportCaptionsFile,
  onUpdateSegmentText,
}) => {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');

  const safeDuration = Math.max(0.5, durationSec || 6);

  const handleCommitEdit = async (seg: MotionCaptionSegmentItem) => {
    const trimmed = draftText.trim();
    setEditingId(null);
    if (!trimmed || trimmed === seg.text || locked) return;
    await onUpdateSegmentText(seg.id, trimmed);
  };

  return (
    <div className="flex min-h-9 items-stretch border-b border-border/70 bg-surface/60">
      <input
        ref={fileInputRef}
        type="file"
        accept=".srt,.vtt,.json,text/vtt,application/x-subrip"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void onImportCaptionsFile(file);
          }
          e.target.value = '';
        }}
      />

      <div className="flex w-44 shrink-0 items-center justify-between gap-1.5 border-r border-border px-2.5 py-1 text-[11.5px]">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <Icon icon="lucide:languages" className="h-3.5 w-3.5 text-violet-500" />
          <span className="truncate">{t('motion.laneCaptions')}</span>
        </div>
        <button
          type="button"
          disabled={locked || busy}
          onClick={() => fileInputRef.current?.click()}
          title={t('motion.importCaptions')}
          className="inline-flex h-5.5 cursor-pointer items-center gap-1 rounded-md border border-border bg-surface-elevated px-1.5 text-[10.5px] font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground disabled:pointer-events-none disabled:opacity-45"
        >
          <Icon icon="heroicons:arrow-up-tray" className="h-3 w-3" />
          <span>SRT</span>
        </button>
      </div>

      <div className="relative min-w-0 flex-1 overflow-hidden px-1 py-1">
        {segments.length === 0 ? (
          <div className="flex h-full items-center justify-between gap-2 px-2 text-[11px] text-muted-foreground">
            <span className="truncate">{t('motion.captionsEmpty')}</span>
            {!locked ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="shrink-0 cursor-pointer font-medium text-accent hover:underline"
              >
                {t('motion.importCaptions')}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="relative h-7 w-full">
            {segments.map((seg) => {
              const leftPct = Math.max(0, Math.min(99, (seg.startSec / safeDuration) * 100));
              const widthPct = Math.max(
                2.5,
                Math.min(100 - leftPct, ((seg.endSec - seg.startSec) / safeDuration) * 100),
              );
              const isActive =
                currentTimeSec >= seg.startSec && currentTimeSec <= seg.endSec;
              const isOpen = editingId === seg.id;

              return (
                <Popover
                  key={seg.id}
                  open={isOpen}
                  onOpenChange={(nextOpen) => {
                    if (nextOpen) {
                      onSeek(seg.startSec);
                      if (!locked) {
                        setDraftText(seg.text);
                        setEditingId(seg.id);
                      }
                    } else if (isOpen) {
                      setEditingId(null);
                    }
                  }}
                >
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onSeek(seg.startSec)}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={`${formatMotionTimecode(seg.startSec, fps)} – ${formatMotionTimecode(seg.endSec, fps)}: ${seg.text}`}
                      className={`absolute top-0.5 flex h-6 cursor-pointer items-center truncate rounded-md border px-1.5 text-left text-[11px] transition-colors ${
                        isActive
                          ? 'border-violet-500/60 bg-violet-500/18 font-medium text-foreground'
                          : 'border-violet-500/25 bg-violet-500/8 text-foreground/85 hover:border-violet-500/45'
                      }`}
                    >
                      <span className="truncate">{seg.text}</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-72 space-y-2.5 p-3">
                    <div className="text-[11.5px] font-semibold text-foreground">
                      {t('motion.captionsEditTitle', {
                        start: formatMotionTimecode(seg.startSec, fps),
                        end: formatMotionTimecode(seg.endSec, fps),
                      })}
                    </div>
                    <textarea
                      rows={2}
                      value={draftText}
                      disabled={locked || busy}
                      onChange={(e) => setDraftText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleCommitEdit(seg);
                        }
                      }}
                      className="w-full rounded-lg border border-border-strong bg-background px-2.5 py-1.5 text-[12px] text-foreground outline-none focus:border-accent"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingId(null)}
                      >
                        {t('common.cancel')}
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={locked || busy || !draftText.trim()}
                        onClick={() => void handleCommitEdit(seg)}
                      >
                        {t('common.save')}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
