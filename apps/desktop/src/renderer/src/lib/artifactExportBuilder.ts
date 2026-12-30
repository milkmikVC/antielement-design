import type { ExportFormat, WorkspaceFontEntry } from '@antielement/shared';
import type { CanvasFrameInfo } from '../components/ArtifactViewport';
import type { LinkedAssetsBundle } from '../workbenches/types';
import {
  buildEmbeddedBuiltinFontAssetsForHtml,
  getBuiltinCdnStylesheetUrlsForSources,
  mergeStylesheetUrls,
} from './builtinFontsRuntime';
import { buildFullWindowHtml, buildFullWindowHtmlBatch } from './singleCanvasRuntime';
import { inlineVendorScriptsForStandaloneHtml } from './vendorScriptCache';
import { buildEmbeddedWorkspaceFontAssets } from './workspaceFonts';

export interface BuildArtifactExportPayloadOptions {
  format: ExportFormat;
  rawHtml: string;
  artifactTitle: string;
  frames: CanvasFrameInfo[];
  targetFrameId?: string | null;
  focusedFrameId: string | null;
  exportFontCss: string;
  combinedCanvasFontCss: string;
  workspaceFonts: WorkspaceFontEntry[];
  workspaceStylesheetUrls: string[];
  linkedAssets: LinkedAssetsBundle | null;
  vendorScripts: Record<string, string>;
}

export interface BuiltArtifactExportPayload {
  exportRawHtml: string;
  resolvedTargetId: string | null;
  exportFrames: Array<{
    id: string;
    title: string;
    width: number;
    height: number;
    html: string;
  }>;
}

export async function buildArtifactExportPayload(
  opts: BuildArtifactExportPayloadOptions,
): Promise<BuiltArtifactExportPayload> {
  const {
    format,
    rawHtml,
    artifactTitle,
    frames,
    targetFrameId,
    focusedFrameId,
    exportFontCss,
    combinedCanvasFontCss,
    workspaceFonts,
    workspaceStylesheetUrls,
    linkedAssets,
    vendorScripts,
  } = opts;

  const offlineLinkedCss = [linkedAssets?.paletteCss, linkedAssets?.offlineFontCss]
    .filter(Boolean)
    .join('\n');
  const offlineLinkedStyleHtml =
    linkedAssets?.offlineCombinedStyleHtml ||
    (offlineLinkedCss
      ? `<style id="ae-linked-offline" data-ae-linked-offline="1">\n${offlineLinkedCss}\n</style>`
      : '');

  const injectOfflineLinkedHtml = (htmlSource: string): string => {
    if (!offlineLinkedStyleHtml) return htmlSource;
    const cleaned = htmlSource
      .replace(/<style\b[^>]*\bid=["']ae-linked-palettes["'][^>]*>[\s\S]*?<\/style\s*>\s*/gi, '')
      .replace(/<style\b[^>]*\bid=["']ae-linked-fonts["'][^>]*>[\s\S]*?<\/style\s*>\s*/gi, '')
      .replace(/<style\b[^>]*\bid=["']ae-linked-offline["'][^>]*>[\s\S]*?<\/style\s*>\s*/gi, '');
    const headClose = cleaned.search(/<\/head\s*>/i);
    return headClose !== -1
      ? `${cleaned.slice(0, headClose)}${offlineLinkedStyleHtml}\n${cleaned.slice(headClose)}`
      : `${offlineLinkedStyleHtml}\n${cleaned}`;
  };

  const exportRawHtml =
    format === 'artifact-html'
      ? inlineVendorScriptsForStandaloneHtml(injectOfflineLinkedHtml(rawHtml), vendorScripts)
      : format === 'artifact-zip'
        ? injectOfflineLinkedHtml(rawHtml)
        : rawHtml;

  const baseFrames =
    frames.length > 0 ? frames : [{ id: 'main', title: artifactTitle, width: 1440, height: 900 }];
  const resolvedTargetId = targetFrameId ?? focusedFrameId ?? baseFrames[0]?.id ?? null;

  let exportFrames: BuiltArtifactExportPayload['exportFrames'] = [];

  if (format === 'artifact-html') {
    exportFrames = [];
  } else if (
    format === 'frame-png-1x' ||
    format === 'frame-png-2x' ||
    format === 'frame-pdf' ||
    format === 'frame-html'
  ) {
    const target = baseFrames.find((f) => f.id === resolvedTargetId) ?? baseFrames[0];
    if (target) {
      if (format === 'frame-html') {
        const [wsAssets, builtinAssets] = await Promise.all([
          buildEmbeddedWorkspaceFontAssets(workspaceFonts),
          buildEmbeddedBuiltinFontAssetsForHtml(rawHtml),
        ]);
        exportFrames = [
          {
            id: target.id,
            title: target.title,
            width: target.width,
            height: target.height,
            html: inlineVendorScriptsForStandaloneHtml(
              buildFullWindowHtml(rawHtml, target.id, builtinAssets.fontFaceCss, {
                workspaceFontCss: [wsAssets.fontFaceCss, offlineLinkedCss]
                  .filter(Boolean)
                  .join('\n'),
                stylesheetUrls: mergeStylesheetUrls(
                  wsAssets.stylesheetUrls,
                  builtinAssets.stylesheetUrls,
                ),
                vendorScripts,
                motionContext: 'standalone',
              }),
              vendorScripts,
            ),
          },
        ];
      } else {
        exportFrames = [
          {
            id: target.id,
            title: target.title,
            width: target.width,
            height: target.height,
            html: buildFullWindowHtml(rawHtml, target.id, exportFontCss, {
              workspaceFontCss: combinedCanvasFontCss,
              stylesheetUrls: mergeStylesheetUrls(
                workspaceStylesheetUrls,
                getBuiltinCdnStylesheetUrlsForSources([rawHtml]),
              ),
              vendorScripts,
              motionContext: 'static-output',
            }),
          },
        ];
      }
    }
  } else if (format === 'artifact-zip') {
    const [wsAssets, builtinAssets] = await Promise.all([
      buildEmbeddedWorkspaceFontAssets(workspaceFonts),
      buildEmbeddedBuiltinFontAssetsForHtml(rawHtml),
    ]);
    const batchHtml = buildFullWindowHtmlBatch(
      rawHtml,
      baseFrames.map((f) => f.id),
      builtinAssets.fontFaceCss,
      {
        workspaceFontCss: [wsAssets.fontFaceCss, offlineLinkedCss].filter(Boolean).join('\n'),
        stylesheetUrls: mergeStylesheetUrls(wsAssets.stylesheetUrls, builtinAssets.stylesheetUrls),
        vendorScripts,
        motionContext: 'standalone',
      },
    );
    exportFrames = baseFrames.map((f) => ({
      id: f.id,
      title: f.title,
      width: f.width,
      height: f.height,
      html: inlineVendorScriptsForStandaloneHtml(batchHtml.get(f.id) ?? '', vendorScripts),
    }));
  } else {
    const batchHtml = buildFullWindowHtmlBatch(
      rawHtml,
      baseFrames.map((f) => f.id),
      exportFontCss,
      {
        workspaceFontCss: combinedCanvasFontCss,
        stylesheetUrls: mergeStylesheetUrls(
          workspaceStylesheetUrls,
          getBuiltinCdnStylesheetUrlsForSources([rawHtml]),
        ),
        vendorScripts,
        motionContext: 'static-output',
      },
    );
    exportFrames = baseFrames.map((f) => ({
      id: f.id,
      title: f.title,
      width: f.width,
      height: f.height,
      html: batchHtml.get(f.id) ?? '',
    }));
  }

  return { exportRawHtml, resolvedTargetId, exportFrames };
}
