import { describe, expect, it } from 'vitest';
import { sanitizeErrorForUser, type ErrorContext } from './errorSanitizer.js';

describe('sanitizeErrorForUser', () => {
  const sensitiveInputs = [
    new Error('connect ECONNREFUSED 127.0.0.1:47821 at TCPConnectWrap.afterConnect (/Users/kirei/app.ts:42:10)'),
    new Error('ENOENT: no such file or directory, open \'/Users/kirei/.antielement-design/projects/nora/index.html\''),
    new Error('ENOENT: no such file or directory, open \'/Users/kirei/.vibit/projects/nora/index.html\''),
    new Error('Error: Timed out after 25000ms during Page.captureScreenshot at exporter.ts:285'),
    new Error('EACCES: permission denied, write C:\\Users\\secret\\out.pdf'),
    'TypeError: Cannot read properties of undefined (reading \'html\') in bundleHydrate',
  ];

  const contexts: ErrorContext[] = [
    'startup',
    'load-artifact',
    'create-project',
    'create-artifact',
    'rename-artifact',
    'duplicate-artifact',
    'move-artifact',
    'archive-artifact',
    'unarchive-artifact',
    'delete-artifact',
    'import',
    'export',
    'save',
    'comment',
    'setup',
    'general',
  ];

  it('never leaks file paths, ports, hosts, stack frames, or internal error codes', () => {
    for (const ctx of contexts) {
      for (const input of sensitiveInputs) {
        const result = sanitizeErrorForUser(input, ctx);
        const combined = `${result.title} ${result.message} ${result.suggestion ?? ''}`;

        expect(result.title.length).toBeGreaterThan(0);
        expect(result.message.length).toBeGreaterThan(0);
        expect(combined).not.toMatch(/\/Users\/|C:\\|127\.0\.0\.1|47821|\.antielement-design|\.vibit/i);
        expect(combined).not.toMatch(/\b(ENOENT|EACCES|ECONNREFUSED|TypeError|exporter\.ts|captureScreenshot|bundleHydrate)\b/);
      }
    }
  });

  it('returns clear contextual copy for timeouts and permissions', () => {
    const timeoutRes = sanitizeErrorForUser(new Error('Request timed out after 15000ms'), 'export');
    expect(timeoutRes.title).toBe('Export could not finish');
    expect(timeoutRes.message).toContain('longer than expected');

    const permRes = sanitizeErrorForUser(new Error('EACCES: permission denied'), 'export');
    expect(permRes.message).toContain('restricted');
  });

  it('supports Simplified Chinese copy without leaking sensitive details', () => {
    for (const ctx of contexts) {
      for (const input of sensitiveInputs) {
        const result = sanitizeErrorForUser(input, ctx, 'zh-CN');
        const combined = `${result.title} ${result.message} ${result.suggestion ?? ''}`;

        expect(result.title.length).toBeGreaterThan(0);
        expect(result.message.length).toBeGreaterThan(0);
        expect(combined).not.toMatch(/\/Users\/|C:\\|127\.0\.0\.1|47821|\.antielement-design|\.vibit/i);
        expect(combined).not.toMatch(/\b(ENOENT|EACCES|ECONNREFUSED|TypeError|exporter\.ts|captureScreenshot|bundleHydrate)\b/);
      }
    }

    const timeoutZh = sanitizeErrorForUser(new Error('Request timed out'), 'export', 'zh-CN');
    expect(timeoutZh.title).toBe('导出未能完成');
    expect(timeoutZh.message).toContain('耗时超出预期');

    const lockedZh = sanitizeErrorForUser(new Error('423 Locked'), 'save', 'zh-CN');
    expect(lockedZh.message).toContain('已锁定');

    const archivedZh = sanitizeErrorForUser(new Error('409 Artifact is archived'), 'load-artifact', 'zh-CN');
    expect(archivedZh.message).toContain('已归档');
  });

  it('maps legacy desktop owner and refused daemon restart errors to actionable localized copy', () => {
    const legacyEn = sanitizeErrorForUser(
      'Older local service is hosted inside an open vibit desktop window. Close the older desktop window to upgrade.',
      'setup',
      'en',
    );
    expect(legacyEn.message).toContain('older vibit window');

    const legacyZh = sanitizeErrorForUser(
      'Older local service is hosted inside an open Antielement Design desktop window.',
      'setup',
      'zh-CN',
    );
    expect(legacyZh.message).toContain('旧版 vibit 窗口');

    const refusedEn = sanitizeErrorForUser('Daemon rejected graceful shutdown (HTTP 403).', 'setup', 'en');
    expect(refusedEn.message).toContain('could not be restarted');
    expect(refusedEn.message).not.toContain('403');

    const refusedZh = sanitizeErrorForUser('Daemon rejected graceful shutdown (HTTP 403).', 'setup', 'zh-CN');
    expect(refusedZh.message).toContain('未能自动重启');
    expect(refusedZh.message).not.toContain('403');

    const conflictEn = sanitizeErrorForUser(
      'Artifact "landing" was modified concurrently on disk (version conflict).',
      'save',
      'en',
    );
    expect(conflictEn.message).toContain('updated externally');
    expect(conflictEn.message).not.toContain('archived');

    const conflictZh = sanitizeErrorForUser(
      'Artifact "landing" was modified concurrently on disk (version conflict).',
      'save',
      'zh-CN',
    );
    expect(conflictZh.message).toContain('已被外部更新');
    expect(conflictZh.message).not.toContain('归档');
  });
});
