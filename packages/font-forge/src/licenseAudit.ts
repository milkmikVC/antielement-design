import type { FontkitFont } from 'fontkit';
import type { GlyphSourceMeta, LicenseAuditResult } from './types.js';

function pickEnglishRecord(record?: Record<string, string>): string | null {
  if (!record) return null;
  if (typeof record.en === 'string' && record.en.trim().length > 0) {
    return record.en.trim();
  }
  for (const val of Object.values(record)) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

// Priority 1: Explicit non-modifiable / proprietary clauses in license or copyright metadata.
// Checked BEFORE open-source patterns so a misleading font name (e.g. "Noto Sans Custom")
// or conflicting text can never mask an explicit "may not be modified" / proprietary restriction.
const EXPLICIT_RESTRICTION_PATTERNS: RegExp[] = [
  /may\s+not\s+be\s+modified|modification\s+is\s+prohibited|no\s+derivatives|without\s+modification\s+only/i,
  /proprietary|commercial\s+license\s+required|unauthorized\s+reproduction|not\s+for\s+commercial\s+use|for\s+personal\s+use\s+only/i,
];

// Priority 2: Explicit open-source license identifiers checked STRICTLY against license/copyright
// metadata fields (never matched against familyName / fullName alone).
const OPEN_SOURCE_LICENSE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  {
    pattern:
      /openfontlicense\.org|scripts\.sil\.org\/(?:cms\/scripts\/page\.php\?[^|\s]*id=)?ofl\b|sil\s+open\s+font\s+license|\bofl[\s-]*1\.[01]\b/i,
    label: 'SIL Open Font License (OFL)',
  },
  {
    pattern: /apache\s+license.*2\.0|apache\.org\/licenses\/LICENSE-2\.0/i,
    label: 'Apache License 2.0',
  },
  { pattern: /\bmit\s+license\b|opensource\.org\/licenses\/mit/i, label: 'MIT License' },
  {
    pattern: /creativecommons\.org\/publicdomain\/zero|\bcc0\b|public\s+domain/i,
    label: 'CC0 / Public Domain',
  },
  { pattern: /ubuntu\s+font\s+licence/i, label: 'Ubuntu Font Licence' },
  {
    pattern: /gnu\s+general\s+public\s+license.*font\s+exception|\bgpl\b.*font\s+exception/i,
    label: 'GNU GPL (with font exception)',
  },
];

// Priority 3: Commercial foundry / "All Rights Reserved" indicators when no explicit
// open-source license is declared in license metadata.
const COMMERCIAL_FOUNDRY_PATTERNS: RegExp[] = [
  /all\s+rights\s+reserved/i,
  /\bfounder\b|方正|汉仪|hanyi|造字工房|蒙纳|monotype|linotype|adobe\s+systems|screen\s+graphic|morisawa|apple\s+inc\.|microsoft\s+corp|helvetica|frutiger|gotham|hoefler|dinamo|klim\s+type|commercial\s+type|village|anthropic|galaxie/i,
];

/**
 * Inspects a font's OpenType `name` table (copyright, license, licenseURL, manufacturer, trademark)
 * to classify whether it is safe to use as an AI-derived glyph skeleton.
 */
export function auditFontLicense(font: FontkitFont): LicenseAuditResult {
  const records = font.name?.records;
  const copyright = pickEnglishRecord(records?.copyright) ?? (font.copyright?.trim() || null);
  const license = pickEnglishRecord(records?.license);
  const licenseURL = pickEnglishRecord(records?.licenseURL);
  const manufacturer = pickEnglishRecord(records?.manufacturer);
  const trademark = pickEnglishRecord(records?.trademark);
  const family = font.familyName || pickEnglishRecord(records?.fontFamily) || 'Unknown';
  const fullName = font.fullName || pickEnglishRecord(records?.fullName) || family;

  // Keep license/copyright metadata strictly separated from family/fullName so a font name
  // cannot spoof an open-source license.
  const licenseMetadata = [license, licenseURL, copyright, trademark, manufacturer]
    .filter((v): v is string => Boolean(v))
    .join(' | ');
  const fullMetadata = [licenseMetadata, family, fullName]
    .filter((v): v is string => Boolean(v))
    .join(' | ');

  // 1. Explicit modification restrictions or proprietary clauses always trigger commercial-risk
  for (const restrictRe of EXPLICIT_RESTRICTION_PATTERNS) {
    if (restrictRe.test(licenseMetadata)) {
      return {
        status: 'commercial-risk',
        fontFamily: family,
        fullName,
        detectedLicense: license ?? 'Proprietary / Non-modifiable (detected from license metadata)',
        copyright,
        licenseURL,
        manufacturer,
        warnings: [
          `Skeleton font "${fullName}" declares explicit proprietary or non-modifiable license terms (${license ?? copyright ?? 'restricted license'}).`,
          'Using a restricted or commercial font as input for AI glyph modification may violate its license or create copyright risk.',
        ],
        recommendedAction:
          'Switch to a built-in SIL OFL skeleton preset (e.g. inter-bold, playfair-display-bold, space-grotesk-bold) before generating.',
      };
    }
  }

  // 2. Explicit open-source license declarations in license/licenseURL/copyright fields
  for (const { pattern, label } of OPEN_SOURCE_LICENSE_PATTERNS) {
    if (pattern.test(licenseMetadata)) {
      return {
        status: 'open-source',
        fontFamily: family,
        fullName,
        detectedLicense: label,
        copyright,
        licenseURL,
        manufacturer,
        warnings: [],
        recommendedAction: 'Safe to use as a copyright-clean derivative skeleton.',
      };
    }
  }

  // 3. Commercial foundry or "All Rights Reserved" fallback when no open-source license was found
  for (const riskRe of COMMERCIAL_FOUNDRY_PATTERNS) {
    if (riskRe.test(fullMetadata)) {
      return {
        status: 'commercial-risk',
        fontFamily: family,
        fullName,
        detectedLicense: license ?? 'Proprietary / Commercial (detected from font metadata)',
        copyright,
        licenseURL,
        manufacturer,
        warnings: [
          `Skeleton font "${fullName}" appears to be proprietary or commercially licensed (${copyright ?? manufacturer ?? 'commercial metadata'}).`,
          'Using a commercial font as input for AI glyph modification may violate the font EULA or create substantial-similarity copyright risk.',
        ],
        recommendedAction:
          'Switch to a built-in SIL OFL skeleton preset (e.g. inter-bold, playfair-display-bold, space-grotesk-bold) before generating.',
      };
    }
  }

  return {
    status: 'unknown',
    fontFamily: family,
    fullName,
    detectedLicense: license ?? null,
    copyright,
    licenseURL,
    manufacturer,
    warnings: [
      `Could not verify an open-source license in the name table of "${fullName}".`,
      'Confirm you hold modification/derivative rights, or switch to a built-in SIL OFL preset.',
    ],
    recommendedAction: 'Verify license terms manually or use a built-in SIL OFL skeleton preset.',
  };
}

export function buildDerivedLicenseText(params: {
  familyName: string;
  skeletonFamily: string;
  skeletonAudit: LicenseAuditResult;
  skeletonSources?: Array<GlyphSourceMeta & { chars?: string[] }>;
  coveredChars: string[];
  generatedByHost?: string;
  styleSummary?: string;
}): string {
  const sources =
    params.skeletonSources && params.skeletonSources.length > 0
      ? params.skeletonSources
      : [
          {
            fontFamily: params.skeletonFamily,
            fullName: params.skeletonAudit.fullName,
            licenseStatus: params.skeletonAudit.status,
            detectedLicense: params.skeletonAudit.detectedLicense,
            copyright: params.skeletonAudit.copyright,
            licenseURL: params.skeletonAudit.licenseURL,
            chars: params.coveredChars,
          },
        ];

  const lines = [
    `${params.familyName} — Derivative Display Font Provenance & License Notice`,
    '========================================================================',
    '',
    `Font Family: ${params.familyName}`,
    `Covered Characters (${params.coveredChars.length}): ${params.coveredChars.join(' ')}`,
  ];

  if (sources.length === 1) {
    const s = sources[0]!;
    lines.push(`Skeleton Base: ${s.fullName} (${s.fontFamily})`);
    lines.push(
      `Skeleton License Status: ${s.licenseStatus}${s.detectedLicense ? ` — ${s.detectedLicense}` : ''}`,
    );
    if (s.copyright) lines.push(`Skeleton Copyright: ${s.copyright}`);
    if (s.licenseURL) lines.push(`Skeleton License URL: ${s.licenseURL}`);
  } else {
    lines.push(`Skeleton Bases (${sources.length} merged sources):`);
    for (let i = 0; i < sources.length; i += 1) {
      const s = sources[i]!;
      lines.push(
        `  ${i + 1}. ${s.fullName} (${s.fontFamily}) — ${s.licenseStatus}${s.detectedLicense ? ` (${s.detectedLicense})` : ''}`,
      );
      if (s.chars && s.chars.length > 0) {
        lines.push(`     Characters (${s.chars.length}): ${s.chars.join(' ')}`);
      }
      if (s.copyright) lines.push(`     Copyright: ${s.copyright}`);
      if (s.licenseURL) lines.push(`     License URL: ${s.licenseURL}`);
    }
  }

  if (params.generatedByHost) {
    lines.push(`Orchestrated By Host: ${params.generatedByHost}`);
  }
  if (params.styleSummary) {
    lines.push(`Abstract Style Direction: ${params.styleSummary}`);
  }

  lines.push(
    '',
    'Notes:',
    '- Outlines were independently synthesized from aligned glyph grid rendering and re-vectorized into TrueType/WOFF2.',
    '- This font does not use any Reserved Font Name from any upstream SIL OFL skeleton.',
    '- When redistributing SIL OFL derived fonts, retain this notice and comply with SIL Open Font License 1.1 terms.',
    '',
  );

  return lines.join('\n');
}
