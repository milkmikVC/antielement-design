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
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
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
    const code = typeof data?.code === 'string' ? data.code : '';
    if (res.status === 428 || code === 'RUNTIME_NOT_INSTALLED') {
      throw new Error(
        `[428 RUNTIME_NOT_INSTALLED] ${msg} — Click "Install" in vibit Desktop's Motion Render drawer or run "node studio-cli.mjs motion-doctor --install" after user confirmation.`,
      );
    }
    if (res.status === 423 || code === 'LOCKED') {
      throw new Error(
        `[423 LOCKED] ${msg} — Unlock the target item in vibit Desktop before modifying it.`,
      );
    }
    if (res.status === 409) {
      throw new Error(`[409 ${code || 'VERSION_CONFLICT'}] ${msg}`);
    }
    throw new Error(msg);
  }
  return data;
}

function getMotionApiPrefix(projectId, artifactId) {
  return `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/video-motion`;
}

function validateCliLocalSourcePath(rawPath) {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('--source-path must be a non-empty local file path.');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    throw new Error(`Remote URLs are not allowed for --source-path ("${trimmed}").`);
  }
  const resolved = trimmed.startsWith('file://') ? fileURLToPath(trimmed) : trimmed;
  if (!path.isAbsolute(resolved)) {
    throw new Error(`--source-path must be an absolute local file path (received "${rawPath}").`);
  }
  return path.normalize(resolved);
}

function parseNumericListFlag(raw) {
  if (raw === undefined || raw === false) return undefined;
  const text = String(raw).trim();
  if (!text) return undefined;
  if (text.startsWith('[')) {
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) throw new Error('Expected numeric array for timestamps.');
    return arr.map((v) => Number(v));
  }
  return text.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
}

export async function runStudioCli(argv = process.argv.slice(2), options = {}) {
  const log = options.log ?? ((out) => console.log(out));
  const [command, ...rest] = argv;
  const { flags } = parseFlags(rest);

  if (!command || command === 'help' || command === '--help' || command === '-h' || flags.help) {
    log(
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
        '  motion-get     --project <pid> --artifact <aid> [--composition <cid>] [--include-html]',
        '  motion-upsert  --project <pid> --artifact <aid> (--files <json> | --files-file <json> | --index-html-file <path>)',
        '                 [--title ...] [--description ...] [--width 1920] [--height 1080] [--fps 30] [--aspect-preset 16:9]',
        '                 [--refs <json> | --refs-file <json>] [--expected-revision <n>]',
        '  motion-patch   --project <pid> --artifact <aid> [--patches <json> | --patches-file <json>]',
        '                 [--composition-path <relPath> (--html "..." | --html-file <path> | --html-stdin)] [--expected-revision <n>]',
        '  motion-inspect --project <pid> --artifact <aid> [--visual-sweep] [--sample-count <n>] [--timestamps <csv|json>]',
        '  motion-media   --project <pid> --artifact <aid> --action <import|import_captions|trim_or_transcode|sync_brand_assets|preview_brand_sync|pin_release|restore_release>',
        '                 [--source-path <absPath>] [--asset-rel-path <rel>] [--media-kind video|audio|image] [--insert-track]',
        '                 [--format srt|vtt|json] [--content "..." | --content-file <path>] [--trim-start <sec>] [--duration <sec>]',
        '                 [--preview-only] [--job-id <id>] [--label "..."] [--note "..."] [--release-id <id>]',
        '  motion-render  --project <pid> --artifact <aid> [--action start|status|cancel|list] [--job-id <id>] [--composition <cid>]',
        '                 [--format mp4|webm-alpha|mov-prores4444|gif|png-sequence] [--quality draft|standard|high]',
        '                 [--fps 30] [--audio-codec aac|pcm_s24le|none] [--pin-release] [--release-label "..."]',
        '  motion-doctor  [--install]',
      ].join('\n'),
    );
    return undefined;
  }

  const baseUrl = await getDaemonBaseUrl(options);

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
    log(JSON.stringify(data, null, 2));
    return data;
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
    log(JSON.stringify(data, null, 2));
    return data;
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
    log(JSON.stringify(data, null, 2));
    return data;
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
    log(JSON.stringify(data, null, 2));
    return data;
  }

  if (command === 'motion-doctor') {
    const install = Boolean(flags.install);
    const data = install
      ? await requestDaemon(baseUrl, '/api/video-motion/toolchain/install', {
          method: 'POST',
          body: JSON.stringify({ install: true }),
        })
      : await requestDaemon(baseUrl, '/api/video-motion/doctor');
    log(JSON.stringify(data, null, 2));
    return data;
  }

  if (command === 'motion-get') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    if (!projectId || !artifactId) {
      throw new Error('motion-get requires --project and --artifact.');
    }
    const params = new URLSearchParams();
    const compId = flags.composition ?? flags['composition-id'];
    if (compId) params.set('compositionId', String(compId));
    if (flags['include-html'] !== undefined) {
      params.set('includeHtml', String(flags['include-html'] === false ? false : Boolean(flags['include-html'])));
    }
    const qs = params.toString() ? `?${params.toString()}` : '';
    const data = await requestDaemon(baseUrl, `${getMotionApiPrefix(projectId, artifactId)}${qs}`);
    log(JSON.stringify(data, null, 2));
    return data;
  }

  if (command === 'motion-upsert') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    if (!projectId || !artifactId) {
      throw new Error('motion-upsert requires --project and --artifact.');
    }
    let files = await readJsonOption(flags.files, flags['files-file']);
    if (!files && flags['index-html-file']) {
      files = { 'index.html': await fs.readFile(String(flags['index-html-file']), 'utf8') };
    }
    if (!files || typeof files !== 'object' || Array.isArray(files)) {
      throw new Error('motion-upsert requires --files <json>, --files-file <json>, or --index-html-file <path>.');
    }
    const refs = await readJsonOption(flags.refs, flags['refs-file']);
    const body = {
      files,
      ...(flags.title ? { title: String(flags.title) } : {}),
      ...(flags.description ? { description: String(flags.description) } : {}),
      ...(flags.width !== undefined ? { width: Number(flags.width) } : {}),
      ...(flags.height !== undefined ? { height: Number(flags.height) } : {}),
      ...(flags.fps !== undefined ? { fps: Number(flags.fps) } : {}),
      ...(flags['aspect-preset'] ? { aspectPreset: String(flags['aspect-preset']) } : {}),
      ...(refs !== undefined ? { refs } : {}),
      ...(flags['expected-revision'] !== undefined
        ? { expectedRevision: Number(flags['expected-revision']) }
        : {}),
    };
    const data = await requestDaemon(baseUrl, getMotionApiPrefix(projectId, artifactId), {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    log(JSON.stringify(data, null, 2));
    return data;
  }

  if (command === 'motion-patch') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    if (!projectId || !artifactId) {
      throw new Error('motion-patch requires --project and --artifact.');
    }
    const parsedPatches = await readJsonOption(flags.patches, flags['patches-file']);
    const patches = Array.isArray(parsedPatches) ? [...parsedPatches] : [];
    const compPath = flags['composition-path'];
    if (compPath) {
      let html;
      if (flags['html-file']) html = await fs.readFile(String(flags['html-file']), 'utf8');
      else if (flags['html-stdin']) html = await readStdin();
      else if (flags.html !== undefined) html = String(flags.html);
      if (html === undefined) {
        throw new Error('motion-patch --composition-path requires --html, --html-file, or --html-stdin.');
      }
      patches.push({ op: 'replace-composition-file', filePath: String(compPath), html });
    }
    if (patches.length === 0) {
      throw new Error('motion-patch requires --patches/--patches-file or --composition-path.');
    }
    const body = {
      patches,
      ...(flags['expected-revision'] !== undefined
        ? { expectedRevision: Number(flags['expected-revision']) }
        : {}),
      author: 'agent',
    };
    const data = await requestDaemon(baseUrl, getMotionApiPrefix(projectId, artifactId), {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    log(JSON.stringify(data, null, 2));
    return data;
  }

  if (command === 'motion-inspect') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    if (!projectId || !artifactId) {
      throw new Error('motion-inspect requires --project and --artifact.');
    }
    const sampleCountRaw = flags['sample-count'] ?? flags.samples;
    const timestamps = parseNumericListFlag(flags.timestamps ?? flags.at);
    const body = {
      ...(flags['visual-sweep'] ? { visualSweep: true } : {}),
      ...(sampleCountRaw !== undefined ? { sampleCount: Number(sampleCountRaw) } : {}),
      ...(timestamps !== undefined ? { timestamps } : {}),
    };
    const data = await requestDaemon(
      baseUrl,
      `${getMotionApiPrefix(projectId, artifactId)}/inspect`,
      { method: 'POST', body: JSON.stringify(body) },
    );
    log(JSON.stringify(data, null, 2));
    return data;
  }

  if (command === 'motion-media') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    const rawAction = String(flags.action || '').trim();
    if (!projectId || !artifactId || !rawAction) {
      throw new Error('motion-media requires --project, --artifact, and --action.');
    }
    const sourcePath =
      flags['source-path'] !== undefined
        ? validateCliLocalSourcePath(flags['source-path'])
        : undefined;
    let content =
      flags['content-file'] !== undefined
        ? await fs.readFile(String(flags['content-file']), 'utf8')
        : flags.content !== undefined
          ? String(flags.content)
          : undefined;
    let format = flags.format ? String(flags.format) : undefined;
    if (rawAction === 'import_captions' && content === undefined && sourcePath) {
      content = await fs.readFile(sourcePath, 'utf8');
      if (!format) {
        const ext = path.extname(sourcePath).toLowerCase();
        format = ext === '.vtt' ? 'vtt' : ext === '.json' ? 'json' : 'srt';
      }
    }
    const action = rawAction === 'preview_brand_sync' ? 'sync_brand_assets' : rawAction;
    const previewOnly =
      rawAction === 'preview_brand_sync' ? true : flags['preview-only'] ? true : undefined;
    const body = {
      action,
      ...(sourcePath && !(rawAction === 'import_captions' && content !== undefined)
        ? { sourcePath }
        : {}),
      ...(flags['asset-rel-path'] ? { assetRelPath: String(flags['asset-rel-path']) } : {}),
      ...(flags['file-name'] ? { fileName: String(flags['file-name']) } : {}),
      ...(flags['media-kind'] ? { mediaKind: String(flags['media-kind']) } : {}),
      ...(flags['insert-track'] ? { insertTrack: true } : {}),
      ...(format ? { format } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(flags['trim-start'] !== undefined ? { trimStartSec: Number(flags['trim-start']) } : {}),
      ...(flags.duration !== undefined ? { durationSec: Number(flags.duration) } : {}),
      ...(flags.loudnorm ? { loudnorm: true } : {}),
      ...(previewOnly !== undefined ? { previewOnly } : {}),
      ...(flags['job-id'] ? { jobId: String(flags['job-id']) } : {}),
      ...(flags.label ? { label: String(flags.label) } : {}),
      ...(flags.note ? { note: String(flags.note) } : {}),
      ...(flags['release-id'] ? { releaseId: String(flags['release-id']) } : {}),
      ...(flags['expected-revision'] !== undefined
        ? { expectedRevision: Number(flags['expected-revision']) }
        : {}),
    };
    const data = await requestDaemon(
      baseUrl,
      `${getMotionApiPrefix(projectId, artifactId)}/media`,
      { method: 'POST', body: JSON.stringify(body) },
    );
    log(JSON.stringify(data, null, 2));
    return data;
  }

  if (command === 'motion-render') {
    const projectId = String(flags.project || '').trim();
    const artifactId = String(flags.artifact || '').trim();
    if (!projectId || !artifactId) {
      throw new Error('motion-render requires --project and --artifact.');
    }
    const action = flags.action ? String(flags.action) : 'start';
    const jobId = flags['job-id'] ? String(flags['job-id']) : undefined;
    if ((action === 'status' || action === 'cancel') && !jobId) {
      throw new Error(`motion-render --action ${action} requires --job-id.`);
    }
    const compId = flags.composition ?? flags['composition-id'];
    const body = {
      action,
      ...(jobId ? { jobId } : {}),
      ...(compId ? { compositionId: String(compId) } : {}),
      ...(flags.format ? { format: String(flags.format) } : {}),
      ...(flags.quality ? { quality: String(flags.quality) } : {}),
      ...(flags.fps !== undefined ? { fps: Number(flags.fps) } : {}),
      ...(flags['audio-codec'] ? { audioCodec: String(flags['audio-codec']) } : {}),
      ...(flags['pin-release'] ? { pinReleaseOnComplete: true } : {}),
      ...(flags['release-label'] ? { releaseLabel: String(flags['release-label']) } : {}),
    };
    const data = await requestDaemon(
      baseUrl,
      `${getMotionApiPrefix(projectId, artifactId)}/renders`,
      { method: 'POST', body: JSON.stringify(body) },
    );
    log(JSON.stringify(data, null, 2));
    return data;
  }

  throw new Error(`Unknown command "${command}". Run with --help to see available commands.`);
}

async function main() {
  await runStudioCli();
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
