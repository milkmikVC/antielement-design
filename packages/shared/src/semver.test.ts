import { describe, expect, it } from 'vitest';
import {
  compareSemver,
  extractSha256Digest,
  isNewerVersion,
  parseSemver,
  parseSha256Checksums,
} from './semver.js';

describe('semver helpers', () => {
  it('parses versions with optional v prefix, prerelease, and build metadata', () => {
    expect(parseSemver('v0.2.1-rc.1+build.5')).toEqual({
      major: 0,
      minor: 2,
      patch: 1,
      prerelease: ['rc', '1'],
    });
    expect(parseSemver('1.0.0')).toEqual({
      major: 1,
      minor: 0,
      patch: 0,
      prerelease: [],
    });
    expect(parseSemver('not-a-version')).toBeNull();
  });

  it('compares release and prerelease versions accurately', () => {
    expect(compareSemver('0.1.2', '0.1.1')).toBe(1);
    expect(compareSemver('v0.2.0', '0.1.9')).toBe(1);
    expect(compareSemver('0.2.0-rc.1', '0.2.0')).toBe(-1);
    expect(compareSemver('0.2.0-rc.2', '0.2.0-rc.10')).toBe(-1);
    expect(compareSemver('0.2.0-alpha.1', '0.2.0-1')).toBe(1);
    expect(compareSemver('0.1.1+abc', 'v0.1.1')).toBe(0);
  });

  it('evaluates isNewerVersion safely including invalid inputs', () => {
    expect(isNewerVersion('v0.1.2', '0.1.1')).toBe(true);
    expect(isNewerVersion('0.2.0', '0.2.0-rc.1')).toBe(true);
    expect(isNewerVersion('0.1.1', '0.1.1')).toBe(false);
    expect(isNewerVersion('0.1.0', '0.1.1')).toBe(false);
    expect(isNewerVersion('invalid', '0.1.1')).toBe(false);
    expect(isNewerVersion('0.1.2', 'invalid')).toBe(false);
  });
});

describe('checksum helpers', () => {
  it('parses standard sha256 checksum manifests keyed by basename', () => {
    const digestA = 'a'.repeat(64);
    const digestB = 'B'.repeat(64);
    const parsed = parseSha256Checksums(
      [
        '# release checksums',
        `${digestA}  Antielement-Design-0.2.0-arm64-mac.zip`,
        `${digestB} *release/Antielement-Design-0.2.0-arm64.dmg`,
        'invalid-line',
      ].join('\n'),
    );

    expect(parsed).toEqual({
      'Antielement-Design-0.2.0-arm64-mac.zip': digestA,
      'Antielement-Design-0.2.0-arm64.dmg': digestB.toLowerCase(),
    });
  });

  it('extracts sha256 digests from GitHub asset digest strings', () => {
    const hex = '0123456789abcdef'.repeat(4);
    expect(extractSha256Digest(`sha256:${hex.toUpperCase()}`)).toBe(hex);
    expect(extractSha256Digest(hex)).toBe(hex);
    expect(extractSha256Digest('sha256:short')).toBeNull();
    expect(extractSha256Digest(null)).toBeNull();
  });
});
