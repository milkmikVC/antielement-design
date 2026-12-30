import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonWsEvent, PatchArtifactSourceInput } from '@antielement/shared';
import {
  createComment, createProject, getArtifact, getArtifactOutline, patchArtifactEditMode,
  patchArtifactElement, patchArtifactFrame, patchArtifactSource, updateArtifactMeta,
  upsertArtifact, upsertArtifactLocks,
} from './store.js';
import { startDaemon } from './server.js';

const sample = `<!doctype html><html><head><style>.title{font-size:20px}</style>
<style data-ae-overrides="1">[data-ae-frame="first"] .title { color: orange !important; }</style>
</head><body>
<section data-ae-frame="first"><h1 data-dc-id="title" class="title">Heading</h1></section>
<section data-ae-frame="notes"><div data-dc-id="slot"></div></section>
<script>const defaults = /*EDITMODE-BEGIN*/{"radius":8}/*EDITMODE-END*/;
document.querySelector('[data-dc-id="slot"]').innerHTML='<input placeholder="回复评论…" />';</script>
</body></html>`;
const change = { before: '回复评论…', after: '新的回复…' };
const ids = ['demo', 'board'] as const;
let homeDir: string;
let expectedUpdatedAt: string;

beforeEach(async () => {
  homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-canvas-edit-'));
  await createProject({ id: ids[0], name: 'Canvas fixture' }, homeDir);
  expectedUpdatedAt = (await upsertArtifact(...ids, { html: sample }, homeDir)).meta.updatedAt;
});

afterEach(async () => {
  await fs.rm(homeDir, { recursive: true, force: true });
});

function patch(changes: PatchArtifactSourceInput['changes'], revision = expectedUpdatedAt) {
  return patchArtifactSource(...ids, { expectedUpdatedAt: revision, changes }, homeDir);
}

describe('bounded canvas reads and versioned edits', () => {
  it('assigns distinct revisions for verification when two writes share a clock tick', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(expectedUpdatedAt));
      const first = await patch([change]);
      const second = await patchArtifactElement(...ids, 'first', 'title', {
        expectedUpdatedAt: first.meta.updatedAt, html: 'Final',
      }, homeDir);
      expect(first.meta.updatedAt > expectedUpdatedAt).toBe(true);
      expect(second.meta.updatedAt > first.meta.updatedAt).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds dynamic markup anywhere, keeps UTF-16 offsets and masks embedded assets in minified source', async () => {
    const image = `data:image/png;base64,${'AAAA'.repeat(125000)}`;
    const html = sample.replace('Heading', `🔎<img src="${image}">Heading`);
    const { meta } = await upsertArtifact(...ids, { html }, homeDir);
    await createComment(...ids, {
      anchor: { frameId: 'first', xRatio: 0.5, yRatio: 0.5 },
      body: 'Attached ' + image,
    }, homeDir);
    const opts = { frameId: 'first', dcId: 'title', compact: true };
    const out = await getArtifactOutline(...ids, { ...opts, sourceQuery: '回复评论' }, homeDir);
    expect(out.updatedAt).toBe(meta.updatedAt);
    expect(out.frames.map(f => f.frameId)).toEqual(['first']);
    expect(out.element?.innerHtml).toBeUndefined();
    expect(out.element?.truncated).toBe(true);
    expect(out.element?.outerHtml).toContain('[inline asset]');
    expect(out.sourceMatches?.[0]?.offset).toBe(html.indexOf('回复评论'));
    expect(out.sourceMatches?.[0]?.text).toContain('placeholder="回复评论…"');
    expect(out.comments?.[0]?.body).toBe('Attached [inline asset]');
    expect(out.styleOverrides?.[0]?.properties).toEqual({ color: 'orange' });
    expect(out.tweakState?.effectiveValues).toMatchObject({ radius: 8 });
    expect(JSON.stringify(out).length).toBeLessThan(4000);
    const inside = await getArtifactOutline(...ids, { sourceOffset: html.indexOf('Heading') - 90, sourceLimit: 97 }, homeDir);
    expect(inside.sourceSlice?.text).toBe('[inline asset]">Heading');
    const legacy = await getArtifactOutline(...ids, { ...opts, compact: false }, homeDir);
    expect(legacy.element?.innerHtml).toContain(image);
    expect(legacy.element?.outerHtml).toContain(image);
  });

  it('saves one consistent edit across script, style and markup while preserving comments and manual tweaks', async () => {
    await createComment(...ids, {
      anchor: { frameId: 'notes', dcId: 'slot', xRatio: 0.5, yRatio: 0.5 }, body: 'Keep this',
    }, homeDir);
    await patchArtifactEditMode(...ids, { edits: { radius: 24 } }, homeDir);
    const before = await getArtifact(...ids, homeDir);
    const edits = [change, { before: '20px', after: '22px' }, { before: 'Heading', after: 'Cost $&' }];
    const saved = await patch(edits, before.meta.updatedAt);
    const after = await getArtifact(...ids, homeDir);
    expect(saved.changedCount).toBe(3);
    expect(saved.canvasEdit?.baseUpdatedAt).toBe(before.meta.updatedAt);
    expect(after.html).toBe(edits.reduce((doc, edit) => doc.replace(edit.before, () => edit.after), before.html));
    expect(after.comments).toEqual(before.comments);
    expect(after.styleOverrides).toEqual(before.styleOverrides);
    expect(after.tweakState?.userOverrides).toEqual({ radius: 24 });
  });

  it('rejects the entire batch for missing, ambiguous or overlapping edits, invalid versions and manual settings', async () => {
    await expect(patch([change], '')).rejects.toMatchObject({ statusCode: 400 });
    await expect(patch([])).rejects.toMatchObject({ statusCode: 400 });
    await expect(patch([change, { before: 'missing', after: 'error' }])).rejects.toMatchObject({ code: 'SOURCE_MISMATCH' });
    await expect(patch([change, { before: 'data-dc-id', after: 'error' }])).rejects.toMatchObject({ code: 'SOURCE_MISMATCH' });
    await expect(patch([change, { before: '回复评论', after: 'overlap' }])).rejects.toMatchObject({ code: 'SOURCE_MISMATCH' });
    await expect(patch([{ before: 'orange', after: 'black' }])).rejects.toMatchObject({ statusCode: 423 });
    await expect(patch([{ before: '"radius":8', after: '"radius":32' }])).rejects.toMatchObject({ statusCode: 400 });
    const unchanged = await getArtifact(...ids, homeDir);
    expect(unchanged.html).toBe(sample);
    expect(unchanged.meta.updatedAt).toBe(expectedUpdatedAt);
  });

  it('enforces element, frame and document locks including script-only and CSS-only changes', async () => {
    const heading = { before: 'Heading', after: 'No' };
    await upsertArtifactLocks(...ids, {
      frames: ['notes'],
      elements: [{ frameId: 'first', dcId: 'title', selector: '.title', lockedAt: expectedUpdatedAt }],
    }, homeDir);
    const out = await getArtifactOutline(...ids, { compact: true }, homeDir);
    expect(out.locks?.frames).toEqual(['notes']);
    expect(out.locks?.elements[0]?.dcId).toBe('title');
    await expect(patch([heading])).rejects.toMatchObject({ statusCode: 423 });
    await expect(patch([change])).rejects.toMatchObject({ statusCode: 423 });
    await expect(patch([{ before: '20px', after: '34px' }])).rejects.toMatchObject({ statusCode: 423 });
    await expect(patch([{ before: 'id="slot"></div>', after: 'id="slot">No</div>' }])).rejects.toMatchObject({ statusCode: 423 });
    await upsertArtifactLocks(...ids, { frames: ['notes'], elements: [] }, homeDir);
    const saved = await patch([heading]);
    expect((await getArtifact(...ids, homeDir)).html).toBe(sample.replace('Heading', 'No'));
    await patch([{ before: '>No</h1>', after: '>Heading</h1>' }], saved.meta.updatedAt);
    await upsertArtifactLocks(...ids, { frames: [], elements: [] }, homeDir);
    await updateArtifactMeta(...ids, { locked: true }, homeDir);
    await expect(patch([change])).rejects.toMatchObject({ statusCode: 423 });
    expect((await getArtifact(...ids, homeDir)).html).toBe(sample);
  });

  it('serializes writers and rejects stale element, frame, source and document revisions', async () => {
    const race = await Promise.allSettled([
      patch([change]), patch([{ before: 'Heading', after: 'Second' }]),
    ]);
    expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'VERSION_CONFLICT' } });
    const stale = { html: 'stale', expectedUpdatedAt };
    for (const write of [
      () => patchArtifactFrame(...ids, 'first', stale, homeDir),
      () => patchArtifactElement(...ids, 'first', 'title', stale, homeDir),
      () => upsertArtifact(...ids, stale, homeDir),
    ]) await expect(write()).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(upsertArtifact(ids[0], 'deleted', stale, homeDir)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(getArtifact(ids[0], 'deleted', homeDir)).rejects.toMatchObject({ statusCode: 404 });
    expect((await getArtifact(...ids, homeDir)).html).not.toContain('stale');
  });

  it('publishes consecutive revision and undo group information only for successful HTML edits', async () => {
    const daemon = await startDaemon({ homeDir, port: 0 });
    const url = `http://${daemon.info.host}:${daemon.info.port}`;
    const ws = new WebSocket(url.replace('http:', 'ws:') + '/ws');
    try {
      const events: DaemonWsEvent[] = [];
      ws.on('message', (data) => {
        const event = JSON.parse(data.toString()) as DaemonWsEvent;
        if (event.type === 'artifact.updated') events.push(event);
      });
      await once(ws, 'open');
      const base = `${url}/api/projects/demo/artifacts/board`;
      const outline = await (await fetch(base + '/outline?compact=1&sourceQuery=placeholder')).json();
      expect(outline.sourceMatches).toHaveLength(1);
      expect(outline.updatedAt).toBe(expectedUpdatedAt);
      expect((await fetch(base + '/outline?sourceLimit=100000')).status).toBe(400);
      const write = (path: string, changes: object) => fetch(base + path, {
        method: path ? 'PATCH' : 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Antielement-Client': 'codex-mcp' },
        body: JSON.stringify({ expectedUpdatedAt, editGroupId: 'task-one', ...changes }),
      });
      expect((await write('/source', { changes: [change], expectedUpdatedAt: 'stale' })).status).toBe(409);
      const paths: [string, object][] = [
        ['/source', { changes: [change] }],
        ['/frames/first/elements/title', { html: 'Fresh heading' }],
        ['/frames/notes', { html: '<div data-dc-id="slot">Notes</div>' }],
        ['', { html: sample }],
      ];
      for (const [path, payload] of paths) {
        const res = await write(path, payload);
        expect(res.status).toBe(200);
        const { meta } = await res.json();
        await vi.waitFor(() => expect(events.at(-1)).toMatchObject({
          type: 'artifact.updated', updatedAt: meta.updatedAt, canvasEdit: { baseUpdatedAt: expectedUpdatedAt, editGroupId: 'task-one' },
        }));
        expectedUpdatedAt = meta.updatedAt;
      }
      expect((await write('', { title: 'New title', html: sample })).status).toBe(200);
      await vi.waitFor(() => expect(events).toHaveLength(5));
      expect(events.at(-1)).not.toHaveProperty('canvasEdit');
    } finally {
      ws.terminate();
      await daemon.close();
    }
  });
});
