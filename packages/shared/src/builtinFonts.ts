import type { WorkspaceFontFallback } from './types.js';

export type BuiltinFontLanguage = 'en' | 'zh';
export type BuiltinFontCategory = 'sans' | 'serif' | 'display' | 'mono';
export type BuiltinFontDelivery = 'bundled' | 'cdn';

export interface BuiltinFontDefinition {
  id: string;
  family: string;
  fallback: WorkspaceFontFallback;
  language: BuiltinFontLanguage;
  category: BuiltinFontCategory;
  delivery: BuiltinFontDelivery;
  displayName: {
    en: string;
    'zh-CN': string;
  };
  note: {
    en: string;
    'zh-CN': string;
  };
  aliases: string[];
  weights: string;
  stylesheetUrls?: string[];
  sampleText: string;
}

export const BUILTIN_CURATED_FONTS: readonly BuiltinFontDefinition[] = [
  // Curated English fonts — offline WOFF2 bundled inside Electron Desktop
  {
    id: 'builtin-google-sans',
    family: 'Google Sans',
    fallback: 'sans-serif',
    language: 'en',
    category: 'sans',
    delivery: 'bundled',
    displayName: {
      en: 'Google Sans',
      'zh-CN': 'Google Sans',
    },
    note: {
      en: 'Friendly geometric product sans · Offline',
      'zh-CN': '现代友好产品无衬线 · 离线内置',
    },
    aliases: ['google', 'product sans', 'sans', '无衬线', '英文'],
    weights: '400 700',
    sampleText: 'Aa Bb 123',
  },
  {
    id: 'builtin-inter',
    family: 'Inter',
    fallback: 'sans-serif',
    language: 'en',
    category: 'sans',
    delivery: 'bundled',
    displayName: {
      en: 'Inter',
      'zh-CN': 'Inter',
    },
    note: {
      en: 'Modern UI & SaaS standard sans · Offline',
      'zh-CN': '现代 UI / SaaS 通用无衬线 · 离线内置',
    },
    aliases: ['inter', 'ui', 'saas', 'sans', '无衬线', '英文'],
    weights: '100 900',
    sampleText: 'Aa Bb 123',
  },
  {
    id: 'builtin-plus-jakarta-sans',
    family: 'Plus Jakarta Sans',
    fallback: 'sans-serif',
    language: 'en',
    category: 'sans',
    delivery: 'bundled',
    displayName: {
      en: 'Plus Jakarta Sans',
      'zh-CN': 'Plus Jakarta Sans',
    },
    note: {
      en: 'Geometric modern brand sans · Offline',
      'zh-CN': '几何现代品牌无衬线 · 离线内置',
    },
    aliases: ['jakarta', 'plus jakarta', 'geometric', 'sans', '无衬线', '英文'],
    weights: '200 800',
    sampleText: 'Aa Bb 123',
  },
  {
    id: 'builtin-space-grotesk',
    family: 'Space Grotesk',
    fallback: 'sans-serif',
    language: 'en',
    category: 'display',
    delivery: 'bundled',
    displayName: {
      en: 'Space Grotesk',
      'zh-CN': 'Space Grotesk',
    },
    note: {
      en: 'Tech-forward display & heading sans · Offline',
      'zh-CN': '科技感展示与标题无衬线 · 离线内置',
    },
    aliases: ['space', 'grotesk', 'tech', 'display', '标题', '展示', '英文'],
    weights: '300 700',
    sampleText: 'Aa Bb 123',
  },
  {
    id: 'builtin-playfair-display',
    family: 'Playfair Display',
    fallback: 'serif',
    language: 'en',
    category: 'serif',
    delivery: 'bundled',
    displayName: {
      en: 'Playfair Display',
      'zh-CN': 'Playfair Display',
    },
    note: {
      en: 'Classic high-contrast editorial serif · Offline',
      'zh-CN': '经典高对比度杂志衬线 · 离线内置',
    },
    aliases: ['playfair', 'editorial', 'luxury', 'serif', '衬线', '英文'],
    weights: '400 900',
    sampleText: 'Aa Bb 123',
  },
  {
    id: 'builtin-instrument-serif',
    family: 'Instrument Serif',
    fallback: 'serif',
    language: 'en',
    category: 'serif',
    delivery: 'bundled',
    displayName: {
      en: 'Instrument Serif',
      'zh-CN': 'Instrument Serif',
    },
    note: {
      en: 'Refined contemporary minimalist serif · Offline',
      'zh-CN': '当代极简优雅衬线 · 离线内置',
    },
    aliases: ['instrument', 'editorial', 'minimal', 'serif', '衬线', '英文'],
    weights: '400',
    sampleText: 'Aa Bb 123',
  },
  {
    id: 'builtin-jetbrains-mono',
    family: 'JetBrains Mono',
    fallback: 'monospace',
    language: 'en',
    category: 'mono',
    delivery: 'bundled',
    displayName: {
      en: 'JetBrains Mono',
      'zh-CN': 'JetBrains Mono',
    },
    note: {
      en: 'Code, data & technical monospace · Offline',
      'zh-CN': '代码与数据等宽字体 · 离线内置',
    },
    aliases: ['jetbrains', 'mono', 'monospace', 'code', '等宽', '代码', '英文'],
    weights: '100 800',
    sampleText: '01 Aa {}',
  },

  // Curated Chinese fonts — sliced WOFF2 loaded on demand via CDN
  {
    id: 'builtin-misans',
    family: 'MiSans',
    fallback: 'sans-serif',
    language: 'zh',
    category: 'sans',
    delivery: 'cdn',
    displayName: {
      en: 'MiSans',
      'zh-CN': 'MiSans 小米黑体',
    },
    note: {
      en: 'Clean neutral Chinese UI sans · Online',
      'zh-CN': '现代中性中文黑体 · 在线按需',
    },
    aliases: ['misans', 'xiaomi', '小米', '黑体', '无衬线', '中文', 'zh', 'cn'],
    weights: '300;400;500;600;700',
    stylesheetUrls: [
      'https://cdn.jsdelivr.net/npm/misans@5.0.0/lib/Normal/MiSans-Light.min.css',
      'https://cdn.jsdelivr.net/npm/misans@5.0.0/lib/Normal/MiSans-Regular.min.css',
      'https://cdn.jsdelivr.net/npm/misans@5.0.0/lib/Normal/MiSans-Medium.min.css',
      'https://cdn.jsdelivr.net/npm/misans@5.0.0/lib/Normal/MiSans-Semibold.min.css',
      'https://cdn.jsdelivr.net/npm/misans@5.0.0/lib/Normal/MiSans-Bold.min.css',
    ],
    sampleText: 'Aa 永字',
  },
  {
    id: 'builtin-noto-sans-sc',
    family: 'Noto Sans SC',
    fallback: 'sans-serif',
    language: 'zh',
    category: 'sans',
    delivery: 'cdn',
    displayName: {
      en: 'Noto Sans SC',
      'zh-CN': 'Noto Sans SC 思源黑体',
    },
    note: {
      en: 'Universal open-source Chinese sans · Online',
      'zh-CN': '通用开源中文无衬线 · 在线按需',
    },
    aliases: ['noto', 'source han sans', '思源黑体', '思源', '黑体', '无衬线', '中文', 'zh', 'cn'],
    weights: '300;400;500;600;700',
    stylesheetUrls: [
      'https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@300;400;500;600;700&display=swap',
    ],
    sampleText: 'Aa 永字',
  },
  {
    id: 'builtin-noto-serif-sc',
    family: 'Noto Serif SC',
    fallback: 'serif',
    language: 'zh',
    category: 'serif',
    delivery: 'cdn',
    displayName: {
      en: 'Noto Serif SC',
      'zh-CN': 'Noto Serif SC 思源宋体',
    },
    note: {
      en: 'Classic editorial Chinese serif · Online',
      'zh-CN': '经典杂志社论中文宋体 · 在线按需',
    },
    aliases: ['noto', 'source han serif', '思源宋体', '思源', '宋体', '衬线', '中文', 'zh', 'cn'],
    weights: '400;500;600;700',
    stylesheetUrls: [
      'https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;500;600;700&display=swap',
    ],
    sampleText: 'Aa 永字',
  },
  {
    id: 'builtin-lxgw-wenkai',
    family: 'LXGW WenKai',
    fallback: 'serif',
    language: 'zh',
    category: 'serif',
    delivery: 'cdn',
    displayName: {
      en: 'LXGW WenKai',
      'zh-CN': 'LXGW WenKai 霞鹜文楷',
    },
    note: {
      en: 'Warm humanist Chinese Kai script · Online',
      'zh-CN': '温润人文中文楷体 · 在线按需',
    },
    aliases: ['lxgw', 'wenkai', '霞鹜文楷', '霞鹜', '文楷', '楷体', '中文', 'zh', 'cn'],
    weights: '400;700',
    stylesheetUrls: [
      'https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-regular.css',
      'https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-bold.css',
    ],
    sampleText: 'Aa 永字',
  },
  {
    id: 'builtin-smiley-sans',
    family: 'Smiley Sans Oblique',
    fallback: 'sans-serif',
    language: 'zh',
    category: 'display',
    delivery: 'cdn',
    displayName: {
      en: 'Smiley Sans Oblique',
      'zh-CN': 'Smiley Sans 得意黑',
    },
    note: {
      en: 'Condensed expressive poster display · Online',
      'zh-CN': '狭长潮流海报标题体 · 在线按需',
    },
    aliases: ['smiley sans', 'smiley', '得意黑', '海报', '标题', '展示', '中文', 'zh', 'cn'],
    weights: '400',
    stylesheetUrls: [
      'https://cdn.jsdelivr.net/npm/@chinese-fonts/dyh@3.0.0/dist/SmileySans-Oblique/result.css',
    ],
    sampleText: 'Aa 永字',
  },
];

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const BUILTIN_FONT_BY_LOWER = new Map<string, BuiltinFontDefinition>(
  BUILTIN_CURATED_FONTS.map((font) => [font.family.toLowerCase(), font]),
);

const BUILTIN_FONT_REGEX_ENTRIES = BUILTIN_CURATED_FONTS.map((font) => ({
  font,
  pattern: new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(font.family)}(?:$|[^a-z0-9_-])`, 'i'),
}));

export function getBuiltinFontByFamily(family: string): BuiltinFontDefinition | undefined {
  const cleaned = family.trim().replace(/^['"]|['"]$/g, '').trim().toLowerCase();
  if (!cleaned) return undefined;
  return BUILTIN_FONT_BY_LOWER.get(cleaned);
}

/**
 * Finds curated built-in fonts referenced in HTML/CSS/token source text.
 */
export function findReferencedBuiltinFonts(sourceText: string): BuiltinFontDefinition[] {
  if (!sourceText) {
    return [];
  }
  const matched: BuiltinFontDefinition[] = [];
  for (const entry of BUILTIN_FONT_REGEX_ENTRIES) {
    if (entry.pattern.test(sourceText)) {
      matched.push(entry.font);
    }
  }
  return matched;
}

/**
 * Collects unique CDN stylesheet URLs for a list of built-in fonts.
 */
export function collectBuiltinFontStylesheetUrls(
  fonts: readonly BuiltinFontDefinition[],
): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const font of fonts) {
    if (font.delivery !== 'cdn' || !font.stylesheetUrls) continue;
    for (const url of font.stylesheetUrls) {
      if (!seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    }
  }
  return urls;
}
