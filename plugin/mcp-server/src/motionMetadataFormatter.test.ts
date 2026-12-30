import { describe, expect, it } from 'vitest';
import {
  buildAeCanvasBridgeScript,
  type ArtifactDetail,
  type WorkspaceMotionProfile,
} from '@antielement/shared';
import {
  formatArtifactTweakStateSection,
  formatArtifactVendorLibsSection,
  formatWorkspaceMotionProfileSection,
  sanitizeArtifactDetailForMcp,
  sanitizeVendorLibStatusList,
  stripInlinedVendorScriptsFromHtml,
} from './motionMetadataFormatter.js';

describe('motionMetadataFormatter', () => {
  it('strictly allowlists VendorLibStatus metadata and strips any attached script strings', () => {
    const raw = [
      {
        id: 'motion',
        tier: 'bundled',
        version: '15.0.3',
        installed: true,
        approxBytes: 118_000,
        license: 'MIT',
        script: '/*! SECRET_MOTION_BUNDLE */ window.Motion = {};',
        source: 'function spring() {}',
      },
      {
        id: 'paper-shaders',
        tier: 'bundled',
        version: '0.0.84',
        installed: true,
        approxBytes: 145_000,
        license: 'Apache-2.0',
        code: '/*! SECRET_SHADER_BUNDLE */',
      },
      {
        id: 'three',
        tier: 'downloadable',
        version: '0.160.0',
        installed: false,
        approxBytes: 669_884,
        license: 'MIT',
        bundle: '/*! SECRET_THREE_BUNDLE */',
      },
      {
        id: 'unknown-lib',
        script: 'evil()',
      },
    ];

    const sanitized = sanitizeVendorLibStatusList(raw);
    expect(sanitized).toHaveLength(3);
    expect(sanitized?.[0]).toEqual({
      id: 'motion',
      name: 'Motion',
      tier: 'bundled',
      version: '15.0.3',
      globalName: 'Motion',
      installed: true,
      approxBytes: 118_000,
      license: 'MIT',
    });
    expect(sanitized?.[1]?.license).toBe('Apache-2.0');
    expect(sanitized?.[2]).toMatchObject({
      id: 'three',
      tier: 'downloadable',
      installed: false,
      license: 'MIT',
    });
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain('SECRET_MOTION_BUNDLE');
    expect(serialized).not.toContain('SECRET_SHADER_BUNDLE');
    expect(serialized).not.toContain('SECRET_THREE_BUNDLE');
  });

  it('strips inlined vendor and ae-canvas bridge script bodies while preserving empty tags and authored scripts', () => {
    const bridgeCode = buildAeCanvasBridgeScript();
    const html = [
      '<!doctype html><html><head>',
      `<script data-ae-canvas-bridge="1">${bridgeCode}</script>`,
      '<script data-ae-lib="motion">/*! INLINED_MOTION_118KB */window.Motion={animate:()=>{}};</script>',
      '<script data-ae-lib="paper-shaders"></script>',
      '</head><body>',
      '<section data-ae-frame="main"><div data-ae-enter>Card</div></section>',
      '<script>const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{"duration":240}/*EDITMODE-END*/; window.aeCanvas?.onReplay("main", () => {});</script>',
      '</body></html>',
    ].join('\n');

    const cleaned = stripInlinedVendorScriptsFromHtml(html);
    expect(cleaned).toContain('<script data-ae-canvas-bridge="1" src="./_vendor/ae-canvas.js"></script>');
    expect(cleaned).toContain('<script data-ae-lib="motion" src="./_vendor/motion.js"></script>');
    expect(cleaned).toContain('<script data-ae-lib="paper-shaders"></script>');
    expect(cleaned).toContain('window.aeCanvas?.onReplay("main", () => {});');
    expect(cleaned).not.toContain('INLINED_MOTION_118KB');
    expect(cleaned).not.toContain('__aeBridgeVersion');
  });

  it('sanitizes ArtifactDetail across top-level rogue fields, vendorLibs items, and HTML', () => {
    const rawDetail = {
      meta: {
        id: 'asset-gallery',
        title: 'Asset Gallery',
        kind: 'design',
        createdAt: '2026-12-29T00:00:00.000Z',
        updatedAt: '2026-12-29T01:00:00.000Z',
      },
      html: '<head><script data-ae-lib="gsap">/*! GSAP_RAW_UMD_CODE */</script></head><body><main>Gallery</main></body>',
      editModeDefaults: { duration: 240, radius: 12 },
      tweakState: {
        schemaVersion: 1,
        designDefaults: { duration: 200, radius: 12 },
        userOverrides: { duration: 240 },
        effectiveValues: { duration: 240, radius: 12 },
        updatedAt: '2026-12-29T01:00:00.000Z',
      },
      vendorLibs: [
        {
          id: 'gsap',
          tier: 'bundled',
          version: '3.15.1',
          installed: true,
          approxBytes: 72_000,
          license: 'GSAP Standard No-Charge License',
          script: '/*! GSAP_NESTED_SCRIPT_LEAK */',
        },
      ],
      resolvedVendorScripts: {
        gsap: '/*! GSAP_TOP_LEVEL_MAP_LEAK */',
      },
      aeCanvasScript: '/*! BRIDGE_TOP_LEVEL_LEAK */',
      comments: [],
      locks: { frames: [], elements: [] },
    } as unknown as ArtifactDetail;

    const clean = sanitizeArtifactDetailForMcp(rawDetail);
    const json = JSON.stringify(clean);
    expect(json).not.toContain('GSAP_RAW_UMD_CODE');
    expect(json).not.toContain('GSAP_NESTED_SCRIPT_LEAK');
    expect(json).not.toContain('GSAP_TOP_LEVEL_MAP_LEAK');
    expect(json).not.toContain('BRIDGE_TOP_LEVEL_LEAK');
    expect('resolvedVendorScripts' in (clean as unknown as Record<string, unknown>)).toBe(false);
    expect(clean.tweakState).toMatchObject({
      designDefaults: { duration: 200, radius: 12 },
      userOverrides: { duration: 240 },
      effectiveValues: { duration: 240, radius: 12 },
    });
  });

  it('formats workspaceMotionProfile, 3-layer tweakState, and Tier 2 pending vendorLibs clearly', () => {
    const cssOnlyProfile: WorkspaceMotionProfile = {
      workspacePath: '/repo/web-app',
      packageJsonFound: true,
      installedPackages: { 'tailwindcss-animate': '^1.0.7' },
      hasMotion: false,
      hasFramerMotion: false,
      hasGsap: false,
      hasPaperShaders: false,
      hasThree: false,
      hasCssAnimationPlugin: true,
      recommendedHandoffMode: 'css-only',
    };

    const profileText = formatWorkspaceMotionProfileSection(cssOnlyProfile);
    expect(profileText).toContain('tailwindcss-animate@^1.0.7');
    expect(profileText).toContain('recommendedHandoffMode: css-only');
    expect(profileText).toContain('0 new dependencies');

    const tweakText = formatArtifactTweakStateSection({
      schemaVersion: 1,
      designDefaults: { duration: 'slow', radius: 12 },
      userOverrides: { radius: 18 },
      incompatibleOverrides: { duration: 460 },
      effectiveValues: { duration: 'slow', radius: 18 },
      updatedAt: '2026-12-29T01:00:00.000Z',
    });
    expect(tweakText).toContain('radius: userOverride=18 (designDefault=12)');
    expect(tweakText).toContain('duration: previousUserValue=460 -> activeDesignDefault="slow"');
    expect(tweakText).toContain('preserveEditModeTweaks defaults to true');

    const vendorText = formatArtifactVendorLibsSection([
      {
        id: 'paper-shaders',
        tier: 'bundled',
        version: '0.0.84',
        installed: true,
        approxBytes: 145_000,
        license: 'Apache-2.0',
      },
      {
        id: 'three',
        tier: 'downloadable',
        version: '0.160.0',
        installed: false,
        approxBytes: 669_884,
        license: 'MIT',
      },
    ]);
    expect(vendorText).toContain('paper-shaders@0.0.84 [tier=bundled, license=Apache-2.0');
    expect(vendorText).toContain('NOT INSTALLED — awaiting user one-click download');
    expect(vendorText).toContain('never auto-downloaded silently');
  });
});
