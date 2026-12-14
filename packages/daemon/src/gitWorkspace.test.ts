import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  matchProjectForWorkspace,
  resolveEffectiveWorkspaceDir,
  resolveEffectiveWorkspaceDirs,
  resolveGitWorkspaceIdentity,
} from './gitWorkspace.js';
import { createProject, listProjects, updateProject } from './store.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd });
}

describe('Git worktree-aware workspace binding', () => {
  it('matches projects seamlessly across main repo, sibling Git worktrees, subdirectories, and deleted worktree fallback', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-git-wt-'));
    tempDirs.push(tmpRoot);

    const mainRepo = path.join(tmpRoot, 'my-app');
    const wtA = path.join(tmpRoot, 'wt-feature-a');
    const wtB = path.join(tmpRoot, 'wt-feature-b');
    const homeDir = path.join(tmpRoot, 'ae-home');

    await fs.mkdir(path.join(mainRepo, 'apps', 'web'), { recursive: true });
    await fs.writeFile(path.join(mainRepo, 'README.md'), '# test\n');
    await fs.writeFile(path.join(mainRepo, 'apps', 'web', 'index.css'), '/* css */\n');

    await git(mainRepo, ['init']);
    await git(mainRepo, ['config', 'user.email', 'test@example.com']);
    await git(mainRepo, ['config', 'user.name', 'Test']);
    await git(mainRepo, ['add', '.']);
    await git(mainRepo, ['commit', '-m', 'init']);
    await git(mainRepo, ['worktree', 'add', '-b', 'feat-a', wtA]);
    await git(mainRepo, ['worktree', 'add', '-b', 'feat-b', wtB]);

    // Resolve identity across main repo, worktree A, worktree B, and nested monorepo subfolder
    const idMain = await resolveGitWorkspaceIdentity(mainRepo);
    const idWtA = await resolveGitWorkspaceIdentity(wtA);
    const idWtBSub = await resolveGitWorkspaceIdentity(path.join(wtB, 'apps', 'web'));

    expect(idMain.isWorktree).toBe(false);
    expect(idWtA.isWorktree).toBe(true);
    expect(idWtBSub.isWorktree).toBe(true);
    expect(idWtA.gitCommonDir).toBe(idMain.gitCommonDir);
    expect(idWtBSub.gitCommonDir).toBe(idMain.gitCommonDir);
    expect(idWtA.gitRepoRoot).toBe(idMain.gitRepoRoot);

    // Bind project to worktree A -> persists gitCommonDir & gitRepoRoot automatically
    const created = await createProject(
      { id: 'my-app-design', name: 'My App', workspacePath: wtA },
      homeDir,
    );
    expect(created.gitCommonDir).toBe(idMain.gitCommonDir);
    expect(created.gitRepoRoot).toBe(idMain.gitRepoRoot);

    const projects = await listProjects(homeDir);

    // 1. Exact match from wtA
    expect(await matchProjectForWorkspace(projects, wtA)).toMatchObject({
      projectId: 'my-app-design',
      reason: 'exact',
    });

    // 2. Sibling worktree B (and monorepo subdir inside B) matches via git-worktree
    expect(await matchProjectForWorkspace(projects, wtB)).toMatchObject({
      projectId: 'my-app-design',
      reason: 'git-worktree',
    });
    expect(
      await matchProjectForWorkspace(projects, path.join(wtB, 'apps', 'web')),
    ).toMatchObject({
      projectId: 'my-app-design',
      reason: 'git-worktree',
    });

    // 3. Main repo matches via git-worktree
    expect(await matchProjectForWorkspace(projects, mainRepo)).toMatchObject({
      projectId: 'my-app-design',
      reason: 'git-worktree',
    });

    // 4. Legacy manifest without gitCommonDir stored still matches via lazy resolution
    const legacyProjects = projects.map((p) => ({
      ...p,
      gitCommonDir: undefined,
      gitRepoRoot: undefined,
    }));
    expect(await matchProjectForWorkspace(legacyProjects, wtB)).toMatchObject({
      projectId: 'my-app-design',
      reason: 'git-worktree',
    });

    // 5. After bound worktree A is removed, resolveEffectiveWorkspaceDir falls back to gitRepoRoot
    await git(mainRepo, ['worktree', 'remove', '--force', wtA]);
    const effective = await resolveEffectiveWorkspaceDir(created);
    expect(effective).toBe(idMain.gitRepoRoot);
  });

  it('supports linking multiple distinct repositories per project while deduplicating sibling worktrees', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-multi-repo-'));
    tempDirs.push(tmpRoot);

    const repoWeb = path.join(tmpRoot, 'repo-web');
    const repoWebWt = path.join(tmpRoot, 'repo-web-wt');
    const repoMobile = path.join(tmpRoot, 'repo-mobile');
    const homeDir = path.join(tmpRoot, 'ae-home');

    for (const repo of [repoWeb, repoMobile]) {
      await fs.mkdir(repo, { recursive: true });
      await fs.writeFile(path.join(repo, 'README.md'), `# ${path.basename(repo)}\n`);
      await git(repo, ['init']);
      await git(repo, ['config', 'user.email', 'test@example.com']);
      await git(repo, ['config', 'user.name', 'Test']);
      await git(repo, ['add', '.']);
      await git(repo, ['commit', '-m', 'init']);
    }
    await git(repoWeb, ['worktree', 'add', '-b', 'ui-branch', repoWebWt]);

    const created = await createProject(
      {
        id: 'multi-repo-proj',
        name: 'Multi Repo Project',
        workspacePaths: [repoWeb, repoMobile, repoWebWt],
      },
      homeDir,
    );

    // Sibling worktree of repoWeb is deduplicated via shared gitCommonDir, keeping 2 distinct repos
    expect(created.workspaces).toHaveLength(2);
    expect(created.workspacePath).toBe(repoWeb);

    const projects = await listProjects(homeDir);
    expect(await matchProjectForWorkspace(projects, repoWebWt)).toMatchObject({
      projectId: 'multi-repo-proj',
      reason: 'git-worktree',
    });
    expect(await matchProjectForWorkspace(projects, repoMobile)).toMatchObject({
      projectId: 'multi-repo-proj',
      reason: 'exact',
    });

    const dirs = await resolveEffectiveWorkspaceDirs(created);
    expect(dirs).toHaveLength(2);

    // Removing one repo keeps the remaining repo cleanly
    const updated = await updateProject(
      'multi-repo-proj',
      { workspacePaths: [repoMobile] },
      homeDir,
    );
    expect(updated.workspaces).toHaveLength(1);
    expect(updated.workspacePath).toBe(repoMobile);

    // #11 Adding another repo preserves gitCommonDir/gitRepoRoot for a previously-deleted worktree
    await updateProject('multi-repo-proj', { workspacePaths: [repoWebWt] }, homeDir);
    await git(repoWeb, ['worktree', 'remove', '--force', repoWebWt]);
    const afterAddOther = await updateProject(
      'multi-repo-proj',
      { workspacePaths: [repoWebWt, repoMobile] },
      homeDir,
    );
    expect(afterAddOther.workspaces).toHaveLength(2);
    expect(afterAddOther.workspaces?.[0]?.gitCommonDir).toBeDefined();
    expect(afterAddOther.workspaces?.[0]?.gitRepoRoot).toBeDefined();
    const afterList = await listProjects(homeDir);
    expect(await matchProjectForWorkspace(afterList, repoWeb)).toMatchObject({
      projectId: 'multi-repo-proj',
      reason: 'git-worktree',
    });
  });
});
