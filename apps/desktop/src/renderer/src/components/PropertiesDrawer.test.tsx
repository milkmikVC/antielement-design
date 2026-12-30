import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCALE_STORAGE_KEY,
  createTweakLayerState,
  toArtifactTweakState,
  type SupportedLocale,
} from '@antielement/shared';
import '../lib/icons';
import { I18nProvider } from '../i18n';
import type { SelectedElementInfo } from '../lib/styleOverrides';
import { FullWindowView } from './FullWindowView';
import { PropertiesDrawer } from './PropertiesDrawer';

const originalWindow = (globalThis as { window?: unknown }).window;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
  vi.restoreAllMocks();
});

function renderWithLocale(element: React.ReactElement, locale: SupportedLocale = 'en'): string {
  (globalThis as { window?: unknown }).window = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { href: 'http://localhost/' },
    localStorage: {
      getItem: (key: string) => (key === LOCALE_STORAGE_KEY ? locale : null),
      setItem: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return renderToStaticMarkup(React.createElement(I18nProvider, null, element));
}

const SAMPLE_SELECTION: SelectedElementInfo = {
  frameId: 'hero',
  selector: '#cta-btn',
  label: 'button#cta-btn',
  tagName: 'button',
  elementKind: 'text-box',
  text: 'Get Started',
  hasOverrides: false,
  isLocked: false,
  rect: { left: 100, top: 120, width: 160, height: 44 },
  anchor: { kind: 'element', frameId: 'hero', selector: '#cta-btn', xRatio: 0.5, yRatio: 0.5 },
  styles: {
    fontFamily: 'Inter, sans-serif',
    fontSize: '14px',
    fontWeight: '600',
    fontStyle: 'normal',
    textDecoration: 'none',
    lineHeight: '1.4',
    letterSpacing: '0em',
    textAlign: 'center',
    color: '#ffffff',
    backgroundColor: '#111318',
    borderColor: '#111318',
    borderWidth: '0px',
    borderRadius: '10px',
    opacity: '1',
    display: 'inline-flex',
    width: '160px',
    height: '44px',
    padding: '10px 18px',
    margin: '0px',
    gap: '8px',
  },
};

describe('Stage 2 PropertiesDrawer & FullWindowView integration', () => {
  it('renders TweaksPanel directly when !selection and renders Element | Tweaks tab switch when selection exists', () => {
    const tweaksProps = {
      tweakState: toArtifactTweakState(
        createTweakLayerState(
          { menuDuration: 160, radius: 10 },
          { menuDuration: 240 },
          '2026-12-29T10:00:00.000Z',
        ),
      ),
      onSetTweaks: vi.fn(),
      onResetTweaks: vi.fn(),
      onResolveConflict: vi.fn(),
      onDismissDeletedConflict: vi.fn(),
      onReplay: vi.fn(),
    };

    // 1. !selection (including during Play mode): renders TweaksPanel directly instead of "No Element Selected"
    const noSelectionHtml = renderWithLocale(
      <PropertiesDrawer
        selection={null}
        saveState="idle"
        saveError={null}
        workspaceFonts={[]}
        pageFonts={[]}
        systemFonts={[]}
        tweaks={tweaksProps}
        onApplyStyle={vi.fn()}
        onResetElement={vi.fn()}
        onRetrySave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(noSelectionHtml).not.toContain('No Element Selected');
    expect(noSelectionHtml).toContain('data-tweak-key="menuDuration"');
    expect(noSelectionHtml).toContain('1 modified');

    // 2. Non-null selection (Element tab active): renders Element | Tweaks tabs + element inspector
    const elementTabHtml = renderWithLocale(
      <PropertiesDrawer
        selection={SAMPLE_SELECTION}
        saveState="idle"
        saveError={null}
        workspaceFonts={[]}
        pageFonts={[]}
        systemFonts={[]}
        tweaks={tweaksProps}
        preferredTab="element"
        onApplyStyle={vi.fn()}
        onResetElement={vi.fn()}
        onRetrySave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(elementTabHtml).toContain('role="tablist"');
    expect(elementTabHtml).toContain('Element');
    expect(elementTabHtml).toContain('Tweaks');
    expect(elementTabHtml).toContain('Get Started');

    // 3. Non-null selection (Tweaks tab preferred): renders embedded TweaksPanel inside PropertiesDrawer
    const tweaksTabHtml = renderWithLocale(
      <PropertiesDrawer
        selection={SAMPLE_SELECTION}
        saveState="idle"
        saveError={null}
        workspaceFonts={[]}
        pageFonts={[]}
        systemFonts={[]}
        tweaks={tweaksProps}
        preferredTab="tweaks"
        onApplyStyle={vi.fn()}
        onResetElement={vi.fn()}
        onRetrySave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(tweaksTabHtml).toContain('role="tablist"');
    expect(tweaksTabHtml).toContain('data-tweak-key="menuDuration"');
  });

  it('hydrates vendorScripts in FullWindowView playing context and renders Replay button in header', () => {
    const html = renderWithLocale(
      <FullWindowView
        artifactId="proj/hero"
        frameId="hero-frame"
        frameTitle="Hero Frame"
        frameWidth={1440}
        frameHeight={900}
        html={
          '<!doctype html><html><head><script data-ae-lib="motion"></script></head><body><section data-ae-frame="hero-frame">Hi</section></body></html>'
        }
        vendorScripts={{ motion: 'window.Motion = { ok: true };' }}
        fitMode="fill"
        onFitModeChange={vi.fn()}
        onExit={vi.fn()}
        onDownload={vi.fn()}
      />,
    );

    expect(html).toContain('aria-label="Replay entrance animations"');
    expect(html).toContain('window.Motion = { ok: true };');
    expect(html).toContain('data-ae-context=&quot;playing&quot;');
  });
});
