export interface MotionStarterOptions {
  title: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  aspectPreset?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function inferAspectPreset(width: number, height: number): string {
  if (width === 1920 && height === 1080) return '16:9';
  if (width === 1080 && height === 1920) return '9:16';
  if (width === 1080 && height === 1080) return '1:1';
  if (width === 1440 && height === 1080) return '4:3';
  return `${width}:${height}`;
}

export const DEFAULT_HYPERFRAMES_CONFIG_JSON =
  JSON.stringify(
    {
      blocks: 'compositions',
      components: 'compositions/components',
      assets: 'assets',
    },
    null,
    2,
  ) + '\n';

/**
 * Generates a clean, lint-compliant, 100% offline HyperFrames starter project
 * when a newly created `kind === 'motion'` artifact directory lacks `index.html`.
 * Uses pure HTML timed clips + standard MIT/Apache-compatible `FrameAdapter` timelines
 * so zero remote CDN URLs or missing vendor scripts exist on initial open.
 */
export function buildMotionStarterFiles(
  options: MotionStarterOptions,
): Record<string, string> {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const durationSec = options.durationSec ?? 6;
  const safeTitle = escapeHtml(options.title.trim() || 'Untitled Motion Video');

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${safeTitle}</title>
    <link rel="stylesheet" href="assets/brand/brand-tokens.css" />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: var(--color-background, #0c0d10);
      }
      [data-composition-id="root"] {
        position: relative;
        width: ${width}px;
        height: ${height}px;
        overflow: hidden;
        background: var(--color-background, #0c0d10);
        color: var(--color-foreground, #f5f6f8);
        font-family: var(--ae-font-primary, system-ui, -apple-system, sans-serif);
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-hf-id="root"
      data-composition-id="root"
      data-start="0"
      data-duration="${durationSec}"
      data-width="${width}"
      data-height="${height}"
    >
      <div
        id="clip-scene-01"
        data-hf-id="clip-scene-01"
        data-composition-id="scene-01-intro"
        data-composition-src="compositions/scene-01-intro.html"
        data-start="0"
        data-duration="${durationSec}"
        data-track-index="0"
        data-width="${width}"
        data-height="${height}"
      ></div>
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = {
          duration: function () { return ${durationSec}; },
          seek: function () {},
          pause: function () {}
        };
      </script>
    </div>
  </body>
</html>
`;

  const scene01Html = `<template id="scene-01-intro-template">
  <div
    id="scene-01-root"
    data-hf-id="scene-01-root"
    data-composition-id="scene-01-intro"
    data-start="0"
    data-duration="${durationSec}"
    data-width="${width}"
    data-height="${height}"
  >
    <div id="s1-content" data-hf-id="s1-content" class="scene-content">
      <span
        id="s1-eyebrow"
        data-hf-id="s1-eyebrow"
        class="eyebrow"
        data-start="0"
        data-duration="${durationSec}"
        data-track-index="0"
      >VIBIT MOTION</span>
      <h1
        id="s1-title"
        data-hf-id="s1-title"
        class="title"
        data-start="0.2"
        data-duration="${Number(Math.max(0.5, durationSec - 0.2).toFixed(2))}"
        data-track-index="1"
      >${safeTitle}</h1>
      <p
        id="s1-subtitle"
        data-hf-id="s1-subtitle"
        class="subtitle"
        data-start="0.5"
        data-duration="${Number(Math.max(0.5, durationSec - 0.5).toFixed(2))}"
        data-track-index="2"
      >Ready for frame-accurate timeline editing and visual choreography.</p>
    </div>
    <style>
      [data-composition-id="scene-01-intro"] {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: var(--color-background, #0c0d10);
      }
      [data-composition-id="scene-01-intro"] .scene-content {
        position: relative;
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: flex-start;
        width: 100%;
        height: 100%;
        padding: 120px 160px;
        gap: 24px;
        box-sizing: border-box;
      }
      [data-composition-id="scene-01-intro"] .eyebrow {
        font-size: 20px;
        font-weight: 600;
        letter-spacing: 0.14em;
        color: var(--color-primary, #e07a5f);
      }
      [data-composition-id="scene-01-intro"] .title {
        margin: 0;
        max-width: 1280px;
        font-size: 88px;
        font-weight: 800;
        line-height: 1.08;
        letter-spacing: -0.03em;
        color: var(--color-foreground, #f5f6f8);
      }
      [data-composition-id="scene-01-intro"] .subtitle {
        margin: 0;
        max-width: 960px;
        font-size: 32px;
        font-weight: 400;
        line-height: 1.4;
        color: rgba(245, 246, 248, 0.76);
      }
    </style>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-01-intro"] = {
        duration: function () { return ${durationSec}; },
        seek: function () {},
        pause: function () {}
      };
    </script>
  </div>
</template>
`;

  const brandCss = `:root {
  --color-background: #0c0d10;
  --color-foreground: #f5f6f8;
  --color-primary: #e07a5f;
}
`;

  return {
    'index.html': indexHtml,
    'hyperframes.json': DEFAULT_HYPERFRAMES_CONFIG_JSON,
    'compositions/scene-01-intro.html': scene01Html,
    'assets/brand/brand-tokens.css': brandCss,
  };
}
