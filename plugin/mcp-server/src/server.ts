import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_ARTIFACT_KINDS, HTML_ARTIFACT_KINDS, TYPED_ARTIFACT_KINDS, ICON_STYLES,
  APP_VERSION,
  BUILTIN_CURATED_FONTS,
  type AiHostId,
  type ArtifactKind,
  type ArtifactRef,
  type ArtifactSummary,
} from '@antielement/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import STUDIO_ICON_SVG from '../../assets/logo.svg?raw';
import { createDaemonProxy, DaemonUnavailableError } from './daemonProxy.js';
import {
  formatArtifactTweakStateSection,
  formatArtifactVendorLibsSection,
  formatWorkspaceMotionProfileSection,
  sanitizeArtifactDetailForMcp,
} from './motionMetadataFormatter.js';
import { registerPolymorphicDomainTools } from './polymorphicDomainTools.js';
import {
  formatMotionCommentLine,
  getHostCommandToken,
  type CommentWithMotionResolution,
} from './ui/motionAnchor.js';
import { registerVideoMotionTools } from './videoMotionTools.js';

export const STUDIO_PANE_URI = 'ui://antielement/studio-pane.html';
export const STUDIO_PANE_MIME = 'text/html;profile=mcp-app';

const STUDIO_ICON_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(STUDIO_ICON_SVG, 'utf8').toString('base64')}`;

const STUDIO_PANE_RESOURCE_META = {
  ui: {
    prefersBorder: false,
  },
  'openai/ui': {
    preferredDisplayMode: 'fullscreen',
    availableDisplayModes: ['inline', 'fullscreen'],
  },
} as const;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface StudioMcpServerOptions {
  homeDir?: string;
  uiHtmlPath?: string;
  clientHost?: AiHostId;
  instanceId?: string;
}

function toolError(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

function toolSuccess(text: string, structuredContent: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    structuredContent,
  };
}

async function runTool(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return toolError(error);
  }
}

function formatMotionCommentsBlock(
  comments: readonly CommentWithMotionResolution[],
  clientHost: string,
): string {
  const lines = comments
    .map((c) => formatMotionCommentLine(c))
    .filter((line): line is string => Boolean(line));
  if (lines.length === 0) {
    return '';
  }
  const cmd = getHostCommandToken(clientHost, 'design-comments');
  return `\nSpatiotemporal Motion Comments (${lines.length} — resolve via ${cmd}):\n${lines.join('\n')}`;
}

export function createStudioMcpServer(options: StudioMcpServerOptions = {}): McpServer {
  const proxy = createDaemonProxy({
    homeDir: options.homeDir,
    clientHost: options.clientHost,
    instanceId: options.instanceId,
  });

  const server = new McpServer({
    name: 'antielement-design-studio',
    title: 'vibit',
    version: APP_VERSION,
    icons: [
      {
        src: STUDIO_ICON_DATA_URI,
        mimeType: 'image/svg+xml',
        sizes: ['any'],
      },
    ],
  });

  server.registerResource(
    'antielement-studio-pane',
    STUDIO_PANE_URI,
    {
      title: 'vibit',
      description: 'Live artifact preview and pending canvas comment bridge for vibit.',
      mimeType: STUDIO_PANE_MIME,
      _meta: { ...STUDIO_PANE_RESOURCE_META },
    },
    async () => {
      const htmlPath =
        process.env.ANTIELEMENT_PANE_HTML ??
        options.uiHtmlPath ??
        path.join(__dirname, 'studio-pane.html');
      const html = await fs.readFile(htmlPath, 'utf8');
      return {
        contents: [
          {
            uri: STUDIO_PANE_URI,
            mimeType: STUDIO_PANE_MIME,
            text: html,
            _meta: { ...STUDIO_PANE_RESOURCE_META },
          },
        ],
      };
    },
  );

  // --- Model-visible tools ---

  server.registerTool(
    'get_daemon_status',
    {
      title: 'Get Local Daemon Status',
      description:
        'Check whether the local vibit Daemon is running and return its port, PID, and uptime.',
    },
    async () => {
      try {
        const { info, health } = await proxy.getHealth();
        return toolSuccess(
          `Daemon online on http://${info.host}:${info.port} (pid=${info.pid}).`,
          { ok: true, info, health },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return toolSuccess(message, {
          ok: false,
          info: error instanceof DaemonUnavailableError ? error.daemonInfo : undefined,
          error: message,
        });
      }
    },
  );

  server.registerTool(
    'list_projects',
    {
      title: 'List Design Projects',
      description:
        'List all design projects stored under ~/.vibit/projects/ via the local Daemon. Pass optional workspacePath (your current repo or Git worktree path) to automatically match the linked project across the main repo and any sibling Git worktrees.',
      inputSchema: {
        workspacePath: z
          .string()
          .optional()
          .describe(
            'Optional current codebase or Git worktree directory path to match against linked projects (auto-matches across Git worktrees via shared gitCommonDir)',
          ),
      },
    },
    ({ workspacePath }) =>
      runTool(async () => {
        const { projects, workspaceMatch } = await proxy.listProjectsWithMatch(workspacePath);
        const matchSuffix = workspaceMatch
          ? ` Matched workspace -> "${workspaceMatch.projectId}" (${workspaceMatch.reason}).`
          : workspacePath
            ? ' No project matched the provided workspacePath.'
            : '';
        return toolSuccess(
          (projects.length === 0
            ? 'No design projects found under ~/.vibit/projects/.'
            : `Found ${projects.length} design project(s): ${projects.map((p) => p.id).join(', ')}.`) +
            matchSuffix,
          { projects, ...(workspacePath ? { workspaceMatch } : {}) },
        );
      }),
  );

  server.registerTool(
    'create_project',
    {
      title: 'Create Design Project',
      description:
        'Initialize a new design project under ~/.vibit/projects/<id>/ with DESIGN.md and optional workspacePath.',
      inputSchema: {
        id: z.string().min(1).describe('Alphanumeric/hyphen/underscore project ID'),
        name: z.string().min(1).describe('Human-readable project name'),
        workspacePath: z.string().optional().describe('Optional linked code repository path'),
        workspacePaths: z
          .array(z.string())
          .optional()
          .describe('Optional list of linked code repository paths (multi-repo + Git worktree aware)'),
        tailwindCssPath: z
          .string()
          .optional()
          .describe('Optional path to the workspace Tailwind CSS entry file (auto-discovered when omitted)'),
        designSystem: z.string().optional().describe('Optional initial DESIGN.md content'),
      },
    },
    ({ id, name, workspacePath, workspacePaths, tailwindCssPath, designSystem }) =>
      runTool(async () => {
        const project = await proxy.createProject({
          id,
          name,
          workspacePath,
          workspacePaths,
          tailwindCssPath,
          designSystem,
        });
        return toolSuccess(`Created design project "${project.id}" (${project.name}).`, {
          project,
        });
      }),
  );

  server.registerTool(
    'update_project',
    {
      title: 'Update Design Project Settings',
      description:
        'Update an existing design project name, linked workspacePath (used for automatic Tailwind CSS compilation), or explicit tailwindCssPath override.',
      inputSchema: {
        projectId: z.string().min(1),
        name: z.string().min(1).optional(),
        workspacePath: z
          .string()
          .nullable()
          .optional()
          .describe('Single linked codebase root path (or null to clear)'),
        workspacePaths: z
          .array(z.string())
          .nullable()
          .optional()
          .describe('Full list of linked code repository paths (multi-repo + Git worktree aware, or null/[] to clear)'),
        tailwindCssPath: z
          .string()
          .nullable()
          .optional()
          .describe('Optional explicit Tailwind CSS entry path (or null to auto-discover)'),
      },
    },
    ({ projectId, name, workspacePath, workspacePaths, tailwindCssPath }) =>
      runTool(async () => {
        const project = await proxy.updateProject(projectId, {
          ...(name !== undefined ? { name } : {}),
          ...(workspacePath !== undefined ? { workspacePath } : {}),
          ...(workspacePaths !== undefined ? { workspacePaths } : {}),
          ...(tailwindCssPath !== undefined ? { tailwindCssPath } : {}),
        });
        const linkedCount = project.workspaces?.length ?? (project.workspacePath ? 1 : 0);
        return toolSuccess(
          `Updated project "${project.id}"${linkedCount > 0 ? ` (${linkedCount} linked workspace(s))` : ''}.`,
          { project },
        );
      }),
  );

  server.registerTool(
    'get_project_state',
    {
      title: 'Get Project State',
      description:
        'Return the project manifest (artifacts list), DESIGN.md content, and workspaceMotionProfile (read-only scan of linked codebase package.json for motion, framer-motion, gsap, @paper-design/shaders, three, and Tailwind/CSS animation plugins).',
      inputSchema: {
        projectId: z.string().min(1),
      },
    },
    ({ projectId }) =>
      runTool(async () => {
        const snapshot = await proxy.getProjectSnapshot(projectId);
        const dsLocked = Boolean(
          snapshot.project.designSystemLocked ||
            (snapshot.project.primaryDesignSystemId &&
              snapshot.project.artifacts.some(
                (a) =>
                  a.id === snapshot.project.primaryDesignSystemId &&
                  a.kind === 'design-system' &&
                  a.locked,
              )),
        );
        const lockedArtifacts = snapshot.project.artifacts.filter((a) => a.locked).length;
        const archivedArtifacts = snapshot.project.artifacts.filter((a) => a.archived).length;
        const activeCount = snapshot.project.artifacts.length - archivedArtifacts;
        const lockNote = `Design System: ${dsLocked ? 'LOCKED' : 'UNLOCKED (evolving)'}${lockedArtifacts > 0 ? `, ${lockedArtifacts} locked artifact(s)` : ''}${archivedArtifacts > 0 ? `, ${archivedArtifacts} archived` : ''}`;
        const motionSection = formatWorkspaceMotionProfileSection(snapshot.workspaceMotionProfile);
        return toolSuccess(
          `Project "${snapshot.project.id}" has ${activeCount} active artifact(s) (${lockNote}).${motionSection}`,
          {
            ...snapshot,
            workspaceMotionProfile: snapshot.workspaceMotionProfile ?? null,
            designSystemLocked: dsLocked,
          },
        );
      }),
  );

  server.registerTool(
    'get_design_system',
    {
      title: 'Get DESIGN.md',
      description:
        'Read the DESIGN.md brand, token contract, and lock status for a design project (also reports if a structured v2 design-system package exists).',
      inputSchema: {
        projectId: z.string().min(1),
      },
    },
    ({ projectId }) =>
      runTool(async () => {
        const [dsState, pkgState] = await Promise.all([
          proxy.getDesignSystem(projectId),
          proxy.getDesignSystemPackage(projectId).catch(() => null),
        ]);
        const hasV2 = Boolean(pkgState?.package);
        const lockBanner = dsState.locked
          ? '[Design System Status: LOCKED — frozen baseline, do not modify]'
          : '[Design System Status: UNLOCKED — evolving, ask user before syncing major updates]';
        return toolSuccess(`${lockBanner}\n\n${dsState.content || '(empty DESIGN.md)'}`, {
          projectId,
          content: dsState.content,
          locked: dsState.locked,
          hasStructuredPackage: hasV2,
          ...(pkgState?.package
            ? {
                packageTitle: pkgState.package.title,
                componentCount: pkgState.package.componentCount ?? 0,
                assetCount: pkgState.package.assetCount ?? 0,
              }
            : {}),
        });
      }),
  );

  server.registerTool(
    'upsert_design_system',
    {
      title: 'Upsert DESIGN.md',
      description: 'Write or update the DESIGN.md token & aesthetic contract for a design project.',
      inputSchema: {
        projectId: z.string().min(1),
        content: z.string(),
      },
    },
    ({ projectId, content }) =>
      runTool(async () => {
        const result = await proxy.upsertDesignSystem(projectId, content);
        return toolSuccess(`Updated DESIGN.md for "${projectId}" at ${result.updatedAt}.`, {
          projectId,
          ...result,
        });
      }),
  );

  server.registerTool(
    'get_design_system_package',
    {
      title: 'Get Structured Design System Package (v2)',
      description:
        'Fetch the full structured Design System v2 package (tokens, component index, asset inventory, nav, and docs) for a project or a specific design-system artifact.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z
          .string()
          .optional()
          .describe('Optional design-system artifactId; omit to read the project-level design-system/ package'),
      },
    },
    ({ projectId, artifactId }) =>
      runTool(async () => {
        const res = await proxy.getDesignSystemPackage(projectId, artifactId);
        const lockLabel = res.locked ? ' [LOCKED]' : ' [UNLOCKED]';
        const summary = res.package
          ? `Design System v2 "${res.package.title}"${lockLabel} (${res.package.componentCount ?? 0} components, ${res.package.assetCount ?? 0} assets, ${res.package.files.length} files).`
          : `Legacy Design System (v1)${lockLabel} for "${projectId}"${artifactId ? `/${artifactId}` : ''}: no structured v2 package yet.`;
        return toolSuccess(summary, { projectId, ...res });
      }),
  );

  server.registerTool(
    'get_design_system_file',
    {
      title: 'Read File Inside Design System Package',
      description:
        'Read a specific file (such as tokens.json, components/bundle.css, components/index.d.ts, component README.md, or SVG asset) from the structured design-system/ directory.',
      inputSchema: {
        projectId: z.string().min(1),
        path: z.string().min(1).describe('Relative path inside design-system/, e.g. "tokens.json" or "components/bundle.css"'),
        artifactId: z.string().optional(),
      },
    },
    ({ projectId, path: relPath, artifactId }) =>
      runTool(async () => {
        const file = await proxy.getDesignSystemFile(projectId, relPath, artifactId);
        return toolSuccess(`Read "${file.path}" (${file.size} bytes, ${file.mimeType}).`, {
          projectId,
          ...file,
        });
      }),
  );

  server.registerTool(
    'upsert_design_system_package',
    {
      title: 'Upsert Structured Design System Package (v2)',
      description:
        'Create or upgrade a structured Design System v2 package (tokens, README guidelines, bundle.css, typeDefs, @dsCard component previews, and SVG asset groups), sync DESIGN.md + design-system/, and generate the visual-only Design System canvas artifact.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z
          .string()
          .optional()
          .describe('Optional existing or new design-system artifactId (pass existing ID to upgrade a legacy v1 system in place)'),
        title: z.string().optional(),
        namespace: z.string().optional(),
        tagline: z.string().optional(),
        tokens: z.record(z.unknown()).describe('Structured DesignSystemTokens object (color, type, spacing, radius, shadow, squircle, layout, motion)'),
        fonts: z
          .array(
            z.object({
              family: z.string().min(1),
              file: z.string().optional().describe('Optional filename inside fonts/, e.g. "fonts/google-sans.woff2"'),
              sourcePath: z.string().optional().describe('Absolute local path to a .woff2/.woff/.ttf/.otf font file in the codebase or node_modules'),
              contentBase64: z.string().optional().describe('Optional base64-encoded font binary if not using sourcePath'),
              weight: z.string().optional(),
              style: z.string().optional(),
              unicodeRange: z.string().optional(),
            }),
          )
          .optional()
          .describe('Real font binary files discovered in the codebase to bundle into design-system/fonts/ and embed as @font-face'),
        readme: z.string().optional().describe('Engineering & visual guidelines Markdown (stored in README.md and synced to DESIGN.md, kept off the canvas)'),
        bundleCss: z.string().optional(),
        typeDefs: z.string().optional(),
        componentPreviews: z
          .array(
            z.object({
              name: z.string().min(1),
              group: z.string().optional(),
              subtitle: z.string().optional(),
              height: z.number().optional(),
              html: z.string().min(1),
              readme: z.string().optional(),
            }),
          )
          .optional(),
        assetGroups: z
          .record(
            z.object({
              name: z.string().min(1),
              tile: z.enum(['xs', 's', 'm', 'l']).optional(),
              readme: z.string().optional(),
              files: z.array(
                z.object({
                  name: z.string().min(1),
                  content: z.string(),
                  encoding: z.enum(['utf8', 'base64']).optional(),
                  mimeType: z.string().optional(),
                }),
              ),
            }),
          )
          .optional(),
        syncToProject: z.boolean().optional(),
        generateArtifact: z.boolean().optional(),
      },
    },
    ({ projectId, tokens, ...rest }) =>
      runTool(async () => {
        const result = await proxy.upsertDesignSystemPackage(projectId, {
          ...rest,
          tokens: tokens as never,
        });
        return toolSuccess(
          `Saved Design System v2 "${result.package.title}" (${result.package.componentCount ?? 0} components, ${result.package.assetCount ?? 0} assets)${result.artifact ? ` as artifact "${result.artifact.meta.id}"` : ''}.`,
          { projectId, ...result },
        );
      }),
  );

  server.registerTool(
    'get_artifact',
    {
      title: 'Get Artifact HTML/Payload, Refs, 3-Layer Tweaks, Vendor Lib Status, Style Overrides, Comments & Locks',
      description:
        'Fetch polymorphic artifact metadata (kind, locked state, tiered refs, summary), HTML source (for design/design-system canvases) or structured JSON payload (for icon/font/palette/logo artifacts), 3-layer tweakState (designDefaults, userOverrides, effectiveValues), lightweight vendorLibs status metadata (never raw vendor script strings), user manual element styleOverrides (<style data-ae-overrides="1">), comments, and frame/element/item locks. Read this before iterating on a canvas or structured artifact. For video (kind=motion), use get_motion_artifact to read the timeline, source files and revision.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
      },
    },
    ({ projectId, artifactId }) =>
      runTool(async () => {
        const detail = sanitizeArtifactDetailForMcp(await proxy.getArtifact(projectId, artifactId));
        const kind = detail.meta.kind ?? 'design';
        const refs = detail.meta.refs ?? [];
        const lockParts: string[] = [];
        if (detail.meta.locked) {
          lockParts.push('LOCKED ARTIFACT (do not modify)');
        }
        if (detail.locks.frames.length > 0) {
          lockParts.push(`Locked frames: [${detail.locks.frames.join(', ')}]`);
        }
        if (detail.locks.elements.length > 0) {
          const elDesc = detail.locks.elements
            .map((e) => `${e.frameId}:${e.dcId ? `#${e.dcId}` : e.selector}${e.label ? ` (${e.label})` : ''}`)
            .join(', ');
          lockParts.push(`Locked elements: [${elDesc}]`);
        }
        if (detail.locks.items && detail.locks.items.length > 0) {
          lockParts.push(`Locked items: [${detail.locks.items.join(', ')}]`);
        }
        if (detail.locks.motion) {
          const ml = detail.locks.motion;
          if (ml.artifact) lockParts.push('Motion artifact locked');
          if (ml.compositions.length > 0) lockParts.push(`Locked compositions: [${ml.compositions.join(', ')}]`);
          if (ml.elements.length > 0) lockParts.push(`Locked motion elements: [${ml.elements.join(', ')}]`);
          if (ml.tracks.length > 0) lockParts.push(`Locked motion tracks: [${ml.tracks.join(', ')}]`);
        }
        const lockSummary = lockParts.length > 0 ? ` — ${lockParts.join('; ')}` : '';
        const refsNote =
          refs.length > 0
            ? `, ${refs.length} ref(s): [${refs.map((r) => `${r.alias}->${r.artifactId}(${r.kind})`).join(', ')}]`
            : '';

        if (kind === 'motion') {
          return toolSuccess(
            `Artifact "${artifactId}" [kind=motion] (${detail.comments.length} comments${refsNote}${lockSummary}). Read get_motion_artifact for the timeline and current revision before editing with expectedRevision.`,
            { ...detail, refs },
          );
        }

        if (kind === 'icon' || kind === 'font' || kind === 'palette' || kind === 'logo') {
          const payloadKeys = detail.payload ? Object.keys(detail.payload) : [];
          return toolSuccess(
            `Artifact "${artifactId}" [kind=${kind}] (${detail.payload ? `${payloadKeys.length} payload key(s)` : 'empty payload'}, ${detail.comments.length} comments${refsNote}${lockSummary}).`,
            {
              ...detail,
              payload: detail.payload ?? null,
              refs,
            },
          );
        }

        const overrides = detail.styleOverrides ?? [];
        let overrideSection = '';
        if (overrides.length > 0) {
          const lines = overrides.map((rule) => {
            const props = Object.entries(rule.properties)
              .map(([k, v]) => `${k}: ${v}`)
              .join('; ');
            const scope = rule.frameId ? `frame "${rule.frameId}" -> ${rule.selector}` : rule.cssSelector;
            return `- ${scope}: ${props}`;
          });
          overrideSection =
            `\n\n[USER MANUAL STYLE OVERRIDES — ${overrides.length} element(s) edited directly in vibit]\n` +
            `Respect and preserve these user-edited properties unless the user explicitly asks to change or revert them:\n` +
            `${lines.join('\n')}\n` +
            `(Stored in <style id="ae-style-overrides" data-ae-overrides="1">. Keep matching selectors/data-dc-id intact; omitting this style tag on upsert_artifact/patch_artifact_frame auto-preserves these rules, or include an updated <style data-ae-overrides="1"> / set preserveStyleOverrides: false only when the user explicitly asks to override them.)`;
        }
        const tweakSection = formatArtifactTweakStateSection(detail.tweakState);
        const vendorLibsSection = formatArtifactVendorLibsSection(detail.vendorLibs);
        const tweakOverrideCount = detail.tweakState
          ? Object.keys(detail.tweakState.userOverrides).length
          : 0;
        const tweakNote =
          tweakOverrideCount > 0 ? `, ${tweakOverrideCount} user tweak override(s)` : '';
        const vendorNote =
          detail.vendorLibs && detail.vendorLibs.length > 0
            ? `, ${detail.vendorLibs.length} motion lib(s)`
            : '';
        return toolSuccess(
          `Artifact "${artifactId}" (${detail.html.length} chars, ${detail.comments.length} comments, ${overrides.length} manual style override(s)${tweakNote}${vendorNote}${refsNote}${lockSummary}).${overrideSection}${tweakSection}${vendorLibsSection}`,
          {
            ...detail,
            payload: detail.payload ?? null,
            refs,
          },
        );
      }),
  );

  server.registerTool(
    'upsert_artifact',
    {
      title: 'Upsert Single-Layer Canvas Artifact',
      description:
        'Create or update a self-contained single-layer canvas HTML artifact (with labeled [data-ae-frame] frames at 1440px/390px) and broadcast hot reload to Electron. For direct continuations (same-conversation iterations, comment resolution, user-named canvas, or an active same-topic canvas open in desktop), reuse the existing artifactId; create a new artifactId for fresh distinct tasks or when existing canvases are large historical/imported collections (and ask briefly when ownership is ambiguous rather than silently mutating an unopened historical canvas). Existing user manual style overrides (<style data-ae-overrides="1">) are preserved automatically if omitted unless preserveStyleOverrides is explicitly set to false.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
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
          `Saved artifact "${artifactId}" ("${result.meta.title}")${preservedNote}${tweakPreservedNote}.`,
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
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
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
          `${result.created ? 'Appended' : 'Patched'} frame "${result.frameId}" in artifact "${artifactId}"${preservedNote}${twNote}.`,
          { projectId, artifactId, ...result },
        );
      }),
  );

  server.registerTool(
    'capture_live_page',
    {
      title: 'Capture Live Page to Canvas',
      description:
        'Capture a running local or remote web page (e.g. React + Tailwind + shadcn app on localhost) at 1:1 fidelity directly into an vibit Artifact. Automatically preserves rendered DOM, stylesheets, SVG/charts, images, semantic data-dc-id anchors, and React dev component source hints; compiles and statically inlines the linked workspace Tailwind CSS; creates a locked baseline frame plus an editable 1:1 proposal clone by default; and returns a compact structural outline so you can surgically edit target regions with patch_artifact_element instead of hand-copying existing UI.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1).describe('Artifact ID to create or overwrite with the captured canvas'),
        url: z.string().url().describe('Live page URL to capture (e.g. http://127.0.0.1:5173/dashboard)'),
        title: z.string().optional().describe('Optional Artifact title'),
        description: z.string().optional().describe('Optional Artifact description'),
        frameId: z.string().optional().describe('Baseline frame ID (default: "baseline")'),
        frameTitle: z.string().optional().describe('Baseline frame display title'),
        frameNote: z.string().optional().describe('Baseline frame subtitle note'),
        createProposalFrame: z
          .boolean()
          .optional()
          .describe('Clone an editable 1:1 proposal frame beside the baseline (default: true)'),
        proposalFrameId: z.string().optional().describe('Editable proposal frame ID (default: "proposal")'),
        proposalFrameTitle: z.string().optional().describe('Editable proposal frame title'),
        proposalFrameNote: z.string().optional().describe('Editable proposal frame note'),
        lockBaseline: z
          .boolean()
          .optional()
          .describe('Automatically lock the baseline frame when createProposalFrame is true (default: true)'),
        width: z.number().int().min(320).max(3840).optional().describe('Viewport width in px (default: 1440)'),
        height: z.number().int().min(400).max(4000).optional().describe('Viewport height in px (default: 900)'),
        selector: z.string().optional().describe('Optional CSS selector to capture a specific region instead of full body'),
        waitForSelector: z.string().optional().describe('Optional CSS selector to wait for before capturing'),
        waitMs: z.number().int().min(0).max(15000).optional().describe('Extra settle delay in ms after load (default: 600)'),
        cdpUrl: z
          .string()
          .optional()
          .describe('Optional existing Chrome/Edge CDP endpoint (e.g. http://127.0.0.1:9222) to reuse an authenticated browser session'),
        cookies: z
          .array(
            z.object({
              name: z.string().min(1),
              value: z.string(),
              domain: z.string().optional(),
              path: z.string().optional(),
              url: z.string().optional(),
            }),
          )
          .optional()
          .describe('Optional cookies to inject before navigation'),
        headers: z.record(z.string()).optional().describe('Optional extra HTTP headers (e.g. Authorization)'),
        localStorage: z
          .record(z.string())
          .optional()
          .describe('Optional localStorage entries to seed before page scripts run'),
        mockRoutes: z
          .array(
            z.object({
              urlPattern: z
                .string()
                .min(1)
                .describe('Glob (with *) or substring matched against request URL, e.g. "*/api/venues*"'),
              method: z.string().optional().describe('Optional HTTP method filter (e.g. GET, POST)'),
              status: z.number().int().min(100).max(599).optional().describe('HTTP status code (default: 200)'),
              contentType: z.string().optional().describe('Optional Content-Type header'),
              headers: z.record(z.string()).optional().describe('Optional extra response headers'),
              body: z
                .unknown()
                .describe('JSON-serializable object/array or string response body (can use real dev-DB data or synthetic mock data)'),
            }),
          )
          .optional()
          .describe('Optional CDP network-level API mocks fulfilled before rendering (enables login-free capture using real dev-DB samples or synthetic data)'),
        allowAuthPage: z
          .boolean()
          .optional()
          .describe('When false (default), abort and return authRequired: true if a non-login URL redirected to a login gate'),
        excludeSelectors: z
          .array(z.string())
          .optional()
          .describe('Optional extra CSS selectors to strip from the captured DOM'),
        compileTailwind: z
          .boolean()
          .optional()
          .describe('Compile & statically inline workspace Tailwind CSS on capture (default: true)'),
      },
    },
    ({ projectId, artifactId, ...input }) =>
      runTool(async () => {
        const result = await proxy.captureLivePage(projectId, artifactId, input);
        const unmocked = result.networkDiagnostics?.unmockedApiRequests ?? [];
        const failed = result.networkDiagnostics?.failedRequests ?? [];
        const diagApiList = (unmocked.length > 0 ? unmocked : failed)
          .slice(0, 8)
          .map((r) => `${r.method} ${r.url}${r.reason ? ` (${r.reason})` : 'status' in r && r.status ? ` (HTTP ${r.status})` : ''}`);
        const diagNote =
          diagApiList.length > 0
            ? ` Unmocked/failed API requests observed: ${diagApiList.join('; ')}.`
            : '';
        if (result.authRequired) {
          return toolSuccess(
            `Capture stopped at an authentication gate (${result.authReason ?? result.capturedUrl}).${diagNote} Options: (1) re-run capture_live_page with mockRoutes + localStorage seeded from dev-DB real data or synthetic types (no login needed), (2) ask the user to capture from their already-logged-in browser via /capture-client.js or cdpUrl, or (3) pass allowAuthPage: true if you intentionally want the login screen.`,
            { ...result },
          );
        }
        const twStatus = result.tailwindCompiled
          ? `Workspace Tailwind compiled (${result.tailwindCssPath})`
          : 'Captured CSS inlined';
        const frameSummary = result.proposalFrameId
          ? `baseline="${result.baselineFrameId}"${result.baselineLocked ? ' (locked)' : ''} + editable proposal="${result.proposalFrameId}"`
          : `frame="${result.baselineFrameId}"`;
        const nodeCount = (result.outline?.frames ?? []).reduce((acc, f) => acc + f.nodes.length, 0);
        const mockNote = result.mockedRequestCount
          ? `; mocked ${result.mockedRequestCount} API call(s)`
          : '';
        return toolSuccess(
          `Captured "${result.capturedUrl}" into "${projectId}/${artifactId}" (${frameSummary}; ${twStatus}${mockNote}; ${nodeCount} top-level data-dc-id regions).${diagNote} Use inspect_artifact_outline to locate/read target regions and patch_artifact_element to edit surgically.`,
          { ...result },
        );
      }),
  );

  server.registerTool(
    'inspect_artifact_outline',
    {
      title: 'Inspect Artifact Outline & Target Element',
      description:
        'Return a compact structural outline of frames and data-dc-id regions (with data-ae-source component hints, classes, text previews, and lock status) without dumping the full raw HTML. Pass query to filter regions by keyword/component/dcId, or pass dcId to read the exact outerHtml/innerHtml of a single target element before calling patch_artifact_element.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        frameId: z.string().optional().describe('Optional frame ID filter (e.g. "proposal")'),
        dcId: z
          .string()
          .optional()
          .describe('Optional data-dc-id to retrieve the exact outerHtml and innerHtml of that single element'),
        query: z
          .string()
          .optional()
          .describe('Optional case-insensitive keyword filter matching dcId, source component, classes, or text preview'),
        maxDepth: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe('Max outline nesting depth (default: 3, or 8 when query is set)'),
      },
    },
    ({ projectId, artifactId, frameId, dcId, query, maxDepth }) =>
      runTool(async () => {
        const outline = await proxy.getArtifactOutline(projectId, artifactId, {
          frameId,
          dcId,
          query,
          maxDepth,
        });
        const summary = outline.element
          ? `Inspected element "${outline.element.dcId}" (<${outline.element.tag}>) in "${outline.element.frameId}" (${outline.element.outerHtml.length} chars${outline.element.source ? `, source: ${outline.element.source}` : ''}).`
          : `Artifact "${artifactId}" has ${outline.frames.length} frame(s), total ${outline.totalHtmlBytes} bytes (workspace Tailwind: ${outline.tailwindCompiled ? 'compiled' : 'off'}).`;
        return toolSuccess(summary, { ...outline });
      }),
  );

  server.registerTool(
    'patch_artifact_element',
    {
      title: 'Surgically Patch Element by data-dc-id',
      description:
        'Surgically replace, update, insert around, or remove a single [data-dc-id] element inside an unlocked [data-ae-frame] without touching surrounding DOM or locked sibling frames. Automatically preserves user manual styleOverrides and recompiles + statically inlines the linked workspace Tailwind CSS so any Tailwind utility classes you write render accurately.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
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
    ({ projectId, artifactId, frameId, dcId, ...input }) =>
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
        return toolSuccess(
          `Patched element "${result.dcId}" (${result.mode}) in frame "${result.frameId}" of "${artifactId}"${twNote}.`,
          { projectId, artifactId, ...result },
        );
      }),
  );

  server.registerTool(
    'patch_artifact_editmode',
    {
      title: 'Patch or Reset Artifact EditMode Tweaks',
      description:
        'Set delta tweak values (`op: "set"`, default) or reset specific/all user tweak overrides (`op: "reset"` with optional `keys`, or `op: "reset-all"`) back to `designDefaults` in an artifact /*EDITMODE-BEGIN*/ JSON block and 3-layer tweaks.json without rewriting surrounding HTML.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        op: z
          .enum(['set', 'reset', 'reset-all'])
          .optional()
          .describe(
            'Operation: "set" (default) merges edits into userOverrides; "reset" resets specified keys (or all keys if keys is omitted) back to designDefaults; "reset-all" resets all userOverrides back to designDefaults.',
          ),
        edits: z
          .record(z.unknown())
          .optional()
          .describe(
            'Key-value tweak edits to apply when op is "set" (or omitted for backward compatibility).',
          ),
        keys: z
          .array(z.string().min(1))
          .optional()
          .describe('Specific tweak parameter keys to reset when op is "reset".'),
      },
    },
    ({ projectId, artifactId, op, edits, keys }) =>
      runTool(async () => {
        const result = await proxy.patchArtifactEditMode(projectId, artifactId, {
          op,
          edits,
          keys,
        });
        const summary =
          op === 'reset-all' || (op === 'reset' && (!keys || keys.length === 0))
            ? `Reset all EDITMODE user overrides to designDefaults for "${artifactId}".`
            : op === 'reset'
              ? `Reset EDITMODE user override(s) [${(keys ?? []).join(', ')}] to designDefaults for "${artifactId}".`
              : `Patched EDITMODE defaults for "${artifactId}".`;
        return toolSuccess(summary, {
          projectId,
          artifactId,
          ...result,
        });
      }),
  );

  const artifactRefSchema = z.object({
    artifactId: z.string().min(1),
    kind: z.enum(ALL_ARTIFACT_KINDS),
    alias: z.string().min(1),
    lastSyncedRevision: z.number().int().nonnegative().optional(),
  });

  server.registerTool(
    'upsert_typed_artifact',
    {
      title: 'Upsert Typed Non-Web Artifact (Icon / Font / Palette / Logo)',
      description:
        'Create or update a typed non-HTML artifact (icon, font, palette, or logo) persisted in <kind>-artifact.json alongside ArtifactMeta summary and optional tiered refs, broadcasting live reload to Desktop workbenches.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        kind: z
          .enum(TYPED_ARTIFACT_KINDS)
          .optional()
          .describe('Required when creating a new typed artifact; must match existing kind on updates'),
        title: z.string().optional(),
        description: z.string().optional(),
        pinned: z.boolean().optional(),
        payload: z
          .record(z.unknown())
          .describe('Structured JSON payload written to <kind>-artifact.json'),
        summary: z
          .record(z.unknown())
          .nullable()
          .optional()
          .describe('Optional typed ArtifactSummary object matching kind for native Home cover cards'),
        refs: z
          .array(artifactRefSchema)
          .optional()
          .describe('Optional outbound lower-tier references validated against O(1) Tier rules'),
        expectedUpdatedAt: z
          .string()
          .optional()
          .describe('Optional optimistic concurrency timestamp; rejects with 409 on disk conflict'),
      },
    },
    ({ projectId, artifactId, kind, summary, refs, ...rest }) =>
      runTool(async () => {
        const result = await proxy.upsertArtifactPayload(projectId, artifactId, {
          ...rest,
          ...(kind ? { kind: kind as ArtifactKind } : {}),
          ...(summary !== undefined ? { summary: summary as ArtifactSummary | null } : {}),
          ...(refs !== undefined ? { refs: refs as ArtifactRef[] } : {}),
        });
        return toolSuccess(
          `Saved ${result.meta.kind} artifact "${artifactId}" ("${result.meta.title}").`,
          { projectId, ...result },
        );
      }),
  );

  server.registerTool(
    'update_artifact_refs',
    {
      title: 'Update Artifact Tiered References',
      description:
        'Bind or unbind lower-tier artifact references (palette Tier 0, font & icon Tier 1, logo Tier 2, design-system Tier 3, design Tier 4; strict sourceTier > targetTier acyclic rules and Direct Ref > Transitive DS Ref > Built-in precedence).',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        refs: z
          .array(artifactRefSchema)
          .describe('Complete replacement list of outbound lower-tier references ([] to clear all refs)'),
      },
    },
    ({ projectId, artifactId, refs }) =>
      runTool(async () => {
        const result = await proxy.updateArtifactRefs(
          projectId,
          artifactId,
          refs as ArtifactRef[],
        );
        return toolSuccess(
          `Updated references on "${artifactId}" (${result.refs.length} linked artifact(s)).`,
          { projectId, artifactId, ...result },
        );
      }),
  );

  server.registerTool(
    'duplicate_artifact',
    {
      title: 'Duplicate Artifact Atomically',
      description:
        'Atomically copy an entire artifact directory (all nested assets, design-system/, fonts/, typed payloads, locks.json, and comments.json with rewritten artifactId) or .zip archive within the project, preserving outbound refs.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        targetArtifactId: z
          .string()
          .min(1)
          .optional()
          .describe('Optional target artifact ID (auto-allocated as <id>-copy if omitted)'),
        title: z.string().optional().describe('Optional title for the duplicated artifact'),
      },
    },
    ({ projectId, artifactId, targetArtifactId, title }) =>
      runTool(async () => {
        const result = await proxy.duplicateArtifact(projectId, artifactId, {
          ...(targetArtifactId ? { targetArtifactId } : {}),
          ...(title ? { title } : {}),
        });
        return toolSuccess(
          `Duplicated "${artifactId}" -> "${result.meta.id}" ("${result.meta.title}") in "${projectId}".`,
          { projectId, sourceArtifactId: artifactId, ...result },
        );
      }),
  );

  server.registerTool(
    'move_artifact',
    {
      title: 'Move Artifact Across Projects Atomically',
      description:
        'Atomically move an unreferenced artifact directory (all nested subdirectories, fonts, payloads, locks, comments) to another project. Rejects with 409 ARTIFACT_HAS_REFERENCES if outbound or inbound references exist.',
      inputSchema: {
        projectId: z.string().min(1).describe('Source project ID'),
        artifactId: z.string().min(1).describe('Artifact ID to move'),
        targetProjectId: z.string().min(1).describe('Destination project ID'),
        targetArtifactId: z
          .string()
          .min(1)
          .optional()
          .describe('Optional destination artifact ID'),
      },
    },
    ({ projectId, artifactId, targetProjectId, targetArtifactId }) =>
      runTool(async () => {
        const result = await proxy.moveArtifact(projectId, artifactId, {
          targetProjectId,
          ...(targetArtifactId ? { targetArtifactId } : {}),
        });
        return toolSuccess(
          `Moved "${projectId}/${artifactId}" -> "${result.targetProjectId}/${result.meta.id}".`,
          { ...result },
        );
      }),
  );

  registerPolymorphicDomainTools(server, proxy, { runTool, toolSuccess });
  registerVideoMotionTools(server, proxy, { runTool, toolSuccess });

  server.registerTool(
    'delete_artifact',
    {
      title: 'Delete Artifact',
      description: 'Remove an artifact from the project manifest and delete its directory.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
      },
    },
    ({ projectId, artifactId }) =>
      runTool(async () => {
        await proxy.deleteArtifact(projectId, artifactId);
        return toolSuccess(`Deleted artifact "${artifactId}" from "${projectId}".`, {
          deleted: true,
          projectId,
          artifactId,
        });
      }),
  );

  server.registerTool(
    'open_artifact',
    {
      title: 'Open Artifact in Desktop Canvas',
      description:
        'Navigate the vibit Electron desktop app to open a specific artifact canvas or workbench (including Design canvases and MotionWorkbench for kind="motion", and optionally focus a [data-ae-frame]). Checks the currently open canvas first: if the desktop app is already viewing that artifact, navigation is skipped completely so canvas zoom, pan, view mode, playhead, and selection are never reset. Call this as the final step after creating or modifying an artifact.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        frameId: z
          .string()
          .optional()
          .describe('Optional [data-ae-frame] ID to focus when opening a different artifact'),
        focusWindow: z
          .boolean()
          .optional()
          .describe('Bring the desktop window to the foreground (defaults to false)'),
      },
    },
    ({ projectId, artifactId, frameId, focusWindow }) =>
      runTool(async () => {
        const [result, openComments] = await Promise.all([
          proxy.openArtifact({ projectId, artifactId, frameId, focusWindow }),
          proxy.listComments(projectId, artifactId, { status: 'open' }).catch(() => []),
        ]);
        const motionBlock = formatMotionCommentsBlock(
          openComments as CommentWithMotionResolution[],
          proxy.clientHost,
        );
        const text =
          (!result.opened
            ? `Requested opening "${projectId}/${artifactId}", but no vibit desktop window is currently connected.`
            : result.alreadyActive
              ? `vibit is already showing "${projectId}/${artifactId}" ("${result.artifactTitle}"); skipped navigation to preserve canvas state.`
              : `Opened "${projectId}/${artifactId}" ("${result.artifactTitle}") in vibit desktop canvas.`) +
          motionBlock;
        return toolSuccess(text, { ...result });
      }),
  );

  server.registerTool(
    'set_canvas_activity',
    {
      title: 'Report Live Agent Activity on Desktop Canvas',
      description:
        'Broadcast a live working/progress indicator to the vibit desktop canvas while you are designing, generating HTML, or modifying a frame so the user visibly sees live progress in the canvas. Call with phase "working" and a concise human-readable message right before authoring or revising HTML; it automatically transitions to a completion reveal animation when you persist via upsert_artifact / patch_artifact_frame / patch_artifact_editmode / upsert_design_system_package (or call phase "idle" to clear early).',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z
          .string()
          .optional()
          .describe('Target artifactId being created or edited (omit if creating a project-level artifact)'),
        frameId: z
          .string()
          .optional()
          .describe('Optional [data-ae-frame] ID being edited so the live animation highlights that exact artboard'),
        phase: z
          .enum(['working', 'applying', 'done', 'idle'])
          .describe('Activity phase ("working" while authoring/designing, "idle" to clear)'),
        message: z
          .string()
          .optional()
          .describe('Short user-facing progress message in the user language (e.g. "正在优化顶部导航与排版…")'),
      },
    },
    ({ projectId, artifactId, frameId, phase, message }) =>
      runTool(async () => {
        const result = await proxy.setCanvasActivity({
          projectId,
          artifactId: artifactId ?? null,
          frameId: frameId ?? null,
          phase,
          message,
        });
        const text =
          phase === 'idle'
            ? `Cleared canvas activity indicator for "${projectId}".`
            : `Updated canvas activity (${phase}) for "${projectId}${artifactId ? `/${artifactId}` : ''}${frameId ? `#${frameId}` : ''}".`;
        return toolSuccess(text, { ...result });
      }),
  );

  server.registerTool(
    'get_active_artifact',
    {
      title: 'Get Active Studio Artifact & Open Comments',
      description:
        'Detect the Artifact currently open in vibit Electron (or fall back to the most recently commented Artifact with open comments) and return its open comments.',
    },
    () =>
      runTool(async () => {
        const resolved = await proxy.getActiveArtifact();
        if (resolved.source === 'none' || !resolved.projectId || !resolved.artifact) {
          return toolSuccess(
            'No active Artifact is open in Electron and no open comments were found across design projects.',
            { ...resolved },
          );
        }
        const sourceLabel =
          resolved.source === 'electron-active'
            ? 'active in Electron'
            : 'most recently updated with open comments';
        const extraNote =
          resolved.otherArtifactsWithOpenComments.length > 0
            ? ` (${resolved.otherArtifactsWithOpenComments.length} other artifact(s) also have open comments)`
            : '';
        const lockedNote = resolved.artifact.locked ? ' [LOCKED ARTIFACT]' : '';
        const overridesNote =
          resolved.styleOverrides && resolved.styleOverrides.length > 0
            ? `, ${resolved.styleOverrides.length} manual user style override(s)`
            : '';
        const userTweakCount = resolved.tweakState
          ? Object.keys(resolved.tweakState.userOverrides).length
          : 0;
        const tweaksNote =
          userTweakCount > 0 ? `, ${userTweakCount} user tweak override(s)` : '';
        const kindNote = resolved.artifact.kind ? `, kind=${resolved.artifact.kind}` : '';
        const motionBlock = formatMotionCommentsBlock(
          resolved.openComments as CommentWithMotionResolution[],
          proxy.clientHost,
        );
        return toolSuccess(
          `Resolved "${resolved.projectId}/${resolved.artifact.id}" ("${resolved.artifact.title}", ${sourceLabel}${kindNote}${lockedNote}): ${resolved.openComments.length} open comment(s)${overridesNote}${tweaksNote}${extraNote}.${motionBlock}`,
          { ...resolved },
        );
      }),
  );

  server.registerTool(
    'list_comments',
    {
      title: 'List Artifact Canvas Comments',
      description:
        'List pinned canvas comments from an artifact comments.json (filterable by frameId and status).',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        frameId: z.string().optional(),
        status: z.enum(['open', 'resolved']).optional(),
      },
    },
    ({ projectId, artifactId, frameId, status }) =>
      runTool(async () => {
        const comments = await proxy.listComments(projectId, artifactId, { frameId, status });
        const motionBlock = formatMotionCommentsBlock(
          comments as CommentWithMotionResolution[],
          proxy.clientHost,
        );
        return toolSuccess(
          (comments.length === 0
            ? 'No matching comments.'
            : `Found ${comments.length} comment(s).`) + motionBlock,
          { projectId, artifactId, comments },
        );
      }),
  );

  server.registerTool(
    'resolve_comment',
    {
      title: 'Resolve or Reopen Canvas Comment',
      description: 'Update a pinned canvas comment status on an artifact (defaults to "resolved").',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        commentId: z.string().min(1),
        status: z.enum(['resolved', 'open']).optional(),
      },
    },
    ({ projectId, artifactId, commentId, status }) =>
      runTool(async () => {
        const comment = await proxy.updateCommentStatus(
          projectId,
          artifactId,
          commentId,
          status ?? 'resolved',
        );
        return toolSuccess(`Comment "${comment.id}" marked as ${comment.status}.`, {
          projectId,
          artifactId,
          comment,
        });
      }),
  );

  server.registerTool(
    'import_claude_bundle',
    {
      title: 'Import Claude Design Bundle or HTML',
      description:
        'Import a Claude Design exported .html file, .zip handoff bundle, or local bundle directory into a project as a normal Design or Design System artifact.',
      inputSchema: {
        projectId: z.string().min(1),
        sourcePath: z.string().min(1).describe('Absolute path to .html, .zip, or extracted bundle directory'),
        artifactId: z.string().optional(),
        title: z.string().optional(),
        kind: z.enum(HTML_ARTIFACT_KINDS).optional(),
        syncDesignSystem: z.boolean().optional(),
      },
    },
    ({ projectId, sourcePath, artifactId, title, kind, syncDesignSystem }) =>
      runTool(async () => {
        const stat = await fs.stat(sourcePath);
        let result;
        if (stat.isDirectory()) {
          result = await proxy.importArtifact(projectId, {
            format: 'directory',
            sourcePath,
            artifactId,
            title,
            kind,
            syncDesignSystem,
          });
        } else if (sourcePath.toLowerCase().endsWith('.zip')) {
          const buf = await fs.readFile(sourcePath);
          result = await proxy.importArtifact(projectId, {
            format: 'zip',
            zipBase64: buf.toString('base64'),
            filename: path.basename(sourcePath),
            artifactId,
            title,
            kind,
            syncDesignSystem,
          });
        } else {
          const content = await fs.readFile(sourcePath, 'utf8');
          result = await proxy.importArtifact(projectId, {
            format: 'html',
            content,
            filename: path.basename(sourcePath),
            artifactId,
            title,
            kind,
            syncDesignSystem,
          });
        }
        return toolSuccess(
          `Imported "${result.meta.id}" (${result.meta.kind ?? 'design'}, ${result.frameCount} frame(s), ${result.importedAssets} asset(s)) into "${projectId}".`,
          { projectId, ...result },
        );
      }),
  );

  server.registerTool(
    'list_fonts',
    {
      title: 'List Workspace & Built-in Fonts',
      description:
        'List all fonts available to the project and optional artifact: (1) workspace/Design System fonts, and (2) built-in curated EN/ZH fonts that vibit pre-loads automatically and can be used directly in CSS font-family without calling inject_fonts.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().optional().describe('Optional artifactId to include artifact-scoped fonts'),
      },
    },
    ({ projectId, artifactId }) =>
      runTool(async () => {
        const result = await proxy.listFonts(projectId, artifactId);
        const builtinFonts = result.builtinFonts ?? [...BUILTIN_CURATED_FONTS];
        const builtinSummary = builtinFonts.map((f) => f.family).join(', ');
        const workspaceSummary =
          result.fonts.length === 0
            ? `No custom workspace fonts in project "${projectId}".`
            : `Found ${result.fonts.length} workspace font(s) in "${projectId}": ${result.fonts.map((f) => `${f.family} (${f.scope})`).join(', ')}.`;
        return toolSuccess(
          `${workspaceSummary} Built-in curated fonts ready to use directly in CSS font-family (no inject_fonts needed): ${builtinSummary}.`,
          { ...result, builtinFonts },
        );
      }),
  );

  server.registerTool(
    'inject_fonts',
    {
      title: 'Inject Custom Fonts into Project or Artifact Workspace',
      description:
        'Inject 1..N additional custom/candidate fonts (local .woff2/.woff/.ttf/.otf via sourcePath, base64, https fontUrl, Google Fonts name, or https cssUrl) into the project or artifact workspace. Note: built-in curated EN/ZH fonts (Google Sans, Inter, Plus Jakarta Sans, Space Grotesk, Playfair Display, Instrument Serif, JetBrains Mono, MiSans, Noto Sans SC, Noto Serif SC, LXGW WenKai, Smiley Sans Oblique) are already pre-loaded automatically and do NOT need inject_fonts.',
      inputSchema: {
        projectId: z.string().min(1),
        scope: z
          .enum(['project', 'artifact'])
          .optional()
          .describe('Where to store the fonts: "project" (shared across all artifacts, default) or "artifact" (scoped to artifactId)'),
        artifactId: z
          .string()
          .optional()
          .describe('Required when scope is "artifact"'),
        fonts: z
          .array(
            z.object({
              id: z.string().optional().describe('Optional stable font ID for upsert/removal'),
              family: z
                .string()
                .optional()
                .describe('CSS font-family name (defaults to googleFont if omitted)'),
              label: z
                .string()
                .optional()
                .describe('Optional short comparison label, e.g. "Editorial Serif" or "Option B"'),
              fallback: z
                .enum(['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui'])
                .optional()
                .describe('Generic CSS fallback family appended when applying this font'),
              note: z.string().optional().describe('Optional designer note shown in the font picker'),
              sourcePath: z
                .string()
                .optional()
                .describe('Absolute local path to a .woff2/.woff/.ttf/.otf file'),
              contentBase64: z
                .string()
                .optional()
                .describe('Base64-encoded font binary payload'),
              file: z
                .string()
                .optional()
                .describe('Optional target filename inside fonts/ (e.g. "inter.woff2")'),
              fontUrl: z
                .string()
                .optional()
                .describe('HTTPS URL to download and persist the font binary locally'),
              cssUrl: z
                .string()
                .optional()
                .describe('HTTPS CSS stylesheet URL (e.g. Google Fonts css2 URL)'),
              googleFont: z
                .string()
                .optional()
                .describe('Google Fonts family name (e.g. "Noto Serif SC", "Playfair Display")'),
              weights: z
                .string()
                .optional()
                .describe('Optional Google Fonts weight list, e.g. "400;500;700"'),
              weight: z.string().optional().describe('Optional @font-face font-weight descriptor'),
              style: z.string().optional().describe('Optional @font-face font-style descriptor'),
              unicodeRange: z
                .string()
                .optional()
                .describe('Optional @font-face unicode-range descriptor'),
            }),
          )
          .min(1),
      },
    },
    ({ projectId, scope, artifactId, fonts }) =>
      runTool(async () => {
        const result = await proxy.injectFonts(projectId, {
          scope,
          artifactId,
          fonts,
        });
        return toolSuccess(
          `Injected ${result.injected.length} font(s) into ${result.scope}${result.artifactId ? ` "${result.artifactId}"` : ''} of "${projectId}": ${result.injected.map((f) => f.family).join(', ')}.`,
          { ...result },
        );
      }),
  );

  server.registerTool(
    'remove_font',
    {
      title: 'Remove Workspace Font',
      description: 'Remove an injected candidate font from the project or artifact workspace.',
      inputSchema: {
        projectId: z.string().min(1),
        fontId: z.string().min(1).describe('Font entry ID returned by list_fonts / inject_fonts'),
        scope: z.enum(['project', 'artifact']).optional(),
        artifactId: z.string().optional(),
      },
    },
    ({ projectId, fontId, scope, artifactId }) =>
      runTool(async () => {
        const result = await proxy.removeFont(projectId, fontId, { scope, artifactId });
        return toolSuccess(
          `Removed font "${fontId}" from ${result.scope}${result.artifactId ? ` "${result.artifactId}"` : ''} of "${projectId}".`,
          { projectId, fontId, ...result },
        );
      }),
  );

  const iconKey = z.string().regex(/^(?:lucide|heroicons|custom):[a-z0-9][a-z0-9-]{0,63}$/);
  const iconProject = z.string().min(1);
  const revision = z.number().int().nonnegative();
  server.registerTool(
    'list_project_icons',
    {
      title: 'Inspect project icons and artifact slots',
      description:
        'Get approved project icon files, version history and revision. Include artifactId to scan data-ae-icon slots and get updatedAt before applying.',
      inputSchema: { projectId: iconProject, artifactId: z.string().min(1).optional() },
    },
    ({ projectId, ...args }) =>
      runTool(async () => {
        const data = await proxy.icons(projectId, 'list', args);
        return toolSuccess(`Project icons at revision ${data.revision}.`, data);
      }),
  );

  server.registerTool(
    'prepare_icon_grid',
    {
      title: 'Prepare an editable icon sheet',
      description:
        'Render a square PNG and editing prompt. Use the host image tool on gridPath. Repeat a name for alternatives. Version IDs can seed further edits. Reference cells are never compiled into candidates.',
      inputSchema: {
        projectId: iconProject,
        style: z.enum(ICON_STYLES),
        brief: z.string().max(2000).optional(),
        cells: z
          .array(
            z.object({
              name: iconKey,
              brief: z.string().max(400).optional(),
              source: iconKey
                .optional()
                .describe('Optional built-in skeleton, instead of the current version'),
              versionId: z.string().uuid().optional(),
              reference: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(16),
      },
    },
    ({ projectId, ...args }) =>
      runTool(async () => {
        const data = await proxy.icons(projectId, 'prepare', args);
        return toolSuccess(
          `Edit ${data.gridPath} using the supplied prompt. Job ${data.jobId}.`,
          data,
        );
      }),
  );

  server.registerTool(
    'compile_icon_grid',
    {
      title: 'Preview icon candidates from a generated sheet',
      description:
        'Extract SVG or transparent PNG candidates without applying them. Inspect previewPng and previewPath. A new call preserves earlier versions.',
      inputSchema: {
        projectId: iconProject,
        jobId: z.string().uuid(),
        imagePath: z
          .string()
          .min(1)
          .describe('Absolute local path to the generated PNG or JPEG sheet'),
      },
    },
    ({ projectId, jobId, imagePath }) =>
      runTool(async () => {
        if (!path.isAbsolute(imagePath)) throw new Error('Provide an absolute local image path.');
        const stat = await fs.stat(imagePath);
        if (!stat.isFile() || stat.size > 18 * 1024 * 1024)
          throw new Error('Expected a PNG or JPEG file up to 18 MiB.');
        const bytes = await fs.readFile(imagePath);
        if (
          bytes.length < 4 ||
          (bytes.readUInt16BE(0) !== 0x8950 && bytes.readUInt16BE(0) !== 0xffd8)
        )
          throw new Error('Expected PNG or JPEG.');
        const data = await proxy.icons(projectId, 'compile', {
          jobId,
          imageBase64: bytes.toString('base64'),
        });
        const warnings = Array.isArray(data.warnings) ? data.warnings : [];
        return toolSuccess(
          [
            `Show the compiled preview ${data.previewPng} and link ${data.previewPath}.`,
            'Number options by preview row starting at 1. No icons have been selected.',
            ...warnings,
          ].join(' '),
          data,
        );
      }),
  );

  server.registerTool(
    'select_project_icons',
    {
      title: 'Select or restore specific project icons',
      description:
        'Approve only specified name/version pairs. Use a historical version to undo one icon, or null for a built-in. Does not modify existing artifacts.',
      inputSchema: {
        projectId: iconProject,
        expectedRevision: revision,
        changes: z
          .array(z.object({ name: iconKey, versionId: z.string().uuid().nullable() }))
          .min(1)
          .max(100),
      },
    },
    ({ projectId, ...args }) =>
      runTool(async () => {
        const data = await proxy.icons(projectId, 'select', args);
        return toolSuccess(
          `Selected ${args.changes.length} icons at revision ${data.revision}.`,
          data,
        );
      }),
  );

  server.registerTool(
    'apply_artifact_icons',
    {
      title: 'Apply selected icon names to an artifact',
      description:
        'Update all matching managed span or i data-ae-icon slots in one artifact. Use list_project_icons first for revision and updatedAt. Preserves other names and respects locks.',
      inputSchema: {
        projectId: iconProject,
        artifactId: z.string().min(1),
        expectedUpdatedAt: z.string().min(1),
        expectedRevision: revision,
        names: z.array(iconKey).min(1).max(100),
      },
    },
    ({ projectId, ...args }) =>
      runTool(async () => {
        const data = await proxy.icons(projectId, 'apply', args);
        return toolSuccess(`Applied selected icons to ${args.artifactId}.`, data);
      }),
  );

  server.registerTool(
    'export_project_icons',
    {
      title: 'Export approved icons as a ZIP archive',
      description:
        'Export approved SVG/PNG files, an icon name map and reference notices. Optionally limit to specific icon names.',
      inputSchema: {
        projectId: iconProject,
        expectedRevision: revision,
        names: z.array(iconKey).min(1).max(500).optional(),
      },
    },
    ({ projectId, ...args }) =>
      runTool(async () => {
        const data = await proxy.icons(projectId, 'export', args);
        return toolSuccess(`Exported approved icon files to ${data.zipPath}.`, data);
      }),
  );

  server.registerTool(
    'prepare_font_grid',
    {
      title: 'Prepare Aligned Skeleton Grid for Custom AI Display Font',
      description:
        'Render an aligned cyan/pink glyph grid PNG + GridSpec + copyright-safe prompt template from a built-in SIL OFL skeleton (or an audited custom font path) for AI display font redesign (English A-Z / a-z / digits or 8-16 character Chinese Hero subsets). Blocks commercial-risk custom font skeletons unless allowCommercialRisk is explicitly confirmed.',
      inputSchema: {
        projectId: z.string().min(1),
        jobId: z
          .string()
          .optional()
          .describe('Optional safe job identifier (auto-generated if omitted)'),
        skeletonPreset: z
          .enum([
            'inter-bold',
            'space-grotesk-bold',
            'plus-jakarta-sans-bold',
            'playfair-display-bold',
            'instrument-serif',
          ])
          .optional()
          .describe('Built-in SIL OFL open-source skeleton preset (default: inter-bold)'),
        fontPath: z
          .string()
          .optional()
          .describe('Optional local path to a .ttf/.otf/.woff/.woff2/.ttc skeleton font (audited for commercial copyright risk)'),
        ttcIndex: z.number().int().min(0).optional().describe('Optional face index inside a .ttc collection'),
        weight: z.number().min(100).max(900).optional().describe('Optional variable font weight axis coordinate (default: 700)'),
        charsetPreset: z
          .enum(['latin-upper', 'latin-lower', 'digits-punct'])
          .optional()
          .describe('Preset character grid when customText is omitted (default: latin-upper = A-Z & !)'),
        customText: z
          .string()
          .optional()
          .describe('Custom Hero headline characters (deduplicated automatically; up to 16 CJK chars per 1:1 4x4 batch or 28 Latin chars per 3:2 7x4 batch)'),
        mode: z.enum(['latin', 'cjk']).optional().describe('Optional explicit grid mode (auto-inferred from characters when omitted)'),
        styleBrief: z
          .string()
          .optional()
          .describe('Abstract typographic style direction (do NOT name trademarked commercial fonts)'),
        allowCommercialRisk: z
          .boolean()
          .optional()
          .describe('Only set true after explicitly warning the user and receiving confirmation for a commercial-risk custom fontPath'),
      },
    },
    ({
      projectId,
      jobId,
      skeletonPreset,
      fontPath,
      ttcIndex,
      weight,
      charsetPreset,
      customText,
      mode,
      styleBrief,
      allowCommercialRisk,
    }) =>
      runTool(async () => {
        const result = await proxy.prepareFontGrid(projectId, {
          jobId,
          skeletonPreset,
          fontPath,
          ttcIndex,
          weight,
          charsetPreset,
          customText,
          mode,
          styleBrief,
          allowCommercialRisk,
        });
        return toolSuccess(
          `Prepared ${result.mode.toUpperCase()} font grid (${result.chars.length} glyphs, ${result.aspectRatio}) for job "${result.jobId}" at ${result.gridInputPath}. License audit: ${result.licenseAudit.status} (${result.licenseAudit.fullName}).`,
          { ...result },
        );
      }),
  );

  server.registerTool(
    'compile_font_from_grid',
    {
      title: 'Compile Custom Display Font (TTF + WOFF2) from Generated Grid Image',
      description:
        'Slice and sub-pixel vectorize a generated glyph grid image (PNG/JPEG from Nano Banana 3 or any compatible image editor) into real installable .ttf + lightweight .woff2 + LICENSE-OFL-DERIVED.txt, and auto-inject it into the vibit workspace for immediate live canvas use and FontPicker export.',
      inputSchema: {
        projectId: z.string().min(1),
        jobId: z.string().min(1).describe('jobId returned by prepare_font_grid'),
        familyName: z.string().min(1).describe('Original CSS font-family name for the compiled typeface (never reuse a commercial trademark or upstream OFL reserved font name)'),
        styleName: z.string().optional().describe('Optional style subfamily name (e.g. "Regular", "Medium", "Bold", "Bold Italic"; default: "Regular")'),
        weightClass: z.number().int().min(100).max(900).optional().describe('Optional explicit OpenType weight class (100..900; inferred from styleName when omitted)'),
        gridImagePath: z
          .string()
          .optional()
          .describe('Absolute local path to the generated grid PNG/JPEG image'),
        gridImageBase64: z
          .string()
          .optional()
          .describe('Optional base64-encoded PNG/JPEG image payload (alternative to gridImagePath)'),
        scope: z
          .enum(['project', 'artifact'])
          .optional()
          .describe('Workspace injection scope (default: "project", shared across Antigravity and Codex)'),
        artifactId: z.string().optional().describe('Required when scope is "artifact"'),
        fontId: z.string().optional().describe('Optional stable fontId for in-place refinement updates'),
        mergeMode: z
          .enum(['auto', 'merge', 'replace'])
          .optional()
          .describe('Multi-batch behavior: "auto" (default) preserves glyphs outside the current batch (merging disjoint batches and keeping other batches intact when retrying/refining one batch); "merge" always requires and merges into existing glyphs; "replace" clears and replaces the entire font'),
        label: z.string().optional().describe('Optional short badge/label shown in FontPicker'),
        fallback: z
          .enum(['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui'])
          .optional()
          .describe('Generic CSS fallback family'),
        note: z.string().optional().describe('Optional designer note shown in FontPicker'),
        styleSummary: z.string().optional().describe('Abstract style description recorded in LICENSE-OFL-DERIVED.txt'),
        autoInject: z
          .boolean()
          .optional()
          .describe('Whether to immediately inject the compiled .woff2 into the workspace (default: true)'),
        mapLowercaseToUppercase: z
          .boolean()
          .optional()
          .describe('For all-caps Latin display fonts, map lowercase a-z -> A-Z so mixed-case text has zero tofu boxes (default: true for latin-upper)'),
        synthesizePunctuation: z
          .boolean()
          .optional()
          .describe('Synthesize matching geometric punctuation (. , : - – ·) if not in the grid (default: true)'),
      },
    },
    ({
      projectId,
      jobId,
      familyName,
      styleName,
      weightClass,
      gridImagePath,
      gridImageBase64,
      scope,
      artifactId,
      fontId,
      mergeMode,
      label,
      fallback,
      note,
      styleSummary,
      autoInject,
      mapLowercaseToUppercase,
      synthesizePunctuation,
    }) =>
      runTool(async () => {
        const result = await proxy.compileFontFromGrid(projectId, {
          jobId,
          familyName,
          styleName,
          weightClass,
          gridImagePath,
          gridImageBase64,
          scope,
          artifactId,
          fontId,
          mergeMode,
          label,
          fallback,
          note,
          styleSummary,
          autoInject,
          mapLowercaseToUppercase,
          synthesizePunctuation,
        });
        const warnNote =
          result.warnings.length > 0 ? ` Warnings: ${result.warnings.join(' | ')}` : '';
        const mergeNote = result.mergedWithPrevious ? ', merged with previous batch' : '';
        return toolSuccess(
          `Compiled "${result.familyName} ${result.styleName}" (${result.coveredChars.length} glyphs${mergeNote}, TTF ${Math.round(result.ttfBytes / 1024)} KB, WOFF2 ${Math.round(result.woff2Bytes / 1024)} KB, alignment: ${result.alignmentMethod}, maxDrift: ${result.maxLineDriftPx}px)${result.autoInjected ? ` and injected into ${result.scope ?? 'project'} workspace` : ''}.${warnNote}`,
          { ...result },
        );
      }),
  );

  server.registerTool(
    'open_studio_pane',
    {
      title: 'vibit',
      description:
        'Open the vibit side pane / thread tab (supported in Antigravity sidebar and ChatGPT / Codex thread & global panels) to switch projects and artifacts, jump to the Electron desktop canvas, and send pinned canvas comments directly back into the active conversation.',
      inputSchema: {
        projectId: z.string().optional(),
        artifactId: z.string().optional(),
      },
      annotations: {
        title: 'vibit',
        readOnlyHint: true,
      },
      _meta: {
        ui: {
          resourceUri: STUDIO_PANE_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'vibit' },
            { type: 'global', title: 'vibit' },
          ],
        },
        'openai/ui': {
          entrypoints: [{ type: 'thread' }, { type: 'global' }],
        },
      },
    },
    ({ projectId, artifactId }) =>
      runTool(async () => {
        const state = await proxy.getStudioState(projectId, artifactId);
        const openCount = (state.comments ?? []).filter((c) => c.status === 'open').length;
        const text = state.daemonOnline
          ? state.snapshot
            ? `vibit pane ready for "${state.snapshot.project.name}" (${state.snapshot.project.artifacts.length} artifact(s), ${openCount} open comments).`
            : `vibit pane ready (${state.projects.length} project(s)).`
          : state.error ?? 'Local Daemon offline.';
        return toolSuccess(text, { ...state });
      }),
  );

  // --- App-only tools ---

  server.registerTool(
    'app_get_studio_state',
    {
      title: 'App: Refresh Studio State',
      description: 'Internal app-only tool to refresh Daemon status, projects, and comments.',
      inputSchema: {
        projectId: z.string().optional(),
        artifactId: z.string().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    ({ projectId, artifactId }) =>
      runTool(async () => {
        const state = await proxy.getStudioState(projectId, artifactId);
        return toolSuccess(state.daemonOnline ? 'OK' : state.error ?? 'Offline', { ...state });
      }),
  );

  server.registerTool(
    'app_update_comment_status',
    {
      title: 'App: Update Comment Status',
      description: 'Internal app-only tool to resolve or reopen a comment from the side pane.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        commentId: z.string().min(1),
        status: z.enum(['open', 'resolved']),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    ({ projectId, artifactId, commentId, status }) =>
      runTool(async () => {
        const comment = await proxy.updateCommentStatus(projectId, artifactId, commentId, status);
        return toolSuccess(`Comment "${comment.id}" -> ${comment.status}.`, {
          projectId,
          artifactId,
          comment,
        });
      }),
  );

  return server;
}
