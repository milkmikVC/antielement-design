import React from 'react';
import { Icon } from '@iconify/react';
import { useI18n, type DesktopMessageKey } from '../i18n';
import { FontWorkbench } from './font';
import { IconWorkbench } from './icon';
import { LogoWorkbench } from './logo';
import { MotionWorkbench } from './motion';
import { PaletteWorkbench } from './palette';
import type {
  ArtifactSummary,
  CustomWorkbenchComponent,
  CustomWorkbenchKind,
  CustomWorkbenchProps,
  ExtendedArtifactKind,
  PolymorphicArtifactMeta,
} from './types';

export interface ArtifactKindVisualMeta {
  kind: ExtendedArtifactKind;
  /** Iconify icon name (must belong to REGISTERED_ICON_NAMES in lib/icons.generated.ts). */
  icon: string;
  labelKey: DesktopMessageKey;
  shortLabelKey: DesktopMessageKey;
  badgeClass: string;
  iconColorClass: string;
  domainOp?: 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops';
}

export const ARTIFACT_KIND_VISUALS: Record<ExtendedArtifactKind, ArtifactKindVisualMeta> = {
  design: {
    kind: 'design',
    icon: 'heroicons:rectangle-stack',
    labelKey: 'common.kindDesign',
    shortLabelKey: 'common.design',
    badgeClass: 'border-black/[0.08] bg-black/[0.035] text-foreground/85',
    iconColorClass: 'text-[#4f5666]',
  },
  'design-system': {
    kind: 'design-system',
    icon: 'heroicons:swatch',
    labelKey: 'common.kindDesignSystem',
    shortLabelKey: 'common.designSystem',
    badgeClass: 'border-black/[0.09] bg-ds-bg text-ds-fg',
    iconColorClass: 'text-[#6c717d]',
  },
  icon: {
    kind: 'icon',
    icon: 'lucide:sparkles',
    labelKey: 'common.kindIcon',
    shortLabelKey: 'common.kindIcon',
    badgeClass: 'border-amber-500/25 bg-amber-500/[0.09] text-amber-800',
    iconColorClass: 'text-amber-600',
    domainOp: 'icon-ops',
  },
  font: {
    kind: 'font',
    icon: 'lucide:type',
    labelKey: 'common.kindFont',
    shortLabelKey: 'common.kindFont',
    badgeClass: 'border-indigo-500/25 bg-indigo-500/[0.09] text-indigo-800',
    iconColorClass: 'text-indigo-600',
    domainOp: 'font-ops',
  },
  palette: {
    kind: 'palette',
    icon: 'lucide:pipette',
    labelKey: 'common.kindPalette',
    shortLabelKey: 'common.kindPalette',
    badgeClass: 'border-rose-500/25 bg-rose-500/[0.09] text-rose-800',
    iconColorClass: 'text-rose-600',
    domainOp: 'palette-ops',
  },
  logo: {
    kind: 'logo',
    icon: 'lucide:circle-dot',
    labelKey: 'common.kindLogo',
    shortLabelKey: 'common.kindLogo',
    badgeClass: 'border-emerald-500/25 bg-emerald-500/[0.09] text-emerald-800',
    iconColorClass: 'text-emerald-600',
    domainOp: 'logo-ops',
  },
  motion: {
    kind: 'motion',
    icon: 'lucide:film',
    labelKey: 'common.kindMotion',
    shortLabelKey: 'common.kindMotion',
    badgeClass: 'border-violet-500/25 bg-violet-500/[0.09] text-violet-800',
    iconColorClass: 'text-violet-600',
  },
};

export function formatArtifactSummaryLine(summary?: ArtifactSummary | null): string {
  if (!summary) {
    return '';
  }
  switch (summary.kind) {
    case 'icon': {
      const parts = [summary.style || 'outline', `${summary.count} icons`, `rev ${summary.revision}`];
      if (summary.pendingCandidates && summary.pendingCandidates > 0) {
        parts.push(`${summary.pendingCandidates} pending`);
      }
      return parts.join(' · ');
    }
    case 'font':
      return [
        summary.family,
        `${summary.styles.length} style${summary.styles.length === 1 ? '' : 's'}`,
        `${summary.glyphCount} glyphs`,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'palette':
      return [
        summary.rampCount === undefined ? '' : summary.rampCount + (summary.rampCount === 1 ? ' ramp' : ' ramps'),
        summary.tokenCount + ' tokens',
        summary.hasDarkTheme ? 'Light + Dark' : 'Light',
      ].filter(Boolean).join(' · ');
    case 'logo':
      return [
        `${summary.lockups.length} lockups`,
        `${summary.colorways.length} colorways`,
        `rev ${summary.revision}`,
      ].join(' · ');
    case 'motion':
      return [
        `${summary.width}×${summary.height}`,
        `${summary.fps} fps`,
        `${summary.durationSec}s`,
        `${summary.sceneCount} scene${summary.sceneCount === 1 ? '' : 's'}`,
        `rev ${summary.revision}`,
      ].join(' · ');
  }
}

function createFallbackWorkbench(kind: CustomWorkbenchKind): CustomWorkbenchComponent {
  const FallbackWorkbench: React.FC<CustomWorkbenchProps> = ({
    project,
    detail,
    locked,
    onOpenCommentsDrawer,
    onNotify,
  }) => {
    const { t } = useI18n();
    const meta = detail.meta as PolymorphicArtifactMeta;
    const visual = ARTIFACT_KIND_VISUALS[kind];
    const summaryText = formatArtifactSummaryLine(meta.summary);
    const openComments = detail.comments.filter((c) => c.status === 'open').length;

    const handleCopyStarterPrompt = async () => {
      const skillMap: Record<CustomWorkbenchKind, string> = {
        icon: '/custom-icons',
        font: '/custom-font',
        palette: '/custom-palette',
        logo: '/custom-logo',
        motion: '/motion-video',
      };
      const prompt = `${skillMap[kind]} Update ${kind} artifact "${meta.title}" (projectId="${project.id}", artifactId="${meta.id}").`;
      try {
        await navigator.clipboard?.writeText(prompt);
        onNotify?.(t('tabs.copiedPromptNotice'));
      } catch {
        // Ignore clipboard errors in restricted environments.
      }
    };

    return React.createElement(
      'div',
      {
        className:
          'flex h-full w-full flex-col items-center justify-center p-8 text-center select-none',
      },
      React.createElement(
        'div',
        {
          className:
            'w-full max-w-[460px] rounded-2xl border border-border-strong bg-surface p-6 shadow-[var(--ae-shadow-pop)]',
        },
        React.createElement(
          'div',
          {
            className: `mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl border ${visual.badgeClass}`,
          },
          React.createElement(Icon, { icon: visual.icon, className: 'h-5 w-5' }),
        ),
        React.createElement(
          'div',
          { className: 'text-[16px] font-semibold tracking-[-0.015em] text-foreground' },
          meta.title,
        ),
        React.createElement(
          'div',
          { className: 'mt-1 text-[12.5px] text-muted-foreground' },
          summaryText || t(visual.labelKey),
        ),
        locked
          ? React.createElement(
              'div',
              {
                className:
                  'mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11.5px] font-medium text-amber-700',
              },
              React.createElement(Icon, { icon: 'lucide:lock', className: 'h-3 w-3' }),
              React.createElement('span', null, t('common.locked')),
            )
          : null,
        React.createElement(
          'div',
          { className: 'mt-5 flex flex-wrap items-center justify-center gap-2' },
          React.createElement(
            'button',
            {
              type: 'button',
              onClick: () => void handleCopyStarterPrompt(),
              className:
                'inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-[10px] bg-[#14161b] px-3.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#232730]',
            },
            React.createElement(Icon, {
              icon: 'heroicons:clipboard-document',
              className: 'h-3.5 w-3.5',
            }),
            React.createElement('span', null, t('tabs.copyAiPrompt')),
          ),
          onOpenCommentsDrawer
            ? React.createElement(
                'button',
                {
                  type: 'button',
                  onClick: onOpenCommentsDrawer,
                  className:
                    'inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-[10px] border border-border-strong bg-surface px-3 text-[12.5px] font-medium text-foreground transition-colors hover:bg-surface-elevated',
                },
                React.createElement(Icon, {
                  icon: 'lucide:message-circle-more',
                  className: 'h-3.5 w-3.5',
                }),
                React.createElement(
                  'span',
                  null,
                  `${t('canvas.commentsTooltip')}${openComments > 0 ? ` (${openComments})` : ''}`,
                ),
              )
            : null,
        ),
      ),
    );
  };
  FallbackWorkbench.displayName = `Fallback${kind[0]?.toUpperCase() ?? ''}${kind.slice(1)}Workbench`;
  return FallbackWorkbench;
}

const FALLBACK_WORKBENCHES: Record<CustomWorkbenchKind, CustomWorkbenchComponent> = {
  icon: createFallbackWorkbench('icon'),
  font: createFallbackWorkbench('font'),
  palette: createFallbackWorkbench('palette'),
  logo: createFallbackWorkbench('logo'),
  motion: createFallbackWorkbench('motion'),
};

/**
 * Typed registration slots for custom non-web workbenches.
 * During Wave-2 integration, `IconWorkbench`, `FontWorkbench`, `PaletteWorkbench`,
 * and `LogoWorkbench` can either be imported and assigned in `WORKBENCH_SLOTS`
 * or registered at startup via `registerWorkbenches(...)`.
 */
const WORKBENCH_SLOTS: Partial<Record<CustomWorkbenchKind, CustomWorkbenchComponent>> = {
  icon: IconWorkbench,
  font: FontWorkbench,
  palette: PaletteWorkbench,
  logo: LogoWorkbench,
  motion: MotionWorkbench,
};

export interface WorkbenchDescriptor {
  kind: CustomWorkbenchKind;
  visual: ArtifactKindVisualMeta;
  Component: CustomWorkbenchComponent;
  isRegistered: boolean;
}

export function registerWorkbench(
  kind: CustomWorkbenchKind,
  component: CustomWorkbenchComponent,
): void {
  WORKBENCH_SLOTS[kind] = component;
}

export function registerWorkbenches(
  entries: Partial<Record<CustomWorkbenchKind, CustomWorkbenchComponent>>,
): void {
  for (const kind of ['icon', 'font', 'palette', 'logo', 'motion'] as const) {
    const comp = entries[kind];
    if (comp) {
      WORKBENCH_SLOTS[kind] = comp;
    }
  }
}

export function getWorkbenchComponent(kind: CustomWorkbenchKind): CustomWorkbenchComponent {
  return WORKBENCH_SLOTS[kind] ?? FALLBACK_WORKBENCHES[kind];
}

export const getCustomWorkbenchComponent = getWorkbenchComponent;

export function getWorkbenchDescriptor(kind: CustomWorkbenchKind): WorkbenchDescriptor {
  const registered = WORKBENCH_SLOTS[kind];
  return {
    kind,
    visual: ARTIFACT_KIND_VISUALS[kind],
    Component: registered ?? FALLBACK_WORKBENCHES[kind],
    isRegistered: Boolean(registered),
  };
}
