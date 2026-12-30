import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CanvasOutlineContext, CanvasOutlineOptions } from '@antielement/shared';
import { tryHandleCanvasRoute } from './canvasRoutes.js';
import { createProject, upsertArtifact } from './store.js';
import { includeSource } from './store/canvasSource.js';

async function read(html: string, options: CanvasOutlineOptions) {
  const result: CanvasOutlineContext = {};
  await includeSource(result, html, options);
  return result;
}

const components = [
  '<template data-dc-id="comments"><aside>Notes</aside></template>',
  '<style data-ae-owner="comments">aside{display:flex}</style>',
  '<style data-ae-owner="other">aside{color:red}</style>',
  '<script data-ae-owner="comments">',
  'const template = \'<template data-dc-id="fake">Aside</template>\';',
  'renderAside();',
  '</script>',
  '<script>renderAside();</script>',
].join('\n');

describe('saved source windows', () => {
  it('keeps inclusive line windows, CRLF and UTF-16 match coordinates in the original source', async () => {
    const html = 'first\r\n🔎.one\r\n下一行\rLast\n';
    const text = '🔎.one\r\n下一行';
    expect(await read(html, { startLine: 2, endLine: 3 })).toMatchObject({
      totalLines: 5, sourceSlice: { offset: 7, line: 2, column: 1, startLine: 2, endLine: 3, text, totalChars: html.length },
    });
    const query = 'one\r\n下';
    const result = await read(html, { sourceQuery: query, contextLines: 0 });
    expect(result.sourceMatches).toEqual([{
      offset: 10, endOffset: 10 + query.length, line: 2, column: 4, startLine: 2, endLine: 3, text,
    }]);
    const inside = await read(html, { sourceQuery: query, contextLines: 1, endLine: 3 });
    expect(inside.sourceMatches?.[0]?.text).toBe('first\r\n' + text);
    expect((await read(html, { sourceQuery: query, endLine: 2 })).sourceMatches).toEqual([]);
    expect((await read(html, { sourceQuery: 'one\r\n', contextLines: 0 })).sourceMatches?.[0]?.text).toBe('🔎.one\r\n');
    expect((await read(html, { startLine: 5 })).sourceSlice?.text).toBe('');
  });

  it('allows continuation through long single lines without returning embedded resources', async () => {
    const image = 'data:image/png;base64,' + 'A'.repeat(500_000);
    const before = 'prefix "';
    const text = before + image + '" ' + 'a'.repeat(20_000) + ' target';
    const html = 'above\n' + text + '\nbelow';
    const options = { startLine: 2, endLine: 2 };
    const first = await read(html, options);
    expect(first.sourceSlice?.text.length).toBe(12_000);
    expect(first.sourceSlice?.text.startsWith(before + '[inline asset]" ')).toBe(true);
    expect(first.sourceTruncated).toBe(true);
    expect(first.nextOffset).toBe(first.sourceSlice?.endOffset);
    const second = await read(html, { ...options, sourceOffset: first.nextOffset });
    expect(second.nextOffset).toBeUndefined();
    expect(first.sourceSlice!.text + second.sourceSlice!.text).toBe(text.replace(image, '[inline asset]'));
    const middle = await read(html, { sourceOffset: 1000 });
    expect(middle.sourceSlice?.text).toBe('[inline asset]');
    expect(middle.nextOffset).toBe(html.indexOf(image) + image.length);
    expect((await read(html, { sourceQuery: 'AAAA' })).sourceMatches).toEqual([]);
    const short = await read(image + '"near-the-image', { sourceQuery: '"near-the-image', sourceLimit: 17 });
    expect(short.sourceMatches?.[0]?.text).toBe('…"near-the-image');
    const hit = await read(html, { sourceQuery: 'target', contextLines: 1, sourceLimit: 80 });
    expect(hit.sourceMatches?.[0]).toMatchObject({ line: 2, column: text.indexOf('target') + 1, truncated: true });
    expect(hit.sourceMatches?.[0]?.text).toContain('target');
    expect(hit.sourceMatches?.[0]?.text.length).toBeLessThanOrEqual(80);
  });

  it('paginates limited match counts and text budgets starting at the first omitted hit', async () => {
    const html = 'box\nbox\nbox';
    const opts = { sourceQuery: 'box', contextLines: 0 };
    const page = await read(html, { ...opts, maxResults: 2 });
    expect(page.sourceMatches?.map(m => m.line)).toEqual([1, 2]);
    expect(page.nextOffset).toBe(8);
    const last = await read(html, { ...opts, sourceOffset: page.nextOffset });
    expect(last.sourceMatches?.map(m => m.line)).toEqual([3]);
    expect(last.nextOffset).toBeUndefined();
    expect((await read(html, { ...opts, sourceLimit: 4 })).nextOffset).toBe(4);
    expect((await read(html, { ...opts, sourceLimit: 2 })).sourceMatches?.[0]).toMatchObject({ text: 'bo', truncated: true });
  });

  it('limits component reads and matches to real template, style and script elements with the same owner', async () => {
    const opts = { owner: 'comments' };
    const parts = (await read(components, opts)).sourceBlocks!;
    expect(parts.map(p => p.kind)).toEqual(['template', 'style', 'script']);
    expect(parts.every(p => p.owner === 'comments' && components.slice(p.offset, p.endOffset) === p.text)).toBe(true);
    expect((await read(components, { owner: 'fake' })).sourceBlocks).toEqual([]);
    expect((await read(components, { ...opts, include: ['style'] })).sourceBlocks).toEqual([parts[1]]);
    const htmlOnly = await read(components, { ...opts, maxResults: 1 });
    expect(htmlOnly.nextOffset).toBe(parts[1]!.offset);
    const rest = await read(components, { ...opts, sourceOffset: htmlOnly.nextOffset });
    expect(rest.sourceBlocks).toEqual(parts.slice(1));
    const script = await read(components, { ...opts, include: ['script'], sourceQuery: 'Aside', startLine: 6 });
    expect(script.sourceMatches).toMatchObject([{ kind: 'script', owner: 'comments', line: 6, column: 7 }]);
    const partial = await read(components, { ...opts, sourceLimit: 10 });
    const continuation = await read(components, { ...opts, sourceOffset: partial.nextOffset });
    expect(partial.sourceBlocks![0]!.text + continuation.sourceBlocks![0]!.text).toBe(parts[0]!.text);
    expect(continuation.sourceBlocks![0]!.truncated).toBe(true);
  });

  it('handles case-insensitive literals, multiline regex, zero-width matches and invalid expressions', async () => {
    const html = 'İ[abc].\n[ABC].\nother\n[abc].';
    const opts = { sourceQuery: '[abc].', caseSensitive: false };
    expect((await read(html, opts)).sourceMatches?.map(m => m.offset)).toEqual([1, 8, 21]);
    expect((await read(html, { ...opts, caseSensitive: true })).sourceMatches?.map(m => m.offset)).toEqual([1, 21]);
    const expr = await read(html, { regex: true, sourceQuery: '^\\[A.C\\]\\.\\nother$', contextLines: 0 });
    expect(expr.sourceMatches).toMatchObject([{ line: 2, column: 1, endLine: 3, text: '[ABC].\nother' }]);
    const zero = await read(html, { regex: true, sourceQuery: '(?=\\[)', maxResults: 1 });
    expect(zero.nextOffset).toBe(8);
    await expect(read(html, { regex: true, sourceQuery: '[' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('terminates pathological regexes without blocking another daemon request', async () => {
    const slow = read('a'.repeat(50_000) + '!', { regex: true, sourceQuery: '^(a+)+$' });
    const check = expect(slow).rejects.toThrow(/timed out/);
    const quick = new Promise<string>(resolve => setTimeout(() => resolve('ready'), 10));
    expect(await Promise.race([quick, slow.catch(() => 'blocked')])).toBe('ready');
    await check;
  });

  it('rejects invalid positions and bounds', async () => {
    const invalid: CanvasOutlineOptions[] = [
      { startLine: 0 }, { startLine: 2, endLine: 1 }, { startLine: 9 }, { endLine: -1 }, { contextLines: 9 },
      { owner: '' }, { include: [] }, { sourceQuery: '' }, { regex: true }, { maxResults: 33 }, { maxResults: 0 },
      { sourceLimit: 12_001 }, { sourceOffset: 50 }, { sourceOffset: 0.5 }, { sourceOffset: -1 },
    ];
    for (const args of invalid) await expect(read('sample', args)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('passes line ranges, regex flags, repeated and comma-separated source kinds through GET outline', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-outline-'));
    async function get(search: string) {
      let result: CanvasOutlineContext | undefined;
      const url = new URL('http://localhost/api/projects/demo/artifacts/board/outline?' + search);
      const handled = await tryHandleCanvasRoute({
        projectId: 'demo', artifactId: 'board', method: 'GET', parts: url.pathname.slice(1).split('/'), url,
        homeDir, mcpHost: null, readBody: async () => ({}), decodeSegment: decodeURIComponent,
        broadcast: () => {}, setAgentActivity: () => {}, send: value => { result = value as CanvasOutlineContext; },
      });
      expect(handled).toBe(true);
      return result!;
    }
    try {
      await createProject({ id: 'demo', name: 'Fixture' }, homeDir);
      const { meta } = await upsertArtifact('demo', 'board', { html: components }, homeDir);
      const query = 'compact=1&owner=comments&include=script,template&include=style';
      const out = await get(query + '&regex=true&caseSensitive=0&sourceQuery=as.de&startLine=2&endLine=6&contextLines=0&maxResults=1');
      expect(out.updatedAt).toBe(meta.updatedAt);
      expect(out.sourceMatches).toMatchObject([{ line: 2, kind: 'style' }]);
      expect(out.nextOffset).toBe(components.indexOf('Aside'));
      await expect(get('regex=maybe')).rejects.toMatchObject({ statusCode: 400 });
      await expect(get('include=bad')).rejects.toMatchObject({ statusCode: 400 });
    } finally {
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  });
});
