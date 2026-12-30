import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  MotionInspectResult,
  MotionLocks,
  MotionPatchOp,
  MotionToolchainStatus,
} from '@antielement/shared';
import { useI18n } from '../../i18n';
import {
  findHighlightedComment,
  formatWorkbenchError,
  readFileAsText,
  type CustomWorkbenchProps,
} from '../sharedWorkbenchTypes';
import {
  MotionApiError,
  createMotionApiClient,
  generateMotionMutationId,
  subscribeMotionDaemonWs,
} from './motionApiClient';
import {
  buildMotionTimelineLanes,
  deriveThreeVersionRenderModel,
  findClipAcrossOutline,
  parseCaptionsToStudioSegments,
  popMotionRedo,
  popMotionUndo,
  pushMotionUndoEntry,
  readElementInlineStyleValue,
  resolveCompositionHtmlFromState,
  resolveMotionCommentPins,
  resolveStageTargetAcrossOutline,
  type MotionSelectedTarget,
} from './motionModelHelpers';
import type {
  MotionArtifactStateResponse,
  MotionBrandOutdatedDiffItem,
  MotionCaptionSegmentItem,
  MotionUndoStackState,
} from './motionTypes';
import { detectMotionImportFileKind, importMediaWithNativeProbe } from './nativeMediaProbe';

export const STARTER_MOTION_ROOT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>vibit Motion Composition</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0b0d13; color: #f8fafc; font-family: system-ui, sans-serif; }
    [data-composition-id="root"] { position: relative; width: 1920px; height: 1080px; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 20px; }
    #hero-kicker { font-size: 24px; letter-spacing: 0.14em; text-transform: uppercase; color: #a78bfa; }
    #hero-title { font-size: 84px; font-weight: 700; letter-spacing: -0.03em; margin: 0; }
  </style>
</head>
<body>
  <div data-composition-id="root" data-width="1920" data-height="1080" data-start="0" data-duration="6">
    <div id="hero-kicker" data-hf-id="hero-kicker" data-start="0.2" data-duration="5.6" data-track-index="0">VIBIT MOTION STUDIO</div>
    <h1 id="hero-title" data-hf-id="hero-title" data-start="0.5" data-duration="5.3" data-track-index="1">Frame-Accurate Storycraft</h1>
  </div>
</body>
</html>`;

export function useMotionWorkbenchController(props: CustomWorkbenchProps) {
  const {
    project,
    detail,
    daemonBaseUrl = 'http://127.0.0.1:29315',
    daemonSessionToken,
    locked,
    busy = false,
    highlightedCommentId,
    onNotify,
    onRegisterSelfMutation,
  } = props;
  const { t } = useI18n();

  const inFlightRef = useRef(false);
  const selfMutationIdsRef = useRef<Set<string>>(new Set());
  const onRegisterSelfMutationRef = useRef(onRegisterSelfMutation);
  onRegisterSelfMutationRef.current = onRegisterSelfMutation;

  const trackSelfMutationId = useCallback((mutId: string) => {
    selfMutationIdsRef.current.add(mutId);
    onRegisterSelfMutationRef.current?.(mutId);
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        selfMutationIdsRef.current.delete(mutId);
      }, 30_000);
    }
  }, []);

  const apiClient = useMemo(
    () =>
      createMotionApiClient({
        baseUrl: daemonBaseUrl,
        sessionToken: daemonSessionToken,
        projectId: project.id,
        artifactId: detail.meta.id,
        onMutationId: trackSelfMutationId,
      }),
    [daemonBaseUrl, daemonSessionToken, project.id, detail.meta.id, trackSelfMutationId],
  );

  const [motionState, setMotionState] = useState<MotionArtifactStateResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    retry?: () => Promise<void>;
  } | null>(null);

  const [activeCompId, setActiveCompId] = useState<string>('root');
  const [selectedTarget, setSelectedTarget] = useState<MotionSelectedTarget | null>(null);
  const selectedHfId = selectedTarget?.hfId ?? null;
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [addNoteMode, setAddNoteMode] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'inspector' | 'notes' | 'render'>('inspector');
  const [forceOpenStudio, setForceOpenStudio] = useState(false);

  const [undoStack, setUndoStack] = useState<MotionUndoStackState>({ past: [], future: [] });
  const [captionSegments, setCaptionSegments] = useState<MotionCaptionSegmentItem[]>([]);
  const [waveformsBySrc, setWaveformsBySrc] = useState<Record<string, number[]>>({});
  const [inspectResult, setInspectResult] = useState<MotionInspectResult | null>(null);
  const [brandDiffPreview, setBrandDiffPreview] = useState<MotionBrandOutdatedDiffItem[] | null>(
    null,
  );

  const [toolchainStatus, setToolchainStatus] = useState<MotionToolchainStatus | null>(null);
  const [toolchainDialogOpen, setToolchainDialogOpen] = useState(false);
  const [toolchainInstalling, setToolchainInstalling] = useState(false);
  const [toolchainError, setToolchainError] = useState<string | null>(null);

  const effectiveBusy = busy || localBusy;

  const refreshState = useCallback(
    async (compId?: string) => {
      const next = await apiClient.getMotionState({
        compositionId: compId ?? activeCompId,
        includeHtml: true,
      });
      setMotionState(next);

      if (next.files.some((f) => f.endsWith('transcript.json'))) {
        const transcriptObj = await apiClient.fetchPreviewJson<unknown>(
          'assets/captions/transcript.json',
        );
        if (transcriptObj) {
          const parsed = parseCaptionsToStudioSegments({
            rawText: JSON.stringify(transcriptObj),
            format: 'json',
            width: next.motionMeta.width,
            height: next.motionMeta.height,
            durationSec: next.motionMeta.durationSec,
          });
          setCaptionSegments(parsed.segments);
        }
      }
      const waveformFiles = next.files.filter(
        (f) => f.startsWith('assets/waveforms/') && f.endsWith('.peaks.json'),
      );
      for (const wfPath of waveformFiles) {
        const data = await apiClient.fetchPreviewJson<
          number[] | { peaks?: number[]; assetRelPath?: string }
        >(wfPath);
        const peaks = Array.isArray(data) ? data : data?.peaks;
        if (Array.isArray(peaks) && peaks.length > 0) {
          const baseName = wfPath
            .replace(/^assets\/waveforms\//, '')
            .replace(/\.peaks\.json$/, '');
          setWaveformsBySrc((prev) => ({
            ...prev,
            [`assets/media/${baseName}`]: peaks,
            ...(!Array.isArray(data) && data?.assetRelPath ? { [data.assetRelPath]: peaks } : {}),
          }));
        }
      }
    },
    [activeCompId, apiClient],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;
    setInitialLoading(true);
    void Promise.all([
      refreshState('root'),
      apiClient
        .getDoctor()
        .then((doc) => {
          if (!cancelled) setToolchainStatus(doc);
        })
        .catch(() => {}),
    ])
      .catch((err) => {
        if (!cancelled) {
          setErrorState({
            message: formatWorkbenchError(err),
            retry: () => refreshState('root'),
          });
        }
      })
      .finally(() => {
        if (!cancelled) setInitialLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return subscribeMotionDaemonWs(daemonBaseUrl, (evt) => {
      if (evt.type === 'motion.toolchain.updated') {
        setToolchainStatus(evt.status);
        return;
      }
      if (
        evt.type === 'motion.render.updated' &&
        evt.projectId === project.id &&
        evt.artifactId === detail.meta.id
      ) {
        setMotionState((prev) =>
          prev
            ? {
                ...prev,
                activeRenderJob:
                  evt.job.status === 'completed' ||
                  evt.job.status === 'failed' ||
                  evt.job.status === 'cancelled'
                    ? null
                    : evt.job,
                lastSucceededRender:
                  evt.job.status === 'completed' ? evt.job : prev.lastSucceededRender,
              }
            : prev,
        );
        if (evt.job.status === 'completed') void refreshState();
        return;
      }
      if (
        evt.type === 'motion.updated' &&
        evt.projectId === project.id &&
        evt.artifactId === detail.meta.id
      ) {
        if (evt.mutationId && selfMutationIdsRef.current.has(evt.mutationId)) return;
        void refreshState();
      }
    });
  }, [daemonBaseUrl, detail.meta.id, project.id, refreshState]);

  const runGuarded = async (action: () => Promise<void>) => {
    if (inFlightRef.current || effectiveBusy) return;
    inFlightRef.current = true;
    setLocalBusy(true);
    setErrorState(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof MotionApiError && err.isRuntimeNotInstalled) {
        if (err.toolchainStatus) setToolchainStatus(err.toolchainStatus);
        setToolchainDialogOpen(true);
      } else {
        setErrorState({ message: formatWorkbenchError(err), retry: action });
      }
    } finally {
      inFlightRef.current = false;
      setLocalBusy(false);
    }
  };

  const compositions = motionState?.outline ?? [];
  const activeComposition = useMemo(
    () =>
      compositions.find((c) => c.compositionId === activeCompId) ??
      compositions.find((c) => c.isRoot) ??
      compositions[0] ??
      null,
    [activeCompId, compositions],
  );

  const motionLocks: MotionLocks =
    motionState?.motionLocks ??
    detail.locks?.motion ?? { compositions: [], elements: [], tracks: [] };
  const effectiveLocked = Boolean(locked || motionLocks.artifact);

  const lanes = useMemo(
    () =>
      buildMotionTimelineLanes({
        composition: activeComposition,
        locks: motionLocks,
        html: motionState?.html,
      }),
    [activeComposition, motionLocks, motionState?.html],
  );
  const allClips = useMemo(() => lanes.flatMap((l) => l.clips), [lanes]);
  const setSelectedHfId = useCallback(
    (hfId: string | null) => {
      if (!hfId) {
        setSelectedTarget(null);
        return;
      }
      const resolved = resolveStageTargetAcrossOutline({
        rawHitId: hfId,
        activeCompositionId: activeComposition?.compositionId ?? activeCompId,
        outline: compositions,
        currentTimeSec,
      });
      if (resolved) {
        setSelectedTarget({
          compositionId: resolved.owningCompositionId,
          hfId: resolved.clip.hfId,
          previewSelectId: resolved.previewSelectId,
        });
      } else {
        setSelectedTarget({
          compositionId: activeComposition?.compositionId ?? activeCompId,
          hfId,
          previewSelectId: hfId,
        });
      }
    },
    [activeCompId, activeComposition?.compositionId, compositions, currentTimeSec],
  );

  const selectedClip = useMemo(() => {
    if (!selectedTarget) return null;
    const inActive = allClips.find(
      (c) =>
        c.compositionId === selectedTarget.compositionId &&
        (c.hfId === selectedTarget.hfId || c.clipId === selectedTarget.hfId),
    );
    if (inActive) return inActive;
    const exact = findClipAcrossOutline({
      outline: compositions,
      compositionId: selectedTarget.compositionId,
      hfId: selectedTarget.hfId,
      activeCompositionId: activeComposition?.compositionId ?? activeCompId,
      currentTimeSec,
    });
    if (exact) return exact.clip;
    const fallback = findClipAcrossOutline({
      outline: compositions,
      hfId: selectedTarget.hfId,
      activeCompositionId: activeComposition?.compositionId ?? activeCompId,
      currentTimeSec,
    });
    return fallback?.clip ?? null;
  }, [
    activeCompId,
    activeComposition?.compositionId,
    allClips,
    compositions,
    currentTimeSec,
    selectedTarget,
  ]);

  const pins = useMemo(
    () =>
      resolveMotionCommentPins({
        comments: detail.comments,
        resolvedComments: motionState?.resolvedComments ?? [],
        outline: compositions,
      }),
    [compositions, detail.comments, motionState?.resolvedComments],
  );

  useEffect(() => {
    const highlighted = findHighlightedComment(detail.comments, highlightedCommentId);
    if (!highlighted) return;
    const pin = pins.find((p) => p.commentId === highlighted.id);
    if (pin) {
      setCurrentTimeSec(pin.pinTimeSec);
      if (pin.hfId) {
        setSelectedTarget({
          compositionId: pin.compositionId,
          hfId: pin.hfId,
          previewSelectId: pin.hfId,
        });
      }
      setDrawerTab('notes');
    }
  }, [detail.comments, highlightedCommentId, pins]);

  const renderModel = useMemo(
    () =>
      deriveThreeVersionRenderModel({
        revision: motionState?.revision ?? 1,
        activeRenderJob: motionState?.activeRenderJob ?? null,
        lastSucceededRender: motionState?.lastSucceededRender ?? null,
        renders: motionState?.motionMeta.renders ?? [],
        releases: motionState?.releases ?? [],
      }),
    [motionState],
  );

  const widthVal = activeComposition?.width ?? motionState?.motionMeta.width ?? 1920;
  const heightVal = activeComposition?.height ?? motionState?.motionMeta.height ?? 1080;
  const fpsVal = activeComposition?.fps ?? motionState?.motionMeta.fps ?? 30;
  const durationVal = activeComposition?.durationSec ?? motionState?.motionMeta.durationSec ?? 6;

  const applyPatchWithHistory = async (
    patch: MotionPatchOp,
    inversePatch?: MotionPatchOp,
    label = 'Edit composition',
  ) => {
    if (effectiveLocked) return;
    let derivedInverse = inversePatch;
    if (!derivedInverse && patch.op === 'set-style') {
      const compHtml = resolveCompositionHtmlFromState(
        motionState,
        patch.compositionId,
        activeComposition?.compositionId,
      );
      const found = findClipAcrossOutline({
        outline: compositions,
        compositionId: patch.compositionId,
        hfId: patch.hfId,
      });
      const prevStyles: Record<string, string | null> = {};
      for (const propKey of Object.keys(patch.styles)) {
        prevStyles[propKey] = readElementInlineStyleValue(
          compHtml,
          patch.hfId,
          propKey,
          found?.clip.clipId,
        );
      }
      derivedInverse = {
        op: 'set-style',
        compositionId: patch.compositionId,
        hfId: patch.hfId,
        styles: prevStyles,
      };
    } else if (!derivedInverse && patch.op === 'set-text') {
      const found = findClipAcrossOutline({
        outline: compositions,
        compositionId: patch.compositionId,
        hfId: patch.hfId,
      });
      derivedInverse = {
        op: 'set-text',
        compositionId: patch.compositionId,
        hfId: patch.hfId,
        text: found?.clip.textContent ?? found?.clip.label ?? '',
      };
    }
    await runGuarded(async () => {
      const mutId = generateMotionMutationId();
      trackSelfMutationId(mutId);
      await apiClient.patchMotionComposition(
        { patches: [patch], expectedRevision: motionState?.revision, author: 'user' },
        mutId,
      );
      if (derivedInverse) {
        setUndoStack((prev) =>
          pushMotionUndoEntry(prev, {
            label,
            forwardPatches: [patch],
            inversePatches: [derivedInverse],
          }),
        );
      }
      await refreshState();
    });
  };

  const handleUndo = async () => {
    const { entry, nextStack } = popMotionUndo(undoStack);
    if (!entry || effectiveLocked) return;
    await runGuarded(async () => {
      const mutId = generateMotionMutationId();
      trackSelfMutationId(mutId);
      await apiClient.patchMotionComposition(
        { patches: entry.inversePatches, expectedRevision: motionState?.revision, author: 'user' },
        mutId,
      );
      setUndoStack(nextStack);
      await refreshState();
    });
  };

  const handleRedo = async () => {
    const { entry, nextStack } = popMotionRedo(undoStack);
    if (!entry || effectiveLocked) return;
    await runGuarded(async () => {
      const mutId = generateMotionMutationId();
      trackSelfMutationId(mutId);
      await apiClient.patchMotionComposition(
        { patches: entry.forwardPatches, expectedRevision: motionState?.revision, author: 'user' },
        mutId,
      );
      setUndoStack(nextStack);
      await refreshState();
    });
  };

  const handleImportedFile = async (file: File) => {
    if (effectiveLocked) return;
    const detected = detectMotionImportFileKind(file.name, file.type);
    if (detected.kind === 'unsupported') return;

    await runGuarded(async () => {
      if (detected.kind === 'captions' && detected.captionFormat) {
        const content = await readFileAsText(file);
        await apiClient.manageMotionMedia({
          action: 'import_captions',
          format: detected.captionFormat,
          content,
        });
        const parsed = parseCaptionsToStudioSegments({
          rawText: content,
          format: detected.captionFormat,
          width: widthVal,
          height: heightVal,
          durationSec: durationVal,
        });
        setCaptionSegments(parsed.segments);
        setForceOpenStudio(true);
        await refreshState();
        return;
      }

      const outcome = await importMediaWithNativeProbe({ file, apiClient, insertToComposition: true });
      if (outcome.probe.peaks.length > 0) {
        setWaveformsBySrc((prev) => ({ ...prev, [outcome.assetRelPath]: outcome.probe.peaks }));
      }
      setForceOpenStudio(true);
      await refreshState();
      if (outcome.probe.requiresTierBTranscode) {
        onNotify?.(t('motion.probeNeedsTierBToast', { name: file.name }));
        setToolchainDialogOpen(true);
      } else {
        onNotify?.(
          t('motion.probeSuccessToast', {
            name: file.name,
            duration: outcome.probe.durationSec.toFixed(1),
          }),
        );
      }
    });
  };

  const handleInstallToolchain = async () => {
    setToolchainInstalling(true);
    setToolchainError(null);
    try {
      const nextStatus = await apiClient.installToolchain();
      setToolchainStatus(nextStatus);
      if (nextStatus.tierBReady) {
        onNotify?.(t('motion.toolchainInstalledToast'));
        setToolchainDialogOpen(false);
      }
    } catch (err) {
      setToolchainError(formatWorkbenchError(err));
    } finally {
      setToolchainInstalling(false);
    }
  };

  return {
    apiClient, motionState, setMotionState, initialLoading, effectiveBusy, effectiveLocked,
    errorState, setErrorState, activeCompId, setActiveCompId, compositions, activeComposition,
    motionLocks, lanes, allClips, selectedTarget, setSelectedTarget, selectedHfId, setSelectedHfId,
    selectedClip, pins, renderModel, widthVal, heightVal, fpsVal, durationVal, currentTimeSec,
    setCurrentTimeSec, addNoteMode, setAddNoteMode, drawerTab, setDrawerTab, forceOpenStudio,
    setForceOpenStudio, undoStack, captionSegments, setCaptionSegments, waveformsBySrc,
    inspectResult, setInspectResult, brandDiffPreview, setBrandDiffPreview, toolchainStatus,
    toolchainDialogOpen, setToolchainDialogOpen, toolchainInstalling, toolchainError,
    refreshState, runGuarded, applyPatchWithHistory, handleUndo, handleRedo,
    handleImportedFile, handleInstallToolchain,
  };
}
