import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_MAX_CHANGES, type CanvasElementChange } from '@antielement/shared';
import { tryHandleCanvasRoute } from './canvasRoutes.js';
import {
  createComment, createProject, getArtifact, patchArtifactElements, patchArtifactElement,
  patchArtifactEditMode, updateArtifactMeta, upsertArtifact, upsertArtifactLocks,
} from './store.js';

const card = [
  '<article data-dc-id="card" title=\'a fake id="other"\' id = "row" style="filter:url(#fx)">',
  '<label data-dc-id="label" id="caption" for="field">Reply</label>',
  '<input id="field" aria-labelledby="caption external" aria-describedby="external"/>',
  '<a href="#field">Focus</a><a href="#external">Help</a>',
  '<svg><defs><filter id="fx"></filter></defs><use xlink:href="#fx"/><path stroke="url(#fx)"/></svg>',
  '</article>',
].join('');
const sample = [
  '<!doctype html><html><head>',
  '<style data-ae-overrides="1">[data-ae-frame="one"] [data-dc-id="title"] {color:red!important;}',
  '[data-ae-frame="one"] .button {margin-left:4px!important;}</style></head><body>',
  '<section data-ae-frame="one">',
  '<h1 data-dc-id="title" style="font-size:14px; background:url(data:image/png;base64,AAAA)">Hello</h1>',
  card,
  '<button class="button" data-dc-id="send" onclick="send()">Send</button>',
  '<p id="external" data-dc-id="hint">Help</p></section>',
  '<section data-ae-frame="two"><p data-dc-id="title">Keep</p></section>',
  '<script>const defaults = /*EDITMODE-BEGIN*/{"radius":8}/*EDITMODE-END*/;function send(){}</script>',
  '</body></html>',
].join('');
const ids = ['demo', 'board'] as const;
const heading = { dcId: 'title', text: 'New heading' };
let homeDir: string;
let expectedUpdatedAt: string;

async function save(html: string) {
  expectedUpdatedAt = (await upsertArtifact(...ids, { html }, homeDir)).meta.updatedAt;
}

function patch(changes: CanvasElementChange[], frameId = 'one', version = expectedUpdatedAt) {
  return patchArtifactElements(...ids, {
    frameId, changes, expectedUpdatedAt: version, editGroupId: 'group',
  }, homeDir);
}

beforeEach(async () => {
  homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-canvas-elements-'));
  await createProject({ id: ids[0], name: 'Canvas' }, homeDir);
  await save(sample);
});

afterEach(async () => {
  await fs.rm(homeDir, { recursive: true, force: true });
});

describe('canvas element changes', () => {
  it('saves one revision, edits ordinary text and inline styles, and preserves unrelated HTML and user state', async () => {
    await createComment(...ids, {
      anchor: { frameId: 'one', dcId: 'send', xRatio: 0.5, yRatio: 0.5 }, body: 'Keep me',
    }, homeDir);
    await patchArtifactEditMode(...ids, { edits: { radius: 12 } }, homeDir);
    const before = await getArtifact(...ids, homeDir);
    const result = await patch([
      { dcId: 'title', text: 'A & B <b>$&</b>', style: { 'font-size': '20px' } },
      { dcId: 'card', style: { 'border-radius': 'var(--corner, 4px)' } },
      { dcId: 'label', text: '写下你的回复…' },
      { dcId: 'send', text: 'Save', style: { 'font-family': '"$&", sans-serif' } },
    ], 'one', before.meta.updatedAt);
    expect(result).toMatchObject({
      frameId: 'one', changedCount: 4, duplicates: [],
      canvasEdit: { baseUpdatedAt: before.meta.updatedAt, editGroupId: 'group' },
    });
    const after = await getArtifact(...ids, homeDir);
    expect(after.html).toContain('A &amp; B &lt;b&gt;$&amp;&lt;/b&gt;');
    expect(after.html).toContain('font-size: 20px');
    expect(after.html).not.toContain('14px');
    expect(after.html).toContain('url(data:image/png;base64,AAAA)');
    expect(after.html).toContain('border-radius: var(--corner, 4px)');
    expect(after.html).toContain('for="field">写下你的回复…</label>');
    expect(after.html).toContain('onclick="send()" style="font-family: &quot;$&amp;&quot;, sans-serif;">Save');
    expect(after.html.slice(after.html.indexOf('<section data-ae-frame="two"'))).toBe(
      before.html.slice(before.html.indexOf('<section data-ae-frame="two"')));
    expect(after.comments).toEqual(before.comments);
    expect(after.styleOverrides).toEqual(before.styleOverrides);
    expect(after.tweakState?.userOverrides).toEqual({ radius: 12 });
    await expect(patch([heading], 'one', before.meta.updatedAt)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('inserts copies at the original boundary, remapping only internal references and editing only copies', async () => {
    const result = await patch([
      { dcId: 'card', duplicateAs: 'next', style: { width: '50%', fill: 'url(#fx)' } },
      { dcId: 'send', text: 'Submit', style: { color: 'green' } },
      { dcId: 'hint', duplicateAs: 'extra', text: 'More' },
    ]);
    expect(result.duplicates).toEqual([
      { dcId: 'card', duplicateAs: 'next', dcIds: { card: 'next', label: 'next-label' },
        ids: { row: 'next-row', caption: 'next-caption', field: 'next-field', fx: 'next-fx' } },
      { dcId: 'hint', duplicateAs: 'extra', dcIds: { hint: 'extra' }, ids: { external: 'extra-external' } },
    ]);
    const { html } = await getArtifact(...ids, homeDir);
    expect(html).toContain(card + '<article data-dc-id="next" title=\'a fake id="other"\' id="next-row"');
    expect(html).toContain('style="filter:url(#next-fx); width: 50%; fill: url(#next-fx);"');
    expect(html).toContain('data-dc-id="next-label" id="next-caption" for="next-field"');
    expect(html).toContain('id="next-field" aria-labelledby="next-caption external" aria-describedby="external"');
    expect(html).toContain('<a href="#next-field">Focus</a><a href="#external">Help</a>');
    expect(html).toContain('<use xlink:href="#next-fx"/><path stroke="url(#next-fx)"/>');
    expect(html).toContain('data-dc-id="hint">Help</p><p id="extra-external" data-dc-id="extra">More</p>');
    await patch([{ dcId: 'next-label', text: 'New label' }], 'one', result.meta.updatedAt);
    expect((await getArtifact(...ids, homeDir)).html).toContain('for="next-field">New label</label>');
  });

  it('rolls back earlier edits when a target is missing, repeated, unsafe, manually adjusted or invalid', async () => {
    const cases: [CanvasElementChange, number][] = [
      [{ dcId: 'missing', text: 'No' }, 404],
      [{ dcId: 'title', text: 'Twice' }, 409],
      [{ dcId: 'card', text: 'Would erase nested markup' }, 400],
      [{ dcId: 'label', style: { color: 'red; display:none' } }, 400],
      [{ dcId: 'label', style: { opacity: '0 !important' } }, 400],
      [{ dcId: 'label', style: { backgroundColor: '#333' } }, 400],
      [{ dcId: 'label', style: { transform: 'scale(2' } }, 400],
      [{ dcId: 'label', style: {} }, 400],
      [{ dcId: 'card', duplicateAs: 'send' }, 409],
      [{ dcId: 'send', duplicateAs: 'again' }, 400],
      [{ dcId: 'send', style: { margin: '0' } }, 423],
    ];
    for (const [item, statusCode] of cases) {
      await expect(patch([heading, item])).rejects.toMatchObject({ statusCode });
    }
    await expect(patch([{ dcId: 'title', style: { color: 'blue' } }])).rejects.toMatchObject({ statusCode: 423 });
    await expect(patch([heading], 'unknown')).rejects.toMatchObject({ statusCode: 404 });
    await expect(patch([heading], 'one', '')).rejects.toMatchObject({ statusCode: 400 });
    await expect(patch([])).rejects.toMatchObject({ statusCode: 400 });
    await expect(patch(Array(CANVAS_MAX_CHANGES + 1).fill(heading))).rejects.toMatchObject({ statusCode: 400 });
    const after = await getArtifact(...ids, homeDir);
    expect(after.meta.updatedAt).toBe(expectedUpdatedAt);
    expect(after.html).toBe(sample);
  });

  it('does not shift a manual style from the next sibling onto a new copy', async () => {
    const html = sample.replace('</style>', '[data-ae-frame="one"] article:nth-of-type(2) {color:blue!important;}</style>')
      .replace(card, card + '<article>Original second card</article>');
    await save(html);
    await expect(patch([{ dcId: 'card', duplicateAs: 'next' }])).rejects.toMatchObject({ statusCode: 423 });
    expect((await getArtifact(...ids, homeDir)).html).toBe(html);
  });

  it('checks document, frame, element and subtree locks before committing any edit', async () => {
    await upsertArtifactLocks(...ids, {
      frames: ['two'], elements: [{ frameId: 'one', selector: '#caption', lockedAt: expectedUpdatedAt }],
    }, homeDir);
    await expect(patch([heading], 'two')).rejects.toMatchObject({ statusCode: 423 });
    await expect(patch([heading, { dcId: 'label', text: 'Edited' }])).rejects.toMatchObject({ statusCode: 423 });
    await expect(patch([{ dcId: 'card', duplicateAs: 'dupe' }])).rejects.toMatchObject({ statusCode: 423 });
    await updateArtifactMeta(...ids, { locked: true }, homeDir);
    await expect(patch([heading])).rejects.toMatchObject({ statusCode: 423 });
    expect((await getArtifact(...ids, homeDir)).html).toBe(sample);
  });

  it('refuses ambiguous frames, targets and ID collisions, including IDs introduced in the same batch', async () => {
    const copy = { dcId: 'card', duplicateAs: 'next' };
    for (const extra of [
      '<section data-ae-frame="one"></section>', '<b data-dc-id="card"></b>',
      '<b data-dc-id="next-label"></b>', '<b id="next-field"></b>', '<b id="field"></b>',
    ]) {
      const html = sample.replace(card, card + extra);
      await save(html);
      await expect(patch([copy])).rejects.toMatchObject({ statusCode: 409 });
      expect((await getArtifact(...ids, homeDir)).html).toBe(html);
    }
    await save(sample);
    await expect(patch([copy, { dcId: 'hint', duplicateAs: 'next-label' }])).rejects.toMatchObject({ statusCode: 409 });
    expect((await getArtifact(...ids, homeDir)).html).toBe(sample);
  });

  it('supports implicit main and embedded iframe frames without changing the surrounding document', async () => {
    const el = '<h1 data-dc-id="title">Old</h1>';
    await save(el);
    await patch([heading], 'main');
    expect((await getArtifact(...ids, homeDir)).html).toBe(el.replace('Old', heading.text));
    const payload = { title: 'Keep', html: '<body>' + el + '</body>' };
    const open = '<script class="ae-iframe-frame" data-ae-frame="one" type="application/json">';
    const close = '</script><p>Outside</p>';
    await save(open + JSON.stringify(payload) + close);
    const result = await patch([heading]);
    const { html } = await getArtifact(...ids, homeDir);
    expect(html.startsWith(open)).toBe(true);
    expect(html.endsWith(close)).toBe(true);
    expect(JSON.parse(html.slice(open.length, -close.length))).toEqual({
      ...payload, html: payload.html.replace('Old', heading.text),
    });
    await patchArtifactElement(...ids, 'one', 'title', {
      html: 'Single', expectedUpdatedAt: result.meta.updatedAt,
    }, homeDir);
    expect((await getArtifact(...ids, homeDir)).html).toContain('Single');
  });

  it('publishes one grouped update through PATCH /elements and no events on failure', async () => {
    const broadcast = vi.fn();
    const send = vi.fn();
    const setAgentActivity = vi.fn();
    const path = '/api/projects/demo/artifacts/board/elements';
    const edit = (changes: CanvasElementChange[]) => tryHandleCanvasRoute({
      projectId: ids[0], artifactId: ids[1], parts: path.split('/').filter(Boolean),
      method: 'PATCH', url: new URL(path, 'http://localhost'), homeDir, mcpHost: 'codex',
      readBody: async () => ({ frameId: 'one', expectedUpdatedAt, editGroupId: 'one-task', changes }),
      decodeSegment: decodeURIComponent, broadcast, send, setAgentActivity,
    });
    await expect(edit([heading, { dcId: 'unknown', text: 'Wrong' }])).rejects.toMatchObject({ statusCode: 404 });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await edit([heading, { dcId: 'label', text: 'Name' }])).toBe(true);
    expect(send).toHaveBeenCalledWith({
      frameId: 'one', changedCount: 2, meta: expect.objectContaining({ id: 'board' }), duplicates: [],
    });
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(broadcast.mock.calls[0]?.[0]).toMatchObject({
      type: 'artifact.updated', canvasEdit: { baseUpdatedAt: expectedUpdatedAt, editGroupId: 'one-task' },
    });
    expect(setAgentActivity.mock.calls[0]?.[0]).toMatchObject({ phase: 'done', operation: 'update_canvas_elements' });
  });
});
