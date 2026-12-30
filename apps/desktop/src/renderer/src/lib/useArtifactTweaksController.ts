import { useCallback, useEffect, useRef, useState } from 'react';
import type { PatchEditModeResult, TweakSchemaMap } from '@antielement/shared';
import type { DaemonClient } from '../api/daemonClient';
import type { TweakConflictChoice } from '../components/TweaksPanel';
import type { PolymorphicArtifactDetail } from '../workbenches/types';
import { deriveInitialTweakState } from './artifactTweaksReconciler';
import {
  TWEAK_SAVE_DEBOUNCE_MS,
  createArtifactTweaksSession,
  type ArtifactTweaksController,
  type ArtifactTweaksSession,
  type ArtifactTweaksSessionDeps,
  type ArtifactTweaksSnapshot,
} from './artifactTweaksSession';

export {
  TWEAK_SAVE_DEBOUNCE_MS,
  createArtifactTweaksSession,
  deriveInitialTweakState,
  type ArtifactTweaksController,
  type ArtifactTweaksSession,
  type ArtifactTweaksSessionDeps,
  type ArtifactTweaksSnapshot,
};

export {
  extractAllMotionLibsFromHtml,
  useResolvedVendorScripts,
  type UseResolvedVendorScriptsOptions,
} from './useResolvedVendorScripts';

export interface UseArtifactTweaksControllerOptions {
  client: DaemonClient | null;
  projectId: string | null;
  artifactId: string | null;
  artifactDetail: PolymorphicArtifactDetail | null;
  artifactLocked: boolean;
  beginSelfMutation: () => string;
  onApplyLiveTweaks: (edits: Record<string, unknown>) => void;
  onPersistedTweakResult?: (
    target: { projectId: string; artifactId: string },
    result: PatchEditModeResult,
  ) => void;
  formatSaveError?: (err: unknown) => string;
}

export function useArtifactTweaksController(
  opts: UseArtifactTweaksControllerOptions,
): ArtifactTweaksController {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const sessionRef = useRef<ArtifactTweaksSession | null>(null);
  if (!sessionRef.current) {
    const s = createArtifactTweaksSession({
      getClient: () => optsRef.current.client,
      beginSelfMutation: () => optsRef.current.beginSelfMutation(),
      onApplyLiveTweaks: (edits) => optsRef.current.onApplyLiveTweaks(edits),
      onPersistedTweakResult: (target, res) =>
        optsRef.current.onPersistedTweakResult?.(target, res),
      formatSaveError: (err) =>
        optsRef.current.formatSaveError
          ? optsRef.current.formatSaveError(err)
          : err instanceof Error
            ? err.message
            : 'Failed to save tweaks.',
    });
    s.syncContext({
      projectId: opts.projectId,
      artifactId: opts.artifactId,
      artifactDetail: opts.artifactDetail,
      artifactLocked: opts.artifactLocked,
    });
    sessionRef.current = s;
  }

  const session = sessionRef.current;
  const [, setTick] = useState(0);

  useEffect(() => {
    const unsub = session.subscribe(() => setTick((n) => n + 1));
    return () => {
      unsub();
      session.dispose();
    };
  }, [session]);

  useEffect(() => {
    session.syncContext({
      projectId: opts.projectId,
      artifactId: opts.artifactId,
      artifactDetail: opts.artifactDetail,
      artifactLocked: opts.artifactLocked,
    });
  }, [session, opts.projectId, opts.artifactId, opts.artifactDetail, opts.artifactLocked]);

  const snap = session.getSnapshot();
  const setTweakSchema = useCallback(
    (s: TweakSchemaMap | null) => session.setTweakSchema(s),
    [session],
  );
  const setTweaks = useCallback(
    (e: Record<string, unknown>) => session.setTweaks(e),
    [session],
  );
  const resetTweaks = useCallback((k?: string[]) => session.resetTweaks(k), [session]);
  const resolveConflict = useCallback(
    (k: string, c: TweakConflictChoice) => session.resolveConflict(k, c),
    [session],
  );
  const dismissDeletedConflict = useCallback(
    (k: string) => session.dismissDeletedConflict(k),
    [session],
  );
  const dismissIncompatibleOverride = useCallback(
    (k: string) => session.dismissIncompatibleOverride(k),
    [session],
  );
  const retrySaveTweaks = useCallback(() => session.retrySaveTweaks(), [session]);
  const flushPendingTweaks = useCallback(() => session.flushPendingTweaks(), [session]);
  const hasPendingTweakChanges = useCallback(() => session.hasPendingTweakChanges(), [session]);

  return {
    ...snap,
    setTweakSchema,
    setTweaks,
    resetTweaks,
    resolveConflict,
    dismissDeletedConflict,
    dismissIncompatibleOverride,
    retrySaveTweaks,
    flushPendingTweaks,
    hasPendingTweakChanges,
  };
}
