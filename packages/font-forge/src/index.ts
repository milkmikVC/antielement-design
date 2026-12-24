export * from './types.js';
export { auditFontLicense, buildDerivedLicenseText } from './licenseAudit.js';
export {
  decodeImageBuffer,
  encodePngBuffer,
  extractGuideFreeInkChannel,
  gaussianBlurGray,
  upscaleGrayBicubic,
} from './imageCodec.js';
export {
  buildGridGeometry,
  extractUniqueChars,
  isCjkChar,
  loadFontkitFace,
  prepareFontGrid,
  renderGridPng,
} from './gridRenderer.js';
export { detectGridLayout } from './gridDetector.js';
export {
  contourToSvgPath,
  formatContourPath,
  extractIsoContours,
  mapContourPoints,
  pointInPolygon,
  reverseContour,
  signedArea,
  vectorizeInkCell,
  type BezierSegment,
  type VectorContour,
} from './vectorizer.js';
export { buildPostscriptName, compileFontFromGrid, inferStyleMetrics } from './fontCompiler.js';
export { patchTtfBinary, type BinaryKernPair, type PatchTtfOptions } from './ttfPatch.js';
