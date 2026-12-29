import {
  buildCaptionModel,
  extractTranscript,
  generateCaptionHtml,
  type TranscriptWord,
} from '@hyperframes/studio/captions-model';
import { parseTimelineFromDOM } from '@hyperframes/studio/timeline-model';
import type {
  MotionClipOutline,
  MotionCompositionOutline,
  MotionLocks,
  MotionReleaseSnapshot,
  MotionRenderJob,
} from '@antielement/shared';
import type {
  MotionCaptionSegmentItem,
  MotionThreeVersionRenderModel,
  MotionTimelineLane,
  MotionTimelineLaneKind,
  MotionUndoEntry,
  MotionUndoStackState,
} from './motionTypes';

function inferClipLaneKind(clip: MotionClipOutline): MotionTimelineLaneKind {
  const tag = (clip.tagName ?? '').toLowerCase();
  if (clip.subCompositionSrc) return 'scenes';
  if (tag === 'audio') return 'audio';
  if (tag === 'video') return 'video';
  return 'overlays';
}

function isManagedCaptionsMountClip(clip: {
  hfId?: string;
  clipId?: string;
  subCompositionSrc?: string;
}): boolean {
  const src = (clip.subCompositionSrc ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  return (
    src === 'compositions/vibit-captions.html' ||
    clip.hfId === 'clip-vibit-captions' ||
    clip.hfId === 'vibit-captions' ||
    clip.hfId === 'vibit-captions-mount' ||
    clip.clipId === 'clip-vibit-captions' ||
    clip.clipId === 'vibit-captions' ||
    clip.clipId === 'vibit-captions-mount'
  );
}

/**
 * Combines Daemon's authoritative `MotionCompositionOutline` with `@hyperframes/studio/timeline-model`
 * (`parseTimelineFromDOM`) when composition HTML & DOMParser are available in the renderer.
 */
export function buildMotionTimelineLanes(params: {
  composition: MotionCompositionOutline | null;
  locks: MotionLocks;
  html?: string;
}): MotionTimelineLane[] {
  const { composition, locks, html } = params;
  const clipsByKey = new Map<string, MotionClipOutline>();

  for (const clip of composition?.clips ?? []) {
    if (isManagedCaptionsMountClip(clip)) continue;
    clipsByKey.set(clip.hfId || clip.clipId, clip);
  }

  if (html && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const domTimeline = parseTimelineFromDOM(doc, composition?.durationSec ?? 6);
      for (const item of domTimeline) {
        const key = item.hfId || item.domId || item.id;
        if (
          !key ||
          clipsByKey.has(key) ||
          isManagedCaptionsMountClip({
            hfId: key,
            clipId: item.id,
            subCompositionSrc: item.compositionSrc,
          })
        ) {
          continue;
        }
        const startSec = Number.isFinite(item.start) ? item.start : 0;
        const durationSec = Number.isFinite(item.duration) && item.duration > 0 ? item.duration : 1;
        clipsByKey.set(key, {
          clipId: item.id,
          hfId: key,
          compositionId: composition?.compositionId ?? 'root',
          label: item.label || item.text?.value || item.tag,
          tagName: item.tag,
          trackIndex: item.authoredTrack ?? item.track ?? 0,
          startSec,
          durationSec,
          endSec: startSec + durationSec,
          ...(item.src ? { mediaSrc: item.src } : {}),
          ...(item.compositionSrc ? { subCompositionSrc: item.compositionSrc } : {}),
          ...(item.text?.value ? { textContent: item.text.value } : {}),
          locked: item.timelineLocked,
          editability: 'direct',
        });
      }
    } catch {
      // Fall back cleanly to Daemon outline clips.
    }
  }

  const buckets: Record<MotionTimelineLaneKind, MotionClipOutline[]> = {
    scenes: [],
    video: [],
    overlays: [],
    audio: [],
  };

  for (const clip of clipsByKey.values()) {
    buckets[inferClipLaneKind(clip)].push(clip);
  }

  const order: MotionTimelineLaneKind[] = ['scenes', 'video', 'overlays', 'audio'];
  const lanes: MotionTimelineLane[] = [];
  order.forEach((kind, idx) => {
    const clips = buckets[kind].sort(
      (a, b) => a.trackIndex - b.trackIndex || a.startSec - b.startSec,
    );
    if (clips.length === 0) {
      if (kind === 'scenes' || kind === 'overlays' || kind === 'audio') {
        lanes.push({
          id: `lane-${kind}`,
          kind,
          trackIndex: idx,
          locked: locks.tracks.includes(idx),
          clips: [],
        });
      }
      return;
    }

    // Group clips by distinct trackIndex when time ranges overlap across multiple authored tracks
    // (preserving canonical `lane-${kind}` id for the primary track).
    const byTrack = new Map<number, MotionClipOutline[]>();
    for (const clip of clips) {
      if (kind === 'scenes') {
        const list = byTrack.get(clip.trackIndex) ?? byTrack.get(clips[0]!.trackIndex) ?? [];
        list.push(clip);
        byTrack.set(clips[0]!.trackIndex, list);
      } else {
        const list = byTrack.get(clip.trackIndex) ?? [];
        list.push(clip);
        byTrack.set(clip.trackIndex, list);
      }
    }

    const trackEntries = Array.from(byTrack.entries()).sort((a, b) => a[0] - b[0]);
    trackEntries.forEach(([trackIdx, trackClips], subIdx) => {
      trackClips.sort((a, b) => a.startSec - b.startSec);
      lanes.push({
        id: subIdx === 0 ? `lane-${kind}` : `lane-${kind}-${trackIdx}`,
        kind,
        trackIndex: trackIdx,
        locked: locks.tracks.includes(trackIdx),
        clips: trackClips,
      });
    });
  });
  return lanes;
}

function parseTimestampToSeconds(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) {
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  }
  if (parts.length === 2) {
    return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
  }
  return parts[0] ?? 0;
}

/**
 * Parses `.srt`, `.vtt`, JSON transcript arrays, or HyperFrames caption composition HTML
 * into `TranscriptWord[]` and builds `@hyperframes/studio/captions-model`.
 */
export function parseCaptionsToStudioSegments(params: {
  rawText: string;
  format: 'srt' | 'vtt' | 'json' | 'html';
  width: number;
  height: number;
  durationSec: number;
}): {
  words: TranscriptWord[];
  segments: MotionCaptionSegmentItem[];
  generatedHtml: string;
} {
  let words: TranscriptWord[] = [];
  const trimmed = params.rawText.trim();

  let isSentenceCues = params.format === 'srt' || params.format === 'vtt';

  if (params.format === 'html') {
    words = extractTranscript(trimmed);
  } else if (params.format === 'json') {
    try {
      type RawCaptionItem = {
        id?: string;
        text?: string;
        start?: number;
        end?: number;
        startSec?: number;
        endSec?: number;
      };
      const parsed = JSON.parse(trimmed) as
        | RawCaptionItem[]
        | {
            format?: string;
            cues?: RawCaptionItem[];
            words?: RawCaptionItem[];
            segments?: RawCaptionItem[];
          };
      const hasCuesArray = !Array.isArray(parsed) && Array.isArray(parsed.cues);
      if (
        hasCuesArray ||
        (!Array.isArray(parsed) && (parsed.format === 'srt' || parsed.format === 'vtt'))
      ) {
        isSentenceCues = true;
      }
      const list: RawCaptionItem[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.cues)
          ? parsed.cues
          : Array.isArray(parsed.words)
            ? parsed.words
            : Array.isArray(parsed.segments)
              ? parsed.segments
              : [];
      words = list
        .map((w, idx) => {
          const startVal = Number(w.start ?? w.startSec);
          const endVal = Number(w.end ?? w.endSec);
          return {
            id: w.id ?? `w${idx}`,
            text: typeof w.text === 'string' ? w.text.trim() : '',
            start: startVal,
            end: endVal,
          };
        })
        .filter((w) => w.text.length > 0 && Number.isFinite(w.start) && Number.isFinite(w.end))
        .map((w) => ({
          id: w.id,
          text: w.text,
          start: Math.max(0, w.start),
          end: Math.max(w.start + 0.05, w.end),
        }));
    } catch {
      words = [];
    }
  } else {
    const blocks = trimmed
      .replace(/^WEBVTT[^\n]*\n+/i, '')
      .split(/\r?\n\r?\n+/)
      .map((b) => b.trim())
      .filter(Boolean);
    let idx = 0;
    for (const block of blocks) {
      const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
      if (timeLineIdx === -1) continue;
      const [rawStart = '0', rawEnd = '0'] = (lines[timeLineIdx] ?? '').split('-->');
      const start = parseTimestampToSeconds(rawStart.trim().split(/\s+/)[0] ?? '0');
      const end = Math.max(start + 0.1, parseTimestampToSeconds(rawEnd.trim().split(/\s+/)[0] ?? '0'));
      const cueText = lines.slice(timeLineIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (!cueText) continue;
      words.push({
        id: `cue-${idx}`,
        text: cueText,
        start: Math.round(start * 1000) / 1000,
        end: Math.round(end * 1000) / 1000,
      });
      idx += 1;
    }
  }

  if (words.length === 0) {
    return { words: [], segments: [], generatedHtml: '' };
  }

  const model = buildCaptionModel(words, {
    width: params.width || 1920,
    height: params.height || 1080,
    duration: Math.max(1, params.durationSec || 6),
    wordsPerGroup: isSentenceCues ? 1 : 5,
  });

  const segments: MotionCaptionSegmentItem[] = [];
  for (const groupId of model.groupOrder) {
    const group = model.groups.get(groupId);
    if (!group) continue;
    const segs = group.segmentIds
      .map((sid) => model.segments.get(sid))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    if (segs.length === 0) continue;
    segments.push({
      id: group.id,
      groupId: group.id,
      text: segs.map((s) => s.text).join(' '),
      startSec: segs[0]?.start ?? 0,
      endSec: segs[segs.length - 1]?.end ?? (segs[0]?.start ?? 0) + 0.5,
    });
  }

  return {
    words,
    segments,
    generatedHtml: generateCaptionHtml(model),
  };
}

const ACTIVE_RENDER_STATUSES = new Set([
  'queued',
  'preparing-snapshot',
  'rendering',
  'muxing',
]);

export function deriveThreeVersionRenderModel(params: {
  revision: number;
  activeRenderJob: MotionRenderJob | null;
  lastSucceededRender: MotionRenderJob | null;
  renders?: readonly MotionRenderJob[];
  releases: readonly MotionReleaseSnapshot[];
}): MotionThreeVersionRenderModel {
  const history = params.renders ?? [];
  const activeJob =
    params.activeRenderJob && ACTIVE_RENDER_STATUSES.has(params.activeRenderJob.status)
      ? params.activeRenderJob
      : (history.find((j) => ACTIVE_RENDER_STATUSES.has(j.status)) ?? null);

  const succeededJob =
    params.lastSucceededRender && params.lastSucceededRender.status === 'completed'
      ? params.lastSucceededRender
      : ([...history].reverse().find((j) => j.status === 'completed') ?? null);

  const sortedReleases = [...params.releases].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );

  const matchingRelease = succeededJob
    ? sortedReleases.find(
        (rel) =>
          rel.sourceRenderJobId === succeededJob.jobId ||
          rel.releaseId === succeededJob.releaseId ||
          (rel.revision === succeededJob.revision && rel.format === succeededJob.format),
      )
    : undefined;

  return {
    workingSource: {
      revision: params.revision,
      hasUnrenderedChanges: !succeededJob || succeededJob.revision !== params.revision,
    },
    activeSnapshot: activeJob
      ? {
          job: activeJob,
          canCancel: ACTIVE_RENDER_STATUSES.has(activeJob.status),
          sourceDivergedSinceStart: params.revision !== activeJob.revision,
        }
      : null,
    lastSucceeded: succeededJob
      ? {
          job: succeededJob,
          isPinnedAsRelease: Boolean(matchingRelease),
          ...(matchingRelease ? { matchingRelease } : {}),
        }
      : null,
    releases: sortedReleases,
  };
}

export function pushMotionUndoEntry(
  stack: MotionUndoStackState,
  entry: MotionUndoEntry,
  maxEntries = 40,
): MotionUndoStackState {
  const nextPast = [...stack.past, entry].slice(-maxEntries);
  return { past: nextPast, future: [] };
}

export function popMotionUndo(stack: MotionUndoStackState): {
  entry: MotionUndoEntry | null;
  nextStack: MotionUndoStackState;
} {
  if (stack.past.length === 0) {
    return { entry: null, nextStack: stack };
  }
  const entry = stack.past[stack.past.length - 1] ?? null;
  return {
    entry,
    nextStack: {
      past: stack.past.slice(0, -1),
      future: entry ? [entry, ...stack.future] : stack.future,
    },
  };
}

export function popMotionRedo(stack: MotionUndoStackState): {
  entry: MotionUndoEntry | null;
  nextStack: MotionUndoStackState;
} {
  if (stack.future.length === 0) {
    return { entry: null, nextStack: stack };
  }
  const [entry = null, ...restFuture] = stack.future;
  return {
    entry,
    nextStack: {
      past: entry ? [...stack.past, entry] : stack.past,
      future: restFuture,
    },
  };
}
