import { ICON_STYLES } from '@antielement/shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { createDaemonProxy } from './daemonProxy.js';

type DaemonProxy = ReturnType<typeof createDaemonProxy>;

export interface PolymorphicToolHelpers {
  runTool: (fn: () => Promise<CallToolResult>) => Promise<CallToolResult>;
  toolSuccess: (text: string, structuredContent: Record<string, unknown>) => CallToolResult;
}

const LARGE_BASE64_KEYS = new Set([
  'gridBase64',
  'gridImageBase64',
  'templateBase64',
  'zipBase64',
]);

function compactMcpDomainResult(
  raw: Record<string, unknown>,
  includeBase64?: boolean,
): Record<string, unknown> {
  if (includeBase64) {
    return raw;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (LARGE_BASE64_KEYS.has(k) && typeof v === 'string' && v.length > 256) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

function buildDomainOpBody(
  op: string,
  topLevelArgs: Record<string, unknown>,
  params?: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {
    ...(params ?? {}),
  };
  for (const [k, v] of Object.entries(topLevelArgs)) {
    if (v !== undefined) {
      merged[k] = v;
    }
  }
  merged.op = op;
  return merged;
}

export function registerPolymorphicDomainTools(
  server: McpServer,
  proxy: DaemonProxy,
  helpers: PolymorphicToolHelpers,
): void {
  const { runTool, toolSuccess } = helpers;

  server.registerTool(
    'icon_artifact_op',
    {
      title: 'Run Icon Artifact Operation (Prepare / Compile / Select / Import / Sync / Export)',
      description:
        'Execute domain operations on a Tier 1 kind="icon" artifact: prepare multi-style reference grids, compile candidate sheets without overwriting approved icons, select/approve candidates with expectedRevision & per-icon locks.items protection, import SVGs, atomically sync @alias/name slots into a linked design canvas (423-guarded), or export an SVG/PNG ZIP pack.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1).describe('Icon artifact ID (or canvas ID when op="sync-canvas" with sourceArtifactId)'),
        op: z.enum([
          'prepare',
          'compile',
          'select',
          'import-svgs',
          'import-legacy',
          'sync-canvas',
          'export',
          'list',
          'history',
        ]),
        name: z.string().optional().describe('Icon name for op="history"'),
        style: z.enum(ICON_STYLES).optional(),
        brief: z.string().optional(),
        cells: z
          .array(
            z.object({
              name: z.string().min(1),
              source: z.string().optional(),
              versionId: z.string().optional(),
              reference: z.boolean().optional(),
              brief: z.string().optional(),
            }),
          )
          .optional()
          .describe('1..16 icon cells (1..9 for clay) when op="prepare"'),
        jobId: z.string().optional().describe('jobId from prepare when op="compile"'),
        imagePath: z.string().optional().describe('Local compiled grid PNG/JPEG path when op="compile"'),
        imageBase64: z.string().optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        changes: z
          .array(
            z.object({
              name: z.string().min(1),
              versionId: z.string().nullable(),
            }),
          )
          .optional()
          .describe('Icon approvals/rollbacks when op="select"'),
        icons: z
          .array(
            z.object({
              name: z.string().min(1),
              svg: z.string().min(1),
            }),
          )
          .optional()
          .describe('Direct SVG batch when op="import-svgs"'),
        targetArtifactId: z
          .string()
          .optional()
          .describe('Target design/design-system canvas artifactId to persist atomic slot updates when op="sync-canvas"'),
        alias: z.string().optional().describe('Reference alias (e.g. "nav") for op="sync-canvas"'),
        names: z.array(z.string().min(1)).optional(),
        expectedUpdatedAt: z.string().optional(),
        includeBase64: z.boolean().optional(),
        params: z.record(z.unknown()).optional(),
      },
    },
    ({ projectId, artifactId, op, includeBase64, params, ...rest }) =>
      runTool(async () => {
        const body = buildDomainOpBody(op, rest, params);
        const result = await proxy.invokeArtifactDomainOp(projectId, artifactId, 'icon-ops', body);
        const compact = compactMcpDomainResult(result, includeBase64);
        return toolSuccess(
          `Executed icon-ops "${op}" on "${artifactId}" in project "${projectId}".`,
          { projectId, artifactId, op, ...compact },
        );
      }),
  );

  server.registerTool(
    'font_artifact_op',
    {
      title: 'Run Font Artifact Operation (Prepare / Compile / Import / Specimen / Export)',
      description:
        'Execute domain operations on a Tier 1 kind="font" artifact: prepare SIL OFL skeleton glyph grids, compile generated grids into .ttf + .woff2 while preserving locked glyphs in locks.items, import audited local font files (.ttf/.otf/.woff/.woff2), update waterfall specimen settings, or export a self-contained Font Pack ZIP.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        op: z.enum(['prepare', 'compile', 'import-file', 'update-specimen', 'export', 'get']),
        jobId: z.string().optional(),
        skeletonPreset: z
          .enum([
            'inter-bold',
            'space-grotesk-bold',
            'plus-jakarta-sans-bold',
            'playfair-display-bold',
            'instrument-serif',
          ])
          .optional(),
        fontPath: z.string().optional().describe('Optional skeleton font path for op="prepare"'),
        charsetPreset: z.enum(['latin-upper', 'latin-lower', 'digits-punct']).optional(),
        customText: z.string().optional(),
        mode: z.enum(['latin', 'cjk']).optional(),
        styleBrief: z.string().optional(),
        allowCommercialRisk: z.boolean().optional(),
        familyName: z.string().optional(),
        styleName: z.string().optional(),
        weightClass: z.number().int().min(100).max(900).optional(),
        gridImagePath: z.string().optional().describe('Generated glyph grid image path for op="compile"'),
        gridImageBase64: z.string().optional(),
        mergeMode: z.enum(['auto', 'merge', 'replace']).optional(),
        filePath: z.string().optional().describe('Local .ttf/.otf/.woff/.woff2 path for op="import-file"'),
        fileName: z.string().optional(),
        fileBase64: z.string().optional(),
        sampleText: z.string().optional(),
        fontSize: z.number().optional(),
        waterfallSizes: z.array(z.number()).optional(),
        letterSpacing: z.number().optional(),
        lineHeight: z.number().optional(),
        includeBase64: z.boolean().optional(),
        params: z.record(z.unknown()).optional(),
      },
    },
    ({ projectId, artifactId, op, includeBase64, params, ...rest }) =>
      runTool(async () => {
        const body = buildDomainOpBody(op, rest, params);
        const result = await proxy.invokeArtifactDomainOp(projectId, artifactId, 'font-ops', body);
        const compact = compactMcpDomainResult(result, includeBase64);
        return toolSuccess(
          `Executed font-ops "${op}" on "${artifactId}" in project "${projectId}".`,
          { projectId, artifactId, op, ...compact },
        );
      }),
  );

  server.registerTool(
    'palette_artifact_op',
    {
      title: 'Run Palette Artifact Operation (OKLCH Ramp / Token Import / Contrast / Export)',
      description:
        'Execute domain operations on a Tier 0 kind="palette" artifact: generate perceptual OKLCH 50-950 color ramps and dual Light/Dark semantic tokens, import CSS (:root / @theme) or JSON design tokens, compute WCAG 2.1 AA/AAA + APCA Lc contrast ratios, or export tokens.css, Tailwind v4 @theme CSS, and tokens.json.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        op: z.enum(['generate-ramp', 'import-tokens', 'contrast', 'export', 'get']),
        seed: z.string().optional().describe('Seed hex or CSS oklch(...) color when op="generate-ramp"'),
        id: z.string().optional().describe('Ramp identifier (e.g. "primary", "neutral")'),
        name: z.string().optional().describe('Human-readable ramp name'),
        role: z.enum(['primary', 'secondary', 'neutral', 'semantic', 'custom']).optional(),
        steps: z.array(z.number().int().min(0).max(1000)).optional(),
        updateSemantic: z.boolean().optional(),
        source: z
          .union([z.string(), z.record(z.unknown())])
          .optional()
          .describe('CSS variables string or JSON tokens object when op="import-tokens"'),
        merge: z.boolean().optional(),
        fg: z.string().optional().describe('Foreground color for op="contrast"'),
        bg: z.string().optional().describe('Background color for op="contrast"'),
        format: z.enum(['css', 'zip']).optional(),
        includeBase64: z.boolean().optional(),
        params: z.record(z.unknown()).optional(),
      },
    },
    ({ projectId, artifactId, op, includeBase64, params, ...rest }) =>
      runTool(async () => {
        const body = buildDomainOpBody(op, rest, params);
        const result = await proxy.invokeArtifactDomainOp(
          projectId,
          artifactId,
          'palette-ops',
          body,
        );
        const compact = compactMcpDomainResult(result, includeBase64);
        return toolSuccess(
          `Executed palette-ops "${op}" on "${artifactId}" in project "${projectId}".`,
          { projectId, artifactId, op, ...compact },
        );
      }),
  );

  server.registerTool(
    'logo_artifact_op',
    {
      title: 'Run Logo Artifact Operation (Prepare / Compile / Select / Import / Sync / Brand Kit)',
      description:
        'Execute domain operations on a Tier 2 kind="logo" artifact: prepare 1024x1024 or 2x2 candidate logo templates, vectorize multi-color marks into cubic Bezier SVGs without 24px clamping, approve Lockup x Colorway variants (mark, wordmark, horizontal, stacked, favicon x full, mono-dark, mono-light), import custom SVGs, atomically sync @alias/lockup canvas slots (423-guarded), or export a full Brand Kit ZIP (.svg, multi-size favicon.ico, 180px & 512px PNGs).',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        op: z.enum([
          'prepare',
          'compile',
          'select',
          'import-svg',
          'sync-canvas',
          'export-brand-kit',
          'get',
        ]),
        lockup: z.enum(['mark', 'wordmark', 'horizontal', 'stacked', 'favicon']).optional(),
        colorway: z.enum(['full', 'mono-dark', 'mono-light']).optional(),
        mode: z.enum(['single', '2x2']).optional(),
        brandName: z.string().optional(),
        brief: z.string().optional(),
        palette: z.array(z.string()).optional(),
        jobId: z.string().optional(),
        imagePath: z.string().optional().describe('Generated logo sheet PNG/JPEG path for op="compile"'),
        imageBase64: z.string().optional(),
        maxColors: z.number().int().min(1).max(4).optional(),
        versionId: z.string().optional(),
        selections: z
          .array(
            z.object({
              lockup: z.enum(['mark', 'wordmark', 'horizontal', 'stacked', 'favicon']).optional(),
              colorway: z.enum(['full', 'mono-dark', 'mono-light']).optional(),
              versionId: z.string().min(1),
            }),
          )
          .optional(),
        autoDeriveMono: z.boolean().optional(),
        clearspaceRatio: z.number().min(0.05).max(1).optional(),
        svg: z.string().optional().describe('Sanitized <svg> markup when op="import-svg"'),
        expectedRevision: z.number().int().nonnegative().optional(),
        targetArtifactId: z
          .string()
          .optional()
          .describe('Target design/design-system canvas artifactId to persist atomic slot updates when op="sync-canvas"'),
        alias: z.string().optional().describe('Reference alias (e.g. "brand") for op="sync-canvas"'),
        lockups: z
          .array(z.enum(['mark', 'wordmark', 'horizontal', 'stacked', 'favicon']))
          .optional(),
        expectedUpdatedAt: z.string().optional(),
        includeBase64: z.boolean().optional(),
        params: z.record(z.unknown()).optional(),
      },
    },
    ({ projectId, artifactId, op, includeBase64, params, ...rest }) =>
      runTool(async () => {
        const body = buildDomainOpBody(op, rest, params);
        const result = await proxy.invokeArtifactDomainOp(projectId, artifactId, 'logo-ops', body);
        const compact = compactMcpDomainResult(result, includeBase64);
        return toolSuccess(
          `Executed logo-ops "${op}" on "${artifactId}" in project "${projectId}".`,
          { projectId, artifactId, op, ...compact },
        );
      }),
  );

  server.registerTool(
    'get_artifact_linked_assets',
    {
      title: 'Get Resolved Linked Assets & Outdated Upstream Refs for an Artifact',
      description:
        'Resolve an artifact\'s effective tiered references (Direct Ref > Transitive Design-System Ref > Built-in) into merged palette CSS variables, @font-face rules, and outdated upstream icon/logo snapshot notifications.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        inlineBase64: z
          .boolean()
          .optional()
          .describe('Include base64 data-URI font rules for offline static HTML export (default: false for compact inspection)'),
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    ({ projectId, artifactId, inlineBase64 }) =>
      runTool(async () => {
        const bundle = await proxy.getArtifactLinkedAssets(projectId, artifactId, {
          inlineBase64: inlineBase64 === true,
        });
        return toolSuccess(
          `Resolved ${bundle.resolvedRefs.length} linked reference(s) for "${artifactId}" (${bundle.fonts.length} font face(s), ${bundle.outdatedRefs.length} outdated icon/logo snapshot(s)).`,
          { ...bundle },
        );
      }),
  );
}
