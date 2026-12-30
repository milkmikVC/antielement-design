import { describe, expect, it } from 'vitest';
import type { ProjectManifest } from '@antielement/shared';
import {
  computeTypeFilterCounts,
  filterAndSortHomeEntries,
  formatCompactWorkspacePath,
  getProjectLinkedWorkspaces,
  groupHomeEntriesByProject,
} from './homeGrouping.js';

function makeProjectsFixture(): ProjectManifest[] {
  return [
    {
      id: 'checkout',
      name: 'Checkout Revamp',
      workspacePath: '/Users/dev/repos/storefront-web',
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-27T11:00:00.000Z',
      artifacts: [
        {
          id: 'flow',
          title: 'Checkout Flow',
          kind: 'design',
          pinned: true,
          createdAt: '2026-12-20T10:00:00.000Z',
          updatedAt: '2026-12-27T11:00:00.000Z',
        },
        {
          id: 'core-ds',
          title: 'Core Design System',
          kind: 'design-system',
          createdAt: '2026-12-20T10:00:00.000Z',
          updatedAt: '2026-12-26T09:00:00.000Z',
        },
        {
          id: 'icons',
          title: 'Commerce Icons',
          kind: 'icon' as unknown as 'design',
          createdAt: '2026-12-21T10:00:00.000Z',
          updatedAt: '2026-12-27T12:00:00.000Z',
        },
        {
          id: 'old-archived',
          title: 'Legacy Cart',
          kind: 'design',
          archived: true,
          createdAt: '2026-12-10T10:00:00.000Z',
          updatedAt: '2026-12-15T10:00:00.000Z',
        },
      ],
    },
    {
      id: 'brand',
      name: 'Brand Studio',
      workspaces: [{ path: '/Users/dev/repos/brand-kit' }],
      createdAt: '2026-12-22T10:00:00.000Z',
      updatedAt: '2026-12-27T14:00:00.000Z',
      artifacts: [
        {
          id: 'sans',
          title: 'Atelier Sans',
          kind: 'font' as unknown as 'design',
          createdAt: '2026-12-22T10:00:00.000Z',
          updatedAt: '2026-12-27T13:00:00.000Z',
        },
        {
          id: 'ramp',
          title: 'Warm Coral Palette',
          kind: 'palette' as unknown as 'design',
          createdAt: '2026-12-22T10:00:00.000Z',
          updatedAt: '2026-12-27T14:00:00.000Z',
        },
        {
          id: 'mark',
          title: 'Vibit Wordmark',
          kind: 'logo' as unknown as 'design',
          createdAt: '2026-12-22T10:00:00.000Z',
          updatedAt: '2026-12-27T13:30:00.000Z',
        },
      ],
    },
    {
      id: 'empty-sandbox',
      name: 'Empty Sandbox',
      createdAt: '2026-12-27T08:00:00.000Z',
      updatedAt: '2026-12-27T08:00:00.000Z',
      artifacts: [],
    },
  ];
}

describe('homeGrouping type counts, project grouping, and flat sorting', () => {
  it('computes accurate live counts across all polymorphic kinds + All', () => {
    const projects = makeProjectsFixture();

    const activeCounts = computeTypeFilterCounts(projects, {
      searchQuery: '',
      pinnedOnly: false,
      showArchived: false,
    });
    expect(activeCounts).toEqual({
      any: 6,
      design: 1,
      'design-system': 1,
      icon: 1,
      font: 1,
      palette: 1,
      logo: 1,
      motion: 0,
    });

    const withArchived = computeTypeFilterCounts(projects, {
      searchQuery: '',
      pinnedOnly: false,
      showArchived: true,
    });
    expect(withArchived.any).toBe(7);
    expect(withArchived.design).toBe(2);
  });

  it('groups by project by default, keeping empty projects visible when unfiltered and hiding non-matching projects when filtered', () => {
    const projects = makeProjectsFixture();

    // Unfiltered: all 3 projects appear (including Empty Sandbox!) sorted by latest update desc
    const sections = groupHomeEntriesByProject(projects, {
      typeFilter: 'any',
      searchQuery: '',
      sortBy: 'updated',
      pinnedOnly: false,
      showArchived: false,
    });

    expect(sections.map((s) => s.project.id)).toEqual(['brand', 'checkout', 'empty-sandbox']);
    expect(sections[0]?.entries.map((e) => e.artifact.id)).toEqual(['ramp', 'mark', 'sans']);
    expect(sections[1]?.entries.map((e) => e.artifact.id)).toEqual(['icons', 'flow', 'core-ds']);
    expect(sections[2]?.entries).toHaveLength(0);

    // Filtered by 'icon': only Checkout Revamp has an icon artifact
    const iconSections = groupHomeEntriesByProject(projects, {
      typeFilter: 'icon',
      searchQuery: '',
      sortBy: 'updated',
      pinnedOnly: false,
      showArchived: false,
    });
    expect(iconSections.map((s) => s.project.id)).toEqual(['checkout']);
    expect(iconSections[0]?.entries.map((e) => e.artifact.id)).toEqual(['icons']);

    // Searching for "Empty Sandbox" keeps the matching empty project section visible
    const searchEmpty = groupHomeEntriesByProject(projects, {
      typeFilter: 'any',
      searchQuery: 'empty sandbox',
      sortBy: 'updated',
      pinnedOnly: false,
      showArchived: false,
    });
    expect(searchEmpty.map((s) => s.project.id)).toEqual(['empty-sandbox']);
  });

  it('flattens and sorts across projects in All Flat mode by recency or name', () => {
    const projects = makeProjectsFixture();

    const flatByRecency = filterAndSortHomeEntries(projects, {
      typeFilter: 'any',
      searchQuery: '',
      sortBy: 'updated',
      pinnedOnly: false,
      showArchived: false,
    });
    expect(flatByRecency.map((e) => e.artifact.id)).toEqual([
      'ramp',
      'mark',
      'sans',
      'icons',
      'flow',
      'core-ds',
    ]);

    const flatByName = filterAndSortHomeEntries(projects, {
      typeFilter: 'any',
      searchQuery: '',
      sortBy: 'name',
      pinnedOnly: false,
      showArchived: false,
    });
    expect(flatByName[0]?.artifact.title).toBe('Atelier Sans');
  });

  it('formats linked Git workspace paths compactly', () => {
    const projects = makeProjectsFixture();
    expect(getProjectLinkedWorkspaces(projects[0]!)[0]?.path).toBe(
      '/Users/dev/repos/storefront-web',
    );
    expect(formatCompactWorkspacePath('/Users/dev/repos/storefront-web')).toBe(
      '…/repos/storefront-web',
    );
  });
});
