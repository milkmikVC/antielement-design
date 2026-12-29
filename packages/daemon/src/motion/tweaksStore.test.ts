import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractEditModeDefaults,
  getArtifactHtmlPath,
  getArtifactTweaksPath,
  getArtifactVendorDir,
} from '@antielement/shared';
import {
  createProject,
  getArtifact,
  patchArtifactEditMode,
  upsertArtifact,
  upsertArtifactPayload,
} from '../store.js';
import { TweakConflictError } from './tweaksStore.js';

const tempDirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-tweaks-store-'));
  tempDirs.push(dir);
  return dir;
}

function buildDesignHtml(editMode: Record<string, unknown>, extraBody = '<p>Card</p>'): string {
  return `<!doctype html>
<html>
<head><title>Motion Card</title></head>
<body>
  <section data-ae-frame="main" data-title="Main" data-width="1440" data-height="900">
    ${extraBody}
  </section>
  <script>
    const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/${JSON.stringify(editMode)}/*EDITMODE-END*/;
  </script>
</body>
</html>`;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('tweaksStore 3-layer persistence & 409 conflict checks', () => {
  it('persists 160 -> 240 -> 200 -> Reset => 200 across tweaks.json and index.html', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-motion', name: 'Motion Project' }, homeDir);

    // 1. Agent creates artifact with duration: 160, radius: 8, legacyFlag: true
    const created = await upsertArtifact(
      'proj-motion',
      'proto-1',
      {
        title: 'Menu Prototype',
        html: buildDesignHtml({ duration: 160, radius: 8, legacyFlag: true }),
      },
      homeDir,
    );
    expect(created.tweakState).toMatchObject({
      schemaVersion: 1,
      designDefaults: { duration: 160, radius: 8, legacyFlag: true },
      userOverrides: {},
      effectiveValues: { duration: 160, radius: 8, legacyFlag: true },
    });

    // 2. User adjusts duration -> 240 and legacyFlag -> false in Tweaks panel
    const userPatched = await patchArtifactEditMode(
      'proj-motion',
      'proto-1',
      {
        op: 'set',
        edits: { duration: 240, legacyFlag: false },
      },
      homeDir,
    );
    expect(userPatched.tweakState.designDefaults).toEqual({
      duration: 160,
      radius: 8,
      legacyFlag: true,
    });
    expect(userPatched.tweakState.userOverrides).toEqual({
      duration: 240,
      legacyFlag: false,
    });
    expect(userPatched.merged).toEqual({
      duration: 240,
      radius: 8,
      legacyFlag: false,
    });

    // Standalone index.html on disk holds effectiveValues directly
    const htmlAfterTweak = await fs.readFile(
      getArtifactHtmlPath('proj-motion', 'proto-1', homeDir),
      'utf8',
    );
    expect(extractEditModeDefaults(htmlAfterTweak)).toEqual({
      duration: 240,
      radius: 8,
      legacyFlag: false,
    });

    // 3. Agent redesigns: updates default duration -> 200, radius -> 12, and deletes legacyFlag
    const agentUpdated = await upsertArtifact(
      'proj-motion',
      'proto-1',
      {
        html: buildDesignHtml({ duration: 200, radius: 12 }, '<p>Updated Card</p>'),
      },
      homeDir,
    );
    expect(agentUpdated.tweakState).toMatchObject({
      designDefaults: { duration: 200, radius: 12 },
      userOverrides: { duration: 240 },
      effectiveValues: { duration: 240, radius: 12 },
    });

    const htmlAfterAgent = await fs.readFile(
      getArtifactHtmlPath('proj-motion', 'proto-1', homeDir),
      'utf8',
    );
    expect(extractEditModeDefaults(htmlAfterAgent)).toEqual({ duration: 240, radius: 12 });

    const tweaksOnDisk = JSON.parse(
      await fs.readFile(getArtifactTweaksPath('proj-motion', 'proto-1', homeDir), 'utf8'),
    );
    expect(tweaksOnDisk).toMatchObject({
      schemaVersion: 1,
      designDefaults: { duration: 200, radius: 12 },
      userOverrides: { duration: 240 },
    });

    // 4. User resets duration -> must revert to latest designDefault (200), NOT 160!
    const afterReset = await patchArtifactEditMode(
      'proj-motion',
      'proto-1',
      {
        op: 'reset',
        keys: ['duration'],
      },
      homeDir,
    );
    expect(afterReset.tweakState.userOverrides).toEqual({});
    expect(afterReset.merged).toEqual({ duration: 200, radius: 12 });

    const htmlAfterReset = await fs.readFile(
      getArtifactHtmlPath('proj-motion', 'proto-1', homeDir),
      'utf8',
    );
    expect(extractEditModeDefaults(htmlAfterReset)).toEqual({ duration: 200, radius: 12 });
  });

  it('preserves original designDefaults when Agent re-submits getArtifact HTML effectiveValues verbatim', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-verbatim', name: 'Verbatim Project' }, homeDir);

    await upsertArtifact(
      'proj-verbatim',
      'card-v1',
      { html: buildDesignHtml({ duration: 160, radius: 8 }) },
      homeDir,
    );
    await patchArtifactEditMode(
      'proj-verbatim',
      'card-v1',
      { op: 'set', edits: { duration: 240 } },
      homeDir,
    );

    // Agent reads getArtifact (sees duration: 240 in HTML), edits DOM + radius -> 14, leaves duration: 240 as-is
    const detail = await getArtifact('proj-verbatim', 'card-v1', homeDir);
    expect(extractEditModeDefaults(detail.html)).toEqual({ duration: 240, radius: 8 });

    await upsertArtifact(
      'proj-verbatim',
      'card-v1',
      { html: buildDesignHtml({ duration: 240, radius: 14 }, '<p>DOM tweaked</p>') },
      homeDir,
    );

    const afterAgent = await getArtifact('proj-verbatim', 'card-v1', homeDir);
    expect(afterAgent.tweakState).toMatchObject({
      designDefaults: { duration: 160, radius: 14 },
      userOverrides: { duration: 240 },
      effectiveValues: { duration: 240, radius: 14 },
    });

    const resetAll = await patchArtifactEditMode(
      'proj-verbatim',
      'card-v1',
      { op: 'reset-all' } as unknown as { op: 'reset' },
      homeDir,
    );
    expect(resetAll.merged).toEqual({ duration: 160, radius: 14 });
  });

  it('seamlessly migrates legacy HTML artifacts without tweaks.json on read and first write', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-legacy', name: 'Legacy Project' }, homeDir);

    await upsertArtifact(
      'proj-legacy',
      'legacy-art',
      { html: buildDesignHtml({ duration: 180, easing: 'ease-out' }) },
      homeDir,
    );

    // Simulate a pre-v2 legacy artifact by deleting tweaks.json from disk
    const tweaksPath = getArtifactTweaksPath('proj-legacy', 'legacy-art', homeDir);
    await fs.rm(tweaksPath, { force: true });

    const migratedRead = await getArtifact('proj-legacy', 'legacy-art', homeDir);
    expect(migratedRead.tweakState).toMatchObject({
      schemaVersion: 1,
      designDefaults: { duration: 180, easing: 'ease-out' },
      userOverrides: {},
      effectiveValues: { duration: 180, easing: 'ease-out' },
    });

    const patched = await patchArtifactEditMode(
      'proj-legacy',
      'legacy-art',
      { op: 'set', edits: { duration: 260 } },
      homeDir,
    );
    expect(patched.tweakState).toMatchObject({
      designDefaults: { duration: 180, easing: 'ease-out' },
      userOverrides: { duration: 260 },
      effectiveValues: { duration: 260, easing: 'ease-out' },
    });

    const persisted = JSON.parse(await fs.readFile(tweaksPath, 'utf8'));
    expect(persisted.designDefaults).toEqual({ duration: 180, easing: 'ease-out' });
    expect(persisted.userOverrides).toEqual({ duration: 260 });
  });

  it('auto-merges disjoint concurrent tweaks and throws 409 TweakConflictError on same-key or deleted-key conflicts', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-conflict', name: 'Conflict Project' }, homeDir);

    await upsertArtifact(
      'proj-conflict',
      'anim-board',
      { html: buildDesignHtml({ duration: 160, stagger: 40, obsolete: 'v1' }) },
      homeDir,
    );

    // Client loads artifact snapshot at T0
    const clientSnap = await getArtifact('proj-conflict', 'anim-board', homeDir);
    const baseUpdatedAt = clientSnap.meta.updatedAt;
    const baseDesignDefaults = clientSnap.tweakState!.designDefaults;
    const baseUserOverrides = clientSnap.tweakState!.userOverrides;

    // Wait 5ms so disk updatedAt strictly advances when Agent updates duration -> 200 and removes obsolete
    await new Promise((r) => setTimeout(r, 5));
    await upsertArtifact(
      'proj-conflict',
      'anim-board',
      { html: buildDesignHtml({ duration: 200, stagger: 40 }) },
      homeDir,
    );

    // 1. Disjoint key `stagger` (untouched by Agent) auto-merges cleanly!
    const mergedDisjoint = await patchArtifactEditMode(
      'proj-conflict',
      'anim-board',
      {
        op: 'set',
        edits: { stagger: 65 },
        baseUpdatedAt,
        baseDesignDefaults,
        baseUserOverrides,
      },
      homeDir,
    );
    expect(mergedDisjoint.merged).toEqual({ duration: 200, stagger: 65 });

    // 2. Same-key modification on `duration` (160 -> 200 on disk vs 240 locally) -> 409 TWEAK_CONFLICT
    let caughtSameKey: unknown;
    try {
      await patchArtifactEditMode(
        'proj-conflict',
        'anim-board',
        {
          op: 'set',
          edits: { duration: 240 },
          baseUpdatedAt,
          baseDesignDefaults,
          baseUserOverrides,
        },
        homeDir,
      );
    } catch (err) {
      caughtSameKey = err;
    }
    expect(caughtSameKey).toBeInstanceOf(TweakConflictError);
    const sameErr = caughtSameKey as TweakConflictError;
    expect(sameErr.statusCode).toBe(409);
    expect(sameErr.code).toBe('TWEAK_CONFLICT');
    expect(sameErr.payload.conflicts).toEqual([
      {
        key: 'duration',
        localValue: 240,
        remoteEffectiveValue: 200,
        remoteDesignDefault: 200,
        deleted: false,
      },
    ]);

    // 3. Deleted-key modification on `obsolete` -> 409 TWEAK_CONFLICT with deleted: true
    let caughtDeleted: unknown;
    try {
      await patchArtifactEditMode(
        'proj-conflict',
        'anim-board',
        {
          op: 'set',
          edits: { obsolete: 'v2' },
          baseUpdatedAt,
          baseDesignDefaults,
          baseUserOverrides,
        },
        homeDir,
      );
    } catch (err) {
      caughtDeleted = err;
    }
    expect(caughtDeleted).toBeInstanceOf(TweakConflictError);
    const delErr = caughtDeleted as TweakConflictError;
    expect(delErr.payload.conflicts).toEqual([
      {
        key: 'obsolete',
        localValue: 'v2',
        remoteEffectiveValue: undefined,
        remoteDesignDefault: undefined,
        deleted: true,
      },
    ]);
  });

  it('leaves non-HTML typed artifacts (palette/font/icon/logo) completely untouched', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-typed', name: 'Typed Project' }, homeDir);

    await upsertArtifactPayload(
      'proj-typed',
      'brand-palette',
      {
        kind: 'palette',
        title: 'Brand Palette',
        payload: { tokens: [] },
      },
      homeDir,
    );

    const detail = await getArtifact('proj-typed', 'brand-palette', homeDir);
    expect(detail.meta.kind).toBe('palette');
    expect(detail.tweakState).toBeUndefined();
    expect(detail.vendorLibs).toBeUndefined();

    await expect(
      fs.access(getArtifactTweaksPath('proj-typed', 'brand-palette', homeDir)),
    ).rejects.toThrow();
    await expect(
      fs.access(getArtifactVendorDir('proj-typed', 'brand-palette', homeDir)),
    ).rejects.toThrow();
  });

  it('partially persists non-conflicting fields (radius=18) on 409 mixed-field conflicts without resurrecting deleted keys', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-mixed', name: 'Mixed Conflict Project' }, homeDir);

    await upsertArtifact(
      'proj-mixed',
      'hero-card',
      { html: buildDesignHtml({ duration: 160, radius: 8, obsolete: 'v1' }) },
      homeDir,
    );

    const t0Snap = await getArtifact('proj-mixed', 'hero-card', homeDir);

    // Agent concurrently updates duration -> 360, keeps radius -> 8, and deletes obsolete
    await new Promise((r) => setTimeout(r, 5));
    await upsertArtifact(
      'proj-mixed',
      'hero-card',
      { html: buildDesignHtml({ duration: 360, radius: 8 }) },
      homeDir,
    );

    // User submits mixed batch { duration: 240, radius: 18, obsolete: 'v2' } against T0 snapshot
    let caught: unknown;
    try {
      await patchArtifactEditMode(
        'proj-mixed',
        'hero-card',
        {
          op: 'set',
          edits: { duration: 240, radius: 18, obsolete: 'v2' },
          baseUpdatedAt: t0Snap.meta.updatedAt,
          baseDesignDefaults: t0Snap.tweakState!.designDefaults,
          baseUserOverrides: t0Snap.tweakState!.userOverrides,
        },
        homeDir,
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(TweakConflictError);
    const conflictErr = caught as TweakConflictError;
    expect(conflictErr.appliedKeys).toEqual(['radius']);
    expect(conflictErr.tweakState).toMatchObject({
      designDefaults: { duration: 360, radius: 8 },
      userOverrides: { radius: 18 },
      effectiveValues: { duration: 360, radius: 18 },
    });
    expect(conflictErr.conflicts).toEqual([
      {
        key: 'duration',
        localValue: 240,
        remoteEffectiveValue: 360,
        remoteDesignDefault: 360,
        deleted: false,
      },
      {
        key: 'obsolete',
        localValue: 'v2',
        remoteEffectiveValue: undefined,
        remoteDesignDefault: undefined,
        deleted: true,
      },
    ]);

    // Case A (accept-remote): disk tweaks.json, index.html, and reopened getArtifact ALREADY preserve radius: 18 and duration: 360 (zero obsolete)!
    const htmlAfter409 = await fs.readFile(
      getArtifactHtmlPath('proj-mixed', 'hero-card', homeDir),
      'utf8',
    );
    expect(extractEditModeDefaults(htmlAfter409)).toEqual({ duration: 360, radius: 18 });
    const reopenedAcceptRemote = await getArtifact('proj-mixed', 'hero-card', homeDir);
    expect(reopenedAcceptRemote.tweakState).toMatchObject({
      designDefaults: { duration: 360, radius: 8 },
      userOverrides: { radius: 18 },
      effectiveValues: { duration: 360, radius: 18 },
    });

    // Case B (keep-local): resolving duration -> 240 against the 409 snapshot preserves BOTH duration: 240 AND radius: 18!
    const keptLocal = await patchArtifactEditMode(
      'proj-mixed',
      'hero-card',
      {
        op: 'set',
        edits: { duration: 240 },
        baseUpdatedAt: conflictErr.updatedAt,
        baseDesignDefaults: conflictErr.tweakState.designDefaults,
        baseUserOverrides: conflictErr.tweakState.userOverrides,
      },
      homeDir,
    );
    expect(keptLocal.tweakState).toMatchObject({
      designDefaults: { duration: 360, radius: 8 },
      userOverrides: { radius: 18, duration: 240 },
      effectiveValues: { duration: 240, radius: 18 },
    });

    const reopenedKeepLocal = await getArtifact('proj-mixed', 'hero-card', homeDir);
    expect(reopenedKeepLocal.tweakState).toMatchObject({
      designDefaults: { duration: 360, radius: 8 },
      userOverrides: { radius: 18, duration: 240 },
      effectiveValues: { duration: 240, radius: 18 },
    });
  });

  it('adopts new designDefaults when basic parameter types change (460 -> "slow") and persists incompatibleOverrides', async () => {
    const homeDir = await makeTempHome();
    await createProject({ id: 'proj-typechange', name: 'Type Change Project' }, homeDir);

    await upsertArtifact(
      'proj-typechange',
      'speed-card',
      { html: buildDesignHtml({ duration: 160, radius: 8 }) },
      homeDir,
    );
    await patchArtifactEditMode(
      'proj-typechange',
      'speed-card',
      { op: 'set', edits: { duration: 460 } },
      homeDir,
    );

    // Agent changes duration from number to string preset "slow"
    const updated = await upsertArtifact(
      'proj-typechange',
      'speed-card',
      { html: buildDesignHtml({ duration: 'slow', radius: 8 }) },
      homeDir,
    );
    expect(updated.tweakState).toMatchObject({
      designDefaults: { duration: 'slow', radius: 8 },
      userOverrides: {},
      incompatibleOverrides: { duration: 460 },
      effectiveValues: { duration: 'slow', radius: 8 },
    });

    const htmlOnDisk = await fs.readFile(
      getArtifactHtmlPath('proj-typechange', 'speed-card', homeDir),
      'utf8',
    );
    expect(extractEditModeDefaults(htmlOnDisk)).toEqual({ duration: 'slow', radius: 8 });

    const reopened = await getArtifact('proj-typechange', 'speed-card', homeDir);
    expect(reopened.tweakState?.incompatibleOverrides).toEqual({ duration: 460 });
    expect(reopened.tweakState?.effectiveValues).toEqual({ duration: 'slow', radius: 8 });

    // One-click dismiss clears incompatibleOverrides on disk
    const dismissed = await patchArtifactEditMode(
      'proj-typechange',
      'speed-card',
      { op: 'dismiss-incompatible', keys: ['duration'] },
      homeDir,
    );
    expect(dismissed.tweakState.incompatibleOverrides).toBeUndefined();

    const reopenedAfterDismiss = await getArtifact('proj-typechange', 'speed-card', homeDir);
    expect(reopenedAfterDismiss.tweakState?.incompatibleOverrides).toBeUndefined();
  });
});
