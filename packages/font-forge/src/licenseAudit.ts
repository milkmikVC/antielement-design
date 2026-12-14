import type { FontkitFont } from 'fontkit';
import type { LicenseAuditResult } from './types.js';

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

const OPEN_SOURCE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /openfontlicense\.org|sil\s+open\s+font\s+license|\bofl[\s-]*1\.[01]\b/i, label: 'SIL Open Font License (OFL)' },
  { pattern: /apache\s+license.*2\.0|apache\.org\/licenses\/LICENSE-2\.0/i, label: 'Apache License 2.0' },
  { pattern: /\bmit\s+license\b|opensource\.org\/licenses\/mit/i, label: 'MIT License' },
  { pattern: /creativecommons\.org\/publicdomain\/zero|\bcc0\b|public\s+domain/i, label: 'CC0 / Public Domain' },
  { pattern: /ubuntu\s+font\s+licence/i, label: 'Ubuntu Font Licence' },
  { pattern: /gnu\s+general\s+public\s+license|\bgpl\b/i, label: 'GNU GPL (with font exception)' },
  { pattern: /xiaomi.*misans|oppo\s+sans|harmonyos\s+sans|alibaba\s+puhuiti|lxgw|source\s+han|noto\s+(sans|serif)/i, label: 'Free Commercial / Open-Source Typeface' },
];

const COMMERCIAL_RISK_PATTERNS: RegExp[] = [
  /all\s+rights\s+reserved/i,
  /\bfounder\b|方正|汉仪|hanyi|造字工房|蒙纳|monotype|linotype|adobe\s+systems|screen\s+graphic|morisawa|apple\s+inc\.|microsoft\s+corp|helvetica|frutiger|gotham|hoefler|dinamo|klim\s+type|commercial\s+type|village|anthropic|galaxie/i,
  /proprietary|commercial\s+license\s+required|unauthorized\s+reproduction|may\s+not\s+be\s+modified/i,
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

  const combined = [copyright, license, licenseURL, manufacturer, trademark, family, fullName]
    .filter((v): v is string => Boolean(v))
    .join(' | ');

  for (const { pattern, label } of OPEN_SOURCE_PATTERNS) {
    if (pattern.test(combined)) {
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

  for (const riskRe of COMMERCIAL_RISK_PATTERNS) {
    if (riskRe.test(combined)) {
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
  coveredChars: string[];
  generatedByHost?: string;
  styleSummary?: string;
}): string {
  const lines = [
    `${params.familyName} — Derivative Display Font Provenance & License Notice`,
    '========================================================================',
    '',
    `Font Family: ${params.familyName}`,
    `Covered Characters (${params.coveredChars.length}): ${params.coveredChars.join(' ')}`,
    `Skeleton Base: ${params.skeletonAudit.fullName} (${params.skeletonFamily})`,
    `Skeleton License Status: ${params.skeletonAudit.status}${params.skeletonAudit.detectedLicense ? ` — ${params.skeletonAudit.detectedLicense}` : ''}`,
  ];

  if (params.skeletonAudit.copyright) {
    lines.push(`Skeleton Copyright: ${params.skeletonAudit.copyright}`);
  }
  if (params.skeletonAudit.licenseURL) {
    lines.push(`Skeleton License URL: ${params.skeletonAudit.licenseURL}`);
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
    '- This font does not use any Reserved Font Name from the upstream SIL OFL skeleton.',
    '- When redistributing SIL OFL derived fonts, retain this notice and comply with SIL Open Font License 1.1 terms.',
    '',
  );

  return lines.join('\n');
}
