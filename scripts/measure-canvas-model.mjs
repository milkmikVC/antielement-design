#!/usr/bin/env node
// Build each checkout with pnpm --filter @antielement/mcp-server... run build.
// Run both builds from the same script, passing a different built repo as --build each time.
// node scripts/measure-canvas-model.mjs --build /tmp/baseline --case edit
// node scripts/measure-canvas-model.mjs --build . --case create
// node scripts/measure-canvas-model.mjs --build . --case refine --playwright /path/to/playwright/index.mjs
// Uses the current Codex login. The design fixture is generated, with no user assets.
// Keep the private temporary logs and snapshots out of version control. Launch time
// and tool calls are measured here. --playwright /path/to/playwright/index.mjs
// adds live Electron checks for create and is required for refine.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const script = fileURLToPath(import.meta.url);
const projectId = 'canvas-benchmark';
const digest = input => createHash('sha256').update(input).digest('hex');
const isWrite = name => /^(patch_artifact_|update_canvas_elements$|upsert_artifact$)/.test(name);

// Transparent stdio tap. Leave tool descriptions, errors, structured content and text
// unmodified. Record byte counts without relying on host-specific token truncation.
function measureTransport(server, dir, target) {
  const child = spawn(process.execPath, [server, '--client', 'codex'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const requests = new Map();
  const callsFile = path.join(dir, 'calls.jsonl');
  const record = data => fs.appendFileSync(callsFile, JSON.stringify(data) + '\n');
  const input = createInterface({ input: process.stdin });
  const output = createInterface({ input: child.stdout });
  input.on('line', line => {
    const { method, params, id } = JSON.parse(line);
    if (method === 'tools/call') {
      const request = {
        id, tool: params.name, start: Date.now(),
        requestBytes: Buffer.byteLength(line),
        argsBytes: Buffer.byteLength(JSON.stringify(params.arguments ?? {})),
      };
      requests.set(id, request);
      record(request);
    }
    child.stdin.write(line + '\n');
  });
  input.on('close', () => child.stdin.end());
  output.on('line', line => {
    const { id, result, error } = JSON.parse(line);
    const request = requests.get(id);
    if (request) {
      const ok = Boolean(result && !error && !result.isError);
      const end = Date.now();
      const call = {
        ...request, ok, end, ms: end - request.start,
        responseBytes: Buffer.byteLength(line),
        images: result?.content?.filter(part => part.type === 'image').length ?? 0,
        verification: result?.structuredContent?.verification?.status,
      };
      if (ok && isWrite(call.tool) && fs.existsSync(target)) {
        call.snapshot = 'saved-' + end + '-' + request.start + '.html';
        fs.copyFileSync(target, path.join(dir, call.snapshot));
      }
      record(call);
      requests.delete(id);
    }
    process.stdout.write(line + '\n');
  });
  child.on('exit', code => { process.exitCode = code ?? 1; input.close(); });
}

const tasks = {
  refine: '请修改项目 canvas-benchmark 里已打开的 inbox 设计。在唯一的画板上，把“本周进度”改为“交付进度”，字号改为 26px。把“设计”标签复制一份放在原标签后面，副本标识为 review，文字改为“评审”，背景色改为 #def3e8，原标签不动。保留其他内容和点击交互。请实际保存。如果工具支持，截取修改后的进度卡片局部验证，不用截整页。',
  edit: '请修改项目 canvas-benchmark 里已有的设计 workbench。只把第 9 张画板“画布评论”中回复输入框的提示语从“回复评论…”改成“写下你的回复…”。请实际保存，保留发送回复、解决与重新打开的交互，其他内容保持原样。',
  create: '请给已有项目 canvas-benchmark 新建并保存一份设计，标识为 inbox。做一个中文桌面收件箱，单张 900×600 画板。顶部标题“收件箱”，中间有“排期确认”“插画交稿”“合同回签”三条未读消息。底部有“全部标为已读”按钮，点击后三条消息都变为已读。请做成简洁、可用的完整界面。',
};

function readInstructions(root, task) {
  const source = fs.readFileSync(path.join(root, 'plugin/skills/design-orchestrator/SKILL.md'), 'utf8');
  const section = source.split(/^## 3\.1 Incremental canvas editing[^\n]*\n/im)[1]?.split(/^## /m)[0];
  const legacy = source.split('\n').filter(line => line.startsWith(task !== 'create'
    ? '| **Follow-up revision on an existing canvas**'
    : '| **Specific single screen or interactive flow**')).join('\n');
  const workflow = section?.trim() || legacy;
  if (!workflow) throw Error('Cannot find the canvas skill instructions');
  return [
    'Use only the supplied studio tools in the disposable project. This is the full applicable skill excerpt. Do not look for other skills, use shell commands or ask for additional files. If blocked, report what did not save. Finish briefly.',
    'Each design is self-contained HTML with <section data-ae-frame="..." data-title="..." data-width="..." data-height="..."> and stable data-dc-id attributes for major regions and interactive controls. Keep existing locks, edits and references.',
    workflow,
  ].join('\n');
}

// Seven native screens plus nine states rebuilt on startup. Two embedded SVGs keep
// the actual edit outside both the prefix and suffix of a truncated tool result.
function generatedDesign() {
  const screens = Array.from({ length: 16 }, (_, n) => {
    const id = n === 8 ? 'notes' : 'view-' + (n + 1);
    const title = n === 8 ? '画布评论' : '工作区 ' + (n + 1);
    const body = n < 7 ? '<h2>' + title + '</h2><p>工作进度</p>' : '';
    return '<section data-ae-frame="' + id + '" data-title="' + title + '" data-width="900" data-height="600">'
      + '<div data-dc-id="' + id + '-window">' + body + '</div></section>';
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><metadata>'
    + 'sample'.repeat(92400) + '</metadata><rect width="240" height="120" fill="teal"/></svg>';
  const image = '<img alt="" src="data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + '">';
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>工作区</title>
<style>section {padding: 36px; min-height: 500px} textarea {width: 320px} button {margin:8px}</style></head>
<body>${screens[0].replace('</div>', image + '</div>')}${screens.slice(1).join('\n')}
<script>
const boards = [...document.querySelectorAll('section[data-ae-frame]')];
for (const board of boards.slice(7)) {
  const body = boards[1].firstElementChild.cloneNode(true);
  body.dataset.dcId = board.dataset.aeFrame + '-window';
  body.querySelector('h2').textContent = board.dataset.title;
  board.replaceChildren(body);
}
const root = boards[8].firstElementChild;
const replies = [];
let resolved = false;
function renderThread() {
  const thread = root.querySelector('aside');
  if (thread) thread.remove();
  const drawer = document.createElement('aside');
  drawer.dataset.dcId = 'notes-drawer';
  drawer.innerHTML = '<p>确认最终版本</p><div data-list></div><textarea placeholder="回复评论…" aria-label="回复评论"></textarea><button data-act="reply">发送回复</button><button data-act="resolve"></button>';
  for (const reply of replies) {
    const row = document.createElement('p');
    row.textContent = reply;
    drawer.querySelector('[data-list]').append(row);
  }
  const input = drawer.querySelector('textarea');
  input.disabled = resolved;
  const status = drawer.querySelector('[data-act="resolve"]');
  status.textContent = resolved ? '重新打开' : '解决评论';
  status.onclick = () => { resolved = !resolved; renderThread(); };
  drawer.querySelector('[data-act="reply"]').onclick = () => {
    if (resolved || !input.value.trim()) return;
    replies.push(input.value);
    renderThread();
  };
  root.append(drawer);
}
renderThread();
</script><template>${image}</template></body></html>`;
  return html.padEnd(html.length + 1487127 - Buffer.byteLength(html));
}

// Repeated content and assets sit outside the target. The fixture has no user data.
const refineFixture = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style data-ae-owner="progress">
*{box-sizing:border-box}body{margin:0;font:16px system-ui;color:#142d3c}
section{background:#f6f7fa;padding:92px 100px;width:900px;height:600px}
article{width:490px;border:1px solid #d2dae6;border-radius:18px;padding:32px;background:white}
h2{font-size:20px;margin:0 0 22px}button{font:inherit;padding:8px 20px;border:0;border-radius:9px;background:#e5eafa;margin-right:12px}
output{display:block;color:#53687a;margin-top:32px}
</style></head><body>
<section data-ae-frame="dashboard" data-title="周报" data-width="900" data-height="600">
<article data-dc-id="progress">
<h2 data-dc-id="heading">本周进度</h2>
<button data-dc-id="design" type="button">设计</button>
<output data-dc-id="status">请选择一个标签</output>
</article>
</section>
<script data-ae-owner="progress">
document.querySelector('article').addEventListener('click', event => {
  if (event.target.matches('button')) document.querySelector('output').textContent = '已选择' + event.target.textContent;
});
</script>
<template data-dc-id="library"><img alt="" src="data:image/png;base64,${'AAAA'.repeat(360000)}"></template>
</body></html>`;

// Optional isolated desktop measurement for --case create or --case refine. Supply the absolute
// path to Playwright's index.mjs via --playwright after building the desktop.
async function desktopProbe(modulePath, root, dir, homeDir, artifactId, task) {
  const { _electron } = await import(pathToFileURL(path.resolve(modulePath)));
  const { createRequire } = await import('node:module');
  const { setTimeout: wait } = await import('node:timers/promises');
  const app = await _electron.launch({
    args: [path.join(root, 'apps/desktop')], cwd: root,
    executablePath: createRequire(path.join(root, 'apps/desktop/package.json'))('electron'),
    env: { ...process.env, HOME: dir, USERPROFILE: dir, VIBIT_HOME: homeDir,
      CODEX_HOME: path.join(dir, '.codex'), ANTIELEMENT_DEV_USER_DATA_DIR: path.join(dir, 'app'),
      ANTIELEMENT_DAEMON_PORT: '0' },
  });
  let timer;
  try {
    await app.firstWindow();
    await wait(1400);
    const page = app.windows().find(w => w.url().includes('renderer/index.html')) || await app.firstWindow();
    await page.keyboard.press('Escape');
    const iframe = page.locator('iframe[title="artifact-' + projectId + '/' + artifactId + '"]');
    const times = {};
    let interaction;
    const clickMarkRead = async start => {
      const preview = iframe.contentFrame();
      const button = preview.getByRole('button', { name: /全部标为已读/ });
      await preview.locator('.ae-play-btn').first().click({ timeout: 4000 });
      await button.click({ timeout: 4000 });
      await preview.locator('section[data-ae-frame]').getByText(/0\s*条未读|全部已读|暂无未读|已全部标为已读/).first()
        .waitFor({ state: 'visible', timeout: 3000 });
      times.readConfirmed = Date.now() - start;
      await page.screenshot({ path: path.join(dir, 'clicked.png') });
    };
    let busy = false;
    const sample = async start => {
      if (busy || !(await iframe.isVisible())) return;
      busy = true;
      try {
        const frame = await (await iframe.elementHandle({ timeout: 250 })).contentFrame();
        const state = await frame.evaluate(() => {
          const screen = document.querySelector('section[data-ae-frame]');
          if (!screen) return;
          const visible = label => {
            const walker = document.createTreeWalker(screen, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const node = walker.currentNode;
              if (!node.textContent.includes(label) || !node.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const r = range.getBoundingClientRect();
              if (r.width && r.height && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight) return true;
            }
            return false;
          };
          return {
            title: visible('收件箱'),
            list: ['排期确认', '插画交稿', '合同回签'].every(visible),
            action: visible('全部标为已读'),
          };
        });
        if (!state) return;
        const sampled = Date.now() - start;
        const first = state.title && times.title === undefined;
        for (const [name, seen] of Object.entries(state)) {
          if (!seen || times[name] !== undefined) continue;
          times[name] = sampled;
          console.log('Desktop', name, times[name]);
        }
        if (first) await page.screenshot({ path: path.join(dir, 'first.png') });
        if (state.action && !interaction) {
          await page.screenshot({ path: path.join(dir, 'action.png') });
          interaction = clickMarkRead(start).catch(error => console.error('Interaction failed', error.message));
        }
      } finally {
        busy = false;
      }
    };
    if (task === 'refine') {
      const frame = iframe.contentFrame();
      const panel = frame.locator('[data-dc-id="progress"]');
      return {
        async open() {
          const info = JSON.parse(fs.readFileSync(path.join(homeDir, 'daemon.json'), 'utf8'));
          const reply = await fetch(`http://${info.host}:${info.port}/api/studio/open`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId, artifactId, frameId: 'dashboard' }),
          });
          if (!reply.ok) throw Error('Cannot open benchmark design');
          await panel.waitFor({ state: 'visible', timeout: 8000 });
          await wait(400);
          await panel.screenshot({ path: path.join(dir, 'before.png') });
        },
        async finish() {
          await wait(500);
          await panel.screenshot({ path: path.join(dir, 'after.png') });
          const checks = await panel.evaluate(card => {
            const h = card.querySelector('h2');
            const original = card.querySelector('[data-dc-id="design"]');
            const copy = card.querySelector('[data-dc-id="review"]');
            return {
              heading: h?.textContent === '交付进度' && getComputedStyle(h).fontSize === '26px',
              preserved: original?.textContent === '设计' && getComputedStyle(original).backgroundColor === 'rgb(229, 234, 250)',
              copied: !!copy && original?.nextElementSibling === copy && copy.textContent === '评审' &&
                getComputedStyle(copy).backgroundColor === 'rgb(222, 243, 232)',
            };
          });
          await frame.locator('.ae-play-btn').first().click({ timeout: 4000 });
          const output = panel.locator('output');
          const activate = async text => {
            const button = panel.getByRole('button', { name: text });
            if (await button.count() !== 1) return false;
            await button.click({ timeout: 4000 });
            return await output.textContent() === '已选择' + text;
          };
          return { ...checks, originalClick: await activate('设计'), copyClick: await activate('评审') };
        },
        close: () => app.close(),
      };
    }
    return {
      watch(start) {
        // Navigation can invalidate the current frame while a sample is being taken.
        timer = setInterval(() => sample(start).catch(() => {}), 50);
      },
      async finish() {
        await wait(500);
        clearInterval(timer);
        await interaction;
        await page.screenshot({ path: path.join(dir, 'final.png') });
        return times;
      },
      async close() { clearInterval(timer); await app.close(); },
    };
  } catch (err) {
    await app.close();
    throw err;
  }
}

async function run() {
  const { values } = parseArgs({ options: {
    build: { type: 'string', default: '.' },
    case: { type: 'string' },
    playwright: { type: 'string' },
    model: { type: 'string', default: 'gpt-6.3-astra' },
  } });
  const task = values.case;
  if (!Object.hasOwn(tasks, task)) {
    throw Error('Use --case create, --case refine or --case edit [--build /path/to/built/repo] [--model NAME]');
  }
  const root = path.resolve(values.build);
  const server = path.join(root, 'plugin/mcp-server/dist/index.mjs');
  fs.accessSync(server);
  const instructions = readInstructions(root, task);
  const prompt = tasks[task];
  const artifactId = task === 'edit' ? 'workbench' : 'inbox';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibit-model-' + task + '-'));
  console.log('Private run directory', dir);
  const homeDir = path.join(dir, 'home');
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const target = path.join(homeDir, 'projects', projectId, 'artifacts', artifactId, 'index.html');
  const { startDaemon, createProject, upsertArtifact, getArtifact } =
    await import(pathToFileURL(path.join(root, 'packages/daemon/dist/index.js')));
  if (task === 'refine' && !values.playwright) throw Error('--case refine requires --playwright');
  if (task === 'edit' && values.playwright) throw Error('--playwright requires --case create or refine');
  const desktop = values.playwright && await desktopProbe(values.playwright, root, dir, homeDir, artifactId, task);
  const daemon = desktop || await startDaemon({ homeDir, port: 0 });
  try {
    await createProject({ id: projectId, name: 'Canvas benchmark' }, homeDir);
    let seed;
    if (task !== 'create') {
      seed = task === 'refine' ? refineFixture : generatedDesign();
      await upsertArtifact(projectId, artifactId, { html: seed, title: '工作区' }, homeDir);
      seed = fs.readFileSync(target, 'utf8');
      fs.writeFileSync(path.join(dir, 'initial.html'), seed);
      if (desktop) await desktop.open();
    }
    const write = (file, content) => fs.writeFileSync(path.join(dir, file), content);
    write('workflow.md', instructions);
    write('prompt.txt', prompt);
    const tools = [
      'get_project_state', 'get_artifact', 'get_active_artifact', 'inspect_artifact_outline',
      'patch_artifact_element', 'patch_artifact_frame', 'patch_artifact_source',
      'patch_artifact_editmode', 'upsert_artifact', 'set_canvas_activity', 'open_artifact',
      'update_canvas_elements', 'inspect_canvas_view',
    ];
    // Non-interactive approvals apply only to the listed isolated design tools.
    const mcp = 'mcp_servers.studio={command=' + JSON.stringify(process.execPath)
      + ',args=' + JSON.stringify([script, '--transport', server, dir, target])
      + ',env={VIBIT_HOME=' + JSON.stringify(homeDir) + '},required=true,default_tools_approval_mode="approve",enabled_tools=' + JSON.stringify(tools) + '}';
    const args = [
      'exec', '--ephemeral', '--ignore-user-config', '--no-read-memories', '--no-subagents',
      '--skip-git-repo-check', '--web-search', 'disabled', '-s', 'read-only', '--json',
      '--disable', 'apps', '--disable', 'plugins', '--disable', 'shell_tool',
      '-C', work, '-m', values.model, '--effort', 'low', '-c', mcp,
      '-c', 'developer_instructions=' + JSON.stringify(instructions), '-',
    ];
    const start = Date.now();
    desktop?.watch?.(start);
    const cli = spawn('codex', args, { cwd: work, timeout: 240000 });
    cli.stdin.end(prompt);
    const log = fs.createWriteStream(path.join(dir, 'events.jsonl'));
    cli.stdout.pipe(log);
    cli.stderr.pipe(fs.createWriteStream(path.join(dir, 'stderr.log')));
    let usage;
    createInterface({ input: cli.stdout }).on('line', line => {
      const event = JSON.parse(line);
      if (event.type === 'turn.completed') usage = event.usage;
    });
    const exit = await new Promise((resolve, reject) => {
      cli.on('error', reject);
      cli.on('close', (code, signal) => resolve({ code, signal }));
    });
    const durationMs = Date.now() - start;
    const trace = path.join(dir, 'calls.jsonl');
    const calls = (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n') : [])
      .map(line => JSON.parse(line)).filter(c => c.end)
      .map(({ start: a, end: b, ...c }) => ({ ...c, startedMs: a - start, endedMs: b - start }));
    const writes = calls.filter(c => c.snapshot);
    const open = calls.find(c => c.ok && c.tool === 'open_artifact');
    const after = fs.existsSync(target) ? (await getArtifact(projectId, artifactId, homeDir)).html : '';
    const expected = task === 'edit'
      ? after === seed.replace('placeholder="回复评论…"', 'placeholder="写下你的回复…"')
      : task === 'refine' ? ['交付进度', '评审', '设计', 'data-dc-id="review"'].every(text => after.includes(text))
      : ['收件箱', '排期确认', '插画交稿', '合同回签', '全部标为已读'].every(text => after.includes(text));
    const sum = get => calls.reduce((total, c) => total + get(c), 0);
    const observed = desktop ? await desktop.finish() : undefined;
    const visibleMs = task === 'create' ? observed : undefined;
    const checks = task === 'refine' ? observed : undefined;
    // The write response can now include a live read. Its end is not the disk save time.
    const lastWriteMs = writes.at(-1)?.endedMs ?? null;
    const summary = {
      visibleMs, checks, task, model: values.model, effort: 'low', exit, durationMs, start,
      promptHash: digest(prompt), workflowHash: digest(instructions),
      initialHash: seed && digest(seed), finalHash: digest(after),
      usage, calls, firstWriteMs: writes[0]?.endedMs ?? null,
      firstOpenMs: open?.endedMs ?? null, lastWriteMs,
      callsAfterWrite: lastWriteMs === null ? null : calls.filter(c => c.startedMs >= lastWriteMs && !isWrite(c.tool)).length,
      images: sum(c => c.images), afterWriteMs: lastWriteMs === null ? null : durationMs - lastWriteMs,
      writes: writes.length, toolMsSum: sum(c => c.ms),
      requestBytes: sum(c => c.requestBytes), responseBytes: sum(c => c.responseBytes),
      writeArgsBytes: sum(c => isWrite(c.tool) ? c.argsBytes : 0),
      expectedSource: expected, savedBytes: Buffer.byteLength(after),
    };
    write('summary.json', JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary));
    if (exit.code !== 0 || !usage || !writes.length || !expected ||
        (visibleMs && Object.keys(visibleMs).length < 4) || (checks && !Object.values(checks).every(Boolean))) process.exitCode = 1;
  } finally {
    await daemon.close();
  }
}

if (process.argv[2] === '--transport') measureTransport(...process.argv.slice(3));
else await run();
