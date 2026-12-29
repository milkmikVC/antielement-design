import type React from 'react';
import {
  ARTIFACT_KIND_TIER,
  type ArtifactDetail,
  type ArtifactKind,
  type ArtifactLocks,
  type ArtifactMeta,
  type ArtifactRef,
  type ArtifactSummary,
  type CommentAnchor,
  type CustomWorkbenchArtifactKind,
  type DuplicateArtifactInput,
  type MotionArtifactKind,
  type MoveArtifactInput,
  type ProjectManifest,
  type TypedArtifactKind,
  type UpsertArtifactPayloadInput,
} from '@antielement/shared';

export { ARTIFACT_KIND_TIER, type ArtifactRef, type ArtifactSummary };

export type IconArtifactSummary = Extract<ArtifactSummary, { kind: 'icon' }>;
export type FontArtifactSummary = Extract<ArtifactSummary, { kind: 'font' }>;
export type PaletteArtifactSummary = Extract<ArtifactSummary, { kind: 'palette' }>;
export type LogoArtifactSummary = Extract<ArtifactSummary, { kind: 'logo' }>;
export type MotionWorkbenchSummary = Extract<ArtifactSummary, { kind: 'motion' }>;

export type ExtendedArtifactKind = ArtifactKind;
export type CustomWorkbenchKind = CustomWorkbenchArtifactKind;
export type { MotionArtifactKind, TypedArtifactKind };
export type WorkbenchDomainOp = 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops';

import { isArtifactKind, isHtmlArtifactKind } from '@antielement/shared';
export {
  ALL_ARTIFACT_KINDS as EXTENDED_ARTIFACT_KINDS,
  CUSTOM_WORKBENCH_ARTIFACT_KINDS as CUSTOM_WORKBENCH_KINDS,
  TYPED_ARTIFACT_KINDS,
  isCustomWorkbenchArtifactKind as isCustomWorkbenchKind,
  isMotionArtifactKind,
  isTypedArtifactKind,
  ALLOWED_REF_LIMITS,
  type LinkedAssetsBundle, type OutdatedLinkedRef as OutdatedArtifactRef,
} from '@antielement/shared';

export function normalizeArtifactKind(kind?: string | null): ExtendedArtifactKind {
  return isArtifactKind(kind) ? kind : 'design';
}

export function isHtmlCanvasKind(kind?: string | null): boolean {
  return isHtmlArtifactKind(normalizeArtifactKind(kind));
}

export type PolymorphicArtifactMeta = ArtifactMeta;
export type PolymorphicArtifactLocks = ArtifactLocks;
export type PolymorphicCommentAnchor = CommentAnchor;
export type PolymorphicArtifactDetail = ArtifactDetail;

export type DuplicateArtifactClientInput = DuplicateArtifactInput;
export type MoveArtifactClientInput = MoveArtifactInput;

export interface UpsertArtifactPayloadClientInput
  extends Omit<UpsertArtifactPayloadInput, 'summary'> {
  summary?: ArtifactSummary;
}

export interface CustomWorkbenchProps {
  project: ProjectManifest;
  detail: ArtifactDetail & { payload?: Record<string, unknown> | null };
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  locked: boolean;
  busy?: boolean;
  highlightedCommentId?: string | null;
  onSavePayload: (payload: Record<string, unknown>, summary?: ArtifactSummary) => Promise<void>;
  onInvokeDomainOp: <T = unknown>(
    domain: 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops',
    body: Record<string, unknown>,
  ) => Promise<T>;
  onToggleItemLock: (itemKey: string) => Promise<void>;
  onCreateItemComment: (
    anchor: CommentAnchor & {
      kind?: string;
      itemKey?: string;
      variantKey?: string;
      label?: string;
    },
    body: string,
  ) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
  onNotify?: (message: string) => void;
  onRegisterSelfMutation?: (mutationId: string) => void;
}

export type CustomWorkbenchComponent = React.ComponentType<CustomWorkbenchProps>;

export { createStarterTypedPayload } from '@antielement/shared';
