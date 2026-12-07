export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_PARSE_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

/**
 * Parse a SemVer string with optional leading `v`, prerelease tags, and ignored build metadata.
 */
export function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  const match = SEMVER_PARSE_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.').filter((part) => part.length > 0) : [];
  return { major, minor, patch, prerelease };
}

function comparePrereleaseIdentifier(a: string, b: string): number {
  const aIsNum = /^\d+$/.test(a);
  const bIsNum = /^\d+$/.test(b);
  if (aIsNum && bIsNum) {
    const numA = Number(a);
    const numB = Number(b);
    return numA === numB ? 0 : numA < numB ? -1 : 1;
  }
  if (aIsNum) {
    return -1;
  }
  if (bIsNum) {
    return 1;
  }
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Compare two SemVer strings (`-1` if `a < b`, `0` if equal, `1` if `a > b`).
 * Returns `0` if either version cannot be parsed.
 */
export function compareSemver(a: string, b: string): number {
  const parsedA = parseSemver(a);
  const parsedB = parseSemver(b);
  if (!parsedA || !parsedB) {
    return 0;
  }

  if (parsedA.major !== parsedB.major) {
    return parsedA.major < parsedB.major ? -1 : 1;
  }
  if (parsedA.minor !== parsedB.minor) {
    return parsedA.minor < parsedB.minor ? -1 : 1;
  }
  if (parsedA.patch !== parsedB.patch) {
    return parsedA.patch < parsedB.patch ? -1 : 1;
  }

  const preA = parsedA.prerelease;
  const preB = parsedB.prerelease;
  if (preA.length === 0 && preB.length === 0) {
    return 0;
  }
  if (preA.length === 0) {
    return 1;
  }
  if (preB.length === 0) {
    return -1;
  }

  const len = Math.max(preA.length, preB.length);
  for (let i = 0; i < len; i += 1) {
    const partA = preA[i];
    const partB = preB[i];
    if (partA === undefined) {
      return -1;
    }
    if (partB === undefined) {
      return 1;
    }
    const cmp = comparePrereleaseIdentifier(partA, partB);
    if (cmp !== 0) {
      return cmp;
    }
  }
  return 0;
}

/**
 * Return true when `candidate` is strictly newer than `current` according to SemVer.
 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parsedCandidate = parseSemver(candidate);
  const parsedCurrent = parseSemver(current);
  if (!parsedCandidate || !parsedCurrent) {
    return false;
  }
  return compareSemver(candidate, current) > 0;
}

/**
 * Parse `shasum -a 256` / `sha256sum` formatted checksum manifests into a basename -> digest map.
 */
export function parseSha256Checksums(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const match = /^([a-fA-F0-9]{64})\s+[* ]?(.+)$/.exec(trimmed);
    if (!match) {
      continue;
    }
    const digest = match[1]!.toLowerCase();
    const rawFile = match[2]!.trim();
    const baseName = rawFile.split(/[\\/]/).pop()?.trim();
    if (baseName) {
      map[baseName] = digest;
    }
  }
  return map;
}

/**
 * Extract a lowercase 64-hex SHA-256 digest from a GitHub Release asset `digest` field (`sha256:<hex>`).
 */
export function extractSha256Digest(digest?: string | null): string | null {
  if (!digest) {
    return null;
  }
  const trimmed = digest.trim();
  const withoutPrefix = trimmed.toLowerCase().startsWith('sha256:')
    ? trimmed.slice('sha256:'.length).trim()
    : trimmed;
  return SHA256_HEX_RE.test(withoutPrefix) ? withoutPrefix.toLowerCase() : null;
}
