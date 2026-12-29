import React, { useEffect, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  MotionClipOutline,
  MotionCompositionOutline,
  MotionLocks,
  MotionPatchOp,
} from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import { useI18n } from '../../i18n';
import { MotionNotesPanel } from './MotionNotesPanel';
import {
  classifyClipEditabilityUi,
  readElementInlineStyleValue,
  resolveTimingEditIntent,
} from './motionModelHelpers';
import type {
  MotionBrandOutdatedDiffItem,
  MotionBrandOutdatedState,
  MotionResolvedPinView,
} from './motionTypes';

export interface MotionInspectorPanelProps {
  activeTab: 'inspector' | 'notes';
  composition: MotionCompositionOutline | null;
  outline?: readonly MotionCompositionOutline[];
  selectedClip: MotionClipOutline | null;
  selectedClipHtml?: string;
  motionLocks: MotionLocks;
  artifactLocked: boolean;
  brandOutdated?: boolean | MotionBrandOutdatedState;
  brandDiffPreview: readonly MotionBrandOutdatedDiffItem[] | null;
  pins: readonly MotionResolvedPinView[];
  currentTimeSec: number;
  fps: number;
  busy: boolean;
  onApplyPatch: (
    patch: MotionPatchOp,
    inversePatch?: MotionPatchOp,
    label?: string,
  ) => Promise<void>;
  onUpdateMotionLocks: (nextLocks: MotionLocks) => Promise<void>;
  onPreviewBrandSync: () => Promise<void>;
  onApplyBrandSync: () => Promise<void>;
  onSeek: (timeSec: number) => void;
  onAddNoteAtPlayhead: (body: string, clip?: MotionClipOutline | null) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
}

export const MotionInspectorPanel: React.FC<MotionInspectorPanelProps> = ({
  activeTab,
  composition,
  outline,
  selectedClip,
  selectedClipHtml,
  motionLocks,
  artifactLocked,
  brandOutdated,
  brandDiffPreview,
  pins,
  currentTimeSec,
  fps,
  busy,
  onApplyPatch,
  onUpdateMotionLocks,
  onPreviewBrandSync,
  onApplyBrandSync,
  onSeek,
  onAddNoteAtPlayhead,
  onOpenCommentsDrawer,
}) => {
  const { t } = useI18n();
  const [textDraft, setTextDraft] = useState(() => selectedClip?.textContent ?? selectedClip?.label ?? '');
  const [startDraft, setStartDraft] = useState(() => String(selectedClip?.startSec ?? 0));
  const [durationDraft, setDurationDraft] = useState(() => String(selectedClip?.durationSec ?? 1));
  const [volumeDraft, setVolumeDraft] = useState(1);
  const [audioMuted, setAudioMuted] = useState(false);
  const [colorDraft, setColorDraft] = useState(() => {
    const c = selectedClip ? readElementInlineStyleValue(selectedClipHtml, selectedClip.hfId, 'color', selectedClip.clipId) : null;
    return c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#ffffff';
  });
  const [fontSizeDraft, setFontSizeDraft] = useState(() =>
    (selectedClip ? readElementInlineStyleValue(selectedClipHtml, selectedClip.hfId, 'font-size', selectedClip.clipId) : null) ?? '',
  );
  const [opacityDraft, setOpacityDraft] = useState(() =>
    (selectedClip ? readElementInlineStyleValue(selectedClipHtml, selectedClip.hfId, 'opacity', selectedClip.clipId) : null) ?? '1',
  );

  useEffect(() => {
    if (!selectedClip) return;
    setTextDraft(selectedClip.textContent ?? selectedClip.label ?? '');
    setStartDraft(String(selectedClip.startSec));
    setDurationDraft(String(selectedClip.durationSec));
    const prevColor = readElementInlineStyleValue(
      selectedClipHtml,
      selectedClip.hfId,
      'color',
      selectedClip.clipId,
    );
    setColorDraft(prevColor && /^#[0-9a-fA-F]{6}$/.test(prevColor) ? prevColor : '#ffffff');
    setFontSizeDraft(
      readElementInlineStyleValue(
        selectedClipHtml,
        selectedClip.hfId,
        'font-size',
        selectedClip.clipId,
      ) ?? '',
    );
    setOpacityDraft(
      readElementInlineStyleValue(
        selectedClipHtml,
        selectedClip.hfId,
        'opacity',
        selectedClip.clipId,
      ) ?? '1',
    );
  }, [selectedClip, selectedClipHtml]);

  if (activeTab === 'notes') {
    return (
      <MotionNotesPanel
        selectedClip={selectedClip}
        pins={pins}
        currentTimeSec={currentTimeSec}
        fps={fps}
        busy={busy}
        onSeek={onSeek}
        onAddNoteAtPlayhead={onAddNoteAtPlayhead}
        onOpenCommentsDrawer={onOpenCommentsDrawer}
      />
    );
  }

  const isBrandOutdated =
    typeof brandOutdated === 'boolean' ? brandOutdated : Boolean(brandOutdated?.outdated);
  const compId = composition?.compositionId ?? 'root';
  const compLocked =
    motionLocks.compositions.includes(compId) ||
    Boolean(composition?.filePath && motionLocks.compositions.includes(composition.filePath));
  const owningComposition = selectedClip
    ? outline?.find((c) => c.compositionId === selectedClip.compositionId)
    : undefined;
  const elementLockKey = selectedClip ? `${selectedClip.compositionId}:${selectedClip.hfId}` : '';
  const clipDirectlyLocked = selectedClip
    ? motionLocks.elements.includes(elementLockKey) ||
      motionLocks.elements.includes(selectedClip.hfId)
    : false;
  const trackLocked = selectedClip
    ? motionLocks.tracks.includes(selectedClip.trackIndex)
    : false;

  const clipUi = selectedClip
    ? classifyClipEditabilityUi(
        owningComposition?.locked ? { ...selectedClip, locked: true } : selectedClip,
        motionLocks,
        artifactLocked,
        owningComposition?.filePath,
      )
    : null;

  const toggleArrayItem = <T,>(arr: readonly T[], item: T): T[] =>
    arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item];

  const toggleElementLock = (): string[] => {
    if (!selectedClip) return [...motionLocks.elements];
    if (clipDirectlyLocked) {
      return motionLocks.elements.filter(
        (key) => key !== elementLockKey && key !== selectedClip.hfId,
      );
    }
    return [...motionLocks.elements, elementLockKey];
  };

  return (
    <div className="ae-scroll-y flex h-full flex-col gap-3.5 p-3.5 text-[12px]">
      {isBrandOutdated ? (
        <div className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3">
          <div className="flex items-start gap-2">
            <Icon icon="lucide:sparkles" className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <div className="text-[12px] font-semibold text-foreground">
                {t('motion.brandOutdatedTitle')}
              </div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {t('motion.brandOutdatedDesc')}
              </p>
            </div>
          </div>
          {brandDiffPreview && brandDiffPreview.length > 0 ? (
            <div className="space-y-1 rounded-lg border border-border bg-surface p-2 text-[11px]">
              {brandDiffPreview.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">
                    {item.alias || item.artifactId || item.kind || 'Brand Ref'}
                  </span>
                  <span className="font-mono text-[10.5px] text-muted-foreground">
                    {item.summary || `rev ${item.previousRevision ?? '—'} → ${item.currentRevision ?? 'latest'}`}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <div className="flex items-center gap-1.5">
            <Button variant="default" size="xs" disabled={busy} onClick={() => void onPreviewBrandSync()}>
              {t('motion.brandPreviewSync')}
            </Button>
            <Button variant="primary" size="xs" disabled={busy || artifactLocked} onClick={() => void onApplyBrandSync()}>
              {t('motion.brandApplySync')}
            </Button>
          </div>
        </div>
      ) : null}

      {!selectedClip || !clipUi ? (
        <div className="rounded-xl border border-dashed border-border-strong p-4 text-center text-[12px] leading-relaxed text-muted-foreground">
          {t('motion.inspectorNoSelection')}
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-border bg-surface-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[12.5px] font-semibold text-foreground">{selectedClip.label}</div>
              <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                {selectedClip.compositionId} · #{selectedClip.hfId}
              </div>
            </div>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                clipUi.tier === 'direct'
                  ? 'bg-emerald-500/15 text-emerald-700'
                  : clipUi.tier === 'splittable'
                    ? 'bg-amber-500/20 text-amber-800'
                    : 'bg-slate-500/20 text-foreground'
              }`}
            >
              {clipUi.tier === 'direct'
                ? t('motion.tierDirect')
                : clipUi.tier === 'splittable'
                  ? t('motion.tierSplittable')
                  : t('motion.tierScript')}
            </span>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-muted-foreground">
              {t('motion.inspectorTextLabel')}
            </label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={textDraft}
                disabled={clipUi.isLocked || busy}
                onChange={(e) => setTextDraft(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-border-strong bg-background px-2.5 py-1 text-[12px] text-foreground outline-none focus:border-accent disabled:opacity-50"
              />
              <Button
                variant="default"
                size="xs"
                disabled={
                  clipUi.isLocked ||
                  busy ||
                  textDraft === (selectedClip.textContent ?? selectedClip.label ?? '')
                }
                onClick={() =>
                  void onApplyPatch(
                    { op: 'set-text', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, text: textDraft },
                    { op: 'set-text', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, text: selectedClip.textContent ?? selectedClip.label },
                    `Edit text ${selectedClip.hfId}`,
                  )
                }
              >
                {t('common.save')}
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">{t('motion.inspectorStartSec')}</label>
              <input
                type="number"
                step="0.05"
                min="0"
                value={startDraft}
                disabled={!clipUi.canDragTiming || busy}
                onChange={(e) => setStartDraft(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-background px-2 py-1 font-mono text-[12px] text-foreground outline-none focus:border-accent disabled:opacity-50"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">{t('motion.inspectorDurationSec')}</label>
              <input
                type="number"
                step="0.05"
                min="0.1"
                value={durationDraft}
                disabled={!clipUi.canDragTiming || busy}
                onChange={(e) => setDurationDraft(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-background px-2 py-1 font-mono text-[12px] text-foreground outline-none focus:border-accent disabled:opacity-50"
              />
            </div>
          </div>

          {clipUi.tier === 'script-bound' ? (
            <Button
              variant="default"
              size="xs"
              className="w-full"
              disabled={busy}
              onClick={() =>
                void onAddNoteAtPlayhead(
                  `Please adjust the script-bound timing of "${selectedClip.label}" (${selectedClip.hfId}).`,
                  selectedClip,
                )
              }
            >
              <Icon icon="lucide:sparkles" className="h-3.5 w-3.5 text-accent" />
              {t('motion.askAgentTiming')}
            </Button>
          ) : (
            <Button
              variant="default"
              size="xs"
              className="w-full"
              disabled={!clipUi.canDragTiming || busy}
              onClick={() => {
                const nextStart = Number(startDraft);
                const nextDur = Number(durationDraft);
                if (!Number.isFinite(nextStart) || !Number.isFinite(nextDur)) return;
                const intent = resolveTimingEditIntent({
                  clip: selectedClip,
                  nextStartSec: nextStart,
                  nextDurationSec: nextDur,
                  locks: motionLocks,
                  artifactLocked,
                });
                if (intent.kind === 'apply-direct') {
                  void onApplyPatch(intent.patch, intent.inversePatch, 'Update timing');
                } else if (intent.kind === 'prompt-split') {
                  void onApplyPatch(intent.prompt.splitPatch, undefined, 'Split & update timing');
                }
              }}
            >
              {clipUi.requiresSplitPrompt ? t('motion.splitAndMove') : t('common.save')}
            </Button>
          )}

          {(selectedClip.tagName ?? '').toLowerCase() === 'audio' ||
          (selectedClip.tagName ?? '').toLowerCase() === 'video' ? (
            <div className="space-y-1.5 border-t border-border pt-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t('motion.inspectorAudioVolume')} ({Math.round(volumeDraft * 100)}%)
                </span>
                <Switch
                  checked={!audioMuted}
                  disabled={clipUi.isLocked || busy}
                  onCheckedChange={(unmuted) => {
                    const nextMuted = !unmuted;
                    setAudioMuted(nextMuted);
                    void onApplyPatch({ op: 'set-audio', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, muted: nextMuted, volume: volumeDraft });
                  }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={volumeDraft}
                disabled={clipUi.isLocked || busy}
                onChange={(e) => setVolumeDraft(Number(e.target.value))}
                onPointerUp={() =>
                  void onApplyPatch({ op: 'set-audio', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, volume: volumeDraft, muted: audioMuted })
                }
                className="w-full cursor-pointer accent-[var(--color-accent)]"
              />
            </div>
          ) : null}

          <div className="space-y-2 border-t border-border pt-2.5">
            <div className="text-[11px] font-semibold text-muted-foreground">{t('motion.inspectorStyleHeading')}</div>
            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
                <span>{t('motion.inspectorColor')}</span>
                <input
                  type="color"
                  value={colorDraft}
                  disabled={clipUi.isLocked || busy}
                  onChange={(e) => {
                    const nextColor = e.target.value;
                    const prevColor = readElementInlineStyleValue(
                      selectedClipHtml,
                      selectedClip.hfId,
                      'color',
                      selectedClip.clipId,
                    );
                    setColorDraft(nextColor);
                    void onApplyPatch(
                      { op: 'set-style', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, styles: { color: nextColor } },
                      { op: 'set-style', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, styles: { color: prevColor } },
                      `Style color ${selectedClip.hfId}`,
                    );
                  }}
                  className="h-7 w-full cursor-pointer rounded border border-border bg-background p-0.5"
                />
              </label>
              <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
                <span>{t('motion.inspectorFontSize')}</span>
                <input
                  type="text"
                  placeholder="48px"
                  value={fontSizeDraft}
                  disabled={clipUi.isLocked || busy}
                  onChange={(e) => setFontSizeDraft(e.target.value)}
                  onBlur={() => {
                    if (!fontSizeDraft.trim()) return;
                    const prevFontSize = readElementInlineStyleValue(
                      selectedClipHtml,
                      selectedClip.hfId,
                      'font-size',
                      selectedClip.clipId,
                    );
                    void onApplyPatch(
                      { op: 'set-style', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, styles: { fontSize: fontSizeDraft.trim() } },
                      { op: 'set-style', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, styles: { fontSize: prevFontSize } },
                      `Style fontSize ${selectedClip.hfId}`,
                    );
                  }}
                  className="h-7 w-full rounded border border-border-strong bg-background px-1.5 font-mono text-[11px] text-foreground"
                />
              </label>
              <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
                <span>{t('motion.inspectorOpacity')}</span>
                <input
                  type="text"
                  placeholder="1.0"
                  value={opacityDraft}
                  disabled={clipUi.isLocked || busy}
                  onChange={(e) => setOpacityDraft(e.target.value)}
                  onBlur={() => {
                    if (!opacityDraft.trim()) return;
                    const prevOpacity = readElementInlineStyleValue(
                      selectedClipHtml,
                      selectedClip.hfId,
                      'opacity',
                      selectedClip.clipId,
                    );
                    void onApplyPatch(
                      { op: 'set-style', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, styles: { opacity: opacityDraft.trim() } },
                      { op: 'set-style', compositionId: selectedClip.compositionId, hfId: selectedClip.hfId, styles: { opacity: prevOpacity } },
                      `Style opacity ${selectedClip.hfId}`,
                    );
                  }}
                  className="h-7 w-full rounded border border-border-strong bg-background px-1.5 font-mono text-[11px] text-foreground"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-2 rounded-xl border border-border bg-surface-elevated p-3">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-foreground">
          <Icon icon="lucide:lock" className="h-3.5 w-3.5 text-amber-600" />
          <span>{t('motion.inspectorLocksHeading')}</span>
        </div>
        <label className="flex items-center justify-between gap-2 text-[11.5px]">
          <span className="truncate text-foreground">{t('motion.lockComposition')}</span>
          <Switch
            checked={compLocked}
            disabled={artifactLocked || busy}
            onCheckedChange={() =>
              void onUpdateMotionLocks({ ...motionLocks, compositions: toggleArrayItem(motionLocks.compositions, compId) })
            }
          />
        </label>
        {selectedClip ? (
          <>
            <label className="flex items-center justify-between gap-2 text-[11.5px]">
              <span className="truncate text-foreground">{t('motion.lockTrack', { track: selectedClip.trackIndex })}</span>
              <Switch
                checked={trackLocked}
                disabled={artifactLocked || busy}
                onCheckedChange={() =>
                  void onUpdateMotionLocks({ ...motionLocks, tracks: toggleArrayItem(motionLocks.tracks, selectedClip.trackIndex) })
                }
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-[11.5px]">
              <span className="truncate text-foreground">{t('motion.lockElement', { hfId: selectedClip.hfId })}</span>
              <Switch
                checked={clipDirectlyLocked}
                disabled={artifactLocked || busy}
                onCheckedChange={() =>
                  void onUpdateMotionLocks({ ...motionLocks, elements: toggleElementLock() })
                }
              />
            </label>
          </>
        ) : null}
      </div>
    </div>
  );
};
