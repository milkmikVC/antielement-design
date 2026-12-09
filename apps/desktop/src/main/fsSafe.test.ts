import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isTransientWindowsLockError, replaceDirectorySafely } from './fsSafe.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('fsSafe replaceDirectorySafely', () => {
  it('recognizes transient Windows lock error codes', () => {
    expect(isTransientWindowsLockError(Object.assign(new Error('lock'), { code: 'EPERM' }))).toBe(true);
    expect(isTransientWindowsLockError(Object.assign(new Error('busy'), { code: 'EBUSY' }))).toBe(true);
    expect(isTransientWindowsLockError(Object.assign(new Error('access'), { code: 'EACCES' }))).toBe(true);
    expect(isTransientWindowsLockError(Object.assign(new Error('missing'), { code: 'ENOENT' }))).toBe(false);
    expect(isTransientWindowsLockError(null)).toBe(false);
  });

  it('renames cleanly on first attempt', async () => {
    const root = await makeTempDir('ae-fssafe-clean-');
    const staging = path.join(root, 'staging');
    const target = path.join(root, 'target');
    await fs.mkdir(path.join(staging, 'bin'), { recursive: true });
    await fs.writeFile(path.join(staging, 'plugin.json'), '{"version":"0.1.4"}', 'utf8');
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, 'old.txt'), 'stale', 'utf8');

    await replaceDirectorySafely(staging, target, { sleep: async () => {} });

    expect(await fs.readFile(path.join(target, 'plugin.json'), 'utf8')).toBe('{"version":"0.1.4"}');
    await expect(fs.access(path.join(target, 'old.txt'))).rejects.toThrow();
    await expect(fs.access(staging)).rejects.toThrow();
  });

  it('retries transient EPERM on rename and succeeds', async () => {
    const root = await makeTempDir('ae-fssafe-retry-');
    const staging = path.join(root, 'staging');
    const target = path.join(root, 'target');
    await fs.mkdir(staging, { recursive: true });
    await fs.writeFile(path.join(staging, 'mcp_config.json'), '{}', 'utf8');

    let calls = 0;
    await replaceDirectorySafely(staging, target, {
      sleep: async () => {},
      rename: async (src, dst) => {
        calls += 1;
        if (calls < 3) {
          throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
        }
        return fs.rename(src, dst);
      },
    });

    expect(calls).toBe(3);
    expect(await fs.readFile(path.join(target, 'mcp_config.json'), 'utf8')).toBe('{}');
  });

  it('falls back to recursive copy when directory rename stays blocked with EPERM', async () => {
    const root = await makeTempDir('ae-fssafe-fallback-');
    const staging = path.join(root, 'staging');
    const target = path.join(root, 'target');
    await fs.mkdir(path.join(staging, 'mcp-server', 'dist'), { recursive: true });
    await fs.writeFile(path.join(staging, 'plugin.json'), '{"name":"antielement-design"}', 'utf8');
    await fs.writeFile(path.join(staging, 'mcp-server', 'dist', 'index.mjs'), 'console.log(1);', 'utf8');

    await replaceDirectorySafely(staging, target, {
      sleep: async () => {},
      maxRenameAttempts: 3,
      rename: async () => {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      },
    });

    expect(await fs.readFile(path.join(target, 'plugin.json'), 'utf8')).toBe(
      '{"name":"antielement-design"}',
    );
    expect(await fs.readFile(path.join(target, 'mcp-server', 'dist', 'index.mjs'), 'utf8')).toBe(
      'console.log(1);',
    );
    await expect(fs.access(staging)).rejects.toThrow();
  });
});
