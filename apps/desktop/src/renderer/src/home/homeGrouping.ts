import type { LinkedWorkspaceEntry, ProjectManifest } from '@antielement/shared';
import type { Translator } from '@antielement/shared/i18n';
import type { DesktopMessages } from '../i18n';
import {
  EXTENDED_ARTIFACT_KINDS,
  normalizeArtifactKind,
  type ExtendedArtifactKind,
  type PolymorphicArtifactMeta,
} from '../workbenches/types';

export type HomeLayoutView = 'grid' | 'list';
export type HomeGroupMode = 'project' | 'flat';
export type HomeTypeFilter = 'any' | ExtendedArtifactKind;
export type HomeSortBy = 'updated' | 'name';

export interface HomeArtifactEntry {
  project: ProjectManifest;
  artifact: PolymorphicArtifactMeta;
}

export interface HomeFilterState {
  typeFilter: HomeTypeFilter;
  searchQuery: string;
  sortBy: HomeSortBy;
  pinnedOnly: boolean;
  showArchived: boolean;
}

export interface ProjectGroupSection {
  project: ProjectManifest;
  entries: HomeArtifactEntry[];
  activeCount: number;
  archivedCount: number;
  latestUpdatedAt: string;
}

export const HOME_TYPE_FILTER_ORDER: readonly HomeTypeFilter[] = [
  'any',
  ...EXTENDED_ARTIFACT_KINDS,
] as const;

function matchesNonTypeCriteria(
  project: ProjectManifest,
  artifact: PolymorphicArtifactMeta,
  opts: { searchQuery: string; pinnedOnly: boolean; showArchived: boolean },
): boolean {
  if (!opts.showArchived && artifact.archived) {
    return false;
  }
  if (opts.pinnedOnly && !artifact.pinned) {
    return false;
  }
  const query = opts.searchQuery.trim().toLowerCase();
  if (query) {
    const hay = `${artifact.title} ${artifact.id} ${project.name} ${artifact.description ?? ''}`.toLowerCase();
    if (!hay.includes(query)) {
      return false;
    }
  }
  return true;
}

export function computeTypeFilterCounts(
  projects: ProjectManifest[],
  opts: { searchQuery: string; pinnedOnly: boolean; showArchived: boolean },
): Record<HomeTypeFilter, number> {
  const counts: Record<HomeTypeFilter, number> = {
    any: 0,
    design: 0,
    'design-system': 0,
    icon: 0,
    font: 0,
    palette: 0,
    logo: 0,
    motion: 0,
  };

  for (const project of projects) {
    for (const rawArtifact of project.artifacts) {
      const artifact = rawArtifact as PolymorphicArtifactMeta;
      if (!matchesNonTypeCriteria(project, artifact, opts)) {
        continue;
      }
      const kind = normalizeArtifactKind(artifact.kind);
      counts.any += 1;
      counts[kind] += 1;
    }
  }

  return counts;
}

export function sortHomeEntries(
  entries: HomeArtifactEntry[],
  sortBy: HomeSortBy,
): HomeArtifactEntry[] {
  return [...entries].sort((a, b) => {
    if (sortBy === 'name') {
      return a.artifact.title.localeCompare(b.artifact.title);
    }
    return b.artifact.updatedAt.localeCompare(a.artifact.updatedAt);
  });
}

export function filterAndSortHomeEntries(
  projects: ProjectManifest[],
  filter: HomeFilterState,
): HomeArtifactEntry[] {
  const matching: HomeArtifactEntry[] = [];
  for (const project of projects) {
    for (const rawArtifact of project.artifacts) {
      const artifact = rawArtifact as PolymorphicArtifactMeta;
      if (!matchesNonTypeCriteria(project, artifact, filter)) {
        continue;
      }
      const kind = normalizeArtifactKind(artifact.kind);
      if (filter.typeFilter !== 'any' && kind !== filter.typeFilter) {
        continue;
      }
      matching.push({ project, artifact });
    }
  }
  return sortHomeEntries(matching, filter.sortBy);
}

export function groupHomeEntriesByProject(
  projects: ProjectManifest[],
  filter: HomeFilterState,
): ProjectGroupSection[] {
  const query = filter.searchQuery.trim().toLowerCase();
  const hasNarrowingFilter =
    filter.typeFilter !== 'any' || filter.pinnedOnly || query.length > 0;

  const sections: ProjectGroupSection[] = [];

  for (const project of projects) {
    let activeCount = 0;
    let archivedCount = 0;
    const rawMatching: HomeArtifactEntry[] = [];

    for (const rawArtifact of project.artifacts) {
      const artifact = rawArtifact as PolymorphicArtifactMeta;
      if (artifact.archived) {
        archivedCount += 1;
      } else {
        activeCount += 1;
      }

      if (!matchesNonTypeCriteria(project, artifact, filter)) {
        continue;
      }
      const kind = normalizeArtifactKind(artifact.kind);
      if (filter.typeFilter !== 'any' && kind !== filter.typeFilter) {
        continue;
      }
      rawMatching.push({ project, artifact });
    }

    const projectMatchesNameQuery =
      query.length > 0 &&
      filter.typeFilter === 'any' &&
      !filter.pinnedOnly &&
      project.name.toLowerCase().includes(query);

    if (hasNarrowingFilter && rawMatching.length === 0 && !projectMatchesNameQuery) {
      continue;
    }

    const entries = sortHomeEntries(rawMatching, filter.sortBy);
    let latestUpdatedAt = project.updatedAt || project.createdAt || '';
    for (const entry of entries) {
      if (entry.artifact.updatedAt > latestUpdatedAt) {
        latestUpdatedAt = entry.artifact.updatedAt;
      }
    }

    sections.push({
      project,
      entries,
      activeCount,
      archivedCount,
      latestUpdatedAt,
    });
  }

  return sections.sort((a, b) => {
    if (filter.sortBy === 'name') {
      return a.project.name.localeCompare(b.project.name);
    }
    return b.latestUpdatedAt.localeCompare(a.latestUpdatedAt);
  });
}

export function getProjectLinkedWorkspaces(project: ProjectManifest): LinkedWorkspaceEntry[] {
  if (project.workspaces && project.workspaces.length > 0) {
    return project.workspaces;
  }
  if (project.workspacePath) {
    return [
      {
        path: project.workspacePath,
        ...(project.gitCommonDir ? { gitCommonDir: project.gitCommonDir } : {}),
        ...(project.gitRepoRoot ? { gitRepoRoot: project.gitRepoRoot } : {}),
      },
    ];
  }
  return [];
}

export function formatCompactWorkspacePath(rawPath: string): string {
  const normalized = rawPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) {
    return normalized;
  }
  return `…/${parts.slice(-2).join('/')}`;
}

export function formatRelativeTime(iso: string, t: Translator<DesktopMessages>): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (Number.isNaN(diffSec) || diffSec < 60) {
    return t('home.timeJustNow');
  }
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    return t('home.timeMinutesAgo', { count: mins });
  }
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) {
    return t('home.timeHoursAgo', { count: hrs });
  }
  const days = Math.floor(hrs / 24);
  return t('home.timeDaysAgo', { count: days });
}

export function getDefaultStarterTitle(
  kind: ExtendedArtifactKind,
  t: Translator<DesktopMessages>,
): string {
  switch (kind) {
    case 'design':
      return t('home.defaultArtifactTitle');
    case 'design-system':
      return t('home.defaultDsTitle');
    case 'icon':
      return t('home.defaultIconTitle');
    case 'font':
      return t('home.defaultFontTitle');
    case 'palette':
      return t('home.defaultPaletteTitle');
    case 'logo':
      return t('home.defaultLogoTitle');
    case 'motion':
      return t('home.defaultMotionTitle');
  }
}

export function getNewArtifactPlaceholder(
  kind: ExtendedArtifactKind,
  t: Translator<DesktopMessages>,
): string {
  switch (kind) {
    case 'design':
      return t('home.newArtifactPlaceholder');
    case 'design-system':
      return t('home.newDsPlaceholder');
    case 'icon':
      return t('home.newIconPlaceholder');
    case 'font':
      return t('home.newFontPlaceholder');
    case 'palette':
      return t('home.newPalettePlaceholder');
    case 'logo':
      return t('home.newLogoPlaceholder');
    case 'motion':
      return t('home.newMotionPlaceholder');
  }
}
