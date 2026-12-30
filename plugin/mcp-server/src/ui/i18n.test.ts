import { describe, expect, it } from 'vitest';
import {
  PANE_ARTIFACT_KINDS,
  buildCommentsPrompt,
  createPaneTranslator,
  formatArtifactKindLabel,
  formatCommentAnchor,
  normalizePaneArtifactKind,
  paneEnMessages,
  paneZhCNMessages,
} from './i18n.js';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('MCP Studio Pane i18n dictionaries', () => {
  it('keeps identical key sets across en and zh-CN', () => {
    expect(Object.keys(paneZhCNMessages).sort()).toEqual(Object.keys(paneEnMessages).sort());
  });

  it('has non-empty translations and matching placeholders for every key', () => {
    for (const [key, enVal] of Object.entries(paneEnMessages)) {
      const zhVal = paneZhCNMessages[key as keyof typeof paneZhCNMessages];
      expect(enVal.trim().length, `en key "${key}" should be non-empty`).toBeGreaterThan(0);
      expect(zhVal.trim().length, `zh-CN key "${key}" should be non-empty`).toBeGreaterThan(0);
      expect(extractPlaceholders(zhVal), `placeholders mismatch on "${key}"`).toEqual(
        extractPlaceholders(enVal),
      );
    }
  });

  it('provides localized type badge labels for all 7 ArtifactKinds in en and zh-CN', () => {
    const tEn = createPaneTranslator('en');
    const tZh = createPaneTranslator('zh-CN');

    expect(PANE_ARTIFACT_KINDS).toEqual([
      'design',
      'design-system',
      'icon',
      'font',
      'palette',
      'logo',
      'motion',
    ]);

    const seenEn = new Set<string>();
    const seenZh = new Set<string>();
    for (const kind of PANE_ARTIFACT_KINDS) {
      expect(normalizePaneArtifactKind(kind)).toBe(kind);
      const enLabel = formatArtifactKindLabel(tEn, kind);
      const zhLabel = formatArtifactKindLabel(tZh, kind);
      expect(enLabel.length).toBeGreaterThan(0);
      expect(zhLabel.length).toBeGreaterThan(0);
      seenEn.add(enLabel);
      seenZh.add(zhLabel);
    }
    expect(seenEn.size).toBe(7);
    expect(seenZh.size).toBe(7);
    expect(normalizePaneArtifactKind(undefined)).toBe('design');
    expect(normalizePaneArtifactKind('unknown-future-kind')).toBe('design');
  });

  it('formats polymorphic CommentAnchors across HTML canvas and non-web workbenches', () => {
    expect(
      formatCommentAnchor({
        frameId: 'hero',
        dcId: 'cta-btn',
        xRatio: 0.4,
        yRatio: 0.2,
      }),
    ).toBe('frame="hero" data-dc-id="cta-btn"');

    expect(
      formatCommentAnchor({
        kind: 'glyph',
        itemKey: 'Q',
        variantKey: 'Bold',
        xRatio: 0.5,
        yRatio: 0.5,
      }),
    ).toBe('glyph="Q" variant="Bold"');

    expect(
      formatCommentAnchor({
        kind: 'icon',
        itemKey: 'lucide:calendar',
        xRatio: 0.5,
        yRatio: 0.5,
      }),
    ).toBe('icon="lucide:calendar"');

    expect(
      formatCommentAnchor({
        kind: 'swatch',
        itemKey: 'primary.500',
        variantKey: 'dark',
        xRatio: 0.5,
        yRatio: 0.5,
      }),
    ).toBe('swatch="primary.500" variant="dark"');

    expect(
      formatCommentAnchor({
        kind: 'logo-variant',
        itemKey: 'horizontal',
        variantKey: 'mono-light',
        xRatio: 0.5,
        yRatio: 0.5,
      }),
    ).toBe('logo-variant="horizontal" variant="mono-light"');

    expect(
      formatCommentAnchor(
        {
          kind: 'motion',
          motion: {
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            createdGlobalTimeSec: 8.0,
            localOffsetSec: 2.0,
            targetLabelSnapshot: '标题《三秒筛出核心资产》',
          },
          xRatio: 0.3,
          yRatio: 0.4,
        },
        {
          status: 'resolved-live',
          effectiveGlobalTimeSec: 10.0,
        },
      ),
    ).toBe(
      '[00:10.0] (drifted +2.0s from 00:08.0) [resolved-live] compositionId="scene-01-hook" hfId="s1-title" localOffset=2s target="标题《三秒筛出核心资产》"',
    );

    expect(
      formatCommentAnchor(
        {
          kind: 'motion',
          motion: {
            compositionId: 'scene-01-hook',
            hfId: 's1-old-badge',
            createdGlobalTimeSec: 3.4,
            localOffsetSec: 1.4,
            targetLabelSnapshot: 'Beta Badge',
          },
          xRatio: 0.2,
          yRatio: 0.2,
        },
        {
          status: 'element-missing',
          effectiveGlobalTimeSec: 3.4,
        },
      ),
    ).toBe(
      '[00:03.4] [element-missing] compositionId="scene-01-hook" hfId="s1-old-badge" localOffset=1.4s target="Beta Badge"',
    );

    expect(
      formatCommentAnchor(
        {
          kind: 'motion',
          motion: {
            compositionId: 'scene-02-cut',
            hfId: 's2-card',
            createdGlobalTimeSec: 14.5,
            localOffsetSec: 2.5,
            targetLabelSnapshot: 'Metric Card',
          },
          xRatio: 0.5,
          yRatio: 0.5,
        },
        {
          status: 'scene-orphaned',
          effectiveGlobalTimeSec: 14.5,
        },
      ),
    ).toBe(
      '[00:14.5] [scene-orphaned] compositionId="scene-02-cut" hfId="s2-card" localOffset=2.5s target="Metric Card"',
    );
  });

  it('preserves Antigravity /design-comments vs Codex $design-comments prefixes in buildCommentsPrompt', () => {
    const tEn = createPaneTranslator('en');
    const project = {
      id: 'launch-video',
      name: 'Launch Video',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      artifacts: [],
    };
    const comments = [
      {
        id: 'cmt_1',
        artifactId: 'promo',
        status: 'open' as const,
        body: 'Delay title entrance by 0.4s',
        createdAt: '2026-12-29T00:00:00.000Z',
        updatedAt: '2026-12-29T00:00:00.000Z',
        anchor: {
          kind: 'motion' as const,
          xRatio: 0.5,
          yRatio: 0.3,
          motion: {
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            createdGlobalTimeSec: 8,
            localOffsetSec: 2,
            targetLabelSnapshot: 'Hero Title',
          },
        },
        resolvedMotionAnchor: {
          commentId: 'cmt_1',
          status: 'resolved-live' as const,
          effectiveGlobalTimeSec: 10,
          resolvedLabel: 'Hero Title',
          target: {
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            createdGlobalTimeSec: 8,
            localOffsetSec: 2,
            targetLabelSnapshot: 'Hero Title',
          },
        },
      },
    ];

    const agyPrompt = buildCommentsPrompt(project, 'promo', 'motion', comments, tEn, 'antigravity');
    const codexPrompt = buildCommentsPrompt(project, 'promo', 'motion', comments, tEn, 'codex');

    expect(agyPrompt.startsWith('/design-comments ')).toBe(true);
    expect(codexPrompt.startsWith('$design-comments ')).toBe(true);
    expect(agyPrompt).toContain('kind="motion"');
    expect(agyPrompt).toContain('[00:10.0] (drifted +2.0s from 00:08.0) [resolved-live]');
    expect(codexPrompt).toContain('compositionId="scene-01-hook" hfId="s1-title"');
  });
});
