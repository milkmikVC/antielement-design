#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');

export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const MANIFEST_PATHS = [
  'packages/shared/package.json',
  'packages/font-forge/package.json',
  'packages/icon-forge/package.json',
  'packages/motion-engine/package.json',
  'packages/daemon/package.json',
  'packages/browser-extension/manifest.json',
  'apps/desktop/package.json',
  'plugin/plugin.json',
  'plugin/mcp-server/package.json',
];

export const GENERATED_VERSION_MODULE_PATH = 'packages/shared/src/version.ts';

function normalizeLocaleHeading(heading) {
  const normalized = heading.trim().toLowerCase();
  if (normalized === '中文' || normalized === '简体中文' || normalized === 'zh-cn' || normalized === 'zh') {
    return 'zh-CN';
  }
  if (normalized === 'english' || normalized === 'en' || normalized === 'en-us') {
    return 'en';
  }
  return null;
}

function normalizeCategoryHeading(heading) {
  const trimmed = heading.trim();
  const normalized = trimmed.toLowerCase();
  if (normalized === '新增' || normalized === 'added') return 'Added';
  if (normalized === '变更' || normalized === '优化' || normalized === '改进' || normalized === 'changed') {
    return 'Changed';
  }
  if (normalized === '修复' || normalized === 'fixed') return 'Fixed';
  return trimmed;
}

function finalizeLocaleBucket(bucket) {
  const summary = bucket.summaryLines
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sections = bucket.sections.filter((sec) => sec.items.length > 0);
  if (!summary && sections.length === 0) {
    return null;
  }
  return summary ? { summary, sections } : { sections };
}

/**
 * Parse a Keep a Changelog Markdown document into structured release entries.
 * Supports both traditional monolingual headings (`### Added`) and bilingual
 * headings (`### 中文` / `### English` with `#### 新增` / `#### Added`).
 * Empty `[Unreleased]` sections are omitted; populated `[Unreleased]` entries use `date: null`.
 */
export function parseChangelog(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const entries = [];

  let currentEntry = null;
  let currentSection = null;
  let summaryLines = [];
  let activeLocale = null;
  let localeBuckets = null;
  let localeCurrentSection = null;

  const finalizeCurrent = () => {
    if (!currentEntry) {
      return;
    }

    if (localeBuckets) {
      const locales = {};
      for (const localeKey of ['zh-CN', 'en']) {
        const bucket = localeBuckets[localeKey];
        if (!bucket) {
          continue;
        }
        const finalized = finalizeLocaleBucket(bucket);
        if (finalized) {
          locales[localeKey] = finalized;
        }
      }

      const fallback = locales.en ?? locales['zh-CN'] ?? { sections: [] };
      const hasAnyContent = Boolean(locales.en || locales['zh-CN']);
      const isEmptyUnreleased =
        currentEntry.version.toLowerCase() === 'unreleased' && !hasAnyContent;

      if (!isEmptyUnreleased) {
        if (fallback.summary) {
          currentEntry.summary = fallback.summary;
        }
        currentEntry.sections = fallback.sections;
        if (hasAnyContent) {
          currentEntry.locales = locales;
        }
        entries.push(currentEntry);
      }
    } else {
      const summary = summaryLines
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (summary.length > 0) {
        currentEntry.summary = summary;
      }

      const nonEmptySections = currentEntry.sections.filter((sec) => sec.items.length > 0);
      currentEntry.sections = nonEmptySections;

      const isEmptyUnreleased =
        currentEntry.version.toLowerCase() === 'unreleased' &&
        nonEmptySections.length === 0 &&
        !currentEntry.summary;

      if (!isEmptyUnreleased) {
        entries.push(currentEntry);
      }
    }

    currentEntry = null;
    currentSection = null;
    summaryLines = [];
    activeLocale = null;
    localeBuckets = null;
    localeCurrentSection = null;
  };

  for (const rawLine of lines) {
    const releaseMatch = rawLine.match(/^##\s+\[([^\]]+)\](?:\s+-\s+(.+))?\s*$/);
    if (releaseMatch) {
      finalizeCurrent();
      const rawVersion = releaseMatch[1].trim();
      const rawDate = releaseMatch[2]?.trim() ?? '';
      currentEntry = {
        version: rawVersion,
        date: rawDate.length > 0 && rawVersion.toLowerCase() !== 'unreleased' ? rawDate : null,
        sections: [],
      };
      continue;
    }

    if (!currentEntry) {
      continue;
    }

    const h3Match = rawLine.match(/^###\s+(.+?)\s*$/);
    if (h3Match) {
      const localeKey = normalizeLocaleHeading(h3Match[1]);
      if (localeKey) {
        if (!localeBuckets) {
          localeBuckets = {};
        }
        if (!localeBuckets[localeKey]) {
          localeBuckets[localeKey] = { summaryLines: [], sections: [] };
        }
        activeLocale = localeKey;
        localeCurrentSection = null;
        continue;
      }

      if (!localeBuckets) {
        currentSection = {
          category: normalizeCategoryHeading(h3Match[1]),
          items: [],
        };
        currentEntry.sections.push(currentSection);
      }
      continue;
    }

    if (localeBuckets && activeLocale) {
      const activeBucket = localeBuckets[activeLocale];
      const h4Match = rawLine.match(/^####\s+(.+?)\s*$/);
      if (h4Match) {
        localeCurrentSection = {
          category: normalizeCategoryHeading(h4Match[1]),
          items: [],
        };
        activeBucket.sections.push(localeCurrentSection);
        continue;
      }

      const bulletMatch = rawLine.match(/^\s*[-*]\s+(.+?)\s*$/);
      if (bulletMatch) {
        if (!localeCurrentSection) {
          localeCurrentSection = {
            category: 'Changed',
            items: [],
          };
          activeBucket.sections.push(localeCurrentSection);
        }
        localeCurrentSection.items.push(bulletMatch[1].trim());
        continue;
      }

      if (localeCurrentSection && localeCurrentSection.items.length > 0 && /^\s{2,}\S/.test(rawLine)) {
        const lastIdx = localeCurrentSection.items.length - 1;
        localeCurrentSection.items[lastIdx] = `${localeCurrentSection.items[lastIdx]} ${rawLine.trim()}`;
        continue;
      }

      const trimmed = rawLine.trim();
      if (!localeCurrentSection && trimmed.length > 0) {
        activeBucket.summaryLines.push(trimmed);
      }
      continue;
    }

    const bulletMatch = rawLine.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (bulletMatch) {
      if (!currentSection) {
        currentSection = {
          category: 'Changed',
          items: [],
        };
        currentEntry.sections.push(currentSection);
      }
      currentSection.items.push(bulletMatch[1].trim());
      continue;
    }

    if (currentSection && currentSection.items.length > 0 && /^\s{2,}\S/.test(rawLine)) {
      const lastIdx = currentSection.items.length - 1;
      currentSection.items[lastIdx] = `${currentSection.items[lastIdx]} ${rawLine.trim()}`;
      continue;
    }

    const trimmed = rawLine.trim();
    if (!currentSection && trimmed.length > 0) {
      summaryLines.push(trimmed);
    }
  }

  finalizeCurrent();
  return entries;
}

/**
 * Generate the browser-safe TypeScript version module consumed across packages.
 */
export function generateVersionModule(version, entries) {
  const serializedEntries = JSON.stringify(entries, null, 2);
  return [
    '// AUTO-GENERATED by scripts/version-manager.mjs — DO NOT EDIT MANUALLY.',
    '',
    `export const APP_VERSION: string = ${JSON.stringify(version)};`,
    '',
    'export type ChangelogLocale = \'en\' | \'zh-CN\';',
    '',
    'export interface ChangelogSection {',
    '  category: string;',
    '  items: readonly string[];',
    '}',
    '',
    'export interface ChangelogLocalizedContent {',
    '  summary?: string;',
    '  sections: readonly ChangelogSection[];',
    '}',
    '',
    'export interface ChangelogEntry {',
    '  version: string;',
    '  date: string | null;',
    '  summary?: string;',
    '  sections: readonly ChangelogSection[];',
    '  locales?: Partial<Record<ChangelogLocale, ChangelogLocalizedContent>>;',
    '}',
    '',
    `export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = ${serializedEntries};`,
    '',
  ].join('\n');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extract the raw Markdown section body for `targetVersion` from a Keep a Changelog file.
 * Strips an optional leading `v` from `targetVersion` and returns `null` if not found.
 */
export function extractReleaseNotesMarkdown(markdown, targetVersion) {
  const cleanVersion = String(targetVersion ?? '')
    .trim()
    .replace(/^v/i, '');
  if (!cleanVersion) {
    return null;
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const targetRe = new RegExp(`^##\\s+\\[${escapeRegExp(cleanVersion)}\\](?:\\s+-.+)?\\s*$`);
  const startIdx = lines.findIndex((line) => targetRe.test(line));
  if (startIdx === -1) {
    return null;
  }

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (/^##\s+\[/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }

  const body = lines.slice(startIdx + 1, endIdx).join('\n').trim();
  return body.length > 0 ? `${body}\n` : null;
}

/**
 * Promote `[Unreleased]` notes, update an existing pre-release heading, or insert external CI notes
 * for `targetVersion` in Keep a Changelog Markdown.
 */
export function promoteChangelogRelease(markdown, targetVersion, releaseDate, externalNotes) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const trimmedExternal = externalNotes ? externalNotes.replace(/\r\n/g, '\n').trim() : '';

  const unreleasedIdx = lines.findIndex((line) => /^##\s+\[Unreleased\]\s*$/i.test(line));
  const findNextHeadingIdx = (startIdx) => {
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (/^##\s+\[/.test(lines[i])) {
        return i;
      }
    }
    return lines.length;
  };

  if (trimmedExternal.length > 0) {
    const newBlock = [`## [${targetVersion}] - ${releaseDate}`, '', trimmedExternal];
    if (unreleasedIdx !== -1) {
      const nextIdx = findNextHeadingIdx(unreleasedIdx);
      const before = lines.slice(0, nextIdx);
      while (before.length > unreleasedIdx + 1 && before[before.length - 1].trim() === '') {
        before.pop();
      }
      const after = lines.slice(nextIdx);
      while (after.length > 0 && after[0].trim() === '') {
        after.shift();
      }
      const out = [...before, '', ...newBlock, ...(after.length > 0 ? ['', ...after] : [])];
      return `${out.join('\n').replace(/\n+$/, '')}\n`;
    }
    const firstReleaseIdx = lines.findIndex((line) => /^##\s+\[/.test(line));
    if (firstReleaseIdx !== -1) {
      const before = lines.slice(0, firstReleaseIdx);
      const after = lines.slice(firstReleaseIdx);
      const out = [...before, '## [Unreleased]', '', ...newBlock, '', ...after];
      return `${out.join('\n').replace(/\n+$/, '')}\n`;
    }
    return `${normalized.trimEnd()}\n\n## [Unreleased]\n\n${newBlock.join('\n')}\n`;
  }

  if (unreleasedIdx !== -1) {
    const nextIdx = findNextHeadingIdx(unreleasedIdx);
    const unreleasedBody = lines.slice(unreleasedIdx + 1, nextIdx);
    const hasContent = unreleasedBody.some((line) => line.trim().length > 0);
    if (hasContent) {
      while (unreleasedBody.length > 0 && unreleasedBody[0].trim() === '') {
        unreleasedBody.shift();
      }
      while (unreleasedBody.length > 0 && unreleasedBody[unreleasedBody.length - 1].trim() === '') {
        unreleasedBody.pop();
      }
      const before = lines.slice(0, unreleasedIdx + 1);
      const after = lines.slice(nextIdx);
      while (after.length > 0 && after[0].trim() === '') {
        after.shift();
      }
      const out = [
        ...before,
        '',
        `## [${targetVersion}] - ${releaseDate}`,
        '',
        ...unreleasedBody,
        ...(after.length > 0 ? ['', ...after] : []),
      ];
      return `${out.join('\n').replace(/\n+$/, '')}\n`;
    }
  }

  const targetHeadingRe = new RegExp(`^##\\s+\\[${escapeRegExp(targetVersion)}\\](?:\\s+-.+)?\\s*$`);
  const existingTargetIdx = lines.findIndex((line) => targetHeadingRe.test(line));
  if (existingTargetIdx !== -1) {
    const updated = [...lines];
    updated[existingTargetIdx] = `## [${targetVersion}] - ${releaseDate}`;
    return `${updated.join('\n').replace(/\n+$/, '')}\n`;
  }

  const fallbackBlock = [`## [${targetVersion}] - ${releaseDate}`, '', '### Changed', `- Release v${targetVersion}.`];
  if (unreleasedIdx !== -1) {
    const nextIdx = findNextHeadingIdx(unreleasedIdx);
    const before = lines.slice(0, nextIdx);
    while (before.length > unreleasedIdx + 1 && before[before.length - 1].trim() === '') {
      before.pop();
    }
    const after = lines.slice(nextIdx);
    while (after.length > 0 && after[0].trim() === '') {
      after.shift();
    }
    const out = [...before, '', ...fallbackBlock, ...(after.length > 0 ? ['', ...after] : [])];
    return `${out.join('\n').replace(/\n+$/, '')}\n`;
  }

  return `${normalized.trimEnd()}\n\n## [Unreleased]\n\n${fallbackBlock.join('\n')}\n`;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function formatJson(obj) {
  return `${JSON.stringify(obj, null, 2)}\n`;
}

function writeIfChanged(filePath, nextContent) {
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
  if (
    existing !== null &&
    existing.replace(/\r\n/g, '\n') === nextContent.replace(/\r\n/g, '\n')
  ) {
    return false;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, nextContent, 'utf8');
  return true;
}

function readRootState(rootDir) {
  const rootPkgPath = path.join(rootDir, 'package.json');
  const changelogPath = path.join(rootDir, 'CHANGELOG.md');

  const rootPkg = readJson(rootPkgPath);
  const version = typeof rootPkg.version === 'string' ? rootPkg.version.trim() : '';
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid or missing root package.json version: "${rootPkg.version ?? ''}"`);
  }

  if (!fs.existsSync(changelogPath)) {
    throw new Error(`Missing CHANGELOG.md at ${changelogPath}`);
  }
  const changelogRaw = fs.readFileSync(changelogPath, 'utf8');
  const entries = parseChangelog(changelogRaw);

  return { rootPkgPath, rootPkg, version, changelogPath, changelogRaw, entries };
}

export function syncVersions(rootDir = DEFAULT_ROOT_DIR) {
  const { version, entries } = readRootState(rootDir);
  const updatedFiles = [];

  for (const relPath of MANIFEST_PATHS) {
    const absPath = path.join(rootDir, relPath);
    const manifest = readJson(absPath);
    manifest.version = version;
    if (writeIfChanged(absPath, formatJson(manifest))) {
      updatedFiles.push(relPath);
    }
  }

  const versionModuleAbs = path.join(rootDir, GENERATED_VERSION_MODULE_PATH);
  const nextModule = generateVersionModule(version, entries);
  if (writeIfChanged(versionModuleAbs, nextModule)) {
    updatedFiles.push(GENERATED_VERSION_MODULE_PATH);
  }

  return { version, entries, updatedFiles };
}

export function checkVersions(rootDir = DEFAULT_ROOT_DIR) {
  const mismatches = [];
  let version = '';
  let entries = [];

  try {
    const state = readRootState(rootDir);
    version = state.version;
    entries = state.entries;
  } catch (err) {
    mismatches.push(err instanceof Error ? err.message : String(err));
    return { ok: false, version: null, mismatches };
  }

  for (const relPath of MANIFEST_PATHS) {
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      mismatches.push(`${relPath}: missing manifest file`);
      continue;
    }
    const manifest = readJson(absPath);
    if (manifest.version !== version) {
      mismatches.push(`${relPath}: expected "${version}", found "${manifest.version ?? ''}"`);
    }
  }

  const versionModuleAbs = path.join(rootDir, GENERATED_VERSION_MODULE_PATH);
  const expectedModule = generateVersionModule(version, entries);
  const actualModule = fs.existsSync(versionModuleAbs)
    ? fs.readFileSync(versionModuleAbs, 'utf8').replace(/\r\n/g, '\n')
    : null;
  if (actualModule !== expectedModule) {
    mismatches.push(`${GENERATED_VERSION_MODULE_PATH}: out of sync with root package.json / CHANGELOG.md`);
  }

  return {
    ok: mismatches.length === 0,
    version,
    mismatches,
  };
}

export function prepareRelease(targetVersion, options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  if (!SEMVER_RE.test(targetVersion)) {
    throw new Error(`Invalid target SemVer "${targetVersion}". Expected e.g. 0.1.0 or 0.2.0-rc.1`);
  }
  const releaseDate = options.date ?? new Date().toISOString().slice(0, 10);
  const rootPkgPath = path.join(rootDir, 'package.json');
  const changelogPath = path.join(rootDir, 'CHANGELOG.md');

  const rootPkg = readJson(rootPkgPath);
  rootPkg.version = targetVersion;
  writeIfChanged(rootPkgPath, formatJson(rootPkg));

  const existingChangelog = fs.existsSync(changelogPath)
    ? fs.readFileSync(changelogPath, 'utf8')
    : '# Changelog\n\n## [Unreleased]\n';
  const nextChangelog = promoteChangelogRelease(
    existingChangelog,
    targetVersion,
    releaseDate,
    options.notes,
  );
  writeIfChanged(changelogPath, nextChangelog);

  return syncVersions(rootDir);
}

function parseReleaseArgs(argv) {
  const targetVersion = argv[0];
  if (!targetVersion || targetVersion.startsWith('-')) {
    throw new Error('Usage: node scripts/version-manager.mjs release <version> [--date YYYY-MM-DD] [--notes-file <path>]');
  }
  let date;
  let notes;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--date') {
      date = argv[++i];
      if (!date) {
        throw new Error('--date requires a value (YYYY-MM-DD)');
      }
    } else if (arg === '--notes-file') {
      const notesFile = argv[++i];
      if (!notesFile) {
        throw new Error('--notes-file requires a file path');
      }
      notes = fs.readFileSync(path.resolve(notesFile), 'utf8');
    } else {
      throw new Error(`Unknown release flag: ${arg}`);
    }
  }

  return { targetVersion, date, notes };
}

function parseNotesArgs(argv) {
  let targetVersion;
  let outFile;
  let allowFallback = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') {
      outFile = argv[++i];
      if (!outFile) {
        throw new Error('--out requires a file path');
      }
    } else if (arg.startsWith('--out=')) {
      outFile = arg.slice('--out='.length);
    } else if (arg === '--allow-fallback') {
      allowFallback = true;
    } else if (!arg.startsWith('-') && !targetVersion) {
      targetVersion = arg;
    } else {
      throw new Error(`Unknown notes argument: ${arg}`);
    }
  }

  return { targetVersion, outFile, allowFallback };
}

function runCli(argv) {
  const [command, ...rest] = argv;
  switch (command) {
    case 'sync': {
      const res = syncVersions(DEFAULT_ROOT_DIR);
      console.log(
        `[version-manager] synced v${res.version} (${res.entries.length} changelog entry/entries; ${res.updatedFiles.length} file(s) updated)`,
      );
      if (res.updatedFiles.length > 0) {
        for (const file of res.updatedFiles) {
          console.log(`  updated ${file}`);
        }
      }
      break;
    }
    case 'check': {
      const res = checkVersions(DEFAULT_ROOT_DIR);
      if (!res.ok) {
        console.error('[version-manager] version/changelog drift detected:');
        for (const msg of res.mismatches) {
          console.error(`  - ${msg}`);
        }
        console.error('Run "pnpm version:sync" to synchronize manifests and shared version data.');
        process.exitCode = 1;
        return;
      }
      console.log(`[version-manager] check passed: all manifests and CHANGELOG synced at v${res.version}`);
      break;
    }
    case 'release': {
      const { targetVersion, date, notes } = parseReleaseArgs(rest);
      const res = prepareRelease(targetVersion, {
        rootDir: DEFAULT_ROOT_DIR,
        date,
        notes,
      });
      console.log(
        `[version-manager] prepared release v${res.version} (${res.updatedFiles.length} manifest/generated file(s) updated)`,
      );
      break;
    }
    case 'notes': {
      const { targetVersion, outFile, allowFallback } = parseNotesArgs(rest);
      const { version, changelogRaw } = readRootState(DEFAULT_ROOT_DIR);
      const resolvedVersion = (targetVersion ?? version).replace(/^v/i, '');
      const extracted = extractReleaseNotesMarkdown(changelogRaw, resolvedVersion);
      if (!extracted && !allowFallback) {
        console.error(`[version-manager] no CHANGELOG.md section found for v${resolvedVersion}`);
        process.exitCode = 1;
        return;
      }
      const output = extracted ?? `Release v${resolvedVersion}\n`;
      if (outFile) {
        const absOut = path.resolve(outFile);
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.writeFileSync(absOut, output, 'utf8');
        console.log(`[version-manager] wrote release notes for v${resolvedVersion} -> ${outFile}`);
      } else {
        process.stdout.write(output);
      }
      break;
    }
    default: {
      console.error('Usage: node scripts/version-manager.mjs <sync|check|release|notes> [args...]');
      process.exitCode = 1;
    }
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  try {
    runCli(process.argv.slice(2));
  } catch (err) {
    console.error(`[version-manager] error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
