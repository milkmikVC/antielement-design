import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const daemonRoot = path.resolve(__dirname, '..');
const require = createRequire(path.join(daemonRoot, 'package.json'));

const generatedTsPath = path.join(daemonRoot, 'src', 'motion', 'bundledVendorScripts.generated.ts');
const distVendorDir = path.join(daemonRoot, 'dist', 'vendor');

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

async function bundleIife({ stdinContents, banner }) {
  const result = await esbuild.build({
    stdin: {
      contents: stdinContents,
      resolveDir: daemonRoot,
      sourcefile: 'vendor-entry.js',
      loader: 'js',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    banner: banner ? { js: banner } : undefined,
  });
  const out = result.outputFiles?.[0];
  if (!out) {
    throw new Error('esbuild produced no output file.');
  }
  return out.text;
}

async function buildMotionScript() {
  const pkgPath = require.resolve('motion/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const licenseText = fs.readFileSync(path.join(path.dirname(pkgPath), 'LICENSE.md'), 'utf8').trim();
  const script = await bundleIife({
    banner: `/* Motion v${pkg.version} | MIT License | https://motion.dev */`,
    stdinContents: `
      import * as MotionDom from 'motion';
      if (typeof window !== 'undefined') {
        window.Motion = Object.assign(window.Motion || {}, MotionDom);
      }
    `,
  });
  return { version: pkg.version, script, sha256: sha256Hex(script), licenseText };
}

function buildGsapScript() {
  const pkgPath = require.resolve('gsap/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const gsapMinPath = path.join(path.dirname(pkgPath), 'dist', 'gsap.min.js');
  const raw = fs.readFileSync(gsapMinPath, 'utf8').replace(/\/\/# sourceMappingURL=.*$/m, '').trim();
  const script = `/* GSAP Core v${pkg.version} | GSAP Standard "No-Charge" License | https://gsap.com/standard-license/ */\n${raw}\n`;
  return { version: pkg.version, script, sha256: sha256Hex(script) };
}

async function buildPaperShadersScript() {
  const nmDir = path.join(daemonRoot, 'node_modules', '@paper-design', 'shaders');
  const pkg = JSON.parse(fs.readFileSync(path.join(nmDir, 'package.json'), 'utf8'));
  const licenseText = fs.readFileSync(path.join(nmDir, 'LICENSE'), 'utf8').trim();
  const noticeText = fs.readFileSync(path.join(nmDir, 'NOTICE'), 'utf8').trim();

  const script = await bundleIife({
    banner: `/* @paper-design/shaders v${pkg.version} | Apache-2.0 License | https://shaders.paper.design */`,
    stdinContents: `
      import * as PS from '@paper-design/shaders';

      const PRESET_MAP = {
        'mesh-gradient': PS.meshGradientFragmentShader,
        meshGradient: PS.meshGradientFragmentShader,
        'smoke-ring': PS.smokeRingFragmentShader,
        smokeRing: PS.smokeRingFragmentShader,
        'neuro-noise': PS.neuroNoiseFragmentShader,
        neuroNoise: PS.neuroNoiseFragmentShader,
        'dot-orbit': PS.dotOrbitFragmentShader,
        dotOrbit: PS.dotOrbitFragmentShader,
        'dot-grid': PS.dotGridFragmentShader,
        dotGrid: PS.dotGridFragmentShader,
        'simplex-noise': PS.simplexNoiseFragmentShader,
        simplexNoise: PS.simplexNoiseFragmentShader,
        metaballs: PS.metaballsFragmentShader,
        'perlin-noise': PS.perlinNoiseFragmentShader,
        perlinNoise: PS.perlinNoiseFragmentShader,
        voronoi: PS.voronoiFragmentShader,
        waves: PS.wavesFragmentShader,
        warp: PS.warpFragmentShader,
        'god-rays': PS.godRaysFragmentShader,
        godRays: PS.godRaysFragmentShader,
        spiral: PS.spiralFragmentShader,
        swirl: PS.swirlFragmentShader,
        dithering: PS.ditheringFragmentShader,
        'grain-gradient': PS.grainGradientFragmentShader,
        grainGradient: PS.grainGradientFragmentShader,
        'liquid-metal': PS.liquidMetalFragmentShader,
        liquidMetal: PS.liquidMetalFragmentShader,
        'pulsing-border': PS.pulsingBorderFragmentShader,
        pulsingBorder: PS.pulsingBorderFragmentShader,
        'color-panels': PS.colorPanelsFragmentShader,
        colorPanels: PS.colorPanelsFragmentShader,
        'static-mesh-gradient': PS.staticMeshGradientFragmentShader,
        staticMeshGradient: PS.staticMeshGradientFragmentShader,
        'static-radial-gradient': PS.staticRadialGradientFragmentShader,
        staticRadialGradient: PS.staticRadialGradientFragmentShader,
        'paper-texture': PS.paperTextureFragmentShader,
        paperTexture: PS.paperTextureFragmentShader,
        water: PS.waterFragmentShader,
        'fluted-glass': PS.flutedGlassFragmentShader,
        flutedGlass: PS.flutedGlassFragmentShader,
        'halftone-dots': PS.halftoneDotsFragmentShader,
        halftoneDots: PS.halftoneDotsFragmentShader,
        'halftone-cmyk': PS.halftoneCmykFragmentShader,
        halftoneCmyk: PS.halftoneCmykFragmentShader,
      };

      const DEFAULT_POSTER_FRAME_MS = 1200;

      function resolveTargetEl(elOrSelector) {
        if (!elOrSelector) return null;
        if (typeof elOrSelector === 'string' && typeof document !== 'undefined' && document.querySelector) {
          return document.querySelector(elOrSelector);
        }
        return elOrSelector;
      }

      function resolveFragmentShader(shaderOrName) {
        if (typeof shaderOrName === 'string' && PRESET_MAP[shaderOrName]) {
          return PRESET_MAP[shaderOrName];
        }
        return shaderOrName;
      }

      function detectStaticOutput(el) {
        const ae = typeof window !== 'undefined' ? window.aeCanvas : null;
        if (ae && typeof ae.isStaticOutput === 'function') {
          return Boolean(ae.isStaticOutput(el));
        }
        if (typeof window !== 'undefined' && window.__AE_STATIC_OUTPUT__ === true) {
          return true;
        }
        const docEl = typeof document !== 'undefined' ? document.documentElement : null;
        return Boolean(docEl && docEl.getAttribute && docEl.getAttribute('data-ae-context') === 'static-output');
      }

      function resolvePosterFrame(el, explicitPosterFrame, explicitFrame) {
        if (typeof explicitPosterFrame === 'number' && Number.isFinite(explicitPosterFrame) && explicitPosterFrame >= 0) {
          return explicitPosterFrame;
        }
        const rawAttr = el && el.getAttribute ? el.getAttribute('data-ae-poster-time') : null;
        if (rawAttr !== null && String(rawAttr).trim() !== '') {
          const parsed = Number(rawAttr);
          if (Number.isFinite(parsed) && parsed >= 0) {
            return parsed;
          }
        }
        if (typeof explicitFrame === 'number' && Number.isFinite(explicitFrame) && explicitFrame > 0) {
          return explicitFrame;
        }
        return DEFAULT_POSTER_FRAME_MS;
      }

      class AeShaderMount extends PS.ShaderMount {
        constructor(
          parentElement,
          fragmentShader,
          uniforms = {},
          webGlContextAttributes,
          speed = 1,
          frame = 0,
          minPixelRatio,
          maxPixelCount,
          mipmaps,
          posterFrameOverride
        ) {
          const targetEl = resolveTargetEl(parentElement);
          const resolvedShader = resolveFragmentShader(fragmentShader);
          const staticMode = detectStaticOutput(targetEl);
          const posterFrame = resolvePosterFrame(targetEl, posterFrameOverride, frame);
          const initialSpeed = staticMode ? 0 : speed;
          const initialFrame = staticMode ? posterFrame : frame;
          const glAttrs = staticMode
            ? Object.assign({ preserveDrawingBuffer: true }, webGlContextAttributes || {})
            : webGlContextAttributes;

          const ae = typeof window !== 'undefined' ? window.aeCanvas : null;
          const finishPending =
            staticMode && ae && typeof ae.registerPendingTask === 'function'
              ? ae.registerPendingTask('paper-shaders')
              : null;

          try {
            super(
              targetEl,
              resolvedShader,
              uniforms || {},
              glAttrs,
              initialSpeed,
              initialFrame,
              minPixelRatio,
              maxPixelCount,
              mipmaps
            );
          } catch (err) {
            if (finishPending) finishPending();
            throw err;
          }

          const origSetSpeed = this.setSpeed.bind(this);
          const origDispose = this.dispose.bind(this);
          let desiredSpeed = typeof speed === 'number' && Number.isFinite(speed) ? speed : 1;
          let activeInCanvas = !staticMode;
          let unsubActive = null;

          const cancelQueuedRaf = () => {
            if (this.rafId !== null && this.rafId !== undefined && typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(this.rafId);
              this.rafId = null;
            }
          };

          this.__aeStaticMode = staticMode;
          this.__aePosterFrame = posterFrame;

          if (staticMode) {
            // Render one deterministic representative poster frame immediately and keep rAF stopped.
            const rect =
              targetEl && typeof targetEl.getBoundingClientRect === 'function'
                ? targetEl.getBoundingClientRect()
                : null;
            const fallbackW =
              (rect && rect.width > 0 ? rect.width : 0) ||
              (targetEl && targetEl.clientWidth > 0 ? targetEl.clientWidth : 0) ||
              800;
            const fallbackH =
              (rect && rect.height > 0 ? rect.height : 0) ||
              (targetEl && targetEl.clientHeight > 0 ? targetEl.clientHeight : 0) ||
              600;
            if (!this.parentWidth || !this.parentHeight) {
              this.parentWidth = fallbackW;
              this.parentHeight = fallbackH;
            }
            origSetSpeed(0);
            this.setFrame(posterFrame);
            if (typeof this.handleResize === 'function') {
              this.handleResize();
            } else if (typeof this.render === 'function') {
              this.render(typeof performance !== 'undefined' ? performance.now() : 0);
            }
            cancelQueuedRaf();
            this.setSpeed = () => {
              origSetSpeed(0);
              cancelQueuedRaf();
            };
            if (finishPending) {
              Promise.resolve().then(() => finishPending());
            }
          } else {
            this.setSpeed = (nextSpeed = 1) => {
              desiredSpeed = typeof nextSpeed === 'number' && Number.isFinite(nextSpeed) ? nextSpeed : 0;
              const eff = activeInCanvas ? desiredSpeed : 0;
              origSetSpeed(eff);
              if (eff === 0) cancelQueuedRaf();
            };
            if (ae && typeof ae.onActiveChange === 'function') {
              unsubActive = ae.onActiveChange(targetEl, (isActive) => {
                activeInCanvas = Boolean(isActive);
                const eff = activeInCanvas ? desiredSpeed : 0;
                origSetSpeed(eff);
                if (eff === 0) cancelQueuedRaf();
              });
            }
          }

          this.dispose = () => {
            if (unsubActive) {
              const fn = unsubActive;
              unsubActive = null;
              fn();
            }
            if (finishPending) finishPending();
            origDispose();
          };
        }
      }

      function mount(parentElement, shaderOrPreset = 'mesh-gradient', options = {}) {
        const opts = options && typeof options === 'object' ? options : {};
        return new AeShaderMount(
          parentElement,
          shaderOrPreset,
          opts.uniforms || {},
          opts.webGlContextAttributes,
          opts.speed !== undefined ? opts.speed : 1,
          opts.frame !== undefined ? opts.frame : 0,
          opts.minPixelRatio,
          opts.maxPixelCount,
          opts.mipmaps,
          opts.posterFrame
        );
      }

      const api = Object.assign({}, PS, {
        RawShaderMount: PS.ShaderMount,
        ShaderMount: AeShaderMount,
         presets: PRESET_MAP,
        mount,
      });

      if (typeof window !== 'undefined') {
        window.PaperShaders = Object.assign(window.PaperShaders || {}, api);
      }
    `,
  });

  return {
    version: pkg.version,
    script,
    sha256: sha256Hex(script),
    licenseText,
    noticeText,
  };
}

const [motionOut, gsapOut, paperOut] = await Promise.all([
  buildMotionScript(),
  Promise.resolve(buildGsapScript()),
  buildPaperShadersScript(),
]);

const generatedTs = `// Auto-generated by packages/daemon/scripts/build-vendor-libs.mjs. Do not edit manually.
import type { BundledVendorLibId } from '@antielement/shared';

export interface BundledVendorAsset {
  id: BundledVendorLibId;
  version: string;
  fileName: string;
  sha256: string;
  byteLength: number;
  script: string;
}

export const BUNDLED_VENDOR_ASSETS: Readonly<Record<BundledVendorLibId, BundledVendorAsset>> = {
  motion: {
    id: 'motion',
    version: ${JSON.stringify(motionOut.version)},
    fileName: 'motion.js',
    sha256: ${JSON.stringify(motionOut.sha256)},
    byteLength: ${Buffer.byteLength(motionOut.script, 'utf8')},
    script: ${JSON.stringify(motionOut.script)},
  },
  gsap: {
    id: 'gsap',
    version: ${JSON.stringify(gsapOut.version)},
    fileName: 'gsap.js',
    sha256: ${JSON.stringify(gsapOut.sha256)},
    byteLength: ${Buffer.byteLength(gsapOut.script, 'utf8')},
    script: ${JSON.stringify(gsapOut.script)},
  },
  'paper-shaders': {
    id: 'paper-shaders',
    version: ${JSON.stringify(paperOut.version)},
    fileName: 'paper-shaders.js',
    sha256: ${JSON.stringify(paperOut.sha256)},
    byteLength: ${Buffer.byteLength(paperOut.script, 'utf8')},
    script: ${JSON.stringify(paperOut.script)},
  },
};

export const MOTION_MIT_LICENSE_TEXT = ${JSON.stringify(motionOut.licenseText)};
export const PAPER_SHADERS_APACHE_LICENSE_TEXT = ${JSON.stringify(paperOut.licenseText)};
export const PAPER_SHADERS_NOTICE_TEXT = ${JSON.stringify(paperOut.noticeText)};
`;

fs.mkdirSync(path.dirname(generatedTsPath), { recursive: true });
const existingGenerated = fs.existsSync(generatedTsPath)
  ? fs.readFileSync(generatedTsPath, 'utf8')
  : '';
if (existingGenerated !== generatedTs) {
  fs.writeFileSync(generatedTsPath, generatedTs, 'utf8');
}

fs.mkdirSync(distVendorDir, { recursive: true });
fs.writeFileSync(path.join(distVendorDir, 'motion.js'), motionOut.script, 'utf8');
fs.writeFileSync(path.join(distVendorDir, 'gsap.js'), gsapOut.script, 'utf8');
fs.writeFileSync(path.join(distVendorDir, 'paper-shaders.js'), paperOut.script, 'utf8');

const tier1NoticesText = [
  'THIRD-PARTY SOFTWARE NOTICES AND LICENSES (BUNDLED TIER 1 MOTION & SHADER LIBRARIES)',
  'Generated by vibit / Antielement Design. Tier 2 three.js is NOT bundled in the installer.',
  '',
  '================================================================================',
  `Motion (motion@${motionOut.version}) — ./motion.js`,
  'License: MIT | https://motion.dev',
  '================================================================================',
  '',
  motionOut.licenseText,
  '',
  '================================================================================',
  `Paper Shaders (@paper-design/shaders@${paperOut.version}) — ./paper-shaders.js`,
  'License: Apache-2.0 | https://github.com/paper-design/shaders/blob/main/LICENSE',
  '================================================================================',
  '',
  'NOTICE:',
  paperOut.noticeText,
  '',
  paperOut.licenseText,
  '',
  '================================================================================',
  `GSAP Core (gsap@${gsapOut.version}) — ./gsap.js`,
  'License: GSAP Standard "No-Charge" License | https://gsap.com/standard-license/',
  '================================================================================',
  '',
  'GSAP Core is distributed under the official GSAP Standard "No-Charge" License.',
  'Pre-release distribution note: verify competitive-tool scope compliance before public redistribution.',
  '',
].join('\n');
fs.writeFileSync(path.join(distVendorDir, 'THIRD_PARTY_NOTICES.txt'), tier1NoticesText, 'utf8');

console.log(
  `[build-vendor-libs] Built Tier 1 bundles: motion (${Buffer.byteLength(motionOut.script)}B), ` +
    `gsap (${Buffer.byteLength(gsapOut.script)}B), paper-shaders (${Buffer.byteLength(paperOut.script)}B)`,
);
