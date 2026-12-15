declare module 'fontkit' {
  export interface FontBBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  }

  export interface FontPath {
    commands: Array<{ command: string; args: number[] }>;
    toSVG(): string;
    bbox: FontBBox;
  }

  export interface FontGlyph {
    id: number;
    codePoints: number[];
    name?: string;
    advanceWidth: number;
    bbox: FontBBox;
    path: FontPath;
  }

  export interface VariationAxis {
    name: string;
    min: number;
    default: number;
    max: number;
  }

  export interface FontNameRecords {
    copyright?: Record<string, string>;
    fontFamily?: Record<string, string>;
    fontSubfamily?: Record<string, string>;
    uniqueSubfamily?: Record<string, string>;
    fullName?: Record<string, string>;
    version?: Record<string, string>;
    postscriptName?: Record<string, string>;
    trademark?: Record<string, string>;
    manufacturer?: Record<string, string>;
    designer?: Record<string, string>;
    description?: Record<string, string>;
    vendorURL?: Record<string, string>;
    designerURL?: Record<string, string>;
    license?: Record<string, string>;
    licenseURL?: Record<string, string>;
  }

  export interface FontkitFont {
    familyName: string;
    subfamilyName: string;
    fullName: string;
    postscriptName: string;
    copyright?: string;
    version?: string;
    unitsPerEm: number;
    ascent: number;
    descent: number;
    capHeight?: number;
    xHeight?: number;
    numGlyphs: number;
    characterSet: number[];
    variationAxes?: Record<string, VariationAxis>;
    name?: { records?: FontNameRecords };
    getVariation(coords: Record<string, number>): FontkitFont;
    hasGlyphForCodePoint(codePoint: number): boolean;
    glyphForCodePoint(codePoint: number): FontGlyph;
    layout(
      text: string,
      features?: Record<string, boolean> | string[],
    ): {
      glyphs: FontGlyph[];
      positions: Array<{ xAdvance: number; yAdvance: number; xOffset: number; yOffset: number }>;
    };
  }

  export interface FontkitCollection {
    type: 'TTC' | 'DFont';
    fonts: FontkitFont[];
  }

  export function create(buffer: Buffer | Uint8Array, postscriptName?: string): FontkitFont | FontkitCollection;
  export function openSync(filename: string, postscriptName?: string): FontkitFont | FontkitCollection;
}

declare module 'svg2ttf' {
  export interface Svg2TtfOptions {
    id?: string;
    familyname?: string;
    subfamilyname?: string;
    fullname?: string;
    copyright?: string;
    description?: string;
    ts?: number;
    url?: string;
    version?: string;
  }

  export interface Svg2TtfOutput {
    buffer: Uint8Array;
  }

  export default function svg2ttf(svgFontString: string, options?: Svg2TtfOptions): Svg2TtfOutput;
}

declare module 'wawoff2' {
  export interface WaWoff2Module {
    compress(src: Uint8Array): Promise<Uint8Array>;
    decompress(src: Uint8Array): Promise<Uint8Array>;
  }

  const wawoff2: WaWoff2Module;
  export default wawoff2;
}

declare module 'jpeg-js' {
  export interface JpegDecodeOptions {
    useTArray?: boolean;
    colorTransform?: boolean;
    formatAsRGBA?: boolean;
    tolerantDecoding?: boolean;
    maxResolutionInMP?: number;
    maxMemoryUsageInMB?: number;
  }

  export interface DecodedJpeg {
    width: number;
    height: number;
    data: Uint8Array;
  }

  export function decode(buffer: Uint8Array, opts?: JpegDecodeOptions): DecodedJpeg;
  export function encode(
    imageData: { width: number; height: number; data: Uint8Array },
    quality?: number,
  ): { width: number; height: number; data: Buffer };
}
