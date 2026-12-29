import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getArtifactDir, getArtifactLocksPath } from '@antielement/shared';
import {
  decodeImageBuffer,
  detectGridLayout,
  encodePngBuffer,
  loadFontkitFace,
  type CompiledGlyphRecord,
  type GridSpec,
} from '@antielement/font-forge';
import { createProject, StoreError, writeFileAtomic } from '../store.js';
import { handleFontArtifactOp, type FontStyleEntry } from './index.js';

describe('fontArtifactService', () => {
  let homeDir: string;
  const projectId = 'font-proj';
  const artifactId = 'brand-font';

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-font-art-test-'));
    await createProject({ id: projectId, name: 'Font Project' }, homeDir);
  });

  afterEach(async () => {
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  it('resolves styleId before checking scoped locks and keeps the existing metrics', async () => {
    const run = (op: string, body: Record<string, unknown>) =>
      handleFontArtifactOp(projectId, artifactId, op, body, homeDir);
    const prep = await run('prepare', {
      skeletonPreset: 'inter-bold', customText: 'ABCD', styleBrief: 'display sans',
    }) as { jobId: string; gridImageBase64: string };
    const input = { jobId: prep.jobId, gridImageBase64: prep.gridImageBase64 };
    const first = await run('compile', { ...input, styleName: 'Bold' }) as { style: FontStyleEntry };
    const byId = { ...input, styleId: first.style.id };
    await writeFileAtomic(getArtifactLocksPath(projectId, artifactId, homeDir),
      JSON.stringify({ frames: [], elements: [], items: ['Bold:A'] }));
    await expect(run('compile', { ...byId, mergeMode: 'replace' })).rejects.toMatchObject({ statusCode: 423 });
    await expect(run('compile', { ...byId, styleName: 'Regular' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(run('compile', { ...byId, styleId: 'missing' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(run('compile', byId)).resolves.toMatchObject({
      style: { id: first.style.id, styleName: 'Bold', weight: 700 }, preservedLockedChars: ['A'],
    });
  });

  it('compiles multi-batch grids, blocks replace on locked glyphs (423), preserves locked base glyphs on merge/auto, and exports ZIP', async () => {
    const prep = (await handleFontArtifactOp(
      projectId,
      artifactId,
      'prepare',
      {
        skeletonPreset: 'inter-bold',
        customText: 'ABCD',
        styleBrief: 'geometric display sans',
      },
      homeDir,
    )) as { jobId: string; gridImageBase64: string; gridSpecPath: string };

    const batch1 = (await handleFontArtifactOp(
      projectId,
      artifactId,
      'compile',
      {
        jobId: prep.jobId,
        familyName: 'Kirei Sans',
        styleName: 'Bold',
        gridImageBase64: prep.gridImageBase64,
      },
      homeDir,
    )) as { style: FontStyleEntry; revision: string };

    expect(batch1.style.coveredChars).toEqual(expect.arrayContaining(['A', 'B', 'C', 'D']));
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const glyphs1 = JSON.parse(
      await fs.readFile(path.join(artifactDir, 'files', batch1.style.glyphsFile!), 'utf8'),
    ) as CompiledGlyphRecord[];
    const originalAGlyph = glyphs1.find((g) => g.char === 'A')!;
    const originalBGlyph = glyphs1.find((g) => g.char === 'B')!;
    expect(originalAGlyph.d.length).toBeGreaterThan(10);

    // Lock glyph 'A' in locks.json
    await writeFileAtomic(
      getArtifactLocksPath(projectId, artifactId, homeDir),
      JSON.stringify({ frames: [], elements: [], items: ['A'] }),
    );

    // Build a mutated grid image where BOTH cell 0 ('A') and cell 1 ('B') are drawn as solid black blocks!
    const gridSpec = JSON.parse(await fs.readFile(prep.gridSpecPath, 'utf8')) as GridSpec;
    const decoded = decodeImageBuffer(Buffer.from(prep.gridImageBase64, 'base64'));
    const layout = detectGridLayout(decoded, gridSpec);
    const mutatedData = new Uint8Array(decoded.data);
    for (const cellIdx of [0, 1]) {
      const col = cellIdx % gridSpec.geometry.cols;
      const row = Math.floor(cellIdx / gridSpec.geometry.cols);
      const cx0 = (layout.verticalLines[col] ?? 0) + 70;
      const cy0 = (layout.horizontalLines[row] ?? 0) + 110;
      const cx1 = (layout.verticalLines[col + 1] ?? decoded.width) - 70;
      const cy1 = (layout.horizontalLines[row + 1] ?? decoded.height) - 110;
      for (let y = cy0; y < cy1; y += 1) {
        for (let x = cx0; x < cx1; x += 1) {
          const p = (y * decoded.width + x) * 4;
          mutatedData[p] = 0;
          mutatedData[p + 1] = 0;
          mutatedData[p + 2] = 0;
          mutatedData[p + 3] = 255;
        }
      }
    }
    const mutatedPngB64 = encodePngBuffer({
      width: decoded.width,
      height: decoded.height,
      data: mutatedData,
    }).toString('base64');

    // 1. mergeMode: 'replace' MUST reject with 423 because 'A' is locked!
    await expect(
      handleFontArtifactOp(
        projectId,
        artifactId,
        'compile',
        {
          jobId: prep.jobId,
          familyName: 'Kirei Sans',
          styleName: 'Bold',
          mergeMode: 'replace',
          gridImageBase64: mutatedPngB64,
        },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);

    // 2. mergeMode: 'auto' (and 'merge') MUST preserve locked 'A' while updating unlocked 'B'!
    const batch2 = (await handleFontArtifactOp(
      projectId,
      artifactId,
      'compile',
      {
        jobId: prep.jobId,
        familyName: 'Kirei Sans',
        styleName: 'Bold',
        mergeMode: 'auto',
        gridImageBase64: mutatedPngB64,
      },
      homeDir,
    )) as { style: FontStyleEntry; preservedLockedChars: string[] };

    expect(batch2.preservedLockedChars).toEqual(['A']);
    const glyphs2 = JSON.parse(
      await fs.readFile(path.join(artifactDir, 'files', batch2.style.glyphsFile!), 'utf8'),
    ) as CompiledGlyphRecord[];
    const afterAGlyph = glyphs2.find((g) => g.char === 'A')!;
    const afterBGlyph = glyphs2.find((g) => g.char === 'B')!;

    expect(afterAGlyph.d).toBe(originalAGlyph.d);
    expect(afterBGlyph.d).not.toBe(originalBGlyph.d);

    // Also verify the compiled binary TTF actually contains glyph 'A' via fontkit!
    const ttfBytes = await fs.readFile(path.join(artifactDir, 'files', batch2.style.ttfFile!));
    const face = loadFontkitFace(ttfBytes);
    expect(face.hasGlyphForCodePoint('A'.codePointAt(0)!)).toBe(true);
    expect(face.hasGlyphForCodePoint('B'.codePointAt(0)!)).toBe(true);

    // 3. Multi-batch disjoint merge: compile lowercase 'abcd' and verify all 8 glyphs A,B,C,D,a,b,c,d are covered
    const lowerPrep = (await handleFontArtifactOp(
      projectId,
      artifactId,
      'prepare',
      { skeletonPreset: 'inter-bold', customText: 'abcd' },
      homeDir,
    )) as { jobId: string; gridImageBase64: string };
    const batch3 = (await handleFontArtifactOp(
      projectId,
      artifactId,
      'compile',
      {
        jobId: lowerPrep.jobId,
        familyName: 'Kirei Sans',
        styleName: 'Bold',
        mergeMode: 'auto',
        gridImageBase64: lowerPrep.gridImageBase64,
      },
      homeDir,
    )) as { style: FontStyleEntry };
    expect(batch3.style.coveredChars).toEqual(
      expect.arrayContaining(['A', 'B', 'C', 'D', 'a', 'b', 'c', 'd']),
    );

    // Update specimen & export ZIP
    await handleFontArtifactOp(
      projectId,
      artifactId,
      'update-specimen',
      { sampleText: 'ABCD Custom Specimen', letterSpacing: 0.04 },
      homeDir,
    );

    const exported = (await handleFontArtifactOp(
      projectId,
      artifactId,
      'export',
      {},
      homeDir,
    )) as { zipBuffer: Buffer; files: string[] };

    const unzipped = unzipSync(new Uint8Array(exported.zipBuffer));
    expect(strFromU8(unzipped['font.css']!)).toContain('@font-face');
    expect(strFromU8(unzipped['font.css']!)).toContain('"Kirei Sans"');
    expect(unzipped['LICENSE-OFL-DERIVED.txt']).toBeDefined();
    expect(unzipped['README.txt']).toBeDefined();
    expect(unzipped[batch3.style.woff2File!]).toBeDefined();
    expect(unzipped[batch3.style.ttfFile!]).toBeDefined();

    // Test import-file into a second font artifact using the compiled woff2 binary
    const woff2Bytes = await fs.readFile(path.join(artifactDir, 'files', batch3.style.woff2File!));
    const imported = (await handleFontArtifactOp(
      projectId,
      'imported-font',
      'import-file',
      {
        fileBase64: woff2Bytes.toString('base64'),
        fileName: 'kirei-sans.woff2',
        familyName: 'Kirei Imported',
      },
      homeDir,
    )) as { style: FontStyleEntry; summary: { kind: 'font'; family: string; glyphCount: number } };

    expect(imported.summary.family).toBe('Kirei Imported');
    expect(imported.summary.glyphCount).toBeGreaterThanOrEqual(4);
  }, 30000);
});
