import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createInitialMotionToolchainStatus,
  PRODUCER_REQUIRED_COMPANION_FILES,
  verifyProducerCompanionFiles,
} from './index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('@antielement/motion-engine scaffold', () => {
  it('verifies all 6 required @hyperframes/producer companion and worker files', async () => {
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
  });

  it('builds initial toolchain status under ~/.vibit/toolchains/motion (or custom homeDir)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-toolchain-home-'));
    tempDirs.push(dir);

    const status = createInitialMotionToolchainStatus(dir);
    expect(status.tierAReady).toBe(true);
    expect(status.tierBReady).toBe(false);
    expect(status.state).toBe('not-installed');
    expect(status.toolchainsDir).toBe(path.join(dir, 'toolchains', 'motion'));
  });
});
