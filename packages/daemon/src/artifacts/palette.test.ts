import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getArtifactLocksPath } from '@antielement/shared';
import { createProject, StoreError, writeFileAtomic } from '../store.js';
import {
  computeApcaContrast,
  computeWcagContrast,
  generateColorRamp,
  handlePaletteArtifactOp,
  hexToOklch,
  oklchToHex,
} from './index.js';

describe('paletteEngine & paletteArtifactService', () => {
  let homeDir: string;
  const projectId = 'pal-proj';

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-palette-test-'));
    await createProject({ id: projectId, name: 'Palette Project' }, homeDir);
  });

  afterEach(async () => {
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  it('roundtrips Hex <-> OKLCH accurately and gamut-maps high-chroma colors without NaN', () => {
    for (const hex of ['#000000', '#ffffff', '#2563eb', '#d97757', '#15803d', '#64748b']) {
      const lch = hexToOklch(hex);
      const back = oklchToHex(lch);
      const backLch = hexToOklch(back);
      expect(Math.abs(backLch.l - lch.l)).toBeLessThan(0.01);
    }

    const hyperChroma = oklchToHex({ l: 0.92, c: 0.36, h: 250 });
    expect(hyperChroma).toMatch(/^#[0-9a-f]{6}$/);
    expect(hexToOklch(hyperChroma).l).toBeCloseTo(0.92, 1);
  });

  it('generates smooth 11-step perceptual OKLCH color ramps', () => {
    const ramp = generateColorRamp('#d97757');
    expect(ramp).toHaveLength(11);
    expect(ramp.map((s) => s.step)).toEqual([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]);
    for (let i = 0; i < ramp.length - 1; i += 1) {
      expect(ramp[i]!.oklch.l).toBeGreaterThan(ramp[i + 1]!.oklch.l);
      expect(ramp[i]!.hex).toMatch(/^#[0-9a-f]{6}$/);
      expect(ramp[i]!.cssOklch).toMatch(/^oklch\(/);
    }
  });

  it('computes accurate WCAG 2.1 and APCA-W3 Lc contrast metrics', () => {
    const bwWcag = computeWcagContrast('#000000', '#ffffff');
    expect(bwWcag.ratio).toBe(21);
    expect(bwWcag.aaNormal).toBe(true);
    expect(bwWcag.aaaNormal).toBe(true);

    const sameWcag = computeWcagContrast('#334155', '#334155');
    expect(sameWcag.ratio).toBe(1);
    expect(sameWcag.aaLarge).toBe(false);

    const lightApca = computeApcaContrast('#000000', '#ffffff');
    expect(lightApca.lc).toBeGreaterThan(104);
    expect(lightApca.lc).toBeLessThan(108);
    expect(lightApca.bodyPass).toBe(true);

    const darkApca = computeApcaContrast('#ffffff', '#000000');
    expect(darkApca.lc).toBeLessThan(-105);
    expect(darkApca.absLc).toBeGreaterThan(105);
    expect(darkApca.bodyPass).toBe(true);

    const lowApca = computeApcaContrast('#94a3b8', '#cbd5e1');
    expect(lowApca.bodyPass).toBe(false);
  });

  it('imports its own tokens.json with exact ramps, theme colors and custom tokens', async () => {
    const run = (id: string, op: string, body: Record<string, unknown>) =>
      handlePaletteArtifactOp(projectId, id, op, body, homeDir);
    await run('original', 'generate-ramp', { id: 'brand', seed: '#456789', steps: [75, 500, 925] });
    await run('original', 'import-tokens', {
      source: ':root { --color-accent: #13579b; --color-focus: #ad45c2; } ' +
        '[data-theme="dark"] { --color-accent: #abcdef; --color-focus: #bbccdd; }',
    });
    const { tokensJson, tokensCss } = await run('original', 'export', { format: 'zip' }) as {
      tokensJson: string; tokensCss: string;
    };
    for (const source of [tokensJson, JSON.parse(tokensJson)]) {
      const result = await run('copy', 'import-tokens', { source, merge: false });
      expect(result).toMatchObject({ payload: {
        semantic: { light: { accent: '#13579b' }, dark: { accent: '#abcdef' } },
        customTokens: { focus: { light: '#ad45c2', dark: '#bbccdd' } },
      } });
      await expect(run('copy', 'export', {})).resolves.toMatchObject({ tokensCss, tokensJson });
    }
    const legacy = JSON.parse(tokensJson);
    delete legacy.customTokens;
    await run('copy', 'import-tokens', { source: legacy, merge: false });
    await expect(run('copy', 'export', {})).resolves.toMatchObject({
      tokensJson: JSON.stringify(legacy, null, 2) + '\n',
    });
  });

  it('handles generate-ramp, CSS/JSON import-tokens, 423 item locks, and multi-format export', async () => {
    const genRes = (await handlePaletteArtifactOp(
      projectId,
      'brand-palette',
      'generate-ramp',
      { seed: '#d97757', name: 'Primary', id: 'primary', role: 'primary' },
      homeDir,
    )) as { revision: number; summary: { kind: string; tokenCount: number; hasDarkTheme?: boolean } };

    expect(genRes.revision).toBe(1);
    expect(genRes.summary.kind).toBe('palette');
    expect(genRes.summary.hasDarkTheme).toBe(true);
    expect(genRes.summary.tokenCount).toBeGreaterThan(30);

    // Import CSS variables with light & dark overrides
    const cssInput = `
      :root {
        --color-accent: #0ea5e9;
        --color-brand-500: #0ea5e9;
      }
      [data-theme="dark"] {
        --color-accent: #38bdf8;
        --color-background: #090d16;
      }
    `;
    const imported = (await handlePaletteArtifactOp(
      projectId,
      'brand-palette',
      'import-tokens',
      { source: cssInput },
      homeDir,
    )) as { revision: number; payload: { semantic: { light: { accent: string }; dark: { background: string } } } };

    expect(imported.revision).toBe(2);
    expect(imported.payload.semantic.light.accent).toBe('#0ea5e9');
    expect(imported.payload.semantic.dark.background).toBe('#090d16');

    // Import W3C DTCG JSON tokens as well
    const w3cImported = (await handlePaletteArtifactOp(
      projectId,
      'brand-palette',
      'import-tokens',
      {
        source: JSON.stringify({
          light: { success: { $type: 'color', $value: '#16a34a' } },
          dark: { success: { $type: 'color', $value: '#4ade80' } },
        }),
      },
      homeDir,
    )) as { payload: { semantic: { light: { success: string } } } };
    expect(w3cImported.payload.semantic.light.success).toBe('#16a34a');

    // Lock primary ramp and verify 423 enforcement
    await writeFileAtomic(
      getArtifactLocksPath(projectId, 'brand-palette', homeDir),
      JSON.stringify({ frames: [], elements: [], items: ['primary'] }),
    );
    await expect(
      handlePaletteArtifactOp(
        projectId,
        'brand-palette',
        'generate-ramp',
        { seed: '#16a34a', id: 'primary', name: 'Primary' },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);

    // Export CSS, Tailwind v4 @theme, tokens.json, and ZIP
    const exported = (await handlePaletteArtifactOp(
      projectId,
      'brand-palette',
      'export',
      { format: 'zip' },
      homeDir,
    )) as { tokensCss: string; tailwindCss: string; tokensJson: string; zipBuffer: Buffer };

    expect(exported.tokensCss).toContain(':root {');
    expect(exported.tokensCss).toContain('[data-theme="dark"] {');
    expect(exported.tailwindCss).toContain('@theme {');
    const parsedJson = JSON.parse(exported.tokensJson) as { semantic: { light: { accent: { $value: string } } } };
    expect(parsedJson.semantic.light.accent.$value).toBe('#0ea5e9');

    const unzipped = unzipSync(new Uint8Array(exported.zipBuffer));
    expect(strFromU8(unzipped['tokens.css']!)).toContain('--color-accent: #0ea5e9;');
    expect(strFromU8(unzipped['tailwind-theme.css']!)).toContain('@theme {');
    expect(unzipped['tokens.json']).toBeDefined();
  });
});
