import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { DesignSystemTokenPatch, WorkspaceFontEntry } from '@antielement/shared';
import { useI18n } from '../i18n';
import { extractPrimaryFontName, formatFontFamilyCss } from '../lib/workspaceFonts';
import { FontPicker, type ExtraFontOption } from './FontPicker';
import { FloatingDismissLayer } from './ui/floating-layer';

export interface DsEditorColorState {
  editorKind: 'color';
  tokenName: string;
  value: string;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

export interface DsEditorTypeState {
  editorKind: 'type';
  groupName: string;
  styleName: string;
  familyKey: string;
  familyLabel: string;
  families: Record<string, string>;
  fontSize: string;
  lineHeight: string;
  fontWeight: string;
  letterSpacing: string;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

export type DsEditorState = DsEditorColorState | DsEditorTypeState;

export interface DsTypeLiveView {
  groupName: string;
  styleName: string;
  familyKey: string;
  familyLabel: string;
  familyCss: string;
  fontSize: string;
  lineHeight: string;
  fontWeight: string;
  letterSpacing: string;
  preview?: boolean;
}

interface DesignSystemTokenEditorPopoverProps {
  editor: DsEditorState;
  stageWidth: number;
  stageHeight: number;
  workspaceFonts?: WorkspaceFontEntry[];
  pageFonts?: string[];
  systemFonts?: string[];
  fontsLoading?: boolean;
  onExportWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onRemoveWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onLiveUpdate: (patch: DesignSystemTokenPatch, typeView?: DsTypeLiveView) => void;
  onCommit: (patch: DesignSystemTokenPatch) => void;
  onClose: () => void;
}

interface Hsva {
  h: number;
  s: number;
  v: number;
  a: number;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function rgbaToHsva(r: number, g: number, b: number, a: number): Hsva {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max, a: clamp(a, 0, 1) };
}

function hsvaToRgba(h: number, s: number, v: number, a: number): { r: number; g: number; b: number; a: number } {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (h >= 0 && h < 60) [rp, gp, bp] = [c, x, 0];
  else if (h < 120) [rp, gp, bp] = [x, c, 0];
  else if (h < 180) [rp, gp, bp] = [0, c, x];
  else if (h < 240) [rp, gp, bp] = [0, x, c];
  else if (h < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];
  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255),
    a: clamp(a, 0, 1),
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function formatColorValue(hsva: Hsva): string {
  const { r, g, b, a } = hsvaToRgba(hsva.h, hsva.s, hsva.v, hsva.a);
  if (a >= 0.995) {
    return rgbToHex(r, g, b).toLowerCase();
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(2))})`;
}

function parseColorToHsva(input: string): Hsva {
  const raw = input.trim();
  if (raw.startsWith('#')) {
    const clean = raw.slice(1);
    if (clean.length === 3) {
      const r = parseInt(clean[0]! + clean[0]!, 16);
      const g = parseInt(clean[1]! + clean[1]!, 16);
      const b = parseInt(clean[2]! + clean[2]!, 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return rgbaToHsva(r, g, b, 1);
    }
    if (clean.length === 6 || clean.length === 8) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return rgbaToHsva(r, g, b, a);
    }
  }
  const rgbMatch = raw.match(
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i,
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    let a = 1;
    if (rgbMatch[4]) {
      a = rgbMatch[4].endsWith('%') ? parseFloat(rgbMatch[4]) / 100 : parseFloat(rgbMatch[4]);
    }
    if ([r, g, b, a].every(Number.isFinite)) {
      return rgbaToHsva(r, g, b, a);
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const probe = document.createElement('span');
      probe.style.color = raw;
      probe.style.display = 'none';
      document.body.appendChild(probe);
      const cs = window.getComputedStyle(probe).color;
      document.body.removeChild(probe);
      if (cs && cs !== raw) {
        return parseColorToHsva(cs);
      }
    } catch {
      // Ignore fallback failure.
    }
  }
  return { h: 210, s: 0.7, v: 0.9, a: 1 };
}

function splitNumUnit(raw: string, fallbackUnit: string): { num: string; unit: string } {
  const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*(px|rem|em|%)?$/i);
  if (m?.[1]) {
    return { num: m[1], unit: m[2] ?? fallbackUnit };
  }
  return { num: raw.trim() || '14', unit: fallbackUnit };
}

function resolveInitialTypeFamilyCss(editor: DsEditorTypeState): string {
  const fromMap = editor.families?.[editor.familyKey];
  if (fromMap) return fromMap;
  return formatFontFamilyCss(editor.familyLabel || editor.familyKey || 'sans-serif');
}

export const DesignSystemTokenEditorPopover: React.FC<DesignSystemTokenEditorPopoverProps> = ({
  editor,
  stageWidth,
  stageHeight,
  workspaceFonts = [],
  pageFonts = [],
  systemFonts = [],
  fontsLoading = false,
  onExportWorkspaceFont,
  onRemoveWorkspaceFont,
  onLiveUpdate,
  onCommit,
  onClose,
}) => {
  const { t } = useI18n();
  const svRef = useRef<HTMLDivElement | null>(null);
  const hueRef = useRef<HTMLDivElement | null>(null);
  const alphaRef = useRef<HTMLDivElement | null>(null);

  const [hsva, setHsva] = useState<Hsva>(() =>
    editor.editorKind === 'color' ? parseColorToHsva(editor.value) : { h: 210, s: 0.7, v: 0.9, a: 1 },
  );
  const [hexDraft, setHexDraft] = useState(() => {
    if (editor.editorKind !== 'color') return '#339CFF';
    const parsed = parseColorToHsva(editor.value);
    const { r, g, b } = hsvaToRgba(parsed.h, parsed.s, parsed.v, parsed.a);
    return rgbToHex(r, g, b);
  });
  const [alphaPctDraft, setAlphaPctDraft] = useState(() => {
    if (editor.editorKind !== 'color') return '100';
    return String(Math.round(parseColorToHsva(editor.value).a * 100));
  });

  // Type editor state
  const [familyKey, setFamilyKey] = useState(
    editor.editorKind === 'type' ? editor.familyKey : 'sans',
  );
  const [familyCss, setFamilyCss] = useState(() =>
    editor.editorKind === 'type' ? resolveInitialTypeFamilyCss(editor) : 'sans-serif',
  );
  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [fontWeight, setFontWeight] = useState(
    editor.editorKind === 'type' ? String(editor.fontWeight || '500') : '500',
  );
  const [fontSizeState, setFontSizeState] = useState(() =>
    editor.editorKind === 'type' ? splitNumUnit(editor.fontSize, 'px') : { num: '14', unit: 'px' },
  );
  const [lineHeightState, setLineHeightState] = useState(() =>
    editor.editorKind === 'type'
      ? splitNumUnit(editor.lineHeight || '20px', editor.lineHeight && !/[a-z]/i.test(editor.lineHeight) ? '' : 'px')
      : { num: '20', unit: 'px' },
  );
  const [letterSpacingState, setLetterSpacingState] = useState(() =>
    editor.editorKind === 'type'
      ? splitNumUnit(editor.letterSpacing || '0', 'em')
      : { num: '0', unit: 'em' },
  );

  const latestColorRef = useRef(editor.editorKind === 'color' ? editor.value : '');
  const typeCommitTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<DesignSystemTokenPatch | null>(null);

  useEffect(() => {
    if (typeCommitTimerRef.current !== null) {
      window.clearTimeout(typeCommitTimerRef.current);
      typeCommitTimerRef.current = null;
    }
    pendingPatchRef.current = null;
    if (editor.editorKind === 'color') {
      const parsed = parseColorToHsva(editor.value);
      const { r, g, b } = hsvaToRgba(parsed.h, parsed.s, parsed.v, parsed.a);
      setHsva(parsed);
      setHexDraft(rgbToHex(r, g, b));
      setAlphaPctDraft(String(Math.round(parsed.a * 100)));
      latestColorRef.current = editor.value;
    } else {
      setFamilyKey(editor.familyKey || 'sans');
      setFamilyCss(resolveInitialTypeFamilyCss(editor));
      setFontPickerOpen(false);
      setFontWeight(String(editor.fontWeight || '500'));
      setFontSizeState(splitNumUnit(editor.fontSize, 'px'));
      setLineHeightState(
        splitNumUnit(
          editor.lineHeight || '20px',
          editor.lineHeight && !/[a-z]/i.test(editor.lineHeight) ? '' : 'px',
        ),
      );
      setLetterSpacingState(splitNumUnit(editor.letterSpacing || '0', 'em'));
    }
  }, [editor]);

  useEffect(() => {
    return () => {
      if (typeCommitTimerRef.current !== null) {
        window.clearTimeout(typeCommitTimerRef.current);
        typeCommitTimerRef.current = null;
      }
    };
  }, []);

  const handleClose = () => {
    if (typeCommitTimerRef.current !== null) {
      window.clearTimeout(typeCommitTimerRef.current);
      typeCommitTimerRef.current = null;
    }
    if (pendingPatchRef.current) {
      const pending = pendingPatchRef.current;
      pendingPatchRef.current = null;
      onCommit(pending);
    }
    onClose();
  };

  const popWidth = editor.editorKind === 'color' ? 276 : 292;
  const popHeight = editor.editorKind === 'color' ? 302 : 230;
  const left = clamp(editor.rect.left, 16, Math.max(16, stageWidth - popWidth - 16));
  const fitsBelow = editor.rect.bottom + 8 + popHeight <= stageHeight - 12;
  const top = fitsBelow
    ? editor.rect.bottom + 8
    : clamp(editor.rect.top - popHeight - 8, 12, Math.max(12, stageHeight - popHeight - 12));

  // --- Color Picker Helpers ---
  const emitColor = (next: Hsva, shouldCommit: boolean) => {
    if (editor.editorKind !== 'color') return;
    setHsva(next);
    const { r, g, b } = hsvaToRgba(next.h, next.s, next.v, next.a);
    setHexDraft(rgbToHex(r, g, b));
    setAlphaPctDraft(String(Math.round(next.a * 100)));
    const formatted = formatColorValue(next);
    latestColorRef.current = formatted;
    const patch: DesignSystemTokenPatch = {
      kind: 'color',
      name: editor.tokenName,
      value: formatted,
    };
    onLiveUpdate(patch);
    if (shouldCommit) {
      pendingPatchRef.current = null;
      onCommit(patch);
    } else {
      pendingPatchRef.current = patch;
    }
  };

  const attachDrag = (
    el: HTMLDivElement | null,
    onMoveAt: (rx: number, ry: number, commit: boolean) => void,
  ) => {
    return (e: React.PointerEvent) => {
      if (!el) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const calc = (clientX: number, clientY: number) => {
        const rect = el.getBoundingClientRect();
        return {
          rx: clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1),
          ry: clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1),
        };
      };
      const start = calc(e.clientX, e.clientY);
      onMoveAt(start.rx, start.ry, false);

      const onMove = (me: PointerEvent) => {
        const pt = calc(me.clientX, me.clientY);
        onMoveAt(pt.rx, pt.ry, false);
      };
      const onUp = (ue: PointerEvent) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        const pt = calc(ue.clientX, ue.clientY);
        onMoveAt(pt.rx, pt.ry, true);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };
  };

  const handleEyeDropper = async () => {
    const EyeDropperCtor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } })
      .EyeDropper;
    if (!EyeDropperCtor) return;
    try {
      const res = await new EyeDropperCtor().open();
      if (res?.sRGBHex) {
        const parsed = parseColorToHsva(res.sRGBHex);
        emitColor({ ...parsed, a: hsva.a }, true);
      }
    } catch {
      // User canceled eyedropper.
    }
  };

  // --- Type Editor Helpers ---
  const emitType = (
    nextVals: {
      familyKey?: string;
      familyCss?: string;
      fontWeight?: string;
      fontSize?: { num: string; unit: string };
      lineHeight?: { num: string; unit: string };
      letterSpacing?: { num: string; unit: string };
    },
    immediateCommit = false,
  ) => {
    if (editor.editorKind !== 'type') return;
    const fk = nextVals.familyKey ?? familyKey;
    const fw = nextVals.fontWeight ?? fontWeight;
    const fs = nextVals.fontSize ?? fontSizeState;
    const lh = nextVals.lineHeight ?? lineHeightState;
    const ls = nextVals.letterSpacing ?? letterSpacingState;

    const famCss = nextVals.familyCss ?? editor.families[fk] ?? familyCss;
    const famLabel = extractPrimaryFontName(famCss) || fk;

    const fsVal = fs.num ? `${fs.num}${fs.unit || 'px'}` : editor.fontSize;
    const lhVal = lh.num ? `${lh.num}${lh.unit}` : editor.lineHeight;
    const lsVal = ls.num ? `${ls.num}${ls.unit || 'em'}` : editor.letterSpacing;

    const patch: DesignSystemTokenPatch = {
      kind: 'type',
      groupName: editor.groupName,
      styleName: editor.styleName,
      family: fk,
      fontSize: fsVal,
      ...(lhVal ? { lineHeight: lhVal } : {}),
      fontWeight: /^\d+$/.test(fw) ? Number(fw) : fw,
      ...(lsVal ? { letterSpacing: lsVal } : {}),
    };

    onLiveUpdate(patch, {
      groupName: editor.groupName,
      styleName: editor.styleName,
      familyKey: fk,
      familyLabel: famLabel,
      familyCss: famCss,
      fontSize: fsVal,
      lineHeight: lhVal,
      fontWeight: fw,
      letterSpacing: lsVal,
    });

    if (typeCommitTimerRef.current !== null) {
      window.clearTimeout(typeCommitTimerRef.current);
      typeCommitTimerRef.current = null;
    }
    if (immediateCommit) {
      pendingPatchRef.current = null;
      onCommit(patch);
    } else {
      pendingPatchRef.current = patch;
      typeCommitTimerRef.current = window.setTimeout(() => {
        typeCommitTimerRef.current = null;
        pendingPatchRef.current = null;
        onCommit(patch);
      }, 240);
    }
  };

  if (editor.editorKind === 'color') {
    const pureHueRgb = hsvaToRgba(hsva.h, 1, 1, 1);
    const pureHueCss = `rgb(${pureHueRgb.r}, ${pureHueRgb.g}, ${pureHueRgb.b})`;
    const curRgb = hsvaToRgba(hsva.h, hsva.s, hsva.v, 1);
    const curSolidCss = `rgb(${curRgb.r}, ${curRgb.g}, ${curRgb.b})`;
    const hasEyeDropper = typeof (window as unknown as { EyeDropper?: unknown }).EyeDropper === 'function';

    return (
      <FloatingDismissLayer
        onDismiss={handleClose}
        className="ae-pop-in absolute w-[276px] rounded-[16px] border border-border-strong bg-surface p-3.5 shadow-[var(--ae-shadow-float)] select-none"
        style={{ left: `${left}px`, top: `${top}px` }}
      >
        {/* 2D Saturation / Value Canvas */}
        <div
          ref={svRef}
          onPointerDown={attachDrag(svRef.current, (rx, ry, commit) => {
            emitColor({ ...hsva, s: rx, v: 1 - ry }, commit);
          })}
          className="relative h-[156px] w-full cursor-crosshair overflow-hidden rounded-[10px] border border-black/10"
          style={{ backgroundColor: pureHueCss }}
        >
          <div
            className="absolute inset-0"
            style={{ background: 'linear-gradient(to right, #ffffff, transparent)' }}
          />
          <div
            className="absolute inset-0"
            style={{ background: 'linear-gradient(to top, #000000, transparent)' }}
          />
          <div
            className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_1px_4px_rgba(0,0,0,0.45)]"
            style={{
              left: `${hsva.s * 100}%`,
              top: `${(1 - hsva.v) * 100}%`,
              backgroundColor: curSolidCss,
            }}
          />
        </div>

        {/* Hue Slider */}
        <div
          ref={hueRef}
          onPointerDown={attachDrag(hueRef.current, (rx, _ry, commit) => {
            emitColor({ ...hsva, h: rx * 360 }, commit);
          })}
          className="relative mt-3 h-3 w-full cursor-pointer rounded-full"
          style={{
            background:
              'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
          }}
        >
          <div
            className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_1px_4px_rgba(0,0,0,0.35)]"
            style={{ left: `${(hsva.h / 360) * 100}%`, backgroundColor: pureHueCss }}
          />
        </div>

        {/* Alpha Checkerboard Slider */}
        <div
          ref={alphaRef}
          onPointerDown={attachDrag(alphaRef.current, (rx, _ry, commit) => {
            emitColor({ ...hsva, a: rx }, commit);
          })}
          className="relative mt-2.5 h-3 w-full cursor-pointer overflow-hidden rounded-full border border-black/10"
          style={{
            backgroundImage:
              'linear-gradient(45deg, #d8dce2 25%, transparent 25%), linear-gradient(-45deg, #d8dce2 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #d8dce2 75%), linear-gradient(-45deg, transparent 75%, #d8dce2 75%)',
            backgroundSize: '8px 8px',
            backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0',
          }}
        >
          <div
            className="absolute inset-0"
            style={{ background: `linear-gradient(to right, transparent, ${curSolidCss})` }}
          />
          <div
            className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-white shadow-[0_1px_4px_rgba(0,0,0,0.35)]"
            style={{ left: `${hsva.a * 100}%` }}
          />
        </div>

        {/* Eyedropper + Hex + Alpha % Row */}
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            disabled={!hasEyeDropper}
            onClick={() => void handleEyeDropper()}
            title={
              hasEyeDropper
                ? t('dsTokenEditor.pickColor')
                : t('dsTokenEditor.eyedropperUnavailable')
            }
            className="inline-grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-[9px] text-muted-foreground hover:bg-surface-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Icon icon="lucide:pipette" className="h-4 w-4" />
          </button>

          <div className="flex h-8 min-w-0 flex-1 items-center rounded-[9px] bg-surface-elevated px-2.5">
            <input
              type="text"
              value={hexDraft}
              onChange={(e) => {
                const nextHex = e.target.value;
                setHexDraft(nextHex);
                if (/^#?[0-9a-f]{6}$/i.test(nextHex.trim())) {
                  const normalized = nextHex.trim().startsWith('#')
                    ? nextHex.trim()
                    : `#${nextHex.trim()}`;
                  const parsed = parseColorToHsva(normalized);
                  emitColor({ ...parsed, a: hsva.a }, false);
                }
              }}
              onBlur={() => {
                if (/^#?[0-9a-f]{6}$/i.test(hexDraft.trim())) {
                  const normalized = hexDraft.trim().startsWith('#')
                    ? hexDraft.trim()
                    : `#${hexDraft.trim()}`;
                  const parsed = parseColorToHsva(normalized);
                  emitColor({ ...parsed, a: hsva.a }, true);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              className="min-w-0 flex-1 bg-transparent font-mono text-[12px] font-medium text-foreground focus:outline-none"
              aria-label={t('dsTokenEditor.hexColorAria')}
            />
            <div className="mx-2 h-4 w-px bg-border" />
            <input
              type="text"
              value={alphaPctDraft}
              onChange={(e) => {
                const val = e.target.value.replace(/[^\d]/g, '');
                setAlphaPctDraft(val);
                const num = Number(val);
                if (val && Number.isFinite(num)) {
                  emitColor({ ...hsva, a: clamp(num / 100, 0, 1) }, false);
                }
              }}
              onBlur={() => emitColor(hsva, true)}
              className="w-8 bg-transparent text-right font-mono text-[12px] font-medium text-foreground focus:outline-none"
              aria-label={t('dsTokenEditor.alphaPctAria')}
            />
            <span className="ml-0.5 text-[11px] text-subtle-foreground">%</span>
          </div>
        </div>
      </FloatingDismissLayer>
    );
  }

  const weightOptions = [
    { value: '300', label: t('dsTokenEditor.weightLight') },
    { value: '400', label: t('dsTokenEditor.weightRegular') },
    { value: '500', label: t('dsTokenEditor.weightMedium') },
    { value: '600', label: t('dsTokenEditor.weightSemibold') },
    { value: '700', label: t('dsTokenEditor.weightBold') },
    { value: '800', label: t('dsTokenEditor.weightExtraBold') },
  ];

  // --- Typography ("Text") Popover ---
  const extraDsFonts: ExtraFontOption[] = Object.entries(editor.families || {}).map(
    ([key, cssVal]) => ({
      key,
      family: extractPrimaryFontName(cssVal) || key,
      cssValue: cssVal,
      badge: key,
    }),
  );

  const previewTypeFont = (previewCss: string | null) => {
    if (editor.editorKind !== 'type') return;
    const nextCss = previewCss ?? familyCss;
    const nextLabel = extractPrimaryFontName(nextCss) || familyKey;
    const fsVal = fontSizeState.num ? `${fontSizeState.num}${fontSizeState.unit || 'px'}` : editor.fontSize;
    const lhVal = lineHeightState.num ? `${lineHeightState.num}${lineHeightState.unit}` : editor.lineHeight;
    const lsVal = letterSpacingState.num
      ? `${letterSpacingState.num}${letterSpacingState.unit || 'em'}`
      : editor.letterSpacing;
    onLiveUpdate(
      {
        kind: 'type',
        groupName: editor.groupName,
        styleName: editor.styleName,
        family: familyKey,
      },
      {
        groupName: editor.groupName,
        styleName: editor.styleName,
        familyKey,
        familyLabel: nextLabel,
        familyCss: nextCss,
        fontSize: fsVal,
        lineHeight: lhVal,
        fontWeight,
        letterSpacing: lsVal,
        preview: true,
      },
    );
  };

  const handleSelectTypeFont = (selectedCss: string) => {
    if (editor.editorKind !== 'type') return;
    const primary = extractPrimaryFontName(selectedCss);
    const matched = Object.entries(editor.families || {}).find(
      ([k, v]) =>
        k === selectedCss ||
        extractPrimaryFontName(v).toLowerCase() === primary.toLowerCase(),
    );
    const nextKey = matched ? matched[0] : selectedCss;
    const nextCss = matched ? matched[1] : selectedCss;
    setFamilyKey(nextKey);
    setFamilyCss(nextCss);
    emitType({ familyKey: nextKey, familyCss: nextCss }, true);
  };

  return (
    <FloatingDismissLayer
      onDismiss={handleClose}
      dismissDisabled={fontPickerOpen}
      className="ae-pop-in absolute w-[292px] rounded-[16px] border border-border-strong bg-surface p-3.5 shadow-[var(--ae-shadow-float)] select-none"
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <div className="mb-3 flex items-center justify-between">
        <span className="text-[13.5px] font-semibold text-foreground">
          {t('dsTokenEditor.textHeading')}
        </span>
        <button
          type="button"
          onClick={handleClose}
          aria-label={t('dsTokenEditor.closeTypeAria')}
          className="inline-grid h-6 w-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground"
        >
          <Icon icon="heroicons:x-mark" className="h-4 w-4" />
        </button>
      </div>

      {/* Font Family */}
      <div className="mb-2.5">
        <FontPicker
          value={familyCss}
          extraFonts={extraDsFonts}
          workspaceFonts={workspaceFonts}
          pageFonts={pageFonts}
          systemFonts={systemFonts}
          loading={fontsLoading}
          side="bottom"
          align="start"
          ariaLabel={t('dsTokenEditor.fontFamilyAria')}
          triggerClassName="flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] bg-surface-elevated px-3 text-left text-[12.5px] font-medium text-foreground outline-none transition-colors hover:bg-surface-hover focus:ring-1 focus:ring-[#1a73e8]"
          onOpenChange={setFontPickerOpen}
          onSelectFont={handleSelectTypeFont}
          onPreviewFont={previewTypeFont}
          onExportWorkspaceFont={onExportWorkspaceFont}
          onRemoveWorkspaceFont={onRemoveWorkspaceFont}
        />
      </div>

      {/* Weight + Font Size */}
      <div className="mb-2.5 grid grid-cols-2 gap-2">
        <div className="relative">
          <select
            value={fontWeight}
            onChange={(e) => {
              const w = e.target.value;
              setFontWeight(w);
              emitType({ fontWeight: w }, true);
            }}
            className="h-9 w-full cursor-pointer appearance-none rounded-[10px] bg-surface-elevated pr-7 pl-3 text-[12.5px] font-medium text-foreground focus:ring-1 focus:ring-[#1a73e8] focus:outline-none"
            aria-label={t('dsTokenEditor.fontWeightAria')}
          >
            {weightOptions.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
              </option>
            ))}
          </select>
          <Icon
            icon="heroicons:chevron-down"
            className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
          />
        </div>

        <label className="flex h-9 items-center rounded-[10px] bg-surface-elevated px-3 focus-within:ring-1 focus-within:ring-[#1a73e8]">
          <input
            type="text"
            inputMode="decimal"
            value={fontSizeState.num}
            onChange={(e) => {
              const next = { ...fontSizeState, num: e.target.value };
              setFontSizeState(next);
              if (/^-?\d+(?:\.\d+)?$/.test(e.target.value.trim())) {
                emitType({ fontSize: next }, false);
              }
            }}
            onBlur={() => emitType({ fontSize: fontSizeState }, true)}
            className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] font-medium text-foreground focus:outline-none"
            aria-label={t('dsTokenEditor.fontSizeAria')}
          />
          <span className="ml-1 text-[11.5px] text-subtle-foreground">{fontSizeState.unit || 'px'}</span>
        </label>
      </div>

      {/* Line Height + Letter Spacing */}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex h-9 items-center gap-1.5 rounded-[10px] bg-surface-elevated px-2.5 focus-within:ring-1 focus-within:ring-[#1a73e8]">
          <Icon icon="lucide:move-vertical" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            type="text"
            inputMode="decimal"
            value={lineHeightState.num}
            onChange={(e) => {
              const next = { ...lineHeightState, num: e.target.value };
              setLineHeightState(next);
              if (/^-?\d+(?:\.\d+)?$/.test(e.target.value.trim())) {
                emitType({ lineHeight: next }, false);
              }
            }}
            onBlur={() => emitType({ lineHeight: lineHeightState }, true)}
            className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] font-medium text-foreground focus:outline-none"
            aria-label={t('dsTokenEditor.lineHeightAria')}
          />
          {lineHeightState.unit ? (
            <span className="text-[11.5px] text-subtle-foreground">{lineHeightState.unit}</span>
          ) : null}
        </label>

        <label className="flex h-9 items-center gap-1.5 rounded-[10px] bg-surface-elevated px-2.5 focus-within:ring-1 focus-within:ring-[#1a73e8]">
          <Icon icon="lucide:a-large-small" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            type="text"
            inputMode="decimal"
            value={letterSpacingState.num}
            onChange={(e) => {
              const next = { ...letterSpacingState, num: e.target.value };
              setLetterSpacingState(next);
              if (/^-?\d+(?:\.\d+)?$/.test(e.target.value.trim())) {
                emitType({ letterSpacing: next }, false);
              }
            }}
            onBlur={() => emitType({ letterSpacing: letterSpacingState }, true)}
            className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] font-medium text-foreground focus:outline-none"
            aria-label={t('dsTokenEditor.letterSpacingAria')}
          />
          <span className="text-[11.5px] text-subtle-foreground">
            {letterSpacingState.unit || 'em'}
          </span>
        </label>
      </div>
    </FloatingDismissLayer>
  );
};
