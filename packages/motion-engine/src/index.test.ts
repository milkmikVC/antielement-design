import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createInitialMotionToolchainStatus,
  createMotionEngineDriver,
  PRODUCER_REQUIRED_COMPANION_FILES,
  readHyperframesRuntimeIife,
  readHyperframesRuntimeIifeBuffer,
  resolveHyperframesRuntimeIifePath,
  resolveMotionEngineDir,
  resolveMotionWorkerEntryPath,
  verifyProducerCompanionFiles,
  verifyProducerCompanionFilesSync,
} from './index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('@antielement/motion-engine runtime assets & companion checks', () => {
  it('verifies all 6 required @hyperframes/producer companion and worker files on synthetic and real dist dirs', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-motion-engine-test-'));
    tempDirs.push(dir);

    const missingCheck = await verifyProducerCompanionFiles(dir);
    expect(missingCheck.ok).toBe(false);
    expect(missingCheck.missingFiles).toHaveLength(6);

    for (const fileName of PRODUCER_REQUIRED_COMPANION_FILES) {
      await fs.writeFile(path.join(dir, fileName), '// stub', 'utf8');
    }

    const completeCheck = await verifyProducerCompanionFiles(dir);
    expect(completeCheck.ok).toBe(true);
    expect(completeCheck.missingFiles).toEqual([]);
    expect(completeCheck.presentFiles).toHaveLength(6);

    // Real installed @hyperframes/producer/dist verification
    const realCheck = await verifyProducerCompanionFiles();
    expect(realCheck.ok).toBe(true);
    expect(realCheck.presentFiles).toHaveLength(6);
    expect(verifyProducerCompanionFilesSync().ok).toBe(true);
  });

  it('locates and reads hyperframe.runtime.iife.js for Daemon runtimeUrl hosting', async () => {
    const runtimePath = resolveHyperframesRuntimeIifePath();
    expect(path.basename(runtimePath)).toBe('hyperframe.runtime.iife.js');

    const [runtimeText, runtimeBuf] = await Promise.all([
      readHyperframesRuntimeIife(),
      readHyperframesRuntimeIifeBuffer(),
    ]);
    expect(runtimeText.length).toBeGreaterThan(100_000);
    expect(runtimeBuf.byteLength).toBeGreaterThan(100_000);
    expect(runtimeText).toContain('__hf');
  });

  it('builds initial toolchain status and driver rooted at ~/.vibit/toolchains/motion', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-toolchain-home-'));
    tempDirs.push(dir);

    const status = createInitialMotionToolchainStatus(dir);
    expect(status.tierAReady).toBe(true);
    expect(status.tierBReady).toBe(false);
    expect(status.state).toBe('not-installed');
    expect(status.toolchainsDir).toBe(path.join(dir, 'toolchains', 'motion'));

    const driver = createMotionEngineDriver({ homeDir: dir, allowSystemFallback: false });
    expect(driver.toolchain.getToolchainsDir()).toBe(path.join(dir, 'toolchains', 'motion'));
    expect(resolveMotionEngineDir()).toContain('motion-engine');
    expect(path.basename(resolveMotionWorkerEntryPath())).toBe('motionWorkerEntry.js');
  });
});
