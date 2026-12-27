import React, { useCallback, useState } from 'react';
import type {
  ArtifactDetail,
  ArtifactLocks,
  ArtifactMeta,
  CommentAnchor,
  ProjectManifest,
  SupportedLocale,
} from '@antielement/shared';
import type { DaemonClient } from '../api/daemonClient';
import { useI18n } from '../i18n';
import { sanitizeErrorForUser, type UserFacingError } from '../lib/errorSanitizer';
import { ARTIFACT_KIND_VISUALS } from '../workbenches/registry';
import {
  isCustomWorkbenchKind,
  isHtmlCanvasKind,
  type ArtifactRef,
  type ArtifactSummary,
  type ExtendedArtifactKind,
  type OutdatedArtifactRef,
  type PolymorphicArtifactLocks,
  type PolymorphicArtifactMeta,
  type WorkbenchDomainOp,
} from '../workbenches/types';
import { normalizeEffectiveArtifactRefs } from './LinkedArtifactsPopover';

export interface UseWorkbenchControllerOptions {
  client: DaemonClient | null;
  currentProject: ProjectManifest | null;
  artifactDetail: ArtifactDetail | null;
  activeArtifactKind: ExtendedArtifactKind;
  localeRef: React.RefObject<SupportedLocale>;
  lastSelfSavedRef: React.MutableRefObject<{
    projectId: string;
    artifactId: string;
    updatedAt: string;
  } | null>;
  beginSelfMutation: () => string;
  setArtifactDetail: React.Dispatch<React.SetStateAction<ArtifactDetail | null>>;
  setProjects: React.Dispatch<React.SetStateAction<ProjectManifest[]>>;
  refreshProjects: (client: DaemonClient) => Promise<void>;
  refreshLinkedAssets: (projectId: string, artifactId: string) => Promise<void>;
  getWorkingArtifactHtml: () => string | null;
  persistMutatedHtml: (
    nextHtml: string,
    successNotice?: string,
    opts?: { clearSelection?: boolean; recordHistory?: boolean; beforeHtml?: string },
  ) => Promise<boolean>;
  showCanvasNotice: (message: string) => void;
  setDialogError: (err: UserFacingError | null) => void;
  onHighlightNewComment: (commentId: string) => void;
}

export function useWorkbenchController({
  client,
  currentProject,
  artifactDetail,
  activeArtifactKind,
  localeRef,
  lastSelfSavedRef,
  beginSelfMutation,
  setArtifactDetail,
  setProjects,
  refreshProjects,
  refreshLinkedAssets,
  getWorkingArtifactHtml,
  persistMutatedHtml,
  showCanvasNotice,
  setDialogError,
  onHighlightNewComment,
}: UseWorkbenchControllerOptions) {
  const { t } = useI18n();
  const [syncingRefs, setSyncingRefs] = useState(false);
  const [workbenchBusy, setWorkbenchBusy] = useState(false);

  const handleUpdateArtifactRefs = useCallback(
    async (nextRefs: ArtifactRef[]) => {
      if (!client || !currentProject || !artifactDetail) return;
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        return;
      }
      try {
        const mutationId = beginSelfMutation();
        const res = await client.updateArtifactRefs(
          currentProject.id,
          artifactDetail.meta.id,
          nextRefs,
          { mutationId },
        );
        lastSelfSavedRef.current = {
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          updatedAt: res.meta.updatedAt,
        };
        setArtifactDetail((prev) => (prev ? { ...prev, meta: res.meta as ArtifactMeta } : prev));
        setProjects((prev) =>
          prev.map((p) =>
            p.id === currentProject.id
              ? {
                  ...p,
                  artifacts: p.artifacts.map((a) =>
                    a.id === artifactDetail.meta.id ? (res.meta as ArtifactMeta) : a,
                  ),
                }
              : p,
          ),
        );
        await refreshLinkedAssets(currentProject.id, artifactDetail.meta.id);
      } catch (err) {
        console.error('Failed to update artifact refs:', err);
        setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
      }
    },
    [
      client,
      currentProject,
      artifactDetail,
      showCanvasNotice,
      t,
      beginSelfMutation,
      lastSelfSavedRef,
      setArtifactDetail,
      setProjects,
      refreshLinkedAssets,
      setDialogError,
      localeRef,
    ],
  );

  const handleSyncOutdatedRefs = useCallback(
    async (outdatedList: OutdatedArtifactRef[]) => {
      if (
        !client ||
        !currentProject ||
        !artifactDetail ||
        outdatedList.length === 0 ||
        syncingRefs
      ) {
        return;
      }
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        return;
      }
      if (!isHtmlCanvasKind(activeArtifactKind)) return;
      const initialHtml = getWorkingArtifactHtml();
      if (!initialHtml) return;

      setSyncingRefs(true);
      try {
        let workingHtml = initialHtml;
        let totalUpdatedSlots = 0;
        const syncedRevs = new Map<string, number>();

        for (const item of outdatedList) {
          const domain: WorkbenchDomainOp = item.kind === 'icon' ? 'icon-ops' : 'logo-ops';
          const res = await client.invokeArtifactDomainOp<{
            html: string;
            updatedCount: number;
            syncedRevision: number;
          }>(currentProject.id, item.artifactId, domain, {
            op: 'sync-canvas',
            targetHtml: workingHtml,
            alias: item.alias,
            expectedRevision: item.currentRevision,
            locks: artifactDetail.locks,
          });
          workingHtml = res.html;
          totalUpdatedSlots += res.updatedCount;
          syncedRevs.set(item.artifactId, res.syncedRevision);
        }

        const firstItem = outdatedList[0]!;
        const syncedNotice = t('refs.syncedNotice', {
          count: totalUpdatedSlots,
          alias: firstItem.alias,
          rev: syncedRevs.get(firstItem.artifactId) ?? firstItem.currentRevision,
        });

        if (workingHtml !== initialHtml) {
          const savedOk = await persistMutatedHtml(workingHtml, syncedNotice, {
            beforeHtml: initialHtml,
          });
          if (!savedOk) return;
        } else {
          showCanvasNotice(syncedNotice);
        }

        const currentRefs = normalizeEffectiveArtifactRefs(
          artifactDetail.meta as PolymorphicArtifactMeta,
        );
        const updatedRefs = currentRefs.map((ref) =>
          syncedRevs.has(ref.artifactId)
            ? { ...ref, lastSyncedRevision: syncedRevs.get(ref.artifactId)! }
            : ref,
        );
        const mutationId = beginSelfMutation();
        const refRes = await client.updateArtifactRefs(
          currentProject.id,
          artifactDetail.meta.id,
          updatedRefs,
          { mutationId },
        );
        setArtifactDetail((prev) =>
          prev ? { ...prev, meta: refRes.meta as ArtifactMeta } : prev,
        );
        await refreshLinkedAssets(currentProject.id, artifactDetail.meta.id);
      } catch (err) {
        console.error('Failed to sync upstream icon/logo refs:', err);
        setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
      } finally {
        setSyncingRefs(false);
      }
    },
    [
      client,
      currentProject,
      artifactDetail,
      syncingRefs,
      activeArtifactKind,
      getWorkingArtifactHtml,
      showCanvasNotice,
      t,
      persistMutatedHtml,
      beginSelfMutation,
      setArtifactDetail,
      refreshLinkedAssets,
      setDialogError,
      localeRef,
    ],
  );

  const handleSaveWorkbenchPayload = useCallback(
    async (payload: Record<string, unknown>, summary?: ArtifactSummary) => {
      if (!client || !currentProject || !artifactDetail) return;
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        return;
      }
      setWorkbenchBusy(true);
      try {
        const mutationId = beginSelfMutation();
        const res = await client.upsertArtifactPayload(
          currentProject.id,
          artifactDetail.meta.id,
          { payload, ...(summary ? { summary } : {}) },
          { mutationId },
        );
        lastSelfSavedRef.current = {
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          updatedAt: res.meta.updatedAt,
        };
        setArtifactDetail((prev) =>
          prev
            ? ({
                ...prev,
                meta: res.meta as ArtifactMeta,
                payload: res.payload ?? payload,
              } as ArtifactDetail)
            : prev,
        );
        setProjects((prev) =>
          prev.map((p) =>
            p.id === currentProject.id
              ? {
                  ...p,
                  updatedAt: res.meta.updatedAt,
                  artifacts: p.artifacts.map((a) =>
                    a.id === artifactDetail.meta.id ? (res.meta as ArtifactMeta) : a,
                  ),
                }
              : p,
          ),
        );
      } catch (err) {
        console.error('Failed to save workbench payload:', err);
        setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
        throw err;
      } finally {
        setWorkbenchBusy(false);
      }
    },
    [
      client,
      currentProject,
      artifactDetail,
      showCanvasNotice,
      t,
      beginSelfMutation,
      lastSelfSavedRef,
      setArtifactDetail,
      setProjects,
      setDialogError,
      localeRef,
    ],
  );

  const handleInvokeWorkbenchDomainOp = useCallback(
    async <T = unknown,>(
      domain: WorkbenchDomainOp,
      body: Record<string, unknown>,
    ): Promise<T> => {
      if (!client || !currentProject || !artifactDetail) {
        throw new Error('Studio daemon not ready.');
      }
      const opName = typeof body.op === 'string' ? body.op : '';
      const isReadOnlyOp =
        opName === 'prepare' || opName === 'export' || opName === 'export-brand-kit';
      if (!isReadOnlyOp && artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        throw new Error('Artifact is locked.');
      }
      setWorkbenchBusy(true);
      try {
        const mutationId = beginSelfMutation();
        const result = await client.invokeArtifactDomainOp<T>(
          currentProject.id,
          artifactDetail.meta.id,
          domain,
          body,
          { mutationId },
        );
        if (!isReadOnlyOp) {
          const refreshed = await client.getArtifact(currentProject.id, artifactDetail.meta.id);
          lastSelfSavedRef.current = {
            projectId: currentProject.id,
            artifactId: artifactDetail.meta.id,
            updatedAt: refreshed.meta.updatedAt,
          };
          setArtifactDetail(refreshed);
          await refreshProjects(client);
        }
        return result;
      } finally {
        setWorkbenchBusy(false);
      }
    },
    [
      client,
      currentProject,
      artifactDetail,
      showCanvasNotice,
      t,
      beginSelfMutation,
      lastSelfSavedRef,
      setArtifactDetail,
      refreshProjects,
    ],
  );

  const handleToggleWorkbenchItemLock = useCallback(
    async (itemKey: string) => {
      if (!client || !currentProject || !artifactDetail) return;
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        return;
      }
      const currentLocks = (artifactDetail.locks ?? {
        frames: [],
        elements: [],
      }) as PolymorphicArtifactLocks;
      const prevItems = Array.isArray(currentLocks.items) ? currentLocks.items : [];
      const alreadyLocked = prevItems.includes(itemKey);
      const nextLocks: PolymorphicArtifactLocks = {
        ...currentLocks,
        items: alreadyLocked ? prevItems.filter((k) => k !== itemKey) : [...prevItems, itemKey],
      };
      try {
        const res = await client.upsertArtifactLocks(
          currentProject.id,
          artifactDetail.meta.id,
          nextLocks as ArtifactLocks,
        );
        setArtifactDetail((prev) => (prev ? { ...prev, locks: res.locks } : prev));
        showCanvasNotice(
          alreadyLocked
            ? t('tabs.itemUnlockedNotice', { item: itemKey })
            : t('tabs.itemLockedNotice', { item: itemKey }),
        );
      } catch (err) {
        console.error('Failed to update item lock:', err);
        setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
      }
    },
    [
      client,
      currentProject,
      artifactDetail,
      showCanvasNotice,
      t,
      setArtifactDetail,
      setDialogError,
      localeRef,
    ],
  );

  const handleCreateWorkbenchItemComment = useCallback(
    async (
      anchor: CommentAnchor & {
        kind?: string;
        itemKey?: string;
        variantKey?: string;
        label?: string;
      },
      body: string,
    ) => {
      if (!client || !currentProject || !artifactDetail) return;
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeCommentArtifactLocked'));
        return;
      }
      const lockedItems =
        (artifactDetail.locks as PolymorphicArtifactLocks | undefined)?.items ?? [];
      if (anchor.itemKey && lockedItems.includes(anchor.itemKey)) {
        showCanvasNotice(t('tabs.noticeCommentItemLocked', { item: anchor.itemKey }));
        return;
      }
      const normalizedAnchor = {
        ...anchor,
        xRatio: typeof anchor.xRatio === 'number' ? anchor.xRatio : 0.5,
        yRatio: typeof anchor.yRatio === 'number' ? anchor.yRatio : 0.5,
      } as CommentAnchor;
      try {
        const res = await client.createComment(currentProject.id, artifactDetail.meta.id, {
          anchor: normalizedAnchor,
          body,
        });
        setArtifactDetail((prev) =>
          prev ? { ...prev, comments: [...prev.comments, res.comment] } : prev,
        );
        onHighlightNewComment(res.comment.id);
      } catch (err) {
        console.error('Failed to create item comment:', err);
        setDialogError(sanitizeErrorForUser(err, 'comment', localeRef.current));
        throw err;
      }
    },
    [
      client,
      currentProject,
      artifactDetail,
      showCanvasNotice,
      t,
      setArtifactDetail,
      onHighlightNewComment,
      setDialogError,
      localeRef,
    ],
  );

  const handleExportCustomWorkbench = useCallback(async () => {
    if (!isCustomWorkbenchKind(activeArtifactKind) || !currentProject || !artifactDetail) return;
    const visual = ARTIFACT_KIND_VISUALS[activeArtifactKind];
    if (!visual.domainOp) return;
    const op = activeArtifactKind === 'logo' ? 'export-brand-kit' : 'export';
    try {
      const res = await handleInvokeWorkbenchDomainOp<{
        zipBase64?: string;
        content?: string;
        fileName?: string;
        filename?: string;
        mimeType?: string;
      }>(visual.domainOp, { op });
      if (res && typeof res === 'object') {
        const filename =
          res.fileName ||
          res.filename ||
          `${artifactDetail.meta.id}.${res.zipBase64 ? 'zip' : 'txt'}`;
        if (typeof res.zipBase64 === 'string' && res.zipBase64.length > 0) {
          const bin = atob(res.zipBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          URL.revokeObjectURL(url);
          showCanvasNotice(t('canvas.exportedNotice', { filename }));
        } else if (typeof res.content === 'string') {
          const url = URL.createObjectURL(
            new Blob([res.content], { type: res.mimeType || 'text/plain;charset=utf-8' }),
          );
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          URL.revokeObjectURL(url);
          showCanvasNotice(t('canvas.exportedNotice', { filename }));
        }
      }
    } catch (err) {
      console.error('Failed to export custom workbench:', err);
      setDialogError(sanitizeErrorForUser(err, 'export', localeRef.current));
    }
  }, [
    activeArtifactKind,
    currentProject,
    artifactDetail,
    handleInvokeWorkbenchDomainOp,
    showCanvasNotice,
    t,
    setDialogError,
    localeRef,
  ]);

  return {
    syncingRefs,
    workbenchBusy,
    handleUpdateArtifactRefs,
    handleSyncOutdatedRefs,
    handleSaveWorkbenchPayload,
    handleInvokeWorkbenchDomainOp,
    handleToggleWorkbenchItemLock,
    handleCreateWorkbenchItemComment,
    handleExportCustomWorkbench,
  };
}
