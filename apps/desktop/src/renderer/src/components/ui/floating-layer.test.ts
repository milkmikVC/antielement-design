import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const componentsDir = path.resolve(__dirname, '..');

function collectComponentFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectComponentFiles(full, acc);
    } else if (/\.tsx$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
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

  it('forbids raw window/document pointerdown/mousedown/click outside-dismiss listeners in components', () => {
    // Only FloatingDismissLayer (the shared primitive) and ArtifactViewport (the iframe
    // CanvasContextMenu bridge) may attach global pointer listeners for dismissal.
    const allowlist = new Set(['ui/floating-layer.tsx', 'ArtifactViewport.tsx']);
    const globalPointerListenerPattern =
      /(?:window|document)\.addEventListener\(\s*['"](?:pointerdown|mousedown|click)['"]/g;

    const violations: string[] = [];
    for (const file of collectComponentFiles(componentsDir)) {
      const rel = path.relative(componentsDir, file).split(path.sep).join('/');
      if (allowlist.has(rel)) {
        continue;
      }
      const src = fs.readFileSync(file, 'utf8');
      if (globalPointerListenerPattern.test(src)) {
        violations.push(rel);
      }
    }

    expect(
      violations,
      'Raw window/document pointer listeners silently fail over the sandboxed canvas iframe and Electron drag regions. Use Popover (ui/popover.tsx) or FloatingDismissLayer (ui/floating-layer.tsx) instead — see docs/contributing/desktop-overlays.md.',
    ).toEqual([]);
  });

  it('ensures every fixed inset-0 backdrop includes ae-no-drag so titlebar clicks dismiss overlays', () => {
    const missingNoDrag: string[] = [];
    for (const file of collectComponentFiles(componentsDir)) {
      const rel = path.relative(componentsDir, file).split(path.sep).join('/');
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
