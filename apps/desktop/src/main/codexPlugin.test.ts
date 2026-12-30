import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCodexMarketplaceManifest,
  buildCodexMcpConfig,
  buildCodexPluginManifest,
  CODEX_MARKETPLACE_NAME,
  CODEX_PLUGIN_ID,
  CODEX_PLUGIN_NAME,
  installCodexPlugin,
  parseCodexConfigToml,
  prepareCodexMarketplaceFiles,
  probeCodexStatus,
  stageCodexPluginMarketplace,
  syncSharedMcpRuntime,
  uninstallCodexPlugin,
} from './codexPlugin.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createFakePluginSource(root: string, version = '0.1.6'): Promise<string> {
  const sourceDir = path.join(root, 'plugin-src');
  await fs.mkdir(path.join(sourceDir, 'bin'), { recursive: true });
  await fs.mkdir(path.join(sourceDir, 'mcp-server', 'dist'), { recursive: true });
  await fs.mkdir(path.join(sourceDir, 'skills', 'design-orchestrator'), { recursive: true });
  await fs.mkdir(path.join(sourceDir, 'assets'), { recursive: true });

  await Promise.all([
    fs.writeFile(
      path.join(sourceDir, 'plugin.json'),
      JSON.stringify({ name: 'antielement-design', version }),
      'utf8',
    ),
    fs.writeFile(path.join(sourceDir, 'bin', 'start-mcp.sh'), '#!/usr/bin/env bash\necho ok\n', 'utf8'),
    fs.writeFile(path.join(sourceDir, 'bin', 'start-mcp.cmd'), '@echo off\r\necho ok\r\n', 'utf8'),
    fs.writeFile(path.join(sourceDir, 'mcp-server', 'dist', 'index.mjs'), '// stub\n', 'utf8'),
    fs.writeFile(path.join(sourceDir, 'mcp-server', 'dist', 'studio-pane.html'), '<html></html>\n', 'utf8'),
    fs.writeFile(
      path.join(sourceDir, 'skills', 'design-orchestrator', 'SKILL.md'),
      '---\nname: design-orchestrator\ndescription: test\n---\n',
      'utf8',
    ),
    fs.writeFile(path.join(sourceDir, 'assets', 'logo.svg'), '<svg></svg>', 'utf8'),
  ]);

  return sourceDir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('codexPlugin', () => {
  it('parses ~/.codex/config.toml plugin and marketplace sections cleanly', () => {
    const enabledToml = `
model = "gpt-6.3-astra"

[marketplaces.antielement-design]
source_type = "local"
source = "/Users/dev/.antielement-design/codex-marketplace" # comment

[plugins."antielement-design@antielement-design"]
enabled = true
`;
    expect(parseCodexConfigToml(enabledToml)).toEqual({
      pluginEntryFound: true,
      pluginEnabled: true,
      marketplaceFound: true,
      marketplaceSource: '/Users/dev/.antielement-design/codex-marketplace',
    });

    const disabledToml = `
[plugins.'antielement-design@antielement-design']
enabled = false
`;
    expect(parseCodexConfigToml(disabledToml)).toEqual({
      pluginEntryFound: true,
      pluginEnabled: false,
      marketplaceFound: false,
      marketplaceSource: null,
    });
  });

  it('builds valid Codex plugin manifest, marketplace catalog, and cross-platform .mcp.json', () => {
    const marketplace = buildCodexMarketplaceManifest();
    expect(marketplace.name).toBe(CODEX_MARKETPLACE_NAME);
    expect(marketplace.interface).toMatchObject({ displayName: 'vibit' });

    const manifest = buildCodexPluginManifest('0.1.6') as Record<string, unknown>;
    expect(manifest.name).toBe(CODEX_PLUGIN_NAME);
    expect(manifest.version).toBe('0.1.6');
    expect(manifest.skills).toBe('./skills/');
    expect(manifest.mcpServers).toBe('./.mcp.json');
    expect(String(manifest.description)).toContain('@vibit');
    expect(manifest.interface).toMatchObject({
      displayName: 'vibit',
      logo: './assets/logo.svg',
      composerIcon: './assets/logo.svg',
    });

    const macMcp = buildCodexMcpConfig('/Users/dev/.antielement-design/runtime', 'darwin') as {
      mcpServers: { studio: { command: string; args: string[]; env_vars: string[] } };
    };
    expect(macMcp.mcpServers.studio.command).toBe('/bin/bash');
    expect(macMcp.mcpServers.studio.args).toEqual([
      '/Users/dev/.antielement-design/runtime/bin/start-mcp.sh',
      '--client',
      'codex',
    ]);
    expect(macMcp.mcpServers.studio.env_vars).toContain('HOME');
    expect(macMcp.mcpServers.studio.env_vars).toContain('PATH');
    expect(macMcp.mcpServers.studio.env_vars).toContain('VIBIT_HOME');
    expect(macMcp.mcpServers.studio.env_vars).toContain('ANTIELEMENT_HOME');

    const winMcp = buildCodexMcpConfig('C:\\Users\\Dev\\.antielement-design\\runtime', 'win32') as {
      mcpServers: { studio: { command: string; args: string[]; env_vars: string[] } };
    };
    expect(winMcp.mcpServers.studio.command).toBe('cmd.exe');
    expect(winMcp.mcpServers.studio.args).toEqual([
      '/d',
      '/c',
      'C:\\Users\\Dev\\.antielement-design\\runtime\\bin\\start-mcp.cmd',
      '--client',
      'codex',
    ]);
    expect(winMcp.mcpServers.studio.env_vars).toContain('USERPROFILE');
    expect(winMcp.mcpServers.studio.env_vars).toContain('VIBIT_HOME');
  });

  it('stages shared runtime + Codex marketplace, installs via CLI, probes offline states, and uninstalls', async () => {
    const tmp = await makeTempDir('ae-codex-test-');
    const userHome = path.join(tmp, 'home');
    const aeHome = path.join(userHome, '.antielement-design');
    const codexHome = path.join(userHome, '.codex');
    await fs.mkdir(codexHome, { recursive: true });
    const sourceDir = await createFakePluginSource(tmp, '0.1.6');

    const commandsRun: string[][] = [];
    const fakeExec = async (_file: string, args: string[]) => {
      commandsRun.push(args);
      if (args[0] === 'plugin' && args[1] === 'add') {
        const cacheDir = path.join(
          codexHome,
          'plugins',
          'cache',
          CODEX_MARKETPLACE_NAME,
          CODEX_PLUGIN_NAME,
          '0.1.6',
        );
        const stagedPlugin = path.join(aeHome, 'codex-marketplace', 'plugins', CODEX_PLUGIN_NAME);
        await fs.cp(stagedPlugin, cacheDir, { recursive: true });
        await fs.writeFile(
          path.join(codexHome, 'config.toml'),
          `[marketplaces.${CODEX_MARKETPLACE_NAME}]\nsource_type = "local"\nsource = "${path.join(aeHome, 'codex-marketplace')}"\n\n[plugins."${CODEX_PLUGIN_ID}"]\nenabled = true\n`,
          'utf8',
        );
      } else if (args[0] === 'plugin' && args[1] === 'remove') {
        await fs.rm(path.join(codexHome, 'plugins', 'cache', CODEX_MARKETPLACE_NAME), {
          recursive: true,
          force: true,
        });
        await fs.writeFile(path.join(codexHome, 'config.toml'), '', 'utf8');
      }
      return { stdout: '{}', stderr: '' };
    };

    // Before install -> not-installed
    const before = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.1.6',
      mcpLastSeenAt: null,
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(before.state).toBe('not-installed');
    expect(before.pluginInstalled).toBe(false);

    // Install via mocked Codex CLI
    const installRes = await installCodexPlugin({
      sourcePath: sourceDir,
      version: '0.1.6',
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
      cliPathOverride: '/usr/local/bin/codex',
      execFileFn: fakeExec,
    });
    expect(installRes.ok).toBe(true);
    expect(installRes.mode).toBe('codex-cli');
    expect(commandsRun.some((a) => a[0] === 'plugin' && a[1] === 'marketplace' && a[2] === 'add')).toBe(true);
    expect(commandsRun.some((a) => a[0] === 'plugin' && a[1] === 'add' && a[2] === CODEX_PLUGIN_ID)).toBe(true);

    // Installed without heartbeat -> configured (ready)
    const configured = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.1.6',
      mcpLastSeenAt: null,
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(configured.state).toBe('configured');
    expect(configured.pluginInstalled).toBe(true);
    expect(configured.pluginInstalledVersion).toBe('0.1.6');
    expect(configured.pluginOutdated).toBe(false);

    // Bundled version bump -> outdated detected
    const outdated = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.2.0',
      mcpLastSeenAt: null,
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(outdated.pluginOutdated).toBe(true);

    // Live heartbeat -> connected
    const connected = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.1.6',
      mcpLastSeenAt: new Date().toISOString(),
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(connected.state).toBe('connected');
    expect(connected.mcpConnected).toBe(true);

    // Disabled in config.toml -> disabled
    await fs.writeFile(
      path.join(codexHome, 'config.toml'),
      `[plugins."${CODEX_PLUGIN_ID}"]\nenabled = false\n`,
      'utf8',
    );
    const disabled = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.1.6',
      mcpLastSeenAt: null,
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(disabled.state).toBe('disabled');
    expect(disabled.pluginDisabled).toBe(true);

    // Uninstall -> not-installed
    const uninstallRes = await uninstallCodexPlugin({
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
      cliPathOverride: '/usr/local/bin/codex',
      execFileFn: fakeExec,
    });
    expect(uninstallRes.ok).toBe(true);

    const afterUninstall = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.1.6',
      mcpLastSeenAt: null,
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(afterUninstall.state).toBe('not-installed');
  });

  it('stages shared runtime and marketplace even when Codex CLI is missing', async () => {
    const tmp = await makeTempDir('ae-codex-nocli-');
    const userHome = path.join(tmp, 'home');
    const aeHome = path.join(userHome, '.antielement-design');
    const sourceDir = await createFakePluginSource(tmp, '0.1.6');

    const { runtimeDir } = await syncSharedMcpRuntime({
      sourcePath: sourceDir,
      version: '0.1.6',
      antielementHome: aeHome,
    });
    const { marketplaceDir, pluginDir } = await stageCodexPluginMarketplace({
      sourcePath: sourceDir,
      version: '0.1.6',
      runtimeDir,
      antielementHome: aeHome,
    });

    const manifestRaw = await fs.readFile(path.join(pluginDir, '.codex-plugin', 'plugin.json'), 'utf8');
    const manifestJson = JSON.parse(manifestRaw) as { version: string; license: string };
    expect(manifestJson.version).toBe('0.1.6');
    expect(manifestJson.license).toBe('GPL-3.0-only');
    const marketRaw = await fs.readFile(
      path.join(marketplaceDir, '.agents', 'plugins', 'marketplace.json'),
      'utf8',
    );
    expect(JSON.parse(marketRaw).name).toBe(CODEX_MARKETPLACE_NAME);

    const res = await installCodexPlugin({
      sourcePath: sourceDir,
      version: '0.1.6',
      userHome,
      antielementHome: aeHome,
      cliPathOverride: null,
    });
    expect(res.ok).toBe(false);
    expect(res.mode).toBe('codex-marketplace-staged');
    expect(res.marketplacePath).toBe(marketplaceDir);
  });

  it('prepares local marketplace files for manual CLI copy and fails safely when uninstall CLI fails', async () => {
    const tmp = await makeTempDir('ae-codex-manual-uninstall-');
    const userHome = path.join(tmp, 'home');
    const codexHome = path.join(userHome, '.codex');
    const aeHome = path.join(userHome, '.antielement-design');
    const sourceDir = await createFakePluginSource(tmp, '0.1.6');

    // P2 #4: prepareCodexMarketplaceFiles stages runtime + marketplace on a clean machine.
    const prepared = await prepareCodexMarketplaceFiles({
      sourcePath: sourceDir,
      version: '0.1.6',
      antielementHome: aeHome,
    });
    const stagedMarketJson = path.join(
      prepared.marketplaceDir,
      '.agents',
      'plugins',
      'marketplace.json',
    );
    await expect(fs.stat(stagedMarketJson)).resolves.toBeDefined();

    // Simulate an installed plugin in ~/.codex
    const cacheDir = path.join(
      codexHome,
      'plugins',
      'cache',
      CODEX_MARKETPLACE_NAME,
      CODEX_PLUGIN_NAME,
      '0.1.6',
      '.codex-plugin',
    );
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(
      path.join(cacheDir, 'plugin.json'),
      JSON.stringify({ name: CODEX_PLUGIN_NAME, version: '0.1.6' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(codexHome, 'config.toml'),
      `[plugins."${CODEX_PLUGIN_ID}"]\nenabled = true\n`,
      'utf8',
    );

    // P2 #2: When CLI remove fails and plugin remains installed, return ok:false and preserve marketplace!
    const failingExec = async () => {
      const err = new Error('codex plugin remove exited with code 1') as Error & { stderr?: string };
      err.stderr = 'Permission denied removing plugin';
      throw err;
    };
    const uninstallRes = await uninstallCodexPlugin({
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
      cliPathOverride: '/usr/local/bin/codex',
      execFileFn: failingExec,
    });
    expect(uninstallRes.ok).toBe(false);
    expect(uninstallRes.error).toContain('Permission denied');
    // Marketplace directory must NOT be deleted when uninstall failed.
    await expect(fs.stat(stagedMarketJson)).resolves.toBeDefined();

    // P2 #2 (marketplace remove failure): plugin remove succeeds, but marketplace remove fails ->
    // MUST return ok: false and preserve local marketplace directory!
    const partialUninstallExec = async (_file: string, args: string[]) => {
      if (args[0] === 'plugin' && args[1] === 'remove') {
        await fs.rm(path.join(codexHome, 'plugins', 'cache', CODEX_MARKETPLACE_NAME), {
          recursive: true,
          force: true,
        });
        await fs.writeFile(path.join(codexHome, 'config.toml'), '', 'utf8');
        return { stdout: '{}', stderr: '' };
      }
      if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'remove') {
        const err = new Error('marketplace remove failed') as Error & { stderr?: string };
        err.stderr = 'Marketplace locked by Codex';
        throw err;
      }
      return { stdout: '{}', stderr: '' };
    };
    const partialRes = await uninstallCodexPlugin({
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
      cliPathOverride: '/usr/local/bin/codex',
      execFileFn: partialUninstallExec,
    });
    expect(partialRes.ok).toBe(false);
    expect(partialRes.error).toContain('Marketplace locked');
    await expect(fs.stat(stagedMarketJson)).resolves.toBeDefined();
  });

  it('rolls back existing Codex plugin cache and config.toml when an upgrade install fails', async () => {
    const tmp = await makeTempDir('ae-codex-upgrade-rollback-');
    const userHome = path.join(tmp, 'home');
    const codexHome = path.join(userHome, '.codex');
    const aeHome = path.join(userHome, '.antielement-design');
    const sourceDirOld = await createFakePluginSource(path.join(tmp, 'v015'), '0.1.5');
    const sourceDir = await createFakePluginSource(path.join(tmp, 'v016'), '0.1.6');

    // Seed a complete valid v0.1.5 installation (shared runtime + cached plugin + config.toml).
    await syncSharedMcpRuntime({
      sourcePath: sourceDirOld,
      version: '0.1.5',
      antielementHome: aeHome,
    });
    const oldVersionRoot = path.join(
      codexHome,
      'plugins',
      'cache',
      CODEX_MARKETPLACE_NAME,
      CODEX_PLUGIN_NAME,
      '0.1.5',
    );
    await fs.mkdir(path.join(oldVersionRoot, '.codex-plugin'), { recursive: true });
    await fs.mkdir(path.join(oldVersionRoot, 'skills', 'design-orchestrator'), { recursive: true });
    await fs.writeFile(
      path.join(oldVersionRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify({ name: CODEX_PLUGIN_NAME, version: '0.1.5' }),
      'utf8',
    );
    await fs.writeFile(path.join(oldVersionRoot, '.mcp.json'), JSON.stringify({ mcpServers: {} }), 'utf8');
    await fs.writeFile(
      path.join(oldVersionRoot, 'skills', 'design-orchestrator', 'SKILL.md'),
      '# v0.1.5 skill\n',
      'utf8',
    );
    const originalConfig = `[plugins."${CODEX_PLUGIN_ID}"]\nenabled = true\n`;
    await fs.writeFile(path.join(codexHome, 'config.toml'), originalConfig, 'utf8');

    const beforeUpgrade = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.1.6',
      mcpLastSeenAt: null,
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(beforeUpgrade.state).toBe('configured');
    expect(beforeUpgrade.pluginInstalledVersion).toBe('0.1.5');

    // Simulate CLI removing v0.1.5 successfully, then failing during `plugin add` for v0.1.6.
    const failingUpgradeExec = async (_file: string, args: string[]) => {
      if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
        return { stdout: '{}', stderr: '' };
      }
      if (args[0] === 'plugin' && args[1] === 'remove') {
        await fs.rm(
          path.join(codexHome, 'plugins', 'cache', CODEX_MARKETPLACE_NAME, CODEX_PLUGIN_NAME),
          { recursive: true, force: true },
        );
        await fs.writeFile(path.join(codexHome, 'config.toml'), '', 'utf8');
        return { stdout: '{}', stderr: '' };
      }
      if (args[0] === 'plugin' && args[1] === 'add') {
        const err = new Error('install failed') as Error & { stderr?: string };
        err.stderr = 'Simulated install failure';
        throw err;
      }
      return { stdout: '{}', stderr: '' };
    };

    await expect(
      installCodexPlugin({
        sourcePath: sourceDir,
        version: '0.1.6',
        userHome,
        antielementHome: aeHome,
        env: { CODEX_HOME: codexHome, PATH: '' },
        cliPathOverride: '/usr/local/bin/codex',
        execFileFn: failingUpgradeExec,
      }),
    ).rejects.toThrow();

    // Probe must confirm the prior v0.1.5 installation was restored intact (NOT lost to not-installed).
    const afterFailedUpgrade = await probeCodexStatus({
      pluginSourcePath: sourceDir,
      pluginBundledVersion: '0.1.6',
      mcpLastSeenAt: null,
      userHome,
      antielementHome: aeHome,
      env: { CODEX_HOME: codexHome, PATH: '' },
    });
    expect(afterFailedUpgrade.state).toBe('configured');
    expect(afterFailedUpgrade.pluginInstalled).toBe(true);
    expect(afterFailedUpgrade.pluginInstalledVersion).toBe('0.1.5');
    expect(await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8')).toBe(originalConfig);
  });
});
