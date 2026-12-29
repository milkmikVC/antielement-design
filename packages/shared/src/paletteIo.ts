import { StoreError } from './storeError.js';
import {
  SEMANTIC_TOKEN_KEYS,
  type PaletteArtifactPayload,
  type PaletteColorRamp,
  type PaletteThemes,
  type SemanticTokenKey,
  type SemanticTokenMap,
} from './paletteTypes.js';
import {
  createDefaultPalettePayload,
  formatCssOklch,
  generateColorRamp,
  hexToOklch,
  normalizeColorToHex,
  normalizePaletteArtifactPayload,
} from './paletteEngine.js';

function tryNormalizeColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    return normalizeColorToHex(raw);
  } catch {
    return null;
  }
}

function parseCssVarBlocks(css: string): {
  lightVars: Record<string, string>;
  darkVars: Record<string, string>;
} {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const lightVars: Record<string, string> = {};
  const darkVars: Record<string, string> = {};

  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(stripped)) !== null) {
    const sel = m[1]!.trim().toLowerCase();
    const body = m[2]!;
    const isDark =
      sel.includes('dark') ||
      sel.includes('data-theme="dark"') ||
      sel.includes("data-theme='dark'");
    const target = isDark ? darkVars : lightVars;
    const declRe = /--([a-zA-Z0-9_-]+)\s*:\s*([^;]+);?/g;
    let dm: RegExpExecArray | null;
    while ((dm = declRe.exec(body)) !== null) {
      const hex = tryNormalizeColor(dm[2]!.trim());
      if (hex) {
        target[dm[1]!.toLowerCase()] = hex;
      }
    }
  }
  return { lightVars, darkVars };
}

export function parsePaletteTokensInput(
  source: unknown,
  base: PaletteArtifactPayload = createDefaultPalettePayload(),
): {
  ramps: PaletteColorRamp[];
  semantic: PaletteThemes;
  customTokens: Record<string, { light: string; dark?: string }>;
} {
  const lightSemantic: SemanticTokenMap = { ...base.semantic.light };
  const darkSemantic: SemanticTokenMap = { ...base.semantic.dark };
  const customTokens: Record<string, { light: string; dark?: string }> = {
    ...(base.customTokens ?? {}),
  };
  const nextRamps = [...base.ramps];
  const rampBuckets = new Map<string, Map<number, string>>();

  const assignToken = (rawKey: string, hex: string, mode: 'light' | 'dark') => {
    const cleaned = rawKey
      .replace(/^--/, '')
      .replace(/^(?:ae-color-|color-)/, '')
      .toLowerCase();
    if ((SEMANTIC_TOKEN_KEYS as readonly string[]).includes(cleaned)) {
      const k = cleaned as SemanticTokenKey;
      if (mode === 'dark') darkSemantic[k] = hex;
      else lightSemantic[k] = hex;
      return;
    }
    const rampMatch = /^([a-z0-9_-]+)-(\d{2,3})$/.exec(cleaned);
    if (rampMatch && mode === 'light') {
      const rampId = rampMatch[1]!;
      const step = Number(rampMatch[2]);
      let stepMap = rampBuckets.get(rampId);
      if (!stepMap) {
        stepMap = new Map();
        rampBuckets.set(rampId, stepMap);
      }
      stepMap.set(step, hex);
      return;
    }
    const prev = customTokens[cleaned] ?? { light: hex };
    if (mode === 'dark') prev.dark = hex;
    else prev.light = hex;
    customTokens[cleaned] = prev;
  };

  let parsedObj: unknown = source;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (trimmed.startsWith('{')) {
      try {
        parsedObj = JSON.parse(trimmed);
      } catch {
        throw new StoreError(400, 'Malformed JSON token payload.');
      }
    } else {
      const { lightVars, darkVars } = parseCssVarBlocks(trimmed);
      if (Object.keys(lightVars).length === 0 && Object.keys(darkVars).length === 0) {
        throw new StoreError(400, 'No valid CSS color custom properties found.');
      }
      for (const [k, v] of Object.entries(lightVars)) assignToken(k, v, 'light');
      for (const [k, v] of Object.entries(darkVars)) assignToken(k, v, 'dark');
      parsedObj = null;
    }
  }

  if (parsedObj && typeof parsedObj === 'object') {
    const visitJson = (obj: Record<string, unknown>, prefix: string, mode: 'light' | 'dark') => {
      const leafVal = obj.$value ?? obj.value;
      if (typeof leafVal === 'string') {
        const hex = tryNormalizeColor(leafVal);
        if (hex && prefix) assignToken(prefix, hex, mode);
        return;
      }
      for (const [k, val] of Object.entries(obj)) {
        if (k.startsWith('$')) continue;
        const lowerK = k.toLowerCase();
        if (
          (lowerK === 'light' || lowerK === 'dark') &&
          val &&
          typeof val === 'object' &&
          !prefix
        ) {
          visitJson(val as Record<string, unknown>, '', lowerK);
          continue;
        }
        if (typeof val === 'string') {
          const hex = tryNormalizeColor(val);
          if (hex) assignToken(prefix ? `${prefix}-${k}` : k, hex, mode);
        } else if (val && typeof val === 'object' && !Array.isArray(val)) {
          visitJson(val as Record<string, unknown>, prefix ? `${prefix}-${k}` : k, mode);
        }
      }
    };
    const data = parsedObj as Record<string, unknown>;
    const themes = data.semantic as Record<string, unknown> | undefined;
    if (data.ramps && typeof data.ramps === 'object' && themes?.light && themes.dark) {
      // Desktop downloads (arrays) and tokens.json (step maps) both describe complete
      // ramps. Only flat imports should fill missing steps from a seed.
      const imported = normalizePaletteArtifactPayload({ ramps: data.ramps, customTokens: data.customTokens });
      for (const ramp of imported.ramps) {
        const index = nextRamps.findIndex(r => r.id === ramp.id);
        if (index < 0) nextRamps.push(ramp);
        else nextRamps[index] = ramp;
      }
      visitJson(themes, '', 'light');
      for (const [key, token] of Object.entries(imported.customTokens ?? {})) {
        const light = tryNormalizeColor(token.light);
        const dark = tryNormalizeColor(token.dark);
        if (light) customTokens[key] = dark ? { light, dark } : { light };
      }
    } else {
      visitJson(data, '', 'light');
    }
  }

  for (const [rampId, stepMap] of rampBuckets.entries()) {
    const seedHex = stepMap.get(500) ?? stepMap.get(600) ?? Array.from(stepMap.values())[0]!;
    const generated = generateColorRamp(seedHex);
    const mergedSwatches = generated.map((sw) => {
      const override = stepMap.get(sw.step);
      if (!override) return sw;
      const lch = hexToOklch(override);
      return { step: sw.step, hex: override, oklch: lch, cssOklch: formatCssOklch(lch) };
    });
    const idx = nextRamps.findIndex((r) => r.id.toLowerCase() === rampId);
    const entry: PaletteColorRamp = {
      id: rampId,
      name: rampId.charAt(0).toUpperCase() + rampId.slice(1),
      role: rampId === 'primary' ? 'primary' : rampId === 'neutral' ? 'neutral' : 'custom',
      seed: seedHex,
      swatches: mergedSwatches,
    };
    if (idx >= 0) nextRamps[idx] = entry;
    else nextRamps.push(entry);
  }

  return {
    ramps: nextRamps,
    semantic: { light: lightSemantic, dark: darkSemantic },
    customTokens,
  };
}

export function exportPaletteTokensCss(rawPayload: PaletteArtifactPayload): string {
  const payload = normalizePaletteArtifactPayload(rawPayload);
  const rootLines: string[] = [':root {'];
  for (const key of SEMANTIC_TOKEN_KEYS) {
    const val = payload.semantic.light[key];
    rootLines.push(`  --color-${key}: ${val};`);
    rootLines.push(`  --ae-color-${key}: ${val};`);
  }
  for (const ramp of payload.ramps) {
    for (const sw of ramp.swatches) {
      rootLines.push(`  --color-${ramp.id}-${sw.step}: ${sw.hex};`);
    }
  }
  for (const [k, v] of Object.entries(payload.customTokens ?? {})) {
    rootLines.push(`  --color-${k}: ${v.light};`);
  }
  rootLines.push('}', '', '[data-theme="dark"] {');
  for (const key of SEMANTIC_TOKEN_KEYS) {
    const val = payload.semantic.dark[key];
    rootLines.push(`  --color-${key}: ${val};`);
    rootLines.push(`  --ae-color-${key}: ${val};`);
  }
  for (const [k, v] of Object.entries(payload.customTokens ?? {})) {
    if (v.dark) rootLines.push(`  --color-${k}: ${v.dark};`);
  }
  rootLines.push('}', '');
  return rootLines.join('\n');
}

export function exportPaletteTailwindV4Css(rawPayload: PaletteArtifactPayload): string {
  const payload = normalizePaletteArtifactPayload(rawPayload);
  const lines: string[] = ['@theme {'];
  for (const key of SEMANTIC_TOKEN_KEYS) {
    lines.push(`  --color-${key}: ${payload.semantic.light[key]};`);
  }
  for (const ramp of payload.ramps) {
    for (const sw of ramp.swatches) {
      lines.push(`  --color-${ramp.id}-${sw.step}: ${sw.cssOklch};`);
    }
  }
  lines.push('}', '', '[data-theme="dark"] {');
  for (const key of SEMANTIC_TOKEN_KEYS) {
    lines.push(`  --color-${key}: ${payload.semantic.dark[key]};`);
  }
  lines.push('}', '');
  return lines.join('\n');
}

export function exportPaletteTokensJson(rawPayload: PaletteArtifactPayload): string {
  const payload = normalizePaletteArtifactPayload(rawPayload);
  const rampsObj: Record<string, Record<string, { $type: 'color'; $value: string; oklch: string }>> =
    {};
  for (const ramp of payload.ramps) {
    const stepsObj: Record<string, { $type: 'color'; $value: string; oklch: string }> = {};
    for (const sw of ramp.swatches) {
      stepsObj[String(sw.step)] = { $type: 'color', $value: sw.hex, oklch: sw.cssOklch };
    }
    rampsObj[ramp.id] = stepsObj;
  }
  const semanticObj = {
    light: Object.fromEntries(
      SEMANTIC_TOKEN_KEYS.map((k) => [k, { $type: 'color', $value: payload.semantic.light[k] }]),
    ),
    dark: Object.fromEntries(
      SEMANTIC_TOKEN_KEYS.map((k) => [k, { $type: 'color', $value: payload.semantic.dark[k] }]),
    ),
  };
  return JSON.stringify({
    ramps: rampsObj, semantic: semanticObj, customTokens: payload.customTokens,
  }, null, 2) + '\n';
}
