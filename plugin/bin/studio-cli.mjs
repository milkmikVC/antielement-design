#!/usr/bin/env node
/**
 * Thin CLI client for vibit Local Daemon.
 * Useful when calling live-page capture, outline inspection, project updates,
 * or element patching from scripts or sessions where MCP tools have not yet refreshed.
 */
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function resolveDaemonInfoPath(options = {}) {
  const env = options.env ?? process.env;
  const userHome =
    options.userHomeDir && String(options.userHomeDir).trim().length > 0
      ? path.resolve(String(options.userHomeDir))
      : os.homedir();

  const vibitEnv = env.VIBIT_HOME && String(env.VIBIT_HOME).trim();
  if (vibitEnv) {
    return path.join(path.resolve(vibitEnv), 'daemon.json');
  }

  const legacyEnv =
    (env.ANTIELEMENT_HOME && String(env.ANTIELEMENT_HOME).trim()) ||
    (env.ANTIELEMENT_DESIGN_HOME && String(env.ANTIELEMENT_DESIGN_HOME).trim());
  if (legacyEnv) {
    return path.join(path.resolve(legacyEnv), 'daemon.json');
  }

  const vibitDaemonJson = path.join(userHome, '.vibit', 'daemon.json');
  if (await fileExists(vibitDaemonJson)) {
    return vibitDaemonJson;
  }

  const legacyDaemonJson = path.join(userHome, '.antielement-design', 'daemon.json');
  if (await fileExists(legacyDaemonJson)) {
    return legacyDaemonJson;
  }

  return vibitDaemonJson;
}

async function getDaemonBaseUrl(options = {}) {
  const infoPath = await resolveDaemonInfoPath(options);
  let raw;
  try {
    raw = await fs.readFile(infoPath, 'utf8');
  } catch {
    throw new Error(
      `vibit Daemon is not running (${infoPath} not found). Start the vibit desktop app or daemon first.`,
    );
  }
  const info = JSON.parse(raw);
  if (!info?.host || !info?.port) {
    throw new Error(`Invalid daemon info at ${infoPath}.`);
  }
  return `http://${info.host}:${info.port}`;
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonOption(value, fileFlag) {
  if (fileFlag) {
    const raw = await fs.readFile(String(fileFlag), 'utf8');
    return JSON.parse(raw);
  }
  if (value !== undefined) {
    return JSON.parse(String(value));
  }
  return undefined;
}

async function requestDaemon(baseUrl, reqPath, init = {}) {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Antielement-Client': 'antigravity-mcp',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags } = parseFlags(rest);

  if (!command || command === 'help' || command === '--help' || command === '-h' || flags.help) {
    console.log(
      [
        'Usage: node studio-cli.mjs <command> [options]',
        '',
        'Commands:',
        '  update-project --project <pid> [--name ...] [--workspace-path <dir>] [--tailwind-css <path>]',
        '  capture        --project <pid> --artifact <aid> --url <url> [--title ...] [--width 1440] [--height 900]',
        '                 [--selector ...] [--wait-for-selector ...] [--wait-ms 600] [--cdp-url ...]',
        '                 [--mock-routes-file <json> | --mock-routes <json>] [--local-storage-file <json> | --local-storage <json>]',
        '                 [--cookies-file <json> | --cookies <json>] [--headers <json>] [--allow-auth-page]',
        '                 [--no-proposal] [--no-lock-baseline] [--no-tailwind]',
        '  outline        --project <pid> --artifact <aid> [--frame <fid>] [--query <keyword>] [--dc-id <dcId>] [--max-depth 3]',
        '  patch-element  --project <pid> --artifact <aid> --frame <fid> --dc-id <dcId>',
        '                 [--mode replace_inner|replace_outer|insert_before|insert_after|append|prepend|remove]',
        '                 [--class "..."] [--html "..." | --html-file <path> | --html-stdin] [--no-tailwind]',
      ].join('\n'),
    );
    return;
  }

  const baseUrl = await getDaemonBaseUrl();

  if (command === 'update-project') {
    const projectId = String(flags.project || '').trim();
    if (!projectId) {
      throw new Error('update-project requires --project.');
    }
    const body = {
      ...(flags.name ? { name: String(flags.name) } : {}),
      ...(flags['workspace-path'] !== undefined ? { workspacePath: String(flags['workspace-path']) } : {}),
      ...(flags['tailwind-css'] !== undefined ? { tailwindCssPath: String(flags['tailwind-css']) } : {}),
    };
    const data = await requestDaemon(
      baseUrl,
      `/api/projects/${encodeURIComponent(projectId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (command === 'capture') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    const url = String(flags.url || '').trim();
    if (!projectId || !artifactId || !url) {
      throw new Error('capture requires --project, --artifact, and --url.');
    }
    const mockRoutes = await readJsonOption(flags['mock-routes'], flags['mock-routes-file']);
    const localStorage = await readJsonOption(flags['local-storage'], flags['local-storage-file']);
    const cookies = await readJsonOption(flags.cookies, flags['cookies-file']);
    const headers = await readJsonOption(flags.headers, flags['headers-file']);
    const body = {
      url,
      ...(flags.title ? { title: String(flags.title) } : {}),
      ...(flags.description ? { description: String(flags.description) } : {}),
      ...(flags.frame ? { frameId: String(flags.frame) } : {}),
      ...(flags['frame-title'] ? { frameTitle: String(flags['frame-title']) } : {}),
      ...(flags['proposal-frame'] ? { proposalFrameId: String(flags['proposal-frame']) } : {}),
      ...(flags['no-proposal'] ? { createProposalFrame: false } : {}),
      ...(flags['no-lock-baseline'] ? { lockBaseline: false } : {}),
      ...(flags.width ? { width: Number(flags.width) } : {}),
      ...(flags.height ? { height: Number(flags.height) } : {}),
      ...(flags.selector ? { selector: String(flags.selector) } : {}),
      ...(flags['wait-for-selector'] ? { waitForSelector: String(flags['wait-for-selector']) } : {}),
      ...(flags['wait-ms'] !== undefined ? { waitMs: Number(flags['wait-ms']) } : {}),
      ...(flags['cdp-url'] ? { cdpUrl: String(flags['cdp-url']) } : {}),
      ...(mockRoutes ? { mockRoutes } : {}),
      ...(localStorage ? { localStorage } : {}),
      ...(cookies ? { cookies } : {}),
      ...(headers ? { headers } : {}),
      ...(flags['allow-auth-page'] ? { allowAuthPage: true } : {}),
      ...(flags['no-tailwind'] ? { compileTailwind: false } : {}),
    };
    const data = await requestDaemon(
      baseUrl,
      `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/capture`,
      { method: 'POST', body: JSON.stringify(body) },
    );
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (command === 'outline') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    if (!projectId || !artifactId) {
      throw new Error('outline requires --project and --artifact.');
    }
    const params = new URLSearchParams();
    if (flags.frame) params.set('frameId', String(flags.frame));
    if (flags['dc-id']) params.set('dcId', String(flags['dc-id']));
    if (flags.query) params.set('query', String(flags.query));
    if (flags['max-depth']) params.set('maxDepth', String(flags['max-depth']));
    const qs = params.toString() ? `?${params.toString()}` : '';
    const data = await requestDaemon(
      baseUrl,
      `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/outline${qs}`,
    );
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (command === 'patch-element') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    const frameId = String(flags.frame || '').trim();
    const dcId = String(flags['dc-id'] || '').trim();
    if (!projectId || !artifactId || !frameId || !dcId) {
      throw new Error('patch-element requires --project, --artifact, --frame, and --dc-id.');
    }
    let html;
    if (flags['html-file']) {
      html = await fs.readFile(String(flags['html-file']), 'utf8');
    } else if (flags['html-stdin']) {
      html = await readStdin();
    } else if (flags.html !== undefined) {
      html = String(flags.html);
    }
    const body = {
      ...(flags.mode ? { mode: String(flags.mode) } : {}),
      ...(html !== undefined ? { html } : {}),
      ...(flags.class !== undefined ? { className: String(flags.class) } : {}),
      ...(flags['no-tailwind'] ? { compileTailwind: false } : {}),
    };
    const data = await requestDaemon(
      baseUrl,
      `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/frames/${encodeURIComponent(frameId)}/elements/${encodeURIComponent(dcId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  throw new Error(`Unknown command "${command}". Run with --help to see available commands.`);
}

function isMainModule() {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(entryArg));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
