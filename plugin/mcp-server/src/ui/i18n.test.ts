import { describe, expect, it } from 'vitest';
import {
  PANE_ARTIFACT_KINDS,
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

  it('provides localized type badge labels for all 6 ArtifactKinds in en and zh-CN', () => {
    const tEn = createPaneTranslator('en');
    const tZh = createPaneTranslator('zh-CN');

    expect(PANE_ARTIFACT_KINDS).toEqual([
      'design',
      'design-system',
      'icon',
      'font',
      'palette',
      'logo',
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
    expect(seenEn.size).toBe(6);
    expect(seenZh.size).toBe(6);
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
  });
});
