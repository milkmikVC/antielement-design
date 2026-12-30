import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveDaemonInfoPath } from '../../../plugin/bin/studio-cli.mjs';
import {
  ensureVibitHomeMigrated,
  getDaemonInfoPath,
  getDaemonLockPath,
  getGlobalHomeDir,
  getLegacyGlobalHomeDir,
  getMotionToolchainsDir,
  getVibitMigrationLockPath,
  VIBIT_MIGRATING_MARKER,
} from './paths.js';

const execFileAsync = promisify(execFileCb);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const studioCliPath = path.resolve(__dirname, '../../../plugin/bin/studio-cli.mjs');

const tempDirs: string[] = [];

async function makeTempHome(prefix = 'vibit-paths-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('paths & ~/.vibit global home resolution', () => {
  it('resolves getGlobalHomeDir with priority overrideHome > VIBIT_HOME > ANTIELEMENT_HOME > ~/.vibit', () => {
    const prevVibit = process.env.VIBIT_HOME;
    const prevAe = process.env.ANTIELEMENT_HOME;
    try {
      delete process.env.VIBIT_HOME;
      delete process.env.ANTIELEMENT_HOME;
      expect(getGlobalHomeDir()).toBe(path.join(os.homedir(), '.vibit'));
      expect(getLegacyGlobalHomeDir()).toBe(path.join(os.homedir(), '.antielement-design'));
      expect(getMotionToolchainsDir()).toBe(
        path.join(os.homedir(), '.vibit', 'toolchains', 'motion'),
      );

      process.env.ANTIELEMENT_HOME = '/tmp/ae-custom-home';
      expect(getGlobalHomeDir()).toBe(path.resolve('/tmp/ae-custom-home'));

      process.env.VIBIT_HOME = '/tmp/vibit-custom-home';
      expect(getGlobalHomeDir()).toBe(path.resolve('/tmp/vibit-custom-home'));

      expect(getGlobalHomeDir('/tmp/explicit-override')).toBe(
        path.resolve('/tmp/explicit-override'),
      );
      expect(getMotionToolchainsDir('/tmp/explicit-override')).toBe(
        path.join(path.resolve('/tmp/explicit-override'), 'toolchains', 'motion'),
      );
    } finally {
      if (prevVibit === undefined) {
        delete process.env.VIBIT_HOME;
      } else {
        process.env.VIBIT_HOME = prevVibit;
      }
      if (prevAe === undefined) {
        delete process.env.ANTIELEMENT_HOME;
      } else {
        process.env.ANTIELEMENT_HOME = prevAe;
      }
    }
  });

  it('Scenario (a) Fresh install: initializes ~/.vibit/projects without creating legacy symlink', async () => {
    const fakeUserHome = await makeTempHome('vibit-fresh-');
    const res = await ensureVibitHomeMigrated({
      userHomeDir: fakeUserHome,
      env: {},
    });

    expect(res).toEqual({
      action: 'fresh-init',
      homeDir: path.join(fakeUserHome, '.vibit'),
      legacyDir: path.join(fakeUserHome, '.antielement-design'),
      legacySymlinkCreated: false,
      migratedProjects: [],
    });

    const projectsStat = await fs.stat(path.join(fakeUserHome, '.vibit', 'projects'));
    expect(projectsStat.isDirectory()).toBe(true);
    await expect(fs.lstat(path.join(fakeUserHome, '.antielement-design'))).rejects.toThrow();
    await expect(fs.lstat(getVibitMigrationLockPath(fakeUserHome))).rejects.toThrow();

    // Subsequent call on fresh install stays idempotent and still does not create legacy symlink.
    const second = await ensureVibitHomeMigrated({
      userHomeDir: fakeUserHome,
      env: {},
    });
    expect(second.action).toBe('already-initialized');
    expect(second.legacySymlinkCreated).toBe(false);
    await expect(fs.lstat(path.join(fakeUserHome, '.antielement-design'))).rejects.toThrow();
  });

  it('Scenario (b) Legacy upgrade: gracefully stops live legacy daemon, renames to ~/.vibit, and links ~/.antielement-design -> ~/.vibit', async () => {
    const fakeUserHome = await makeTempHome('vibit-legacy-upgrade-');
    const legacyDir = path.join(fakeUserHome, '.antielement-design');
    const vibitDir = path.join(fakeUserHome, '.vibit');

    // Seed legacy project & settings
    await fs.mkdir(path.join(legacyDir, 'projects', 'brand-launch'), { recursive: true });
    await fs.writeFile(
      path.join(legacyDir, 'projects', 'brand-launch', 'manifest.json'),
      JSON.stringify({ id: 'brand-launch', name: 'Brand Launch', artifacts: [] }),
      'utf8',
    );
    await fs.writeFile(
      path.join(legacyDir, 'settings.json'),
      JSON.stringify({ locale: 'zh-CN' }),
      'utf8',
    );

    // Simulate a live legacy daemon listening on ephemeral port with daemon-control.json
    let receivedShutdownToken: string | null = null;
    let receivedReason: string | null = null;
    let fakeLegacyAlive = true;

    const legacyServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/daemon/shutdown') {
        receivedShutdownToken = String(req.headers['x-antielement-control-token'] ?? '');
        let body = '';
        req.on('data', (c) => {
          body += String(c);
        });
        req.on('end', () => {
          receivedReason = (JSON.parse(body || '{}') as { reason?: string }).reason ?? null;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          fakeLegacyAlive = false;
          setTimeout(() => {
            legacyServer.close();
          }, 20);
        });
        return;
      }
      if (req.url === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => legacyServer.listen(0, '127.0.0.1', () => resolve()));
    const port = (legacyServer.address() as AddressInfo).port;
    const fakeDaemonPid = 999123;

    await fs.writeFile(
      path.join(legacyDir, 'daemon.json'),
      JSON.stringify({
        host: '127.0.0.1',
        port,
        pid: fakeDaemonPid,
        instanceId: 'legacy-inst-1',
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(legacyDir, 'daemon-control.json'),
      JSON.stringify({
        pid: fakeDaemonPid,
        instanceId: 'legacy-inst-1',
        controlToken: 'secret-control-tok-42',
      }),
      'utf8',
    );

    try {
      const res = await ensureVibitHomeMigrated({
        userHomeDir: fakeUserHome,
        env: {},
        isPidAliveFn: (pid) => (pid === fakeDaemonPid ? fakeLegacyAlive : false),
      });

      expect(res.action).toBe('migrated-legacy');
      expect(res.homeDir).toBe(vibitDir);
      expect(res.legacySymlinkCreated).toBe(true);
      expect(receivedShutdownToken).toBe('secret-control-tok-42');
      expect(receivedReason).toBe('vibit-home-migration');

      // ~/.vibit is a real directory with migrated projects and cleared marker
      const vibitLstat = await fs.lstat(vibitDir);
      expect(vibitLstat.isDirectory()).toBe(true);
      expect(vibitLstat.isSymbolicLink()).toBe(false);
      await expect(fs.lstat(path.join(vibitDir, VIBIT_MIGRATING_MARKER))).rejects.toThrow();

      // ~/.antielement-design is now a symlink pointing to ~/.vibit
      const legacyLstat = await fs.lstat(legacyDir);
      expect(legacyLstat.isSymbolicLink()).toBe(true);
      expect(await fs.realpath(legacyDir)).toBe(await fs.realpath(vibitDir));

      // Dual-host (Scenario 5): writing daemon.json / daemon.lock under ~/.vibit is visible via legacy symlink
      await fs.writeFile(
        getDaemonInfoPath(vibitDir),
        JSON.stringify({ host: '127.0.0.1', port: 47821, pid: 1234 }),
        'utf8',
      );
      const viaLegacy = JSON.parse(
        await fs.readFile(path.join(legacyDir, 'daemon.json'), 'utf8'),
      ) as { port: number };
      expect(viaLegacy.port).toBe(47821);
      expect(await fs.realpath(getDaemonLockPath(vibitDir)).catch(() => '')).toBe('');

      // Idempotent on repeat run
      const repeat = await ensureVibitHomeMigrated({
        userHomeDir: fakeUserHome,
        env: {},
      });
      expect(repeat.action).toBe('already-migrated');
    } finally {
      legacyServer.close();
    }
  });

  it('Scenario (b) Windows junction mode: creates junction link cleanly when platform is win32', async () => {
    const fakeUserHome = await makeTempHome('vibit-win-junction-');
    const legacyDir = path.join(fakeUserHome, '.antielement-design');
    await fs.mkdir(path.join(legacyDir, 'projects', 'win-proj'), { recursive: true });

    const res = await ensureVibitHomeMigrated({
      userHomeDir: fakeUserHome,
      env: {},
      platform: 'win32',
    });

    expect(res.action).toBe('migrated-legacy');
    expect(res.legacySymlinkCreated).toBe(true);
    expect(await fs.realpath(legacyDir)).toBe(await fs.realpath(path.join(fakeUserHome, '.vibit')));
  });

  it('Scenario (c) Interrupted migration recovery: restores missing legacy symlink and clears .migrating-to-vibit', async () => {
    const fakeUserHome = await makeTempHome('vibit-interrupted-');
    const vibitDir = path.join(fakeUserHome, '.vibit');
    const legacyDir = path.join(fakeUserHome, '.antielement-design');

    // Simulate crash right after rename(legacyDir, vibitDir) before symlink creation
    await fs.mkdir(path.join(vibitDir, 'projects', 'halfway-proj'), { recursive: true });
    await fs.writeFile(
      path.join(vibitDir, VIBIT_MIGRATING_MARKER),
      JSON.stringify({ pid: 99999, startedAt: '2026-12-29T00:00:00.000Z' }),
      'utf8',
    );

    const res = await ensureVibitHomeMigrated({
      userHomeDir: fakeUserHome,
      env: {},
    });

    expect(res.action).toBe('recovered-interrupted');
    expect(res.legacySymlinkCreated).toBe(true);
    const legacyLstat = await fs.lstat(legacyDir);
    expect(legacyLstat.isSymbolicLink()).toBe(true);
    expect(await fs.realpath(legacyDir)).toBe(await fs.realpath(vibitDir));
    await expect(fs.lstat(path.join(vibitDir, VIBIT_MIGRATING_MARKER))).rejects.toThrow();
  });

  it('Scenario (d) Dual real directories: keeps ~/.vibit authoritative, copies missing projects without overwriting, and preserves both directories', async () => {
    const fakeUserHome = await makeTempHome('vibit-dual-dirs-');
    const vibitDir = path.join(fakeUserHome, '.vibit');
    const legacyDir = path.join(fakeUserHome, '.antielement-design');

    await fs.mkdir(path.join(vibitDir, 'projects', 'shared-proj'), { recursive: true });
    await fs.mkdir(path.join(vibitDir, 'projects', 'new-only-proj'), { recursive: true });
    await fs.writeFile(
      path.join(vibitDir, 'projects', 'shared-proj', 'manifest.json'),
      JSON.stringify({ id: 'shared-proj', name: 'Authoritative Vibit Copy' }),
      'utf8',
    );

    await fs.mkdir(path.join(legacyDir, 'projects', 'shared-proj'), { recursive: true });
    await fs.mkdir(path.join(legacyDir, 'projects', 'legacy-missing-proj'), { recursive: true });
    await fs.writeFile(
      path.join(legacyDir, 'projects', 'shared-proj', 'manifest.json'),
      JSON.stringify({ id: 'shared-proj', name: 'Stale Legacy Copy' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(legacyDir, 'projects', 'legacy-missing-proj', 'manifest.json'),
      JSON.stringify({ id: 'legacy-missing-proj', name: 'Recovered Legacy Project' }),
      'utf8',
    );

    const res = await ensureVibitHomeMigrated({
      userHomeDir: fakeUserHome,
      env: {},
    });

    expect(res.action).toBe('merged-dual-dirs');
    expect(res.legacySymlinkCreated).toBe(false);
    expect(res.migratedProjects).toEqual(['legacy-missing-proj']);

    // Authoritative project in ~/.vibit was NOT overwritten
    const sharedInVibit = JSON.parse(
      await fs.readFile(path.join(vibitDir, 'projects', 'shared-proj', 'manifest.json'), 'utf8'),
    ) as { name: string };
    expect(sharedInVibit.name).toBe('Authoritative Vibit Copy');

    // Missing project was copied into ~/.vibit/projects
    const copiedInVibit = JSON.parse(
      await fs.readFile(
        path.join(vibitDir, 'projects', 'legacy-missing-proj', 'manifest.json'),
        'utf8',
      ),
    ) as { name: string };
    expect(copiedInVibit.name).toBe('Recovered Legacy Project');

    // Both real directories remain intact (legacy was not deleted)
    expect((await fs.lstat(legacyDir)).isDirectory()).toBe(true);
    const migrationLog = await fs.readFile(path.join(vibitDir, 'migration.log'), 'utf8');
    expect(migrationLog).toContain('legacy-missing-proj');
  });

  it('Scenario (e) Explicit overrideHome / VIBIT_HOME / ANTIELEMENT_HOME skips homedir migration completely', async () => {
    const fakeUserHome = await makeTempHome('vibit-override-hermetic-');
    const customOverride = path.join(fakeUserHome, 'isolated-test-home');
    // Seed a legacy dir to prove it is NOT touched when an override is active
    await fs.mkdir(path.join(fakeUserHome, '.antielement-design', 'projects'), { recursive: true });

    const byParam = await ensureVibitHomeMigrated({
      overrideHome: customOverride,
      userHomeDir: fakeUserHome,
      env: {},
    });
    expect(byParam.action).toBe('skipped-override');
    expect(byParam.homeDir).toBe(customOverride);

    const byVibitEnv = await ensureVibitHomeMigrated({
      userHomeDir: fakeUserHome,
      env: { VIBIT_HOME: customOverride },
    });
    expect(byVibitEnv.action).toBe('skipped-override');

    const byAeEnv = await ensureVibitHomeMigrated({
      userHomeDir: fakeUserHome,
      env: { ANTIELEMENT_HOME: customOverride },
    });
    expect(byAeEnv.action).toBe('skipped-override');

    // Legacy directory remained untouched and ~/.vibit was not created
    expect((await fs.lstat(path.join(fakeUserHome, '.antielement-design'))).isDirectory()).toBe(
      true,
    );
    await expect(fs.lstat(path.join(fakeUserHome, '.vibit'))).rejects.toThrow();
  });

  it('recovers dead-PID stale .vibit.migration.lock and serializes concurrent migrations safely', async () => {
    const fakeUserHome = await makeTempHome('vibit-lock-recovery-');
    const legacyDir = path.join(fakeUserHome, '.antielement-design');
    await fs.mkdir(path.join(legacyDir, 'projects', 'race-proj'), { recursive: true });

    // Plant a stale lock owned by a dead PID
    const lockPath = getVibitMigrationLockPath(fakeUserHome);
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        pid: 888777,
        token: 'dead-token',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );

    const [first, second] = await Promise.all([
      ensureVibitHomeMigrated({
        userHomeDir: fakeUserHome,
        env: {},
        isPidAliveFn: (pid) => pid !== 888777,
      }),
      ensureVibitHomeMigrated({
        userHomeDir: fakeUserHome,
        env: {},
        isPidAliveFn: (pid) => pid !== 888777,
      }),
    ]);

    const actions = [first.action, second.action].sort();
    expect(actions).toEqual(['already-migrated', 'migrated-legacy']);
    expect((await fs.lstat(legacyDir)).isSymbolicLink()).toBe(true);
    await expect(fs.lstat(lockPath)).rejects.toThrow();
  });
});

describe('studio-cli.mjs daemon.json resolution', () => {
  it('checks VIBIT_HOME -> ANTIELEMENT_HOME -> ~/.vibit/daemon.json -> fallback ~/.antielement-design/daemon.json', async () => {
    const fakeUserHome = await makeTempHome('vibit-studio-cli-');

    // 1. Fresh install (neither daemon.json exists) -> defaults to ~/.vibit/daemon.json
    expect(await resolveDaemonInfoPath({ userHomeDir: fakeUserHome, env: {} })).toBe(
      path.join(fakeUserHome, '.vibit', 'daemon.json'),
    );

    // 2. Only legacy ~/.antielement-design/daemon.json exists -> falls back cleanly
    const legacyDaemonJson = path.join(fakeUserHome, '.antielement-design', 'daemon.json');
    await fs.mkdir(path.dirname(legacyDaemonJson), { recursive: true });
    await fs.writeFile(legacyDaemonJson, '{"host":"127.0.0.1","port":47821}', 'utf8');
    expect(await resolveDaemonInfoPath({ userHomeDir: fakeUserHome, env: {} })).toBe(
      legacyDaemonJson,
    );

    // 3. ~/.vibit/daemon.json exists -> takes priority over legacy
    const vibitDaemonJson = path.join(fakeUserHome, '.vibit', 'daemon.json');
    await fs.mkdir(path.dirname(vibitDaemonJson), { recursive: true });
    await fs.writeFile(vibitDaemonJson, '{"host":"127.0.0.1","port":47822}', 'utf8');
    expect(await resolveDaemonInfoPath({ userHomeDir: fakeUserHome, env: {} })).toBe(
      vibitDaemonJson,
    );

    // 4. ANTIELEMENT_HOME overrides homedir discovery
    expect(
      await resolveDaemonInfoPath({
        userHomeDir: fakeUserHome,
        env: { ANTIELEMENT_HOME: '/tmp/ae-cli-override' },
      }),
    ).toBe(path.join(path.resolve('/tmp/ae-cli-override'), 'daemon.json'));

    // 5. VIBIT_HOME takes top priority over ANTIELEMENT_HOME
    expect(
      await resolveDaemonInfoPath({
        userHomeDir: fakeUserHome,
        env: {
          VIBIT_HOME: '/tmp/vibit-cli-override',
          ANTIELEMENT_HOME: '/tmp/ae-cli-override',
        },
      }),
    ).toBe(path.join(path.resolve('/tmp/vibit-cli-override'), 'daemon.json'));

    // 6. CLI subprocess `--help` runs cleanly without touching homedir
    const { stdout } = await execFileAsync(process.execPath, [studioCliPath, '--help'], {
      env: { ...process.env, VIBIT_HOME: path.join(fakeUserHome, 'cli-sub') },
    });
    expect(stdout).toContain('Usage: node studio-cli.mjs');
  });
});
