import React, { useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { MotionClipOutline } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { useI18n } from '../../i18n';
import { copyTextToClipboard, type CustomWorkbenchProps } from '../sharedWorkbenchTypes';
import { MotionHeaderBar } from './MotionHeaderBar';
import { MotionInspectorPanel } from './MotionInspectorPanel';
import { MotionRenderPanel } from './MotionRenderPanel';
import { MotionStage } from './MotionStage';
import { MotionTimeline } from './MotionTimeline';
import { ToolchainInstallDialog } from './ToolchainInstallDialog';
import {
  buildSpatiotemporalCommentAnchor,
  buildStageMovePatchPair,
  buildStageNoteCommentAnchor,
  buildStageTextPatchPair,
  resolveCompositionHtmlFromState,
  resolveCompositionSceneStartSec,
  syncOutlineWithMotionLocks,
} from './motionModelHelpers';
import {
  STARTER_MOTION_ROOT_HTML,
  useMotionWorkbenchController,
} from './useMotionWorkbenchController';

export const MotionWorkbench: React.FC<CustomWorkbenchProps> = (props) => {
  const { project, detail, onCreateItemComment, onOpenCommentsDrawer, onNotify } = props;
  const { t } = useI18n();
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const ctrl = useMotionWorkbenchController(props);

  const handleCopyPrompt = async () => {
    const prompt = `/motion-video Refine Motion artifact "${detail.meta.title}" (projectId="${project.id}", artifactId="${detail.meta.id}").`;
    const ok = await copyTextToClipboard(prompt);
    if (ok) {
      setCopiedPrompt(true);
      onNotify?.(t('motion.copiedPrompt'));
      if (typeof window !== 'undefined') {
        window.setTimeout(() => setCopiedPrompt(false), 1800);
      }
    }
  };

  const isEmptyProject =
    !ctrl.initialLoading &&
    ctrl.allClips.length === 0 &&
    ctrl.captionSegments.length === 0 &&
    !ctrl.forceOpenStudio;

  return (
    <div
      className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground"
      onDragOver={(e) => {
        if (ctrl.effectiveLocked) return;
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void ctrl.handleImportedFile(file);
      }}
    >
      <input
        ref={mediaInputRef}
        type="file"
        accept=".mp4,.webm,.mov,.mp3,.wav,.m4a,.srt,.vtt,video/*,audio/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void ctrl.handleImportedFile(file);
          e.target.value = '';
        }}
      />

      {dragActive && !ctrl.effectiveLocked ? (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-violet-500 bg-violet-500/12 backdrop-blur-xs">
          <div className="flex items-center gap-2 rounded-xl bg-surface px-4 py-2.5 text-[13px] font-semibold text-foreground shadow-md">
            <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4 text-violet-600" />
            <span>{t('motion.dropHint')}</span>
          </div>
        </div>
      ) : null}

      {ctrl.errorState ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2 text-[12px] text-danger">
          <div className="flex items-center gap-2">
            <Icon icon="heroicons:exclamation-triangle" className="h-4 w-4 shrink-0" />
            <span>{ctrl.errorState.message}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {ctrl.errorState.retry ? (
              <Button
                variant="danger"
                size="xs"
                disabled={ctrl.effectiveBusy}
                onClick={() => void ctrl.runGuarded(ctrl.errorState!.retry!)}
              >
                <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5" />
                {t('common.retry')}
              </Button>
            ) : null}
            <Button variant="ghost" size="xs" onClick={() => ctrl.setErrorState(null)}>
              {t('common.close')}
            </Button>
          </div>
        </div>
      ) : null}

      <MotionHeaderBar
        compositions={ctrl.compositions}
        activeComposition={ctrl.activeComposition}
        activeCompId={ctrl.activeCompId}
        widthVal={ctrl.widthVal}
        heightVal={ctrl.heightVal}
        fpsVal={ctrl.fpsVal}
        revision={ctrl.motionState?.revision ?? 1}
        undoStack={ctrl.undoStack}
        toolchainStatus={ctrl.toolchainStatus}
        drawerTab={ctrl.drawerTab}
        pinCount={ctrl.pins.length}
        copiedPrompt={copiedPrompt}
        effectiveLocked={ctrl.effectiveLocked}
        effectiveBusy={ctrl.effectiveBusy}
        onSelectComposition={(compId) => {
          ctrl.setActiveCompId(compId);
          void ctrl.runGuarded(() => ctrl.refreshState(compId));
        }}
        onUndo={() => void ctrl.handleUndo()}
        onRedo={() => void ctrl.handleRedo()}
        onTriggerMediaImport={() => mediaInputRef.current?.click()}
        onOpenToolchainDialog={() => ctrl.setToolchainDialogOpen(true)}
        onCopyPrompt={() => void handleCopyPrompt()}
        onSelectDrawerTab={ctrl.setDrawerTab}
      />

      {ctrl.initialLoading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-muted-foreground">
          <div className="h-52 w-full max-w-2xl animate-pulse rounded-2xl border border-border bg-surface-elevated" />
          <span className="text-[12.5px]">{t('motion.loading')}</span>
        </div>
      ) : isEmptyProject ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex max-w-lg flex-col items-center rounded-2xl border border-dashed border-border-strong bg-surface p-8 text-center">
            <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-violet-500/25 bg-violet-500/10 text-violet-600">
              <Icon icon="lucide:film" className="h-6 w-6" />
            </div>
            <h3 className="text-[15px] font-semibold text-foreground">{t('motion.emptyTitle')}</h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
              {t('motion.emptyDesc')}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={ctrl.effectiveLocked || ctrl.effectiveBusy}
                onClick={() =>
                  void ctrl.runGuarded(async () => {
                    const next = await ctrl.apiClient.putMotionArtifact({
                      title: detail.meta.title,
                      width: 1920,
                      height: 1080,
                      fps: 30,
                      files: { 'index.html': STARTER_MOTION_ROOT_HTML },
                    });
                    ctrl.setMotionState(next);
                    ctrl.setForceOpenStudio(true);
                  })
                }
              >
                <Icon icon="lucide:sparkles" className="h-4 w-4" />
                {t('motion.initStarter')}
              </Button>
              <Button
                variant="default"
                size="sm"
                disabled={ctrl.effectiveLocked || ctrl.effectiveBusy}
                onClick={() => mediaInputRef.current?.click()}
              >
                <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                {t('motion.importMedia')}
              </Button>
              <Button variant="default" size="sm" onClick={() => ctrl.setForceOpenStudio(true)}>
                {t('motion.openWorkspace')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void handleCopyPrompt()}>
                {t('motion.copyPrompt')}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <MotionStage
              preparedPreviewHtml={ctrl.motionState?.preparedPreviewHtml ?? ''}
              runtimeUrl={ctrl.apiClient.getRuntimeScriptUrl()}
              compositionId={ctrl.activeComposition?.compositionId ?? 'root'}
              width={ctrl.widthVal}
              height={ctrl.heightVal}
              fps={ctrl.fpsVal}
              durationSec={ctrl.durationVal}
              currentTimeSec={ctrl.currentTimeSec}
              selectedClip={ctrl.selectedClip}
              selectedTarget={ctrl.selectedTarget}
              clips={ctrl.allClips}
              outline={ctrl.compositions}
              motionLocks={ctrl.motionLocks}
              locked={ctrl.effectiveLocked}
              busy={ctrl.effectiveBusy}
              addNoteMode={ctrl.addNoteMode}
              onToggleAddNoteMode={ctrl.setAddNoteMode}
              onTimeChange={ctrl.setCurrentTimeSec}
              onSelectHfId={ctrl.setSelectedHfId}
              onSelectTarget={ctrl.setSelectedTarget}
              onCommitMoveElement={async (hfId, dx, dy, explicitCompId) => {
                const activeId = ctrl.activeComposition?.compositionId ?? 'root';
                const resolvedPreview = buildStageMovePatchPair({
                  rawTargetId: hfId,
                  explicitCompositionId: explicitCompId,
                  dx,
                  dy,
                  activeCompositionId: activeId,
                  outline: ctrl.compositions,
                  currentTimeSec: ctrl.currentTimeSec,
                });
                const previousHtml = resolveCompositionHtmlFromState(
                  ctrl.motionState,
                  resolvedPreview.owningCompositionId,
                  activeId,
                );
                const pair = buildStageMovePatchPair({
                  rawTargetId: hfId,
                  explicitCompositionId: resolvedPreview.owningCompositionId,
                  dx,
                  dy,
                  activeCompositionId: activeId,
                  outline: ctrl.compositions,
                  currentTimeSec: ctrl.currentTimeSec,
                  previousHtml,
                });
                await ctrl.applyPatchWithHistory(
                  pair.forwardPatch,
                  pair.inversePatch,
                  `Move ${pair.hfId}`,
                );
              }}
              onCommitInlineText={async (hfId, nextText, explicitCompId) => {
                const pair = buildStageTextPatchPair({
                  rawTargetId: hfId,
                  explicitCompositionId: explicitCompId,
                  nextText,
                  activeCompositionId: ctrl.activeComposition?.compositionId ?? 'root',
                  outline: ctrl.compositions,
                  currentTimeSec: ctrl.currentTimeSec,
                });
                await ctrl.applyPatchWithHistory(
                  pair.forwardPatch,
                  pair.inversePatch,
                  `Edit text ${pair.hfId}`,
                );
              }}
              onCreateStageNote={async ({ xRatio, yRatio, hfId, compositionId, timeSec, body }) => {
                const anchor = buildStageNoteCommentAnchor({
                  xRatio,
                  yRatio,
                  hfId,
                  explicitCompositionId: compositionId,
                  timeSec,
                  activeCompositionId: ctrl.activeComposition?.compositionId ?? 'root',
                  outline: ctrl.compositions,
                });
                await ctrl.runGuarded(() => onCreateItemComment(anchor, body));
              }}
              onSelectAspectPreset={async (preset) => {
                if (!ctrl.motionState?.html) return;
                await ctrl.runGuarded(async () => {
                  const next = await ctrl.apiClient.putMotionArtifact({
                    width: preset.width,
                    height: preset.height,
                    aspectPreset: preset.id,
                    files: { [ctrl.activeComposition?.filePath ?? 'index.html']: ctrl.motionState!.html! },
                    expectedRevision: ctrl.motionState!.revision,
                  });
                  ctrl.setMotionState(next);
                });
              }}
            />

            <MotionTimeline
              lanes={ctrl.lanes}
              captionSegments={ctrl.captionSegments}
              pins={ctrl.pins}
              waveformsBySrc={ctrl.waveformsBySrc}
              durationSec={ctrl.durationVal}
              fps={ctrl.fpsVal}
              currentTimeSec={ctrl.currentTimeSec}
              selectedHfId={ctrl.selectedHfId}
              motionLocks={ctrl.motionLocks}
              artifactLocked={ctrl.effectiveLocked}
              busy={ctrl.effectiveBusy}
              onSeek={ctrl.setCurrentTimeSec}
              onSelectClip={(clip: MotionClipOutline) =>
                ctrl.setSelectedTarget({
                  compositionId: clip.compositionId,
                  hfId: clip.hfId,
                  previewSelectId: clip.hfId,
                })
              }
              onToggleTrackLock={async (trackIndex) => {
                const nextTracks = ctrl.motionLocks.tracks.includes(trackIndex)
                  ? ctrl.motionLocks.tracks.filter((tr) => tr !== trackIndex)
                  : [...ctrl.motionLocks.tracks, trackIndex];
                await ctrl.runGuarded(async () => {
                  const res = await ctrl.apiClient.putMotionLocks({ ...ctrl.motionLocks, tracks: nextTracks });
                  ctrl.setMotionState((prev) =>
                    prev
                      ? {
                          ...prev,
                          motionLocks: res.motionLocks,
                          outline: syncOutlineWithMotionLocks(prev.outline, res.motionLocks),
                        }
                      : prev,
                  );
                });
              }}
              onApplyTimingPatch={ctrl.applyPatchWithHistory}
              onSendTimingNoteToAgent={async (clip, noteBody) => {
                const targetComp = ctrl.compositions.find((c) => c.compositionId === clip.compositionId);
                const sceneStartSec = resolveCompositionSceneStartSec(ctrl.compositions, clip.compositionId);
                const anchor = buildSpatiotemporalCommentAnchor({
                  xRatio: 0.5,
                  yRatio: 0.5,
                  compositionId: clip.compositionId,
                  ...(targetComp && !targetComp.isRoot ? { compositionSrc: targetComp.filePath } : {}),
                  clip,
                  currentTimeSec: sceneStartSec + clip.startSec,
                  sceneStartSec,
                });
                await ctrl.runGuarded(() => onCreateItemComment(anchor, noteBody));
                ctrl.setDrawerTab('notes');
              }}
              onImportCaptionsFile={ctrl.handleImportedFile}
              onUpdateCaptionSegment={async (segmentId, nextText) => {
                const updated = ctrl.captionSegments.map((s) => (s.id === segmentId ? { ...s, text: nextText } : s));
                ctrl.setCaptionSegments(updated);
                await ctrl.runGuarded(async () => {
                  await ctrl.apiClient.manageMotionMedia({
                    action: 'import_captions',
                    format: 'json',
                    content: JSON.stringify(updated.map((s) => ({ id: s.id, text: s.text, start: s.startSec, end: s.endSec }))),
                  });
                  await ctrl.refreshState();
                });
              }}
            />
          </div>

          <aside className="w-80 shrink-0 border-l border-border bg-surface">
            {ctrl.drawerTab === 'render' ? (
              <MotionRenderPanel
                renderModel={ctrl.renderModel}
                compositions={ctrl.compositions}
                activeCompositionId={ctrl.activeComposition?.compositionId ?? 'root'}
                width={ctrl.widthVal}
                height={ctrl.heightVal}
                defaultFps={ctrl.fpsVal}
                inspectResult={ctrl.inspectResult}
                locked={ctrl.effectiveLocked}
                busy={ctrl.effectiveBusy}
                getPreviewAssetUrl={(rel) => ctrl.apiClient.getPreviewAssetUrl(rel)}
                onInspect={async (visualSweep) => {
                  await ctrl.runGuarded(async () => {
                    ctrl.setInspectResult(await ctrl.apiClient.inspectMotionArtifact({ visualSweep }));
                  });
                }}
                onStartRender={async (params) => {
                  await ctrl.runGuarded(async () => {
                    const res = await ctrl.apiClient.manageMotionRenders({ action: 'start', ...params });
                    if (res.job) ctrl.setMotionState((prev) => (prev ? { ...prev, activeRenderJob: res.job ?? null } : prev));
                  });
                }}
                onCancelRender={async (jobId) => {
                  await ctrl.runGuarded(async () => {
                    await ctrl.apiClient.manageMotionRenders({ action: 'cancel', jobId });
                    await ctrl.refreshState();
                  });
                }}
                onPinRelease={async (jobId, label) => {
                  await ctrl.runGuarded(async () => {
                    await ctrl.apiClient.manageMotionMedia({ action: 'pin_release', ...(jobId ? { jobId } : {}), label });
                    onNotify?.(t('motion.renderPinnedToast', { label }));
                    await ctrl.refreshState();
                  });
                }}
                onRestoreRelease={async (releaseId, label) => {
                  await ctrl.runGuarded(async () => {
                    await ctrl.apiClient.manageMotionMedia({ action: 'restore_release', releaseId });
                    onNotify?.(t('motion.renderRestoredToast', { label }));
                    await ctrl.refreshState();
                  });
                }}
              />
            ) : (
              <MotionInspectorPanel
                activeTab={ctrl.drawerTab}
                composition={ctrl.activeComposition}
                outline={ctrl.compositions}
                selectedClip={ctrl.selectedClip}
                selectedClipHtml={
                  ctrl.selectedClip
                    ? resolveCompositionHtmlFromState(
                        ctrl.motionState,
                        ctrl.selectedClip.compositionId,
                        ctrl.activeComposition?.compositionId,
                      )
                    : undefined
                }
                motionLocks={ctrl.motionLocks}
                artifactLocked={ctrl.effectiveLocked}
                brandOutdated={ctrl.motionState?.brandOutdated}
                brandDiffPreview={ctrl.brandDiffPreview}
                pins={ctrl.pins}
                currentTimeSec={ctrl.currentTimeSec}
                fps={ctrl.fpsVal}
                busy={ctrl.effectiveBusy}
                onApplyPatch={ctrl.applyPatchWithHistory}
                onUpdateMotionLocks={async (nextLocks) => {
                  await ctrl.runGuarded(async () => {
                    const res = await ctrl.apiClient.putMotionLocks(nextLocks);
                    ctrl.setMotionState((prev) =>
                      prev
                        ? {
                            ...prev,
                            motionLocks: res.motionLocks,
                            outline: syncOutlineWithMotionLocks(prev.outline, res.motionLocks),
                          }
                        : prev,
                    );
                  });
                }}
                onPreviewBrandSync={async () => {
                  await ctrl.runGuarded(async () => {
                    const res = await ctrl.apiClient.manageMotionMedia({ action: 'sync_brand_assets', previewOnly: true });
                    ctrl.setBrandDiffPreview(Array.isArray(res.previewDiff) ? res.previewDiff : []);
                  });
                }}
                onApplyBrandSync={async () => {
                  await ctrl.runGuarded(async () => {
                    await ctrl.apiClient.manageMotionMedia({ action: 'sync_brand_assets', previewOnly: false });
                    ctrl.setBrandDiffPreview(null);
                    onNotify?.(t('motion.brandSyncedToast'));
                    await ctrl.refreshState();
                  });
                }}
                onSeek={ctrl.setCurrentTimeSec}
                onAddNoteAtPlayhead={async (body, clip) => {
                  const compId = clip?.compositionId ?? ctrl.activeComposition?.compositionId ?? 'root';
                  const targetComp = ctrl.compositions.find((c) => c.compositionId === compId);
                  const sceneStartSec = resolveCompositionSceneStartSec(ctrl.compositions, compId);
                  const anchor = buildSpatiotemporalCommentAnchor({
                    xRatio: 0.5,
                    yRatio: 0.5,
                    compositionId: compId,
                    ...(targetComp && !targetComp.isRoot ? { compositionSrc: targetComp.filePath } : {}),
                    clip,
                    currentTimeSec: ctrl.currentTimeSec,
                    sceneStartSec,
                  });
                  await ctrl.runGuarded(() => onCreateItemComment(anchor, body));
                }}
                onOpenCommentsDrawer={onOpenCommentsDrawer}
              />
            )}
          </aside>
        </div>
      )}

      <ToolchainInstallDialog
        open={ctrl.toolchainDialogOpen}
        status={ctrl.toolchainStatus}
        installing={ctrl.toolchainInstalling}
        error={ctrl.toolchainError}
        onClose={() => ctrl.setToolchainDialogOpen(false)}
        onInstall={ctrl.handleInstallToolchain}
      />
    </div>
  );
};
