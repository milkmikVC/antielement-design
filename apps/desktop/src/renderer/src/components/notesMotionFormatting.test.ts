import type { CommentItem } from '@antielement/shared';
import { describe, expect, it } from 'vitest';
import {
  extractMotionNoteDisplay,
  formatMotionAnchorForAiPrompt,
  formatNotesMotionTimecode,
  type CommentItemWithMotionResolution,
} from './notesMotionFormatting';

describe('NotesDrawer spatiotemporal Motion comment formatting', () => {
  it('formats [MM:SS.f] timecodes accurately', () => {
    expect(formatNotesMotionTimecode(0)).toBe('00:00.0');
    expect(formatNotesMotionTimecode(8)).toBe('00:08.0');
    expect(formatNotesMotionTimecode(10.4)).toBe('00:10.4');
    expect(formatNotesMotionTimecode(72.86)).toBe('01:12.9');
  });

  it('extracts resolved-live drift notes (+2.0s from 00:08.0) and structured AI prompt', () => {
    const comment: CommentItemWithMotionResolution = {
      id: 'c-live',
      body: 'Delay entrance by 0.4s',
      status: 'open',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      anchor: {
        xRatio: 0.5,
        yRatio: 0.4,
        kind: 'motion',
        motion: {
          compositionId: 'scene-02',
          compositionSrc: 'compositions/scene-02.html',
          hfId: 'hf-s2-title',
          createdGlobalTimeSec: 8.0,
          localOffsetSec: 0,
          targetLabelSnapshot: 'Core Headline',
        },
      },
      resolvedMotionAnchor: {
        commentId: 'c-live',
        status: 'resolved-live',
        target: {
          compositionId: 'scene-02',
          compositionSrc: 'compositions/scene-02.html',
          hfId: 'hf-s2-title',
          createdGlobalTimeSec: 8.0,
          localOffsetSec: 0,
          targetLabelSnapshot: 'Core Headline',
        },
        effectiveGlobalTimeSec: 10.0,
        currentClipStartSec: 10.0,
        resolvedLabel: 'Core Headline',
      },
    };

    const display = extractMotionNoteDisplay(comment);
    expect(display).not.toBeNull();
    expect(display?.status).toBe('resolved-live');
    expect(display?.timecodeLabel).toBe('[00:10.0]');
    expect(display?.hasDrifted).toBe(true);
    expect(display?.driftLabel).toBe('+2.0s from 00:08.0');

    const promptLine = formatMotionAnchorForAiPrompt(comment);
    expect(promptLine).toContain('anchorKind="motion"');
    expect(promptLine).toContain('[00:10.0]');
    expect(promptLine).toContain('(drifted +2.0s from 00:08.0)');
    expect(promptLine).toContain('[resolved-live]');
    expect(promptLine).toContain('compositionId="scene-02"');
    expect(promptLine).toContain('hfId="hf-s2-title"');
    expect(promptLine).toContain('target="Core Headline"');
  });

  it('surfaces element-missing targetLabelSnapshot and scene-orphaned fallback timestamp', () => {
    const missingEl: CommentItemWithMotionResolution = {
      id: 'c-missing',
      body: 'Restore deleted CTA',
      status: 'open',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      anchor: {
        xRatio: 0.5,
        yRatio: 0.5,
        kind: 'motion',
        motion: {
          compositionId: 'scene-02',
          hfId: 'hf-cta',
          createdGlobalTimeSec: 8.5,
          localOffsetSec: 1.5,
          targetLabelSnapshot: 'Deleted Primary CTA',
        },
      },
      resolvedMotionAnchor: {
        commentId: 'c-missing',
        status: 'element-missing',
        target: {
          compositionId: 'scene-02',
          hfId: 'hf-cta',
          createdGlobalTimeSec: 8.5,
          localOffsetSec: 1.5,
          targetLabelSnapshot: 'Deleted Primary CTA',
        },
        effectiveGlobalTimeSec: 8.5,
      },
    };
    const d1 = extractMotionNoteDisplay(missingEl);
    expect(d1?.status).toBe('element-missing');
    expect(d1?.targetLabelSnapshot).toBe('Deleted Primary CTA');

    const orphaned: CommentItemWithMotionResolution = {
      id: 'c-orphan',
      body: 'Scene removed',
      status: 'open',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      anchor: {
        xRatio: 0.5,
        yRatio: 0.5,
        kind: 'motion',
        motion: {
          compositionId: 'scene-deleted',
          createdGlobalTimeSec: 12.2,
          localOffsetSec: 0.2,
        },
      },
      resolvedMotionAnchor: {
        commentId: 'c-orphan',
        status: 'scene-orphaned',
        target: {
          compositionId: 'scene-deleted',
          createdGlobalTimeSec: 12.2,
          localOffsetSec: 0.2,
        },
        effectiveGlobalTimeSec: 12.2,
      },
    };
    const d2 = extractMotionNoteDisplay(orphaned);
    expect(d2?.status).toBe('scene-orphaned');
    expect(d2?.timecodeLabel).toBe('[00:12.2]');
    expect(d2?.hasDrifted).toBe(false);

    // Non-motion comment returns null
    const plainComment: CommentItem = {
      id: 'c-plain',
      body: 'Plain design comment',
      status: 'open',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      anchor: { xRatio: 0.2, yRatio: 0.3, frameId: 'hero' },
    };
    expect(extractMotionNoteDisplay(plainComment)).toBeNull();
  });
});
