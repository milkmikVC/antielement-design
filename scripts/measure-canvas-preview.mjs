#!/usr/bin/env node
// pnpm --filter @antielement/shared build
// node scripts/measure-canvas-preview.mjs [--baseline /path/to/old/checkout]
// Uses the same local Chrome, React and packages for both versions. The only
// variable is the source of ArtifactViewport and its injected sandbox runtime.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const { values } = parseArgs({ options: { baseline: { type: 'string' } } });
const { build } = createRequire(resolve('packages/daemon/package.json'))('esbuild');
const motion = createRequire(resolve('packages/motion-engine/package.json'));
const engine = createRequire(motion.resolve('@hyperframes/engine'));
const { default: puppeteer } = await import(pathToFileURL(engine.resolve('puppeteer-core')));
const mount = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {I18nProvider} from './i18n';
import {ArtifactViewport} from './components/ArtifactViewport';
const root = createRoot(document.getElementById('app'));
const noop = () => {};
window.antielement = {
  onCanvasView: handler => {
    window.inspect = handler;
    return () => { window.inspect = undefined; };
  },
};
const props = {
  artifactId: 'preview/board', incremental: true, artifactLocked: false, toolMode: 'interact',
  updatedAt: 'revision-1',
  studioTheme: 'light', totalFrames: 1, locks: {frames: [], elements: []}, comments: [],
  registerIframe: noop, onViewportStateChange: noop, onElementSelect: selection => { window.selection = selection; },
  onFrameContainerSelect: noop, onSelectionRectChange: noop, onSelectionLockChange: noop,
};
window.draw = (html, working = false, vendorScriptsReady = true) => {
  const activity = working ? {phase: 'working', frameId: 'board', startedAt: new Date().toISOString()} : null;
  root.render(<I18nProvider><ArtifactViewport {...props} html={html} agentActivity={activity}
    vendorScriptsReady={vendorScriptsReady}/></I18nProvider>);
};
window.burst = snapshots => {
  // Force three separate React commits within the same task, before the
  // sandbox has had a chance to acknowledge the first update.
  const start = performance.now();
  for (const html of snapshots) flushSync(() => window.draw(html));
  return performance.now() - start;
};
`;

async function verifyInspection(page, frame) {
  const inspect = (options = {}) => page.evaluate(options => window.inspect({
    projectId: 'preview', artifactId: 'board', frameId: 'board', ...options,
  }), options);
  await frame.evaluate(() => {
    const button = document.querySelector('button.primary');
    button.dataset.dcId = 'action';
    button.textContent = '已完成';
    button.style.color = 'rgb(15, 55, 88)';
    document.querySelector('input').value = 'private-value';
    const region = document.createElement('aside');
    region.innerHTML = '<textarea>private-value</textarea><span contenteditable>private-value</span>' +
      '<input type="password" value="private-value">' + '<i>ok</i>'.repeat(50);
    document.querySelector('section').appendChild(region);
  });
  const component = await inspect({ dcId: 'action', screenshot: true, expectedUpdatedAt: 'revision-1' });
  assert.equal(component.view.node.text, '已完成');
  assert.equal(component.view.node.styles.color, 'rgb(15, 55, 88)');
  assert(component.capture.bounds.width > 10 && component.capture.bounds.height > 10);
  assert.equal(component.capture.clipped, false);
  assert.equal((await inspect({ textQuery: '已完成' })).view.node.dcId, 'action');
  assert.equal((await inspect({ textQuery: '起草' })).view.node.placeholder, '起草');
  await assert.rejects(inspect({ textQuery: 'private-value' }), /No visible/);
  await assert.rejects(inspect({ textQuery: 'ok' }), /Multiple visible/);
  const frameTree = await inspect({ maxDepth: 3 });
  assert(!JSON.stringify(frameTree).includes('private-value'));
  assert.equal(frameTree.view.node.children[0].placeholder, '起草');
  assert.equal((JSON.stringify(frameTree.view.node).match(/"childCount"/g) || []).length, 32);
  const area = await inspect({ screenshot: true, maxDepth: 0, rect: {x: 20, y: 30, width: 5000, height: 40} });
  assert.equal(area.view.node.children, undefined);
  assert.equal(area.capture.clipped, true);
  assert(Math.abs(area.capture.rect.x - 20) < 0.1 && Math.abs(area.capture.rect.height - 40) < 0.1);
  await assert.rejects(inspect({ projectId: 'wrong' }), /not the active/);
  await assert.rejects(inspect({ artifactId: 'wrong' }), /not the active/);
  await assert.rejects(inspect({ expectedUpdatedAt: 'old' }), /revision/);
  await assert.rejects(inspect({ dcId: 'missing' }), /not found/);
  await assert.rejects(inspect({ screenshot: true, rect: {x: 9999, y: 0, width: 5, height: 5} }), /outside/);
  await page.evaluate(() => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed; inset:0; pointer-events:none; background:red';
    document.body.appendChild(overlay);
  });
  await assert.rejects(inspect({ screenshot: true }), /controls cover/);
  await page.evaluate(() => document.body.lastElementChild.remove());
  await frame.evaluate(() => {
    const embedded = document.createElement('iframe');
    embedded.style.cssText = 'position:absolute; top:10px; left:10px; width:120px; height:80px';
    document.querySelector('section').appendChild(embedded);
  });
  await assert.rejects(inspect({ screenshot: true }), /embedded document/);
}

async function measure(browser, checkout) {
  const { outputFiles } = await build({
    stdin: { contents: mount, resolveDir: resolve(checkout, 'apps/desktop/src/renderer/src'), loader: 'tsx' },
    nodePaths: [resolve('apps/desktop/node_modules')], loader: { '.woff2': 'dataurl' },
    bundle: true, external: ['node:*'], write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });
  const page = await browser.newPage();
  await page.setOfflineMode(true);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setContent('<style>iframe{border:0;width:1000px;height:680px}</style><div id="app"></div>');
  await page.addScriptTag({ content: outputFiles[0].text });
  let html = `<!DOCTYPE html><html><head><style>h1{color:teal}</style></head><body>
    <section data-ae-frame="board" data-width="900" data-height="600">
      <input data-dc-id="draft" placeholder="草稿">
      <div id="scroll" style="overflow:auto;height:100px"><div style="height:900px"></div></div>
      <main data-dc-id="inbox"><h1 data-dc-id="title">收件箱</h1></main>
    </section>
    <script>window.boot = 1</script></body></html>`;
  const draw = working => page.evaluate((source, phase) => window.draw(source, phase), html, working);
  const current = async () => (await page.waitForSelector('iframe')).contentFrame();
  await draw(false);
  const frame = await current();
  await frame.waitForSelector('.ae-frame-body[data-loaded="1"]');
  await frame.click('h1');
  await page.waitForFunction(() => window.selection?.dcId === 'title', { timeout: 3000 });
  await frame.evaluate(() => {
    document.querySelector('input').value = '正在输入的草稿';
    document.querySelector('#scroll').scrollTop = 126;
    window.documentMarker = true;
    window.selectedTitle = document.querySelector('h1');
  });
  await draw(true);
  await frame.waitForSelector('[data-agent-state="working"]');
  await frame.evaluate(() => Promise.all(document.getAnimations()
    .filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))));
  const coveredWhileWorking = await frame.evaluate(() => {
    const mask = document.querySelector('.ae-frame-agent-skeleton');
    return getComputedStyle(document.querySelector('.ae-frame-body > [data-ae-frame]')).opacity === '0' ||
      Boolean(mask && mask.offsetHeight && getComputedStyle(mask).visibility === 'visible' &&
        getComputedStyle(mask).backgroundColor !== 'rgba(0, 0, 0, 0)');
  });
  let navigations = 0;
  page.on('framenavigated', f => { if (f.url() === 'about:srcdoc') navigations++; });
  const observations = [];
  const steps = [
    ['</main>', '<ul data-dc-id="list"><li>排期确认</li></ul></main>', 'li', '排期确认'],
    ['</ul>', '<li>插画交稿</li><li>合同回签</li></ul>', 'li:nth-child(3)', '合同回签'],
    ['</main>', '<button>全部标为已读</button></main>', 'button', '全部标为已读'],
    ['收件箱', '有 3 条未读', 'h1', '有 3 条未读'],
    ['color:teal', 'color:red', 'h1', '有 3 条未读', 'rgb(255, 0, 0)'],
    ['<button>', '<button class="primary">', 'button.primary', '全部标为已读'],
  ];
  for (const [from, to, selector, text, color] of steps) {
    html = html.replace(from, to);
    const start = performance.now();
    await draw(false);
    await frame.waitForFunction((selector, text, color) => {
      const el = document.querySelector('main ' + selector);
      return el?.textContent === text && (!color || getComputedStyle(el).color === color) &&
        document.querySelector('.ae-frame-body[data-loaded="1"]');
    }, { timeout: 5000 }, selector, text, color);
    const status = await frame.evaluate(() => ({
      sameDocument: window.documentMarker === true,
      draft: document.querySelector('input').value === '正在输入的草稿',
      scroll: document.querySelector('#scroll').scrollTop === 126,
      selection: window.selectedTitle === document.querySelector('h1') &&
        document.querySelector('#ae-selection-box')?.style.display === 'block',
    }));
    observations.push({ ...status, ms: Math.round(performance.now() - start) });
  }
  const updates = navigations;
  const inspectorUpdated = await page.evaluate(() => window.selection?.text === '有 3 条未读');
  const snapshots = [];
  for (const label of ['A', 'B', 'C']) {
    html = html.replace('</ul>', '<li>' + label + '</li></ul>');
    snapshots.push(html);
  }
  const commitMs = await page.evaluate(list => window.burst(list), snapshots);
  const last = await current();
  await last.waitForFunction(() => document.querySelector('li:nth-child(6)')?.textContent === 'C' &&
    document.querySelector('.ae-frame-body[data-loaded="1"]'), { timeout: 5000 });
  const burst = await last.evaluate(() => ({
    sameDocument: window.documentMarker === true,
    draft: document.querySelector('input').value === '正在输入的草稿',
    scroll: document.querySelector('#scroll').scrollTop === 126,
    items: [...document.querySelectorAll('li')].slice(-3).map(el => el.textContent),
  }));
  burst.commitMs = Math.round(commitMs * 10) / 10;
  burst.navigations = navigations - updates;
  // The same revision edits an existing control and appends a new region.
  // Even in a combined update the unchanged middle must stay mounted.
  html = html.replace('placeholder="草稿"', 'placeholder="起草"')
    .replace('</section>', '<footer>消息中心</footer></section>');
  await draw(false);
  await last.waitForFunction(() => document.querySelector('footer')?.textContent === '消息中心' &&
    document.querySelector('input')?.placeholder === '起草', { timeout: 3000 });
  const mixed = await last.evaluate(() => ({
    draft: document.querySelector('input').value === '正在输入的草稿',
    scroll: document.querySelector('#scroll').scrollTop === 126,
    selection: window.selectedTitle === document.querySelector('h1'),
  }));
  const beforeScriptChange = navigations;
  html = html.replace('boot = 1', 'boot = 2');
  await draw(false);
  await page.waitForFunction(() => document.querySelector('iframe')?.srcdoc.includes('boot = 2'));
  await (await current()).waitForFunction(() => window.boot === 2 && !window.documentMarker, { timeout: 5000 });
  const scriptReload = navigations > beforeScriptChange;
  const loaded = await current();
  // A runtime-generated replacement has diverged from the saved source.
  // The host must reject a stale text patch and load the confirmed document.
  await loaded.evaluate(() => { document.querySelector('h1').textContent = '运行时标题'; });
  const oldCount = navigations;
  html = html.replace('有 3 条未读', '未读');
  await draw(false);
  await page.waitForFunction(() => document.querySelector('iframe')?.srcdoc.includes('>未读</h1>'));
  await (await current()).waitForFunction(() => document.querySelector('h1')?.textContent === '未读');
  const mismatchReload = navigations > oldCount;
  const ready = await current();
  await ready.waitForSelector('.ae-frame-body[data-loaded="1"]');
  await ready.click('h1');
  await page.waitForFunction(() => window.selection?.text === '未读', { timeout: 3000 });
  const beforeDelete = navigations;
  html = html.replace('<h1 data-dc-id="title">未读</h1>', '');
  await draw(false);
  await ready.waitForFunction(() => !document.querySelector('h1') && document.querySelector('button.primary'));
  const selectionCleared = await ready.evaluate(() => {
    const box = document.querySelector('#ae-selection-box');
    return !box || box.style.display === 'none';
  });
  const deletionPatched = navigations === beforeDelete;
  // Simulate a runtime dependency becoming temporarily unavailable. A new
  // sandbox should boot with the most recent HTML, including the deletion.
  await page.evaluate(source => window.draw(source, false, false), html);
  await page.waitForSelector('iframe', { hidden: true, timeout: 3000 });
  await draw(false);
  const refreshed = await current();
  await refreshed.waitForSelector('.ae-frame-body[data-loaded="1"]');
  const latestOnReload = await refreshed.evaluate(() => !document.querySelector('h1') &&
    document.querySelector('li:last-child')?.textContent === 'C');
  if (checkout === '.') {
    await verifyInspection(page, refreshed);
    // A lower row may start well below the viewport before focusing.
    html = '<!doctype html><body>' + [1, 2, 3].map(n =>
      '<section data-ae-frame="row-' + n + '" data-ae-row="' + n +
      '" data-width="900" data-height="600"><p>Row ' + n + '</p></section>').join('') + '</body>';
    await draw(false);
    const rows = await current();
    await rows.waitForSelector('[data-frame-col="row-3"] .ae-frame-header', {timeout: 4000});
    const visible = await rows.evaluate(() => {
      const col = document.querySelector('[data-frame-col="row-3"]');
      col.querySelector('.ae-frame-header').dispatchEvent(new MouseEvent('dblclick'));
      const rect = col.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    });
    assert(visible, 'Focusing a lower row must bring it into the viewport');
  }
  await page.close();
  assert.deepEqual(errors, []);
  return { coveredWhileWorking, updates, observations, inspectorUpdated, burst, mixed, scriptReload, mismatchReload,
    deletionPatched, selectionCleared, latestOnReload };
}

const browser = await puppeteer.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
});
try {
  console.log(await browser.version());
  if (values.baseline) console.log('baseline', JSON.stringify(await measure(browser, values.baseline)));
  const result = await measure(browser, '.');
  console.log('candidate', JSON.stringify(result));
  assert.equal(result.coveredWhileWorking, false);
  assert.equal(result.updates, 0);
  assert(result.observations.every(step => step.sameDocument && step.draft && step.scroll && step.selection));
  assert(result.inspectorUpdated);
  assert.deepEqual(result.burst.items, ['A', 'B', 'C']);
  assert.equal(result.burst.navigations, 0);
  assert(result.burst.sameDocument && result.burst.draft && result.burst.scroll);
  assert(result.mixed.draft && result.mixed.scroll && result.mixed.selection);
  assert(result.scriptReload && result.mismatchReload);
  assert(result.deletionPatched && result.selectionCleared && result.latestOnReload);
} finally {
  await browser.close();
}
