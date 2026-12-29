import {
  AE_CANVAS_BRIDGE_FILENAME,
  VENDOR_LIB_CATALOG,
  computeEffectiveTweaks,
  isVendorMotionLibId,
  type ArtifactDetail,
  type ArtifactTweakState,
  type TweakSchemaMap,
  type VendorLibStatus,
  type WorkspaceMotionProfile,
} from '@antielement/shared';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Strictly allowlists lightweight VendorLibStatus metadata fields so raw vendor script strings
 * (`script`, `code`, `source`, `bundle`, `content`, etc.) can never leak into MCP responses.
 */
export function sanitizeVendorLibStatusList(raw: unknown): VendorLibStatus[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const out: VendorLibStatus[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.id !== 'string' || !isVendorMotionLibId(item.id)) {
      continue;
    }
    const catalog = VENDOR_LIB_CATALOG[item.id];
    const name =
      typeof item.name === 'string' && item.name.trim() ? item.name.trim() : catalog.name;
    const globalName =
      typeof item.globalName === 'string' && item.globalName.trim()
        ? item.globalName.trim()
        : catalog.globalName;
    const sha256 =
      typeof item.sha256 === 'string' && item.sha256.trim() ? item.sha256.trim() : catalog.sha256;
    out.push({
      id: item.id,
      ...(name ? { name } : {}),
      tier: item.tier === 'bundled' || item.tier === 'downloadable' ? item.tier : catalog.tier,
      version:
        typeof item.version === 'string' && item.version.trim()
          ? item.version.trim()
          : catalog.version,
      ...(globalName ? { globalName } : {}),
      installed:
        typeof item.installed === 'boolean' ? item.installed : catalog.tier === 'bundled',
      approxBytes:
        typeof item.approxBytes === 'number' && Number.isFinite(item.approxBytes)
          ? item.approxBytes
          : catalog.approxBytes,
      license:
        typeof item.license === 'string' && item.license.trim()
          ? item.license.trim()
          : catalog.license,
      ...(sha256 ? { sha256 } : {}),
    });
  }
  return out;
}

/**
 * Strips any accidentally inlined vendor library or `ae-canvas.js` bridge body from host-managed
 * `<script data-ae-lib="...">` or `<script data-ae-canvas-bridge="1">` tags while leaving empty
 * declaration tags and all authored `<script>` blocks completely untouched.
 */
export function stripInlinedVendorScriptsFromHtml(html: string): string {
  if (!html || (!html.includes('data-ae-lib') && !html.includes('data-ae-canvas-bridge'))) {
    return html;
  }
  return html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, rawAttrs, rawBody) => {
    const attrs = String(rawAttrs ?? '');
    const body = String(rawBody ?? '');
    const isBridge = /\bdata-ae-canvas-bridge\b/i.test(attrs);
    const libMatch = attrs.match(/\bdata-ae-lib\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    if (!isBridge && !libMatch) {
      return full;
    }
    if (body.trim().length === 0) {
      return full;
    }
    let nextAttrs = attrs;
    if (!/\bsrc\s*=/i.test(nextAttrs)) {
      const rawLibId = (libMatch?.[1] ?? libMatch?.[2] ?? libMatch?.[3] ?? '').trim().toLowerCase();
      const fileName = isBridge
        ? AE_CANVAS_BRIDGE_FILENAME
        : isVendorMotionLibId(rawLibId)
          ? VENDOR_LIB_CATALOG[rawLibId].fileName
          : null;
      if (fileName) {
        nextAttrs = `${nextAttrs} src="./_vendor/${fileName}"`;
      }
    }
    return `<script${nextAttrs}></script>`;
  });
}

export function sanitizeTweakState(raw: unknown): ArtifactTweakState | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null || !isPlainRecord(raw)) {
    return null;
  }
  const designDefaults = isPlainRecord(raw.designDefaults) ? { ...raw.designDefaults } : {};
  const userOverrides = isPlainRecord(raw.userOverrides) ? { ...raw.userOverrides } : {};
  const incompatibleOverrides =
    isPlainRecord(raw.incompatibleOverrides) && Object.keys(raw.incompatibleOverrides).length > 0
      ? { ...raw.incompatibleOverrides }
      : undefined;
  const effectiveValues = isPlainRecord(raw.effectiveValues)
    ? { ...raw.effectiveValues }
    : computeEffectiveTweaks(designDefaults, userOverrides);
  const schema = isPlainRecord(raw.schema) ? (raw.schema as TweakSchemaMap) : undefined;
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date(0).toISOString();
  return {
    schemaVersion: 1,
    designDefaults,
    userOverrides,
    ...(incompatibleOverrides ? { incompatibleOverrides } : {}),
    effectiveValues,
    ...(schema ? { schema } : {}),
    updatedAt,
  };
}

/**
 * Defensively reconstructs `ArtifactDetail` via an explicit field allowlist so zero vendor script
 * source strings can ever enter `get_artifact` text or `structuredContent`.
 */
export function sanitizeArtifactDetailForMcp(detail: ArtifactDetail): ArtifactDetail {
  const raw = detail as ArtifactDetail & Record<string, unknown>;
  const sanitizedTweakState = sanitizeTweakState(raw.tweakState);
  const sanitizedVendorLibs = sanitizeVendorLibStatusList(raw.vendorLibs);
  return {
    meta: raw.meta,
    html: typeof raw.html === 'string' ? stripInlinedVendorScriptsFromHtml(raw.html) : '',
    ...(raw.payload !== undefined ? { payload: raw.payload } : {}),
    editModeDefaults: isPlainRecord(raw.editModeDefaults) ? { ...raw.editModeDefaults } : null,
    ...(sanitizedTweakState !== undefined ? { tweakState: sanitizedTweakState } : {}),
    ...(sanitizedVendorLibs !== undefined ? { vendorLibs: sanitizedVendorLibs } : {}),
    comments: Array.isArray(raw.comments) ? raw.comments : [],
    locks: raw.locks,
    ...(Array.isArray(raw.styleOverrides) ? { styleOverrides: raw.styleOverrides } : {}),
  };
}

export function formatWorkspaceMotionProfileSection(
  profile?: WorkspaceMotionProfile | null,
): string {
  if (!profile) {
    return '';
  }
  if (!profile.workspacePath) {
    return `\n\n[WORKSPACE MOTION PROFILE]\nNo linked codebase workspacePath configured (recommendedHandoffMode: ${profile.recommendedHandoffMode}).`;
  }
  if (!profile.packageJsonFound) {
    return (
      `\n\n[WORKSPACE MOTION PROFILE — ${profile.workspacePath}]\n` +
      `package.json: not found | recommendedHandoffMode: ${profile.recommendedHandoffMode}\n` +
      `Handoff rule: Use standard CSS transitions (0 new dependencies) when translating canvas interactions to code.`
    );
  }
  const installedEntries = Object.entries(profile.installedPackages ?? {});
  const installedSummary =
    installedEntries.length > 0
      ? installedEntries.map(([pkg, ver]) => `${pkg}@${ver}`).join(', ')
      : 'none (0 motion libraries installed)';
  const caps = [
    `motion=${profile.hasMotion}`,
    `framer-motion=${profile.hasFramerMotion}`,
    `gsap=${profile.hasGsap}`,
    `@paper-design/shaders=${profile.hasPaperShaders}`,
    `three=${profile.hasThree}`,
    `css-animate-plugin=${profile.hasCssAnimationPlugin}`,
  ].join(', ');
  const handoffGuidance =
    profile.recommendedHandoffMode === 'css-only'
      ? 'Handoff rule: Target repo has NO motion/gsap dependency. Implement standard transitions (~160ms trigger-origin menus, ~220ms drawers, button/switch feedback, user-tuned Tweaks durations) with existing project CSS/Tailwind (0 new dependencies); for complex cross-container FLIP reflow (e.g. 9-to-3 card filter), explicitly present dependency trade-offs (View Transitions / pure FLIP vs. opt-in motion install) and never silently add packages or dump a static page.'
      : `Handoff rule: Match the workspace's installed motion stack (${installedSummary}) and apply user-tuned Tweaks timings.`;
  return (
    `\n\n[WORKSPACE MOTION PROFILE — ${profile.workspacePath}]\n` +
    `Installed motion packages: ${installedSummary}\n` +
    `Capabilities: ${caps} | recommendedHandoffMode: ${profile.recommendedHandoffMode}\n` +
    handoffGuidance
  );
}

export function formatArtifactTweakStateSection(tweakState?: ArtifactTweakState | null): string {
  if (!tweakState) {
    return '';
  }
  const defaultKeys = Object.keys(tweakState.designDefaults);
  const overrideEntries = Object.entries(tweakState.userOverrides);
  const incompatibleEntries = Object.entries(tweakState.incompatibleOverrides ?? {});
  if (defaultKeys.length === 0 && overrideEntries.length === 0 && incompatibleEntries.length === 0) {
    return '';
  }
  const overrideSummary =
    overrideEntries.length > 0
      ? overrideEntries
          .map(
            ([k, v]) =>
              `- ${k}: userOverride=${JSON.stringify(v)} (designDefault=${JSON.stringify(tweakState.designDefaults[k])})`,
          )
          .join('\n')
      : '- (none — all parameters currently match designDefaults)';
  const incompatibleSummary =
    incompatibleEntries.length > 0
      ? `\nincompatibleOverrides (previous user values bypassed due to basic type change; new designDefaults are active):\n` +
        incompatibleEntries
          .map(
            ([k, v]) =>
              `- ${k}: previousUserValue=${JSON.stringify(v)} -> activeDesignDefault=${JSON.stringify(tweakState.designDefaults[k])}`,
          )
          .join('\n')
      : '';
  return (
    `\n\n[3-LAYER EDITMODE TWEAKS — ${defaultKeys.length} param(s), ${overrideEntries.length} user override(s)]\n` +
    `designDefaults: ${JSON.stringify(tweakState.designDefaults)}\n` +
    `userOverrides:\n${overrideSummary}${incompatibleSummary}\n` +
    `effectiveValues (in HTML /*EDITMODE-BEGIN*/): ${JSON.stringify(tweakState.effectiveValues)}\n` +
    `(Preserve userOverrides across iterations: preserveEditModeTweaks defaults to true on upsert_artifact. Update untouched design defaults freely; pass explicitDesignDefaults when changing a default beneath an active userOverride, and set preserveEditModeTweaks: false ONLY when the user explicitly asks to reset their manual Tweaks.)`
  );
}

export function formatArtifactVendorLibsSection(vendorLibs?: VendorLibStatus[]): string {
  if (!vendorLibs || vendorLibs.length === 0) {
    return '';
  }
  const lines = vendorLibs.map((lib) => {
    const kb = Math.max(1, Math.round(lib.approxBytes / 1024));
    const status = lib.installed
      ? 'installed (offline ready)'
      : 'NOT INSTALLED — awaiting user one-click download & SHA-256 verification in vibit Desktop';
    return `- ${lib.id}@${lib.version} [tier=${lib.tier}, license=${lib.license}, ~${kb} KB]: ${status}`;
  });
  const pendingTier2 = vendorLibs.filter((lib) => lib.tier === 'downloadable' && !lib.installed);
  const tier2Note =
    pendingTier2.length > 0
      ? `\nNote: Tier 2 library (${pendingTier2.map((l) => l.id).join(', ')}) is never auto-downloaded silently; guard its global (e.g. window.THREE) with a clean fallback until the user clicks Install in vibit Desktop.`
      : '';
  return (
    `\n\n[MOTION VENDOR LIBRARIES — ${vendorLibs.length} declared (metadata only)]\n` +
    `${lines.join('\n')}${tier2Note}`
  );
}
