import {
  locateTween,
  parseGsapScriptAcorn,
  parseGsapScriptAcornForWrite,
  type ParsedGsapAcornForWrite,
} from '@hyperframes/core/gsap-parser-acorn';
import type {
  Composition,
  GsapTweenSpec,
  HyperFramesElement,
} from '@hyperframes/sdk';
import type { MotionEditabilityLevel } from '@antielement/shared';

function extractInlineScriptBlocks(html: string): string[] {
  const scripts: string[] = [];
  const regex = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    if (match[1]?.trim()) {
      scripts.push(match[1]);
    }
  }
  return scripts;
}

export function extractPrimaryGsapScript(html: string): string {
  const blocks = extractInlineScriptBlocks(html);
  for (const block of blocks) {
    if (block.includes('gsap.timeline')) {
      return block;
    }
  }
  return blocks.join('\n');
}

function resolveSimpleSubSelectorTargets(
  elements: readonly HyperFramesElement[],
  rawSubSelector: string,
): HyperFramesElement[] | null {
  const sel = rawSubSelector.trim();
  if (!sel) {
    return [];
  }
  if (/[\s>+~:]/.test(sel)) {
    return null;
  }
  const idMatch = /^#([a-zA-Z0-9_-]+)$/.exec(sel);
  if (idMatch) {
    const idVal = idMatch[1]!;
    const hits = elements.filter(
      (el) => el.attributes.id === idVal || el.id === idVal || el.scopedId === idVal,
    );
    return hits.length > 0 ? hits : null;
  }
  const hfAttrMatch = /^\[data-hf-id=["']?([^"'\]]+)["']?\]$/.exec(sel);
  if (hfAttrMatch) {
    const hfVal = hfAttrMatch[1]!;
    const hits = elements.filter((el) => el.id === hfVal || el.scopedId === hfVal);
    return hits.length > 0 ? hits : null;
  }
  const domIdAttrMatch = /^\[id=["']?([^"'\]]+)["']?\]$/.exec(sel);
  if (domIdAttrMatch) {
    const idVal = domIdAttrMatch[1]!;
    const hits = elements.filter((el) => el.attributes.id === idVal);
    return hits.length > 0 ? hits : null;
  }
  const classMatch = /^\.([a-zA-Z0-9_-]+)$/.exec(sel);
  if (classMatch) {
    const clsVal = classMatch[1]!;
    const hits = elements.filter((el) => el.classNames.includes(clsVal));
    return hits.length > 0 ? hits : null;
  }
  return null;
}

export interface SharedTweenSplitPlan {
  animationId: string;
  originalSelector: string;
  targets: Array<{
    subSelector: string;
    hfId: string;
    spec: GsapTweenSpec;
  }>;
}

export function planSharedMultiSelectorTweenSplit(
  comp: Composition,
  parsedForWrite: ParsedGsapAcornForWrite | null,
  animationId: string,
): SharedTweenSplitPlan | null {
  if (!parsedForWrite) {
    return null;
  }
  const located = locateTween(parsedForWrite, animationId);
  if (!located || (located.sharedIds && located.sharedIds.length > 1)) {
    return null;
  }
  const anim = located.animation;
  if (anim.durationUnresolved) {
    return null;
  }
  const elements = comp.getElements();
  const subSelectors = anim.targetSelector
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (subSelectors.length === 0) {
    return null;
  }

  const resolvedTargets: Array<{ subSelector: string; el: HyperFramesElement }> = [];
  const seenHfIds = new Set<string>();

  for (const subSel of subSelectors) {
    const matches = resolveSimpleSubSelectorTargets(elements, subSel);
    if (!matches || matches.length === 0) {
      return null;
    }
    for (const el of matches) {
      if (!seenHfIds.has(el.scopedId)) {
        seenHfIds.add(el.scopedId);
        resolvedTargets.push({ subSelector: subSel, el });
      }
    }
  }

  if (resolvedTargets.length <= 1) {
    return null;
  }

  const extras = (anim.extras ?? {}) as Record<string, unknown>;
  const numericStagger =
    typeof extras.stagger === 'number' && Number.isFinite(extras.stagger)
      ? extras.stagger
      : 0;
  const basePosition = anim.position ?? 0;

  const targets = resolvedTargets.map(({ subSelector, el }, index) => {
    const nextPosition =
      typeof basePosition === 'number' && numericStagger !== 0
        ? Number((basePosition + index * numericStagger).toFixed(4))
        : basePosition;
    const spec: GsapTweenSpec = {
      method: anim.method,
      position: nextPosition,
      ...(anim.duration !== undefined ? { duration: anim.duration } : {}),
      ...(anim.ease ? { ease: anim.ease } : {}),
      properties: { ...anim.properties },
      ...(anim.fromProperties ? { fromProperties: { ...anim.fromProperties } } : {}),
      ...(typeof extras.repeat === 'number' ? { repeat: extras.repeat } : {}),
      ...(typeof extras.yoyo === 'boolean' ? { yoyo: extras.yoyo } : {}),
    };
    return {
      subSelector,
      hfId: el.scopedId,
      spec,
    };
  });

  return {
    animationId,
    originalSelector: anim.targetSelector,
    targets,
  };
}

/**
 * Stage 0.5 verified Level B Multi-Selector GSAP Tween Splitter:
 * Splits a shared multi-selector tween (`tl.from("#a, #b", ...)` or `tl.from(".card", ...)`)
 * into 1:1 standalone per-element tweens inside an atomic `comp.batch(...)`.
 */
export function splitSharedMultiSelectorTween(
  comp: Composition,
  animationId: string,
): { originalSelector: string; targetHfIds: string[]; newTweenIds: string[] } {
  const html = comp.serialize();
  const scriptText = extractPrimaryGsapScript(html);
  const parsedForWrite = scriptText ? parseGsapScriptAcornForWrite(scriptText) : null;
  const plan = planSharedMultiSelectorTweenSplit(comp, parsedForWrite, animationId);
  if (!plan) {
    throw new Error(
      `Tween "${animationId}" cannot be deterministically split into standalone element tweens.`,
    );
  }

  const newTweenIds: string[] = [];
  comp.batch(() => {
    comp.removeGsapTween(animationId);
    for (const item of plan.targets) {
      const minted = comp.addGsapTween(item.hfId, item.spec);
      newTweenIds.push(minted);
    }
  });

  return {
    originalSelector: plan.originalSelector,
    targetHfIds: plan.targets.map((t) => t.hfId),
    newTweenIds,
  };
}

function scriptImperativelyBindsElement(
  rawScript: string,
  parsedForWrite: ParsedGsapAcornForWrite | null,
  el: HyperFramesElement,
): string | null {
  if (el.tag === 'canvas') {
    return 'Canvas element timing is controlled procedurally by script.';
  }
  if (el.attributes['data-editability'] === 'script-bound') {
    return 'Element is explicitly marked data-editability="script-bound".';
  }
  if (!rawScript.trim()) {
    return null;
  }
  const domId = el.attributes.id;
  const tokensToCheck = [el.id, ...(domId ? [domId] : [])];
  if (parsedForWrite && !parsedForWrite.hasTimeline) {
    for (const token of tokensToCheck) {
      if (
        rawScript.includes(`#${token}`) ||
        rawScript.includes(`"${token}"`) ||
        rawScript.includes(`'${token}'`)
      ) {
        return 'Element is driven by a custom imperative script timeline (FrameAdapter/WAAPI).';
      }
    }
  }
  if (parsedForWrite?.hasTimeline) {
    try {
      const readParsed = parseGsapScriptAcorn(rawScript);
      for (const anim of readParsed.animations) {
        const provKind = anim.provenance?.kind;
        if (
          (provKind === 'loop' || provKind === 'helper' || provKind === 'runtime-dynamic') &&
          tokensToCheck.some(
            (tok) =>
              anim.targetSelector.includes(`#${tok}`) ||
              anim.targetSelector.includes(tok),
          )
        ) {
          return `Element is animated inside a ${provKind} script construct.`;
        }
      }
    } catch {
      // Fall back to SDK can() result
    }
  }
  return null;
}

export function classifyElementEditability(params: {
  comp: Composition;
  parsedForWrite: ParsedGsapAcornForWrite | null;
  rawScript: string;
  el: HyperFramesElement;
}): {
  editability: MotionEditabilityLevel;
  editabilityReason?: string;
  animationsLeftBehind?: string[];
} {
  const { comp, parsedForWrite, rawScript, el } = params;
  const imperativeReason = scriptImperativelyBindsElement(rawScript, parsedForWrite, el);
  if (imperativeReason) {
    return {
      editability: 'script-bound',
      editabilityReason: imperativeReason,
    };
  }

  const probeStart = Number(((el.start ?? 0) + 0.1).toFixed(3));
  const canRes = comp.can({
    type: 'setTiming',
    target: el.scopedId,
    start: probeStart,
  });

  if (!canRes.ok) {
    return {
      editability: 'script-bound',
      editabilityReason: canRes.message,
    };
  }

  const leftBehind = canRes.animationsLeftBehind ?? [];
  if (leftBehind.length === 0) {
    return { editability: 'direct' };
  }

  const allSplittable = leftBehind.every(
    (animId) => planSharedMultiSelectorTweenSplit(comp, parsedForWrite, animId) !== null,
  );
  if (allSplittable) {
    return {
      editability: 'splittable',
      editabilityReason: `Element shares multi-selector GSAP tween(s): ${leftBehind.join(', ')}`,
      animationsLeftBehind: leftBehind,
    };
  }

  return {
    editability: 'script-bound',
    editabilityReason: `Element has dynamic/non-splittable script animation(s): ${leftBehind.join(', ')}`,
    animationsLeftBehind: leftBehind,
  };
}
