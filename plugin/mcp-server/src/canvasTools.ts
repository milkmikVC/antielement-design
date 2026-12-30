import {
  CANVAS_MAX_CHANGES, CANVAS_MAX_GROUP_ID, CANVAS_MAX_SOURCE_QUERY, CANVAS_MAX_SOURCE_WINDOW,
  CANVAS_MAX_CONTEXT_LINES, CANVAS_MAX_RESULTS, CANVAS_MAX_OWNER, CANVAS_SOURCE_KINDS,
  HTML_ARTIFACT_KINDS, type CanvasViewResult,
} from '@antielement/shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { createDaemonProxy } from './daemonProxy.js';
import type { PolymorphicToolHelpers } from './polymorphicDomainTools.js';

const identity = {
  projectId: z.string().min(1),
  artifactId: z.string().min(1),
};
const expectedUpdatedAt = z.string().min(1).describe(
  'Use updatedAt from inspect_artifact_outline or the last successful write. Re-inspect on conflict.',
);
const editGroupId = z.string().trim().min(1).max(CANVAS_MAX_GROUP_ID).optional().describe(
  'Reuse one fresh ID across consecutive writes for this user request so they undo together.',
);
const editFields = { ...identity, expectedUpdatedAt: expectedUpdatedAt.optional(), editGroupId };

const viewFields = {
  dcId: z.string().trim().min(1).optional(),
  textQuery: z.string().trim().min(1).max(256).optional()
    .describe('Find one visible node by direct text or input placeholder, ignoring case.'),
  maxDepth: z.number().int().min(0).max(3).optional().describe('Child depth, default 1. Use 0 for a single node.'),
  screenshot: z.boolean().optional().describe('Include a PNG only if a visual check is needed.'),
};
const target = z.object(viewFields).strict();
const hasOneTarget = (value: z.infer<typeof target>) => Boolean(value.dcId) !== Boolean(value.textQuery);
const singleTarget = 'Supply either dcId or textQuery to check one component after saving.';
const verify = target.refine(hasOneTarget, singleTarget).optional().describe(
  'Get live nodes and styles after saving. For a visual check set screenshot=true here instead of a separate inspect_canvas_view.',
);
const verifySource = target.extend({ frameId: z.string().trim().min(1) })
  .refine(hasOneTarget, singleTarget).optional().describe(
    'Check the saved revision in an open frame using dcId or the new textQuery. Set screenshot=true only for visual checks.',
  );

// The PNG belongs only in the MCP image part.
function viewContent({ capture, ...view }: CanvasViewResult) {
  const data = { ...view, ...(capture && { capture: {
    rect: capture.rect, clipped: capture.clipped, width: capture.width, height: capture.height,
  } }) };
  const images = capture ? [{ type: 'image' as const, mimeType: 'image/png', data: capture.pngBase64 }] : [];
  return { data, images };
}

export function registerCanvasTools(
  server: McpServer,
  proxy: ReturnType<typeof createDaemonProxy>,
  { runTool, toolSuccess }: PolymorphicToolHelpers,
): void {
  // Inspection is read-only. Never turn a committed write into a retryable failure.
  async function savedResult<T extends { projectId: string; artifactId: string; meta: { updatedAt: string } }>(
    message: string, saved: T, check?: z.infer<typeof verifySource>,
  ) {
    if (!check) return toolSuccess(message, saved);
    const { projectId, artifactId, meta } = saved;
    try {
      const { data, images } = viewContent(await proxy.inspectCanvasView({
        ...check, projectId, artifactId, expectedUpdatedAt: meta.updatedAt,
      }));
      const verification = { status: 'observed', ...data };
      const result = toolSuccess(message + '\nLive view of saved revision: ' + JSON.stringify(verification),
        { ...saved, verification });
      result.content.push(...images);
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Live view unavailable.';
      return toolSuccess(message + '\nSaved. Live check unavailable: ' + reason +
        ' Do not repeat the write. Use inspect_canvas_view if a check is still needed.',
        { ...saved, verification: { status: 'unavailable', reason } });
    }
  }

  server.registerTool(
    'inspect_artifact_outline',
    {
      title: 'Inspect Canvas Structure, Editing Context or Source Excerpts',
      description:
        'Start HTML edits here. Returns the canvas version, locks, refs, manual edits and a compact frame outline. Use frameId + dcId for one element, query for region names, sourceQuery for saved HTML/CSS/JS matches with line numbers, startLine/endLine for a bounded range, or owner for related template/style/script blocks. Combine dcId and owner to inspect a component and its behavior together. Continue via nextOffset. Use inspect_canvas_view for visible runtime state. Never replay a truncated excerpt as a whole element.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        ...identity,
        frameId: z.string().optional().describe('Limit the structural outline to one frame.'),
        dcId: z.string().optional().describe('Read this data-dc-id within the frame.'),
        query: z.string().optional().describe('Filter regions by ID, component, class or visible text.'),
        maxDepth: z.number().int().min(1).max(10).optional(),
        sourceQuery: z.string().min(1).max(CANVAS_MAX_SOURCE_QUERY).optional().describe(
          'Literal by default, case sensitive. Searches saved source independently of the frameId filter.',
        ),
        sourceOffset: z.number().int().nonnegative().optional().describe(
          'Start a source window or continue searching at this UTF-16 offset.',
        ),
        sourceLimit: z.number().int().min(1).max(CANVAS_MAX_SOURCE_WINDOW).optional(),
        startLine: z.number().int().positive().optional().describe('First source line, inclusive (1-based).'),
        endLine: z.number().int().positive().optional().describe('Last source line, inclusive.'),
        contextLines: z.number().int().min(0).max(CANVAS_MAX_CONTEXT_LINES).optional()
          .describe('Lines before and after each match. Omit for short character excerpts.'),
        maxResults: z.number().int().min(1).max(CANVAS_MAX_RESULTS).optional(),
        caseSensitive: z.boolean().optional(),
        regex: z.boolean().optional().describe('Interpret sourceQuery as a time-limited regular expression, without slash delimiters.'),
        owner: z.string().min(1).max(CANVAS_MAX_OWNER).optional().describe('Component name on template[data-dc-id] or [data-ae-owner].'),
        include: z.array(z.enum(CANVAS_SOURCE_KINDS)).min(1).max(3).optional(),
        compact: z.boolean().optional().describe(
          'Defaults to true. Set false only for legacy unabridged innerHtml and outerHtml.',
        ),
      },
    },
    ({ projectId, artifactId, compact = true, ...options }) =>
      runTool(async () => {
        const outline = await proxy.getArtifactOutline(projectId, artifactId, {
          ...options,
          compact,
          maxDepth: options.maxDepth ?? (compact && !options.query ? 1 : undefined),
        });
        const summary = [
          `Artifact "${artifactId}" (${outline.totalHtmlBytes} bytes, ${outline.frames.length} frames in outline).`,
          outline.updatedAt && `updatedAt=${outline.updatedAt}`,
          outline.locked && 'LOCKED',
          outline.totalLines && `lines=${outline.totalLines}`,
          outline.sourceTruncated && 'Source abbreviated. Never write it back as a complete region.',
          outline.nextOffset !== undefined && `Continue with sourceOffset=${outline.nextOffset} and the same filters.`,
          options.dcId && !outline.element && 'No static element found. Search the source with sourceQuery.',
          outline.element?.truncated && 'Element abbreviated. Use sourceQuery to locate a unique edit.',
        ].filter(Boolean).join(' ');
        // Some hosts expose only text content to their model. Keep exact matches available there.
        const source = outline.sourceMatches ?? outline.sourceBlocks ?? outline.sourceSlice;
        const excerpt = source && outline.element
          ? { outerHtml: outline.element.outerHtml, source }
          : source ?? outline.element?.outerHtml ??
          outline.frames.map(({ frameId, title, locked, nodes }) => ({
            frameId, title, locked, ids: nodes.map(node => node.dcId),
          }));
        const message = compact && excerpt !== undefined
          ? summary + '\n' + JSON.stringify(excerpt)
          : summary;
        return toolSuccess(message, { ...outline });
      }),
  );

  server.registerTool(
    'inspect_canvas_view',
    {
      title: 'Inspect Live Canvas Nodes or Capture a Region',
      description:
        'Inspect a visible design in the vibit desktop. Returns actual text, frame-relative bounds, computed styles and bounded children. Use screenshot=true only when visual verification is needed, optionally with dcId, textQuery OR rect. Only pixels visible inside the active frame are returned. Check capture.clipped. Runtime-only nodes may have no editable source. Use inspect_artifact_outline for saved code.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        ...identity,
        frameId: z.string().min(1),
        ...viewFields,
        expectedUpdatedAt: expectedUpdatedAt.optional(),
        rect: z.object({
          x: z.number().nonnegative(), y: z.number().nonnegative(),
          width: z.number().positive(), height: z.number().positive(),
        }).optional().describe('Rectangle in frame CSS pixels, before canvas zoom. Requires screenshot=true without dcId.'),
      },
    },
    request => runTool(async () => {
      const { data, images } = viewContent(await proxy.inspectCanvasView(request));
      const result = toolSuccess(JSON.stringify(data), data);
      result.content.push(...images);
      return result;
    }),
  );

  server.registerTool(
    'update_canvas_elements',
    {
      title: 'Edit Text and Styles or Duplicate Canvas Components',
      description:
        'Apply a batch of direct edits to stable data-dc-id elements in one saved frame, with one version check and one save. Use text for plain-text leaves, style for CSS declarations, duplicateAs to insert a copy after the source and edit the copy. Returns remapped IDs. For visual checks pass verify with the containing dcId and screenshot=true in this call. For generated or shared code inspect its template or script instead.',
      inputSchema: {
        ...identity,
        expectedUpdatedAt,
        editGroupId,
        verify,
        frameId: z.string().min(1),
        changes: z.array(z.object({
          dcId: z.string().min(1),
          text: z.string().optional(),
          style: z.record(z.string()).optional().describe('Map of kebab-case CSS properties to values, e.g. {"font-size":"16px"}.'),
          duplicateAs: z.string().min(1).optional().describe('Fresh data-dc-id for a copy. Any supplied text or styles apply only to that copy.'),
        })).min(1).max(CANVAS_MAX_CHANGES),
      },
    },
    ({ projectId, artifactId, verify, ...input }) => runTool(async () => {
      const result = await proxy.patchArtifactElements(projectId, artifactId, input);
      const copies = result.duplicates.length ? ' Copies: ' + JSON.stringify(result.duplicates) : '';
      return savedResult(
        `Updated ${result.changedCount} elements in "${result.frameId}". updatedAt=${result.meta.updatedAt}` + copies,
        { projectId, artifactId, ...result },
        verify && { ...verify, frameId: result.frameId },
      );
    }),
  );

  server.registerTool(
    'patch_artifact_source',
    {
      title: 'Apply Exact Local Edits to Canvas Source',
      description:
        'For small text, CSS, template or script changes. Locate exact text with inspect_artifact_outline(sourceQuery), then send only the changed fragments. Each before must occur exactly once in the same revision. Overlapping, ambiguous or stale edits fail together. Never replace abbreviated assets. Use patch_artifact_element for structural changes.',
      inputSchema: {
        ...identity,
        expectedUpdatedAt,
        editGroupId,
        verify: verifySource,
        changes: z.array(z.object({ before: z.string().min(1), after: z.string() }))
          .min(1).max(CANVAS_MAX_CHANGES),
      },
    },
    ({ projectId, artifactId, verify, ...input }) =>
      runTool(async () => {
        const result = await proxy.patchArtifactSource(projectId, artifactId, input);
        return savedResult(
          `Applied ${result.changedCount} edits to "${artifactId}". updatedAt=${result.meta.updatedAt}`,
          { projectId, artifactId, ...result },
          verify,
        );
      }),
  );

  server.registerTool(
    'upsert_artifact',
    {
      title: 'Upsert Single-Layer Canvas Artifact',
      description:
        'Create or update a self-contained single-layer canvas HTML artifact (with labeled [data-ae-frame] frames at 1440px/390px) and broadcast changes to Electron. For new screens save a styled first region with stable data-dc-id slots, open_artifact immediately, then append meaningful regions via patch_artifact_element using one editGroupId. For small revisions prefer patch_artifact_source or patch_artifact_element. For direct continuations (same-conversation iterations, comment resolution, user-named canvas, or an active same-topic canvas open in desktop), reuse the existing artifactId; create a new artifactId for fresh distinct tasks or when existing canvases are large historical/imported collections (and ask briefly when ownership is ambiguous rather than silently mutating an unopened historical canvas). Existing user manual style overrides (<style data-ae-overrides="1">) are preserved automatically if omitted unless preserveStyleOverrides is explicitly set to false.',
      inputSchema: {
        ...editFields,
        html: z.string().min(1),
        title: z.string().optional(),
        description: z.string().optional(),
        kind: z.enum(HTML_ARTIFACT_KINDS).optional(),
        pinned: z.boolean().optional(),
        designSystemId: z.string().optional(),
        preserveStyleOverrides: z
          .boolean()
          .optional()
          .describe(
            'Defaults to true: automatically preserves existing user manual <style data-ae-overrides="1"> edits if omitted from html. Set false only when the user explicitly asks to reset/discard manual overrides.',
          ),
        preserveEditModeTweaks: z
          .boolean()
          .optional()
          .describe(
            'Defaults to true: preserves user-adjusted Tweaks overrides (tweaks.json userOverrides) across iterations while updating untouched designDefaults. Set false only when the user explicitly asks to reset their manual Tweaks to new design defaults.',
          ),
        explicitDesignDefaults: z
          .record(z.unknown())
          .optional()
          .describe(
            'Optional explicit designDefaults map for /*EDITMODE-BEGIN*/ parameters (useful when updating a design default underneath an active userOverride while HTML still carries effectiveValues).',
          ),
      },
    },
    ({ projectId, artifactId, ...input }) =>
      runTool(async () => {
        const result = await proxy.upsertArtifact(projectId, artifactId, input);
        const preservedNote =
          result.preservedStyleOverridesCount && result.preservedStyleOverridesCount > 0
            ? ` (auto-preserved ${result.preservedStyleOverridesCount} user manual style override rule(s))`
            : '';
        const preservedTweaksCount = result.tweakState
          ? Object.keys(result.tweakState.userOverrides).length
          : 0;
        const tweakPreservedNote =
          preservedTweaksCount > 0
            ? ` (preserved ${preservedTweaksCount} user tweak override(s))`
            : '';
        return toolSuccess(
          `Saved artifact "${artifactId}" ("${result.meta.title}")${preservedNote}${tweakPreservedNote}. updatedAt=${result.meta.updatedAt}`,
          {
            ...result,
          },
        );
      }),
  );

  server.registerTool(
    'patch_artifact_frame',
    {
      title: 'Patch or Append Single Frame in Artifact',
      description:
        'Surgically replace a single [data-ae-frame] block (or append a new frame with createIfMissing: true) inside an existing Artifact without touching untouched/locked sibling frames, /*EDITMODE-BEGIN*/ defaults, user manual styleOverrides (<style data-ae-overrides="1">), or bundle assets. Prefer this over upsert_artifact when revising one frame or adding a page to an Artifact with locked frames/elements or manual style edits.',
      inputSchema: {
        ...editFields,
        frameId: z.string().min(1),
        html: z.string().min(1).describe('Replacement HTML for the target frame (either full <section data-ae-frame="..."> wrapper or inner HTML)'),
        title: z.string().optional(),
        note: z.string().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        createIfMissing: z.boolean().optional().describe('Set true to append a new frame if frameId does not exist yet'),
        preserveStyleOverrides: z
          .boolean()
          .optional()
          .describe(
            'Defaults to true: automatically preserves existing frame <style data-ae-overrides="1"> rules if omitted. Set false only when explicitly discarding user manual style edits.',
          ),
      },
    },
    ({ projectId, artifactId, frameId, ...input }) =>
      runTool(async () => {
        const result = await proxy.patchArtifactFrame(projectId, artifactId, frameId, input);
        const preservedNote =
          result.preservedStyleOverridesCount && result.preservedStyleOverridesCount > 0
            ? ` (auto-preserved ${result.preservedStyleOverridesCount} user manual style override rule(s))`
            : '';
        const twNote = result.tailwindCompiled ? ' [Workspace Tailwind compiled & inlined]' : '';
        return toolSuccess(
          `${result.created ? 'Appended' : 'Patched'} frame "${result.frameId}" in artifact "${artifactId}"${preservedNote}${twNote}. updatedAt=${result.meta.updatedAt}`,
          { projectId, artifactId, ...result },
        );
      }),
  );

  server.registerTool(
    'patch_artifact_element',
    {
      title: 'Surgically Patch Element by data-dc-id',
      description:
        'Append a visible region during progressive generation or replace, update, insert around, or remove a single [data-dc-id] element inside an unlocked [data-ae-frame] without touching surrounding DOM or locked sibling frames. Automatically preserves user manual styleOverrides and recompiles + statically inlines the linked workspace Tailwind CSS so any Tailwind utility classes you write render accurately.',
      inputSchema: {
        ...editFields,
        verify,
        frameId: z.string().min(1).describe('Target unlocked [data-ae-frame] ID (e.g. "proposal")'),
        dcId: z.string().min(1).describe('Target element data-dc-id inside the frame'),
        mode: z
          .enum([
            'replace_inner',
            'replace_outer',
            'insert_before',
            'insert_after',
            'append',
            'prepend',
            'remove',
          ])
          .optional()
          .describe('Patch operation mode (default: "replace_inner")'),
        html: z
          .string()
          .optional()
          .describe('HTML fragment to inject/replace (can use the project real Tailwind utility classes & tokens)'),
        className: z
          .string()
          .optional()
          .describe('Optional replacement class attribute for the target element itself (for replace_inner/append/prepend or class-only updates)'),
        preserveStyleOverrides: z
          .boolean()
          .optional()
          .describe('Preserve existing user manual styleOverrides (default: true)'),
        compileTailwind: z
          .boolean()
          .optional()
          .describe('Compile & statically inline workspace Tailwind CSS (defaults to auto)'),
      },
    },
    ({ projectId, artifactId, frameId, dcId, verify, ...input }) =>
      runTool(async () => {
        const effectiveMode = input.mode ?? 'replace_inner';
        const trimmedHtml = typeof input.html === 'string' ? input.html.trim() : '';
        if (
          (effectiveMode === 'replace_outer' ||
            effectiveMode === 'insert_before' ||
            effectiveMode === 'insert_after' ||
            effectiveMode === 'append' ||
            effectiveMode === 'prepend') &&
          !trimmedHtml
        ) {
          throw new Error(
            `patch_artifact_element mode "${effectiveMode}" requires a non-empty "html" fragment (use mode "remove" to delete an element).`,
          );
        }
        if (
          effectiveMode === 'replace_inner' &&
          input.html === undefined &&
          input.className === undefined
        ) {
          throw new Error(
            'patch_artifact_element mode "replace_inner" requires "html" and/or "className".',
          );
        }
        const result = await proxy.patchArtifactElement(projectId, artifactId, frameId, dcId, input);
        const twNote = result.tailwindCompiled ? ' [Workspace Tailwind recompiled & inlined]' : '';
        return savedResult(
          `Patched element "${result.dcId}" (${result.mode}) in frame "${result.frameId}" of "${artifactId}"${twNote}. updatedAt=${result.meta.updatedAt}`,
          { projectId, artifactId, ...result },
          verify && { ...verify, frameId: result.frameId },
        );
      }),
  );
}
