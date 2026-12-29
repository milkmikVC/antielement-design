import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCALE_STORAGE_KEY,
  createTweakLayerState,
  toArtifactTweakState,
  type ArtifactTweakState,
  type SupportedLocale,
  type TweakConflictItem,
} from '@antielement/shared';
import {
  DaemonHttpError,
  DaemonTweakConflictError,
  createDaemonClient,
  isDaemonTweakConflictError,
  normalizePatchEditModeInput,
} from '../api/daemonClient';
import '../lib/icons';
import { I18nProvider } from '../i18n';
import {
  TweaksPanel,
  formatTweakDisplayValue,
  inferNumberRange,
  inferTweakFieldDescriptor,
  isCssColorString,
  roundToStep,
  toHexColorInputValue,
  type TweaksPanelProps,
} from './TweaksPanel';

const originalWindow = (globalThis as { window?: unknown }).window;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function renderWithLocale(element: React.ReactElement, locale: SupportedLocale = 'en'): string {
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => (key === LOCALE_STORAGE_KEY ? locale : null),
      setItem: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return renderToStaticMarkup(React.createElement(I18nProvider, null, element));
}

function makePanelProps(overrides: Partial<TweaksPanelProps> = {}): TweaksPanelProps {
  const layer = createTweakLayerState(
    {
      enterDuration: 200,
      cardRadius: 12,
      springBounce: 0.35,
      autoLoop: true,
      accentColor: 'oklch(0.62 0.14 38)',
      headlineText: 'Launch fast',
    },
    {
      enterDuration: 240,
    },
    '2026-12-29T12:00:00.000Z',
  );
  return {
    tweakState: toArtifactTweakState(layer),
    locked: false,
    saveState: 'idle',
    saveError: null,
    conflicts: [],
    onSetTweaks: () => {},
    onResetTweaks: () => {},
    onResolveConflict: () => {},
    onDismissDeletedConflict: () => {},
    onReplay: () => {},
    ...overrides,
  };
}

describe('TweaksPanel smart field inference & range heuristics', () => {
  it('detects CSS colors (#hex, rgb/rgba, hsl, oklch) and normalizes color picker hex swatches', () => {
    expect(isCssColorString('#fff')).toBe(true);
    expect(isCssColorString('#c86446')).toBe(true);
    expect(isCssColorString('#c86446cc')).toBe(true);
    expect(isCssColorString('rgb(200, 100, 70)')).toBe(true);
    expect(isCssColorString('oklch(0.62 0.14 38)')).toBe(true);
    expect(isCssColorString('spring')).toBe(false);

    expect(toHexColorInputValue('#abc')).toBe('#aabbcc');
    expect(toHexColorInputValue('#C86446FF')).toBe('#c86446');
    expect(toHexColorInputValue('rgb(200, 100, 70)')).toBe('#c86446');
    expect(toHexColorInputValue('oklch(0.62 0.14 38)')).toBe('#111318');
  });

  it('infers sensible number ranges for duration/delay, speed/scale/bounce/damping, radius/gap/padding, and adaptive fallbacks', () => {
    expect(inferNumberRange('enterDuration', 240, 200)).toEqual({
      min: 0,
      max: 1500,
      step: 10,
      unit: 'ms',
    });
    expect(inferNumberRange('staggerDelay', 80, 60)).toEqual({
      min: 0,
      max: 1500,
      step: 10,
      unit: 'ms',
    });
    expect(inferNumberRange('springBounce', 0.35, 0.25)).toEqual({
      min: 0,
      max: 2,
      step: 0.05,
    });
    expect(inferNumberRange('shaderIntensity', 1.1, 1)).toEqual({
      min: 0,
      max: 2,
      step: 0.05,
    });
    expect(inferNumberRange('cardRadius', 12, 8)).toEqual({
      min: 0,
      max: 48,
      step: 1,
      unit: 'px',
    });
    expect(inferNumberRange('gridGap', 24, 16)).toEqual({
      min: 0,
      max: 48,
      step: 1,
      unit: 'px',
    });

    // Adaptive fallback for arbitrary numbers + schema override precedence
    const adaptive = inferNumberRange('particleCount', 45, 40);
    expect(adaptive.min).toBe(0);
    expect(adaptive.max).toBeGreaterThanOrEqual(90);
    expect(adaptive.step).toBe(1);

    expect(
      inferNumberRange('enterDuration', 240, 200, { min: 50, max: 600, step: 25, unit: 'ms' }),
    ).toEqual({ min: 50, max: 600, step: 25, unit: 'ms' });
    expect(roundToStep(0.30000000000000004, 0.05)).toBe(0.3);
  });

  it('chooses boolean Switch, color inputs, segmented (<=3 short options) vs Popover select (>3 options), number Slider, and text input', () => {
    expect(inferTweakFieldDescriptor('autoplay', true).control).toBe('boolean');
    expect(inferTweakFieldDescriptor('tint', 'oklch(0.7 0.12 40)').control).toBe('color');
    expect(
      inferTweakFieldDescriptor('brandToken', 'var(--brand)', undefined, { control: 'color' })
        .control,
    ).toBe('color');

    const segmented = inferTweakFieldDescriptor('easing', 'spring', 'spring', {
      options: [
        { label: 'Spring', value: 'spring' },
        { label: 'Ease', value: 'ease' },
        { label: 'Linear', value: 'linear' },
      ],
    });
    expect(segmented.control).toBe('segmented');

    const popoverSelect = inferTweakFieldDescriptor('preset', 'cinematic', 'subtle', {
      options: [
        { label: 'Subtle', value: 'subtle' },
        { label: 'Balanced', value: 'balanced' },
        { label: 'Snappy', value: 'snappy' },
        { label: 'Cinematic', value: 'cinematic' },
      ],
    });
    expect(popoverSelect.control).toBe('select');

    expect(inferTweakFieldDescriptor('duration', 180).control).toBe('number');
    expect(inferTweakFieldDescriptor('headline', 'Hello').control).toBe('text');
  });
});

describe('TweaksPanel 3-layer UX & 409 TWEAK_CONFLICT rendering', () => {
  it('renders userOverrides accent dot, per-field reset to designDefaults[key], Reset all, Replay, and grouped controls', () => {
    const html = renderWithLocale(
      React.createElement(
        TweaksPanel,
        makePanelProps({
          schema: {
            enterDuration: { group: 'Motion Timing', label: 'Entrance Duration' },
            easing: {
              group: 'Motion Timing',
              options: [
                { label: 'Spring', value: 'spring' },
                { label: 'Ease Out', value: 'ease-out' },
              ],
            },
            preset: {
              group: 'Material',
              options: [
                { label: 'Calm', value: 'calm' },
                { label: 'Crisp', value: 'crisp' },
                { label: 'Vivid', value: 'vivid' },
                { label: 'Dramatic', value: 'dramatic' },
              ],
            },
          },
          tweakState: {
            ...makePanelProps().tweakState!,
            designDefaults: {
              ...makePanelProps().tweakState!.designDefaults,
              easing: 'spring',
              preset: 'calm',
            },
            effectiveValues: {
              ...makePanelProps().tweakState!.effectiveValues,
              easing: 'spring',
              preset: 'calm',
            },
          },
        }),
      ),
      'en',
    );

    // 3-layer modified badge & accent dot ONLY on overridden key (enterDuration = 240, designDefault = 200)
    expect(html).toContain('1 modified');
    expect(html).toContain('data-testid="tweak-override-dot-enterDuration"');
    expect(html).not.toContain('data-testid="tweak-override-dot-cardRadius"');
    // Per-field reset tooltip references latest designDefault (200ms), not userOverride (240ms)
    expect(html).toContain('Reset to default (200ms)');
    expect(html).toContain('Replay');
    expect(html).toContain('Reset all');
    // Groups, color input + oklch text, switch, segmented, and popover trigger
    expect(html).toContain('Motion Timing');
    expect(html).toContain('Material');
    expect(html).toContain('type="color"');
    expect(html).toContain('oklch(0.62 0.14 38)');
    expect(html).toContain('role="switch"');
    expect(html).toContain('Ease Out');
    expect(html).toContain('Calm');
  });

  it('disables Reset all when userOverrides is empty and renders empty/locked states cleanly', () => {
    const cleanLayer = toArtifactTweakState(
      createTweakLayerState({ duration: 200 }, {}, '2026-12-29T12:00:00.000Z'),
    );
    const cleanHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ tweakState: cleanLayer })),
      'en',
    );
    expect(cleanHtml).not.toContain('modified');
    expect(cleanHtml).toMatch(/disabled=""[^>]*title="Reset all user overrides to design defaults"/);

    const emptyHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ tweakState: null })),
      'zh-CN',
    );
    expect(emptyHtml).toContain('暂无可调参数');

    const lockedHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ locked: true })),
      'zh-CN',
    );
    expect(lockedHtml).toContain('设计稿已锁定');

    const savingHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ saveState: 'saving', embedded: true })),
      'en',
    );
    expect(savingHtml).toContain('Saving tweaks...');
    expect(savingHtml).toContain('animate-spin');
    expect(savingHtml.startsWith('<div')).toBe(true);

    const errorHtml = renderWithLocale(
      React.createElement(
        TweaksPanel,
        makePanelProps({ saveState: 'error', saveError: 'Disk write timeout', onRetrySave: () => {} }),
      ),
      'en',
    );
    expect(errorHtml).toContain('Disk write timeout');
    expect(errorHtml).toContain('Retry');
  });

  it('renders inline 409 TWEAK_CONFLICT cards for concurrent edits (Keep mine vs Use latest) and deleted-key notices in both locales', () => {
    const conflicts: TweakConflictItem[] = [
      {
        key: 'enterDuration',
        localValue: 240,
        remoteEffectiveValue: 200,
        remoteDesignDefault: 200,
        deleted: false,
      },
      {
        key: 'legacyStagger',
        localValue: 45,
        remoteEffectiveValue: undefined,
        remoteDesignDefault: undefined,
        deleted: true,
      },
    ];

    const enHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ conflicts })),
      'en',
    );
    expect(enHtml).toContain('data-conflict-kind="concurrent"');
    expect(enHtml).toContain('Keep mine (240ms)');
    expect(enHtml).toContain('Use latest (200ms)');
    expect(enHtml).toContain('data-conflict-kind="deleted"');
    expect(enHtml).toContain('Parameter &quot;legacyStagger&quot; was removed');
    expect(enHtml).toContain('Dismiss');

    const zhHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ conflicts })),
      'zh-CN',
    );
    expect(zhHtml).toContain('保留我的（240ms）');
    expect(zhHtml).toContain('采用最新（200ms）');
    expect(zhHtml).toContain('参数「legacyStagger」已被移除');
    expect(zhHtml).toContain('知道了');
    expect(formatTweakDisplayValue(240, 'ms')).toBe('240ms');
  });

  it('renders compact non-blocking incompatibleOverrides review hint in both locales when basic type changes (460 -> "slow")', () => {
    const typeChangedState = toArtifactTweakState(
      createTweakLayerState(
        { enterDuration: 'slow', cardRadius: 12 },
        {},
        '2026-12-29T13:00:00.000Z',
        { enterDuration: 460 },
      ),
    );

    const enHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ tweakState: typeChangedState })),
      'en',
    );
    expect(enHtml).toContain('data-testid="tweak-incompatible-hint-enterDuration"');
    expect(enHtml).toContain('Parameter type changed');
    expect(enHtml).toContain('New default (slow) is active because your previous value (460) has a different type.');
    expect(enHtml).toContain('value="slow"');

    const zhHtml = renderWithLocale(
      React.createElement(TweaksPanel, makePanelProps({ tweakState: typeChangedState })),
      'zh-CN',
    );
    expect(zhHtml).toContain('参数类型已变更');
    expect(zhHtml).toContain('新默认值（slow）已生效，原微调值（460）类型不兼容。');
  });
});

describe('daemonClient.patchArtifactEditMode 3-layer & 409 TWEAK_CONFLICT protocol', () => {
  const daemonInfo = {
    pid: 1234,
    port: 29315,
    host: '127.0.0.1',
    startedAt: '2026-12-29T12:00:00.000Z',
    version: '0.3.0',
    sessionToken: 'tok-abc',
  };

  it('preserves backward-compatible plain edits shorthand and passes full PatchEditModeInput envelopes', async () => {
    expect(normalizePatchEditModeInput({ duration: 240 })).toEqual({
      op: 'set',
      edits: { duration: 240 },
    });
    expect(
      normalizePatchEditModeInput({ edits: { duration: 240 }, baseUpdatedAt: '2026-12-29T00:00:00Z' }),
    ).toEqual({
      op: 'set',
      edits: { duration: 240 },
      baseUpdatedAt: '2026-12-29T00:00:00Z',
    });
    expect(normalizePatchEditModeInput({ op: 'reset', keys: ['duration'] })).toEqual({
      op: 'reset',
      keys: ['duration'],
    });

    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockState: ArtifactTweakState = toArtifactTweakState(
      createTweakLayerState({ duration: 200 }, { duration: 240 }, '2026-12-29T12:01:00.000Z'),
    );
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({
          merged: mockState.effectiveValues,
          tweakState: mockState,
          updatedAt: mockState.updatedAt,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const client = createDaemonClient(daemonInfo);
    const res = await client.patchArtifactEditMode(
      'proj-1',
      'art-1',
      { duration: 240 },
      { mutationId: 'mut-1' },
    );
    expect(res.merged).toEqual({ duration: 240 });
    expect(res.tweakState.designDefaults).toEqual({ duration: 200 });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      op: 'set',
      edits: { duration: 240 },
    });
  });

  it('throws typed DaemonTweakConflictError on HTTP 409 TWEAK_CONFLICT and standard DaemonHttpError otherwise', async () => {
    const remoteState = toArtifactTweakState(
      createTweakLayerState({ duration: 200 }, {}, '2026-12-29T12:05:00.000Z'),
    );
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          code: 'TWEAK_CONFLICT',
          error: 'Concurrent edit on duration',
          conflicts: [
            {
              key: 'duration',
              localValue: 240,
              remoteEffectiveValue: 200,
              remoteDesignDefault: 200,
              deleted: false,
            },
          ],
          tweakState: remoteState,
          updatedAt: remoteState.updatedAt,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const client = createDaemonClient(daemonInfo);
    let caught: unknown;
    try {
      await client.patchArtifactEditMode('proj-1', 'art-1', {
        op: 'set',
        edits: { duration: 240 },
        baseUpdatedAt: '2026-12-29T12:00:00.000Z',
      });
    } catch (err) {
      caught = err;
    }

    expect(isDaemonTweakConflictError(caught)).toBe(true);
    expect(caught).toBeInstanceOf(DaemonTweakConflictError);
    expect(caught).toBeInstanceOf(DaemonHttpError);
    if (isDaemonTweakConflictError(caught)) {
      expect(caught.status).toBe(409);
      expect(caught.code).toBe('TWEAK_CONFLICT');
      expect(caught.conflicts).toHaveLength(1);
      expect(caught.conflicts[0]?.localValue).toBe(240);
      expect(caught.tweakState.designDefaults).toEqual({ duration: 200 });
      expect(caught.payload.code).toBe('TWEAK_CONFLICT');
    }
  });
});
