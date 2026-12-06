import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REGISTERED_ICON_NAMES } from './icons.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rendererSrcDir = path.resolve(__dirname, '..');

function collectRendererSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectRendererSourceFiles(full, acc);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.includes('.test.') &&
      entry.name !== 'icons.generated.ts'
    ) {
      acc.push(full);
    }
  }
  return acc;
}

describe('icon subset registration', () => {
  it('registers every heroicons/lucide icon referenced in desktop renderer source', () => {
    const referenced = new Set<string>([
      'lucide:align-left',
      'lucide:align-center',
      'lucide:align-right',
      'lucide:align-justify',
    ]);

    for (const file of collectRendererSourceFiles(rendererSrcDir)) {
      const content = fs.readFileSync(file, 'utf8');
      for (const match of content.matchAll(/(heroicons|lucide):([a-z0-9-]+)/g)) {
        const name = match[2];
        if (!name || name.endsWith('-')) {
          continue;
        }
        referenced.add(match[0]);
      }
    }

    const missing = [...referenced].filter((icon) => !REGISTERED_ICON_NAMES.has(icon));
    expect(missing).toEqual([]);
  });

  it('keeps the registered subset compact rather than bundling full icon collections', () => {
    expect(REGISTERED_ICON_NAMES.size).toBeGreaterThan(20);
    expect(REGISTERED_ICON_NAMES.size).toBeLessThan(100);
  });
});
