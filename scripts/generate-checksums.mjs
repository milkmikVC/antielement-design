#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_RELEASE_DIR = path.join(DEFAULT_ROOT_DIR, 'apps', 'desktop', 'release');

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Compute SHA-256 checksums for `.dmg` and `.zip` release artifacts in `releaseDir`
 * and write `checksums.sha256`. Filters to `version` when matching artifacts exist.
 */
export async function generateChecksumsForDir(releaseDir, options = {}) {
  const version = options.version ? String(options.version).trim() : '';
  const entries = fs.readdirSync(releaseDir, { withFileTypes: true });
  const allArtifacts = entries
    .filter((entry) => entry.isFile() && /\.(dmg|zip)$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  if (allArtifacts.length === 0) {
    throw new Error(`No .dmg or .zip release artifacts found in ${releaseDir}`);
  }

  const versionMatched = version
    ? allArtifacts.filter((name) => name.includes(version))
    : [];
  const targets = versionMatched.length > 0 ? versionMatched : allArtifacts;

  const lines = [];
  const artifacts = [];
  for (const name of targets) {
    const absPath = path.join(releaseDir, name);
    const sha256 = await computeFileSha256(absPath);
    lines.push(`${sha256}  ${name}`);
    artifacts.push({ name, sha256 });
  }

  const outPath = path.join(releaseDir, 'checksums.sha256');
  fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
  return { outPath, artifacts };
}

function readRootVersion(rootDir) {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return typeof pkg.version === 'string' ? pkg.version.trim() : '';
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const releaseDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : DEFAULT_RELEASE_DIR;
  const version = readRootVersion(DEFAULT_ROOT_DIR);

  generateChecksumsForDir(releaseDir, { version })
    .then(({ outPath, artifacts }) => {
      console.log(`[generate-checksums] Wrote ${path.relative(DEFAULT_ROOT_DIR, outPath)}:`);
      for (const item of artifacts) {
        console.log(`  ${item.sha256}  ${item.name}`);
      }
    })
    .catch((err) => {
      console.error(
        `[generate-checksums] error: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    });
}
