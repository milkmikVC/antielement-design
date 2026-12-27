import crypto from 'node:crypto';
import {
  assertLocksPreserved,
  parseHtmlFragment,
  type HtmlElementNode,
  type HtmlTextNode,
} from '../lockGuard.js';
import { StoreError } from '../store.js';
import { normalizeExtendedArtifactLocks } from './artifactStorage.js';
import type { ExtendedArtifactLocks } from './contractTypes.js';

interface FoundHtmlSlot {
  rawAttrValue: string;
  frameId: string;
  ancestorDcIds: string[];
  innerStart: number;
  innerEnd: number;
  replacement: string;
}

function getRawScriptText(el: HtmlElementNode): string {
  return el.children
    .filter((c): c is HtmlTextNode => c.kind === 'text')
    .map((c) => c.text)
    .join('');
}

function isIframeBundleScript(el: HtmlElementNode): boolean {
  return (
    el.tag === 'script' &&
    (el.attrs.class ?? '')
      .split(/\s+/)
      .some((cls) => cls.trim() === 'ae-iframe-frame')
  );
}

function collectTargetedSlotsInFragment(
  html: string,
  root: HtmlElementNode,
  options: {
    attrName: 'data-ae-icon' | 'data-ae-logo';
    generatedTagValue: 'icon' | 'logo';
    allowedTags: Set<string>;
    defaultFrameId: string;
    resolveSlot: (attrVal: string, el: HtmlElementNode) => string | null;
  },
): FoundHtmlSlot[] {
  const found: FoundHtmlSlot[] = [];

  const visit = (node: HtmlElementNode, currentFrameId: string, dcIdStack: string[]) => {
    const nextFrameId = node.attrs['data-ae-frame']?.trim() || currentFrameId;
    const nodeDcId = node.attrs['data-dc-id']?.trim();
    const nextDcStack = nodeDcId ? [...dcIdStack, nodeDcId] : dcIdStack;

    const attrVal = node.attrs[options.attrName]?.trim();
    if (attrVal && options.allowedTags.has(node.tag)) {
      const start = node.innerStartOffset;
      const end = node.innerEndOffset;
      const hasValidClose =
        end >= start &&
        html
          .slice(end, node.endOffset)
          .toLowerCase()
          .startsWith(`</${node.tag}`);
      if (hasValidClose) {
        const replacement = options.resolveSlot(attrVal, node);
        if (replacement !== null) {
          const body = html.slice(start, end).trim();
          const nonEmptyChildren = node.children.filter(
            (c) => c.kind !== 'text' || c.text.trim().length > 0,
          );
          const first = nonEmptyChildren[0];
          const isManaged =
            !body ||
            (nonEmptyChildren.length === 1 &&
              first?.kind === 'element' &&
              (first.tag === 'svg' || first.tag === 'img') &&
              (first.attrs['data-ae-generated'] === options.generatedTagValue ||
                !first.attrs['data-dc-id']));
          if (!isManaged) {
            throw new StoreError(
              400,
              `Refusing to overwrite unmanaged inner HTML inside ${options.attrName}="${attrVal}".`,
            );
          }
          found.push({
            rawAttrValue: attrVal,
            frameId: nextFrameId,
            ancestorDcIds: nextDcStack,
            innerStart: start,
            innerEnd: end,
            replacement,
          });
        }
      }
      return;
    }

    if (['script', 'style', 'textarea', 'title', 'template'].includes(node.tag)) {
      return;
    }
    for (const child of node.children) {
      if (child.kind === 'element') {
        visit(child, nextFrameId, nextDcStack);
      }
    }
  };

  for (const child of root.children) {
    if (child.kind === 'element') {
      visit(child, options.defaultFrameId, []);
    }
  }

  return found.sort((a, b) => a.innerStart - b.innerStart);
}

function applySlotReplacements(
  html: string,
  slots: FoundHtmlSlot[],
  useProbeToken?: string,
): string {
  if (slots.length === 0) return html;
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!;
    parts.push(html.slice(cursor, slot.innerStart));
    parts.push(
      useProbeToken
        ? `<span data-ae-lock-probe="${useProbeToken}-${i}">probe</span>`
        : slot.replacement,
    );
    cursor = slot.innerEnd;
  }
  parts.push(html.slice(cursor));
  return parts.join('');
}

/**
 * Atomically replaces targeted `data-ae-icon` or `data-ae-logo` slots across native frames
 * and `.ae-iframe-frame` JSON scripts. If ANY targeted slot resides inside a locked frame or
 * locked element (`dcId` or CSS selector), throws `StoreError(423, ...)` with ZERO partial sync.
 */
export function syncManagedSlotsInCanvasHtml(params: {
  targetHtml: string;
  attrName: 'data-ae-icon' | 'data-ae-logo';
  generatedTagValue: 'icon' | 'logo';
  allowedTags: Set<string>;
  locks?: ExtendedArtifactLocks;
  resolveSlot: (attrVal: string, el: HtmlElementNode) => string | null;
}): { html: string; updatedCount: number } {
  const locks = normalizeExtendedArtifactLocks(params.locks);
  const lockedFrameSet = new Set(locks.frames);
  const lockedDcIdsByFrame = new Map<string, Set<string>>();
  for (const entry of locks.elements) {
    if (entry.dcId) {
      let set = lockedDcIdsByFrame.get(entry.frameId);
      if (!set) {
        set = new Set();
        lockedDcIdsByFrame.set(entry.frameId, set);
      }
      set.add(entry.dcId);
    }
  }

  const root = parseHtmlFragment(params.targetHtml);
  const probeId = crypto.randomUUID();
  const iframeScripts: HtmlElementNode[] = [];
  const findIframes = (el: HtmlElementNode) => {
    if (isIframeBundleScript(el) && el.attrs['data-ae-frame']?.trim()) {
      iframeScripts.push(el);
      return;
    }
    for (const c of el.children) {
      if (c.kind === 'element') findIframes(c);
    }
  };
  findIframes(root);

  const assertSlotNotExplicitlyLocked = (slot: FoundHtmlSlot) => {
    if (lockedFrameSet.has(slot.frameId)) {
      throw new StoreError(
        423,
        `Cannot sync ${params.generatedTagValue} "${slot.rawAttrValue}": frame "${slot.frameId}" is locked.`,
        'ARTIFACT_LOCKED',
      );
    }
    const frameLockedDcs = lockedDcIdsByFrame.get(slot.frameId);
    if (frameLockedDcs) {
      for (const dc of slot.ancestorDcIds) {
        if (frameLockedDcs.has(dc)) {
          throw new StoreError(
            423,
            `Cannot sync ${params.generatedTagValue} "${slot.rawAttrValue}": enclosing element "#${dc}" in frame "${slot.frameId}" is locked.`,
            'ARTIFACT_LOCKED',
          );
        }
      }
    }
  };

  let totalUpdated = 0;
  let nextHtml: string;
  let probeHtml: string;

  if (iframeScripts.length > 0) {
    iframeScripts.sort((a, b) => a.innerStartOffset - b.innerStartOffset);
    const outParts: string[] = [];
    const probeParts: string[] = [];
    let cursor = 0;

    for (const scriptEl of iframeScripts) {
      const fid = scriptEl.attrs['data-ae-frame']!.trim();
      const rawJson = getRawScriptText(scriptEl);
      let parsedJson: Record<string, unknown> | null = null;
      try {
        parsedJson = JSON.parse(rawJson) as Record<string, unknown>;
      } catch {
        parsedJson = null;
      }

      outParts.push(params.targetHtml.slice(cursor, scriptEl.innerStartOffset));
      probeParts.push(params.targetHtml.slice(cursor, scriptEl.innerStartOffset));

      if (parsedJson && typeof parsedJson.html === 'string') {
        const innerHtml = parsedJson.html;
        const innerRoot = parseHtmlFragment(innerHtml);
        const slots = collectTargetedSlotsInFragment(innerHtml, innerRoot, {
          attrName: params.attrName,
          generatedTagValue: params.generatedTagValue,
          allowedTags: params.allowedTags,
          defaultFrameId: fid,
          resolveSlot: params.resolveSlot,
        });
        for (const s of slots) assertSlotNotExplicitlyLocked(s);
        if (slots.length > 0) {
          totalUpdated += slots.length;
          const replacedInner = applySlotReplacements(innerHtml, slots);
          const probedInner = applySlotReplacements(innerHtml, slots, `${probeId}-${fid}`);
          outParts.push(
            JSON.stringify({ ...parsedJson, html: replacedInner }).replace(/</g, '\\u003c'),
          );
          probeParts.push(
            JSON.stringify({ ...parsedJson, html: probedInner }).replace(/</g, '\\u003c'),
          );
        } else {
          outParts.push(rawJson);
          probeParts.push(rawJson);
        }
      } else {
        outParts.push(rawJson);
        probeParts.push(rawJson);
      }
      cursor = scriptEl.innerEndOffset;
    }
    outParts.push(params.targetHtml.slice(cursor));
    probeParts.push(params.targetHtml.slice(cursor));
    nextHtml = outParts.join('');
    probeHtml = probeParts.join('');
  } else {
    const slots = collectTargetedSlotsInFragment(params.targetHtml, root, {
      attrName: params.attrName,
      generatedTagValue: params.generatedTagValue,
      allowedTags: params.allowedTags,
      defaultFrameId: 'main',
      resolveSlot: params.resolveSlot,
    });
    for (const s of slots) assertSlotNotExplicitlyLocked(s);
    totalUpdated = slots.length;
    nextHtml = applySlotReplacements(params.targetHtml, slots);
    probeHtml = applySlotReplacements(params.targetHtml, slots, probeId);
  }

  if (totalUpdated > 0 && (locks.frames.length > 0 || locks.elements.length > 0)) {
    const probeCheck = assertLocksPreserved(params.targetHtml, probeHtml, locks);
    if (!probeCheck.ok) {
      throw new StoreError(
        423,
        `Cannot sync ${params.generatedTagValue} into locked region: ${probeCheck.violations.join('; ')}`,
        'ARTIFACT_LOCKED',
      );
    }
    const finalCheck = assertLocksPreserved(params.targetHtml, nextHtml, locks);
    if (!finalCheck.ok) {
      throw new StoreError(
        423,
        `Cannot sync ${params.generatedTagValue} into locked region: ${finalCheck.violations.join('; ')}`,
        'ARTIFACT_LOCKED',
      );
    }
  }

  return { html: nextHtml, updatedCount: totalUpdated };
}
