#!/usr/bin/env node
// node scripts/check-preview-isolation.mjs
// Real Electron regression. Only the hidden test window runs the runaway script.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (!process.versions.electron) {
  const electron = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('electron');
  const dir = mkdtempSync(join(tmpdir(), 'vibit-isolation-'));
  try {
    const { error, status } = spawnSync(electron, [`--user-data-dir=${dir}`, import.meta.filename], {
      env: { ...process.env, HOME: dir, USERPROFILE: dir },
      stdio: 'inherit',
      timeout: 30000,
      killSignal: 'SIGKILL',
    });
    if (error) throw error;
    process.exitCode = status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
} else {
  const require = createRequire(import.meta.url);
  const { app, BrowserWindow } = require('electron');
  const { configurePreviewIsolation } = require('../apps/desktop/src/main/previewIsolation.ts');
  configurePreviewIsolation(app.commandLine);
  app.dock?.hide();
  app.whenReady().then(() => checkIsolation(app, BrowserWindow)).then(
    () => app.exit(0),
    error => { console.error(error); app.exit(1); },
  );
}

async function checkIsolation(app, BrowserWindow) {
  const shell = join(app.getPath('userData'), 'shell.html');
  // A second srcdoc keeps the original origin alive during replacement, so
  // reuse under Chromium's default per-origin grouping is observable.
  writeFileSync(shell, `<!DOCTYPE html><body>
    <iframe name="peer" sandbox="allow-scripts" srcdoc="peer"></iframe>
    <main></main><script>
    function mount(name) {
      const frame = document.createElement('iframe');
      frame.name = name;
      frame.sandbox = 'allow-scripts allow-forms allow-modals allow-popups';
      frame.srcdoc = '<b>1</b>';
      return new Promise(resolve => {
        frame.onload = () => resolve(true);
        document.querySelector('main').replaceChildren(frame);
      });
    }
  </script>`);
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadFile(shell);
  const { mainFrame } = win.webContents;
  const mount = async name => {
    const loaded = await Promise.race([
      mainFrame.executeJavaScript(`mount('${name}')`),
      delay(3000, false),
    ]);
    assert.ok(loaded, `Shell could not mount ${name}`);
    return mainFrame.frames.find(frame => frame.name === name);
  };
  const child = await mount('first');
  const stuckPid = child.osProcessId;
  assert.notEqual(stuckPid, mainFrame.osProcessId, 'Preview shares the shell process');
  const peer = mainFrame.frames.find(frame => frame.name === 'peer');
  assert.notEqual(stuckPid, peer.osProcessId, 'Sandboxed documents share a renderer');

  // Even identical textContent writes create childList mutations.
  child.executeJavaScript(`
    const badge = document.querySelector('b');
    new MutationObserver(() => { badge.textContent = '1'; }).observe(badge, { childList: true });
    badge.textContent = '1';
  `).catch(() => {});
  assert.equal(await Promise.race([child.executeJavaScript('true'), delay(400, false)]), false,
    'The regression fixture did not block the preview');

  const start = Date.now();
  const next = await mount('replacement');
  assert.notEqual(next.osProcessId, stuckPid);
  assert.notEqual(next.osProcessId, mainFrame.osProcessId);
  assert.equal(await next.executeJavaScript("document.querySelector('b').textContent"), '1');
  console.log(`Shell ${mainFrame.osProcessId} replaced ${stuckPid} with ${next.osProcessId} in ${Date.now() - start} ms`);

  while (app.getAppMetrics().some(({ pid }) => pid === stuckPid)) {
    assert.ok(Date.now() - start < 20000, 'Old renderer still running 20 s after unloading');
    await delay(200);
  }
  console.log(`Old renderer released after ${Date.now() - start} ms`);
}
