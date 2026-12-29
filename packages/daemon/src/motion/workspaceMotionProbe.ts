import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkspaceMotionProfile } from '@antielement/shared';

interface RawPackageJson {
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
  workspaces?: unknown;
}

const EXACT_TRACKED_PACKAGES = new Set([
  'motion',
  'framer-motion',
  'gsap',
  'three',
  'tailwindcss-animate',
  'tw-animate-css',
  'tailwindcss',
]);

function isTrackedMotionOrStylingPackage(pkgName: string): boolean {
  if (EXACT_TRACKED_PACKAGES.has(pkgName)) {
    return true;
  }
  if (
    pkgName === '@paper-design/shaders' ||
    pkgName.startsWith('@paper-design/shaders-') ||
    pkgName.startsWith('@paper-design/shaders/')
  ) {
    return true;
  }
  if (pkgName.startsWith('@tailwindcss/')) {
    return true;
  }
  if (pkgName.startsWith('@gsap/') || pkgName.startsWith('@react-three/')) {
    return true;
  }
  return false;
}

async function readPackageJsonIfPresent(pkgJsonPath: string): Promise<RawPackageJson | null> {
  try {
    const raw = await fs.readFile(pkgJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as RawPackageJson;
    }
    return null;
  } catch {
    return null;
  }
}

function collectTrackedDependencies(
  pkg: RawPackageJson,
  target: Record<string, string>,
): void {
  const sections = [
    pkg.optionalDependencies,
    pkg.peerDependencies,
    pkg.devDependencies,
    pkg.dependencies,
  ];
  for (const section of sections) {
    if (!section || typeof section !== 'object' || Array.isArray(section)) {
      continue;
    }
    for (const [name, ver] of Object.entries(section)) {
      if (typeof ver === 'string' && ver.trim() && isTrackedMotionOrStylingPackage(name)) {
        // Later sections (dependencies > devDependencies > peer > optional) win if duplicated,
        // while earlier workspace dirs retain precedence unless not yet recorded.
        if (!(name in target) || section === pkg.dependencies) {
          target[name] = ver.trim();
        }
      }
    }
  }
}

async function hasPnpmWorkspaceYaml(dir: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.join(dir, 'pnpm-workspace.yaml'));
    return stat.isFile();
  } catch {
    return false;
  }
}

async function collectMonorepoChildPackageJsons(rootDir: string): Promise<RawPackageJson[]> {
  const results: RawPackageJson[] = [];
  for (const bucket of ['apps', 'packages']) {
    const bucketDir = path.join(rootDir, bucket);
    const entries = await fs.readdir(bucketDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue;
      }
      const childPkg = await readPackageJsonIfPresent(
        path.join(bucketDir, entry.name, 'package.json'),
      );
      if (childPkg) {
        results.push(childPkg);
      }
    }
  }
  return results;
}

function computeRecommendedHandoffMode(flags: {
  hasMotion: boolean;
  hasFramerMotion: boolean;
  hasGsap: boolean;
  hasPaperShaders: boolean;
  hasThree: boolean;
}): WorkspaceMotionProfile['recommendedHandoffMode'] {
  const anyMotion = flags.hasMotion || flags.hasFramerMotion;
  if (anyMotion && flags.hasGsap) {
    return 'mixed';
  }
  if (anyMotion) {
    return 'native-motion';
  }
  if (flags.hasGsap) {
    return 'native-gsap';
  }
  if (flags.hasPaperShaders || flags.hasThree) {
    return 'mixed';
  }
  return 'css-only';
}

/**
 * Read-only scanner across linked workspace directories inspecting `package.json` manifests
 * for installed motion, shader, 3D, and Tailwind animation packages.
 */
export async function probeWorkspaceMotionProfile(
  workspaceDirs: readonly string[],
): Promise<WorkspaceMotionProfile> {
  const cleanDirs = workspaceDirs
    .map((d) => (typeof d === 'string' ? d.trim() : ''))
    .filter((d) => d.length > 0);

  const primaryWorkspacePath = cleanDirs[0] ?? null;
  if (cleanDirs.length === 0) {
    return {
      workspacePath: null,
      packageJsonFound: false,
      installedPackages: {},
      hasMotion: false,
      hasFramerMotion: false,
      hasGsap: false,
      hasPaperShaders: false,
      hasThree: false,
      hasCssAnimationPlugin: false,
      recommendedHandoffMode: 'css-only',
    };
  }

  let packageJsonFound = false;
  const installedPackages: Record<string, string> = {};

  for (const wsDir of cleanDirs) {
    const rootPkg = await readPackageJsonIfPresent(path.join(wsDir, 'package.json'));
    const isMonorepo = Boolean(rootPkg?.workspaces) || (await hasPnpmWorkspaceYaml(wsDir));
    if (rootPkg) {
      packageJsonFound = true;
      collectTrackedDependencies(rootPkg, installedPackages);
    }
    if (isMonorepo) {
      const children = await collectMonorepoChildPackageJsons(wsDir);
      for (const childPkg of children) {
        packageJsonFound = true;
        collectTrackedDependencies(childPkg, installedPackages);
      }
    }
  }

  const hasMotion = Boolean(installedPackages['motion']);
  const hasFramerMotion = Boolean(installedPackages['framer-motion']);
  const hasGsap = Boolean(installedPackages['gsap']);
  const hasPaperShaders = Object.keys(installedPackages).some(
    (name) =>
      name === '@paper-design/shaders' ||
      name.startsWith('@paper-design/shaders-') ||
      name.startsWith('@paper-design/shaders/'),
  );
  const hasThree = Boolean(installedPackages['three']);
  const hasCssAnimationPlugin = Boolean(
    installedPackages['tailwindcss-animate'] || installedPackages['tw-animate-css'],
  );

  return {
    workspacePath: primaryWorkspacePath,
    packageJsonFound,
    installedPackages,
    hasMotion,
    hasFramerMotion,
    hasGsap,
    hasPaperShaders,
    hasThree,
    hasCssAnimationPlugin,
    recommendedHandoffMode: computeRecommendedHandoffMode({
      hasMotion,
      hasFramerMotion,
      hasGsap,
      hasPaperShaders,
      hasThree,
    }),
  };
}
