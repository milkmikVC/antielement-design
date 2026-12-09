import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROOT_DIR,
  checkVersions,
  extractReleaseNotesMarkdown,
  generateVersionModule,
  parseChangelog,
  promoteChangelogRelease,
} from '../../../scripts/version-manager.mjs';
import { APP_VERSION, CHANGELOG_ENTRIES } from './version.js';

describe('version and changelog SSOT', () => {
  it('pins APP_VERSION to 0.1.5 and includes a valid current changelog entry', () => {
    expect(APP_VERSION).toBe('0.1.5');
    expect(CHANGELOG_ENTRIES.length).toBeGreaterThan(0);

    const currentEntry = CHANGELOG_ENTRIES.find((entry) => entry.version === APP_VERSION);
    expect(currentEntry).toBeDefined();
    expect(currentEntry?.sections.length).toBeGreaterThan(0);
    expect(currentEntry?.sections.every((section) => section.items.length > 0)).toBe(true);
    expect(currentEntry?.locales?.['zh-CN']?.sections.length).toBeGreaterThan(0);
    expect(currentEntry?.locales?.en?.sections.length).toBeGreaterThan(0);
  });

  it('parses bilingual Chinese and English release subsections', () => {
    const sample = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [0.2.0] - 2026-12-20',
      '',
      '### 中文',
      '',
      '全新画布交互升级。',
      '',
      '#### 新增',
      '- 新增右键菜单与快捷操作。',
      '',
      '#### 修复',
      '- 修复缩放卡顿问题。',
      '',
      '### English',
      '',
      'Upgraded canvas interactions.',
      '',
      '#### Added',
      '- Added canvas context menu and quick actions.',
      '',
      '#### Fixed',
      '- Fixed zoom stutter.',
    ].join('\n');

    const entries = parseChangelog(sample);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      version: '0.2.0',
      date: '2026-12-20',
      summary: 'Upgraded canvas interactions.',
      sections: [
        {
          category: 'Added',
          items: ['Added canvas context menu and quick actions.'],
        },
        {
          category: 'Fixed',
          items: ['Fixed zoom stutter.'],
        },
      ],
      locales: {
        'zh-CN': {
          summary: '全新画布交互升级。',
          sections: [
            {
              category: 'Added',
              items: ['新增右键菜单与快捷操作。'],
            },
            {
              category: 'Fixed',
              items: ['修复缩放卡顿问题。'],
            },
          ],
        },
        en: {
          summary: 'Upgraded canvas interactions.',
          sections: [
            {
              category: 'Added',
              items: ['Added canvas context menu and quick actions.'],
            },
            {
              category: 'Fixed',
              items: ['Fixed zoom stutter.'],
            },
          ],
        },
      },
    });
  });

  it('passes monorepo version and changelog consistency check', () => {
    const result = checkVersions(DEFAULT_ROOT_DIR);
    expect(result).toEqual({
      ok: true,
      version: '0.1.5',
      mismatches: [],
    });
  });

  it('parses Keep a Changelog entries, skips empty [Unreleased], and preserves categories', () => {
    const sample = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [0.2.0] - 2026-12-20',
      '',
      'Release highlight summary.',
      '',
      '### Added',
      '- Added dark theme support.',
      '* Added keyboard shortcuts.',
      '',
      '### Fixed',
      '- Fixed export dialog layout.',
      '',
      '## [0.1.0] - Pre-release',
      '',
      '### Added',
      '- Initial preview.',
    ].join('\n');

    const entries = parseChangelog(sample);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      version: '0.2.0',
      date: '2026-12-20',
      summary: 'Release highlight summary.',
      sections: [
        {
          category: 'Added',
          items: ['Added dark theme support.', 'Added keyboard shortcuts.'],
        },
        {
          category: 'Fixed',
          items: ['Fixed export dialog layout.'],
        },
      ],
    });
    expect(entries[1]).toEqual({
      version: '0.1.0',
      date: 'Pre-release',
      sections: [
        {
          category: 'Added',
          items: ['Initial preview.'],
        },
      ],
    });
  });

  it('includes [Unreleased] with date: null when it contains items', () => {
    const sample = [
      '## [Unreleased]',
      '',
      '### Added',
      '- Pending feature.',
      '',
      '## [0.1.0] - Pre-release',
      '',
      '### Added',
      '- Initial release.',
    ].join('\n');

    const entries = parseChangelog(sample);
    expect(entries[0]).toEqual({
      version: 'Unreleased',
      date: null,
      sections: [
        {
          category: 'Added',
          items: ['Pending feature.'],
        },
      ],
    });
  });

  it('promotes [Unreleased] notes into a new versioned release section', () => {
    const before = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '- Windows & Linux packaging.',
      '',
      '## [0.1.0] - Pre-release',
      '',
      '### Added',
      '- Initial macOS release.',
      '',
    ].join('\n');

    const after = promoteChangelogRelease(before, '0.2.0', '2026-12-24');
    expect(after).toContain('## [Unreleased]\n\n## [0.2.0] - 2026-12-24');
    expect(after).toContain('- Windows & Linux packaging.');
    const parsed = parseChangelog(after);
    expect(parsed.map((item) => [item.version, item.date])).toEqual([
      ['0.2.0', '2026-12-24'],
      ['0.1.0', 'Pre-release'],
    ]);
  });

  it('updates an existing Pre-release heading date when promoting the same version', () => {
    const before = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [0.1.0] - Pre-release',
      '',
      '### Added',
      '- Initial release.',
      '',
    ].join('\n');

    const after = promoteChangelogRelease(before, '0.1.0', '2026-12-10');
    expect(after).toContain('## [0.1.0] - 2026-12-10');
    expect(after).not.toContain('Pre-release');
  });

  it('inserts external CI/CD release notes directly under [Unreleased]', () => {
    const before = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [0.1.0] - Pre-release',
      '',
      '### Added',
      '- Initial release.',
      '',
    ].join('\n');

    const external = '### Fixed\n- CI hotfix for macOS notarization.';
    const after = promoteChangelogRelease(before, '0.1.1', '2026-12-15', external);
    const parsed = parseChangelog(after);
    expect(parsed.map((item) => item.version)).toEqual(['0.1.1', '0.1.0']);
    expect(parsed[0]?.sections).toEqual([
      {
        category: 'Fixed',
        items: ['CI hotfix for macOS notarization.'],
      },
    ]);
  });

  it('generates browser-safe TypeScript without Node built-in imports', () => {
    const code = generateVersionModule('0.1.0', [
      { version: '0.1.0', date: 'Pre-release', sections: [{ category: 'Added', items: ['Item'] }] },
    ]);
    expect(code).not.toContain('node:');
    expect(code).toContain("export const APP_VERSION: string = \"0.1.0\";");
    expect(code).toContain('export const CHANGELOG_ENTRIES: readonly ChangelogEntry[]');
  });

  it('extracts raw bilingual release notes markdown for a target version', () => {
    const sample = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [0.1.5] - 2026-12-09',
      '',
      '### 中文',
      '',
      '新增 Windows 打包支持。',
      '',
      '#### 新增',
      '- 支持 Windows 安装包。',
      '',
      '### English',
      '',
      'Added Windows installer support.',
      '',
      '## [0.1.4] - 2026-12-08',
      '',
      '### English',
      '- Older entry.',
      '',
    ].join('\n');

    const notes = extractReleaseNotesMarkdown(sample, 'v0.1.5');
    expect(notes).toContain('### 中文');
    expect(notes).toContain('- 支持 Windows 安装包。');
    expect(notes).toContain('### English');
    expect(notes).toContain('Added Windows installer support.');
    expect(notes).not.toContain('Older entry.');

    expect(extractReleaseNotesMarkdown(sample, '0.9.9')).toBeNull();
  });
});
