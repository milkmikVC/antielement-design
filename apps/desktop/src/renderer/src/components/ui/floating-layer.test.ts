import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const componentsDir = path.resolve(__dirname, '..');
const rendererSrcDir = path.resolve(componentsDir, '..');
const workbenchesDir = path.resolve(rendererSrcDir, 'workbenches');

function collectTsxFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) {
    return acc;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsxFiles(full, acc);
    } else if (/\.tsx$/.test(entry.name) && !entry.name.includes('.test.')) {
      acc.push(full);
    }
  }
  return acc;
}

function collectOverlayGuardedFiles(): string[] {
  return [...collectTsxFiles(componentsDir), ...collectTsxFiles(workbenchesDir)];
}

describe('desktop overlay click-outside & Electron drag-region guardrails', () => {
  it('implements the full iframe/Electron dismissal contract in FloatingDismissLayer', () => {
    const src = fs.readFileSync(path.join(__dirname, 'floating-layer.tsx'), 'utf8');
    expect(src).toContain('ae-no-drag');
    expect(src).toContain('fixed inset-0');
    expect(src).toContain('onPointerDown');
    expect(src).toContain('onContextMenu');
    expect(src).toContain("e.key === 'Escape'");
    expect(src).toContain('focus({ preventScroll: true })');
  });

  it('retains ae-no-drag, fixed inset-0, and right-click dismissal in Radix PopoverContent', () => {
    const src = fs.readFileSync(path.join(__dirname, 'popover.tsx'), 'utf8');
    expect(src).toContain('ae-no-drag');
    expect(src).toContain('fixed inset-0');
    expect(src).toContain('onContextMenu');
  });

  it('uses FloatingDismissLayer in coordinate-anchored popovers over the canvas iframe', () => {
    for (const file of ['DesignSystemTokenEditorPopover.tsx', 'ArtboardExportMenu.tsx']) {
      const src = fs.readFileSync(path.join(componentsDir, file), 'utf8');
      expect(src, `${file} must import FloatingDismissLayer`).toContain('FloatingDismissLayer');
      expect(src, `${file} must render <FloatingDismissLayer>`).toMatch(/<FloatingDismissLayer\b/);
    }
  });

  it('forbids raw window/document pointerdown/mousedown/click outside-dismiss listeners in components and workbenches', () => {
    // Only FloatingDismissLayer (the shared primitive) and ArtifactViewport (the iframe
    // CanvasContextMenu bridge) may attach global pointer listeners for dismissal.
    const allowlist = new Set(['components/ui/floating-layer.tsx', 'components/ArtifactViewport.tsx']);
    const globalPointerListenerPattern =
      /(?:window|document)\.addEventListener\(\s*['"](?:pointerdown|mousedown|click)['"]/g;

    const violations: string[] = [];
    for (const file of collectOverlayGuardedFiles()) {
      const rel = path.relative(rendererSrcDir, file).split(path.sep).join('/');
      if (allowlist.has(rel)) {
        continue;
      }
      const src = fs.readFileSync(file, 'utf8');
      globalPointerListenerPattern.lastIndex = 0;
      if (globalPointerListenerPattern.test(src)) {
        violations.push(rel);
      }
    }

    expect(
      violations,
      'Raw window/document pointer listeners silently fail over the sandboxed canvas iframe and Electron drag regions. Use Popover (ui/popover.tsx) or FloatingDismissLayer (ui/floating-layer.tsx) instead — see docs/contributing/desktop-overlays.md.',
    ).toEqual([]);
  });

  it('ensures every fixed inset-0 backdrop in components and workbenches includes ae-no-drag so titlebar clicks dismiss overlays', () => {
    const missingNoDrag: string[] = [];
    for (const file of collectOverlayGuardedFiles()) {
      const rel = path.relative(rendererSrcDir, file).split(path.sep).join('/');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (line.includes('fixed inset-0') && !line.includes('ae-no-drag')) {
          missingNoDrag.push(`${rel}:${index + 1}`);
        }
      });
    }

    expect(
      missingNoDrag,
      'Every full-viewport `fixed inset-0` overlay/backdrop must include `ae-no-drag` so Electron `.ae-drag-region` does not swallow clicks.',
    ).toEqual([]);
  });

  it('handles Escape and backdrop click dismissal in ImportDialog', () => {
    const src = fs.readFileSync(path.join(componentsDir, 'ImportDialog.tsx'), 'utf8');
    expect(src).toContain("e.key === 'Escape'");
    expect(src).toContain('onClick={() =>');
    expect(src).toContain('e.stopPropagation()');
  });
});
