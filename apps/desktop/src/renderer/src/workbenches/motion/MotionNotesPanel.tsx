import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { MotionClipOutline } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { useI18n } from '../../i18n';
import { formatMotionTimecode } from './motionModelHelpers';
import type { MotionResolvedPinView } from './motionTypes';

export interface MotionNotesPanelProps {
  selectedClip: MotionClipOutline | null;
  pins: readonly MotionResolvedPinView[];
  currentTimeSec: number;
  fps: number;
  busy: boolean;
  onSeek: (timeSec: number) => void;
  onAddNoteAtPlayhead: (body: string, clip?: MotionClipOutline | null) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
}

export const MotionNotesPanel: React.FC<MotionNotesPanelProps> = ({
  selectedClip,
  pins,
  currentTimeSec,
  fps,
  busy,
  onSeek,
  onAddNoteAtPlayhead,
  onOpenCommentsDrawer,
}) => {
  const { t } = useI18n();
  const [noteDraft, setNoteDraft] = useState('');

  return (
    <div className="ae-scroll-y flex h-full flex-col gap-3 p-3.5 text-[12px]">
      <div className="rounded-xl border border-border bg-surface-elevated p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-semibold text-foreground">
            {t('motion.notesAddAtPlayhead', {
              time: formatMotionTimecode(currentTimeSec, fps),
            })}
          </span>
          {selectedClip ? (
            <span className="rounded bg-violet-500/12 px-1.5 py-0.5 font-mono text-[10.5px] text-violet-700">
              #{selectedClip.hfId}
            </span>
          ) : null}
        </div>
        <textarea
          rows={2}
          value={noteDraft}
          placeholder={t('motion.stageNotePlaceholder')}
          onChange={(e) => setNoteDraft(e.target.value)}
          className="w-full rounded-lg border border-border-strong bg-background px-2.5 py-1.5 text-[12px] text-foreground outline-none focus:border-accent"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          {onOpenCommentsDrawer ? (
            <Button variant="ghost" size="xs" onClick={onOpenCommentsDrawer}>
              <Icon icon="lucide:message-circle-more" className="h-3.5 w-3.5" />
              {t('canvas.commentsTooltip')}
            </Button>
          ) : (
            <span />
          )}
          <Button
            variant="primary"
            size="xs"
            disabled={busy || !noteDraft.trim()}
            onClick={() => {
              const body = noteDraft.trim();
              setNoteDraft('');
              void onAddNoteAtPlayhead(body, selectedClip);
            }}
          >
            <Icon icon="lucide:pin" className="h-3.5 w-3.5" />
            {t('motion.stagePinNote')}
          </Button>
        </div>
      </div>

      {pins.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong p-4 text-center text-[12px] text-muted-foreground">
          {t('motion.notesEmpty')}
        </div>
      ) : (
        <div className="space-y-2">
          {pins.map((pin) => {
            const toneClass =
              pin.resolutionStatus === 'resolved-live'
                ? 'border-violet-500/30 bg-violet-500/10 text-violet-700'
                : pin.resolutionStatus === 'element-missing'
                  ? 'border-amber-500/40 bg-amber-500/12 text-amber-800'
                  : 'border-dashed border-border-strong bg-surface-elevated text-muted-foreground';
            const badgeText =
              pin.resolutionStatus === 'resolved-live'
                ? t('motion.pinLive', { time: formatMotionTimecode(pin.pinTimeSec, fps) })
                : pin.resolutionStatus === 'element-missing'
                  ? t('motion.pinMissingElement', { label: pin.displayLabel })
                  : t('motion.pinSceneOrphaned', {
                      time: formatMotionTimecode(pin.pinTimeSec, fps),
                    });

            return (
              <button
                key={pin.commentId}
                type="button"
                onClick={() => onSeek(pin.pinTimeSec)}
                className="flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border border-border bg-surface-elevated p-2.5 text-left transition-colors hover:border-border-strong"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${toneClass}`}
                  >
                    <Icon
                      icon={
                        pin.resolutionStatus === 'element-missing'
                          ? 'heroicons:exclamation-triangle'
                          : 'lucide:pin'
                      }
                      className="h-3 w-3"
                    />
                    <span className="truncate">{badgeText}</span>
                  </span>
                  <span className="font-mono text-[10.5px] text-muted-foreground">
                    {pin.compositionId}
                  </span>
                </div>
                <p className="text-[12px] leading-snug text-foreground">{pin.body}</p>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
