import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertSafeId,
  extractEditModeDefaults,
  getArtifactCommentsPath,
  getArtifactHtmlPath,
  getProjectDesignSystemPath,
  getProjectDir,
  getProjectManifestPath,
  patchEditModeDefaults,
} from './index.js';

const SAMPLE_HTML = `<!doctype html>
<html>
  <body>
    <section data-ae-frame="main" data-title="Hero" data-width="1440">
      <main data-dc-id="hero">Hello</main>
    </section>
    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
        "accentColor": "#D97757",
        "density": "comfortable",
        "radius": 8
      }/*EDITMODE-END*/;
      console.log('after', TWEAK_DEFAULTS);
    </script>
  </body>
</html>
`;

describe('editmode helpers', () => {
  it('extracts defaults from EDITMODE block', () => {
    expect(extractEditModeDefaults(SAMPLE_HTML)).toEqual({
      accentColor: '#D97757',
      density: 'comfortable',
      radius: 8,
    });
  });

  it('returns null when no EDITMODE block is present', () => {
    expect(extractEditModeDefaults('<div>plain</div>')).toBeNull();
  });

  it('patches delta keys while preserving surrounding HTML and JS', () => {
    const result = patchEditModeDefaults(SAMPLE_HTML, {
      accentColor: '#2563EB',
      radius: 12,
    });

    expect(result.merged).toEqual({
      accentColor: '#2563EB',
      density: 'comfortable',
      radius: 12,
    });
    expect(result.html).toContain('<main data-dc-id="hero">Hello</main>');
    expect(result.html).toContain("console.log('after', TWEAK_DEFAULTS);");
    expect(extractEditModeDefaults(result.html)).toEqual(result.merged);
  });

  it('throws when markers are missing during patch', () => {
    expect(() => patchEditModeDefaults('<div>no block</div>', { radius: 4 })).toThrow(
      /markers not found/,
    );
  });

  it('throws when EDITMODE-END appears before EDITMODE-BEGIN', () => {
    const reversed = '<script>/*EDITMODE-END*/{}/*EDITMODE-BEGIN*/</script>';
    expect(() => extractEditModeDefaults(reversed)).toThrow(/appears before/);
  });

  it('throws when EDITMODE block contains invalid JSON', () => {
    const broken = '<script>/*EDITMODE-BEGIN*/{bad json/*EDITMODE-END*/</script>';
    expect(() => extractEditModeDefaults(broken)).toThrow(/Invalid JSON/);
  });
});

describe('path helpers and assertSafeId guard', () => {
  it('resolves valid project and artifact paths inside projects directory', () => {
    const home = '/tmp/ae-test';
    const dir = getProjectDir('demo_app-01', home);
    expect(dir).toBe(path.resolve(home, 'projects', 'demo_app-01'));
    expect(getProjectManifestPath('demo_app-01', home)).toBe(path.join(dir, 'manifest.json'));
    expect(getProjectDesignSystemPath('demo_app-01', home)).toBe(path.join(dir, 'DESIGN.md'));
    expect(getArtifactHtmlPath('demo_app-01', 'landing-options', home)).toBe(
      path.join(dir, 'artifacts', 'landing-options', 'index.html'),
    );
    expect(getArtifactCommentsPath('demo_app-01', 'landing-options', home)).toBe(
      path.join(dir, 'artifacts', 'landing-options', 'comments.json'),
    );
  });

  it('rejects path traversal and unsafe identifiers', () => {
    expect(() => assertSafeId('bad/id', 'artifactId')).toThrow(/Invalid artifactId/);
    expect(() => getProjectDir('../escape', '/tmp/ae-test')).toThrow(/Invalid projectId/);
    expect(() => getProjectDir('nested/id', '/tmp/ae-test')).toThrow(/Invalid projectId/);
    expect(() => getArtifactHtmlPath('demo_app-01', '../secret', '/tmp/ae-test')).toThrow(
      /Invalid artifactId/,
    );
  });
});
