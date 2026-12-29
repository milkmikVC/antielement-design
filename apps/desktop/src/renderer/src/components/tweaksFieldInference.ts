import type {
  TweakFieldControlKind,
  TweakFieldOption,
  TweakFieldSchema,
} from '@antielement/shared';

export interface TweaksPanelFieldSchema extends Omit<TweakFieldSchema, 'kind'> {
  kind?: TweakFieldControlKind;
  control?: TweakFieldControlKind;
}

export type TweaksPanelSchemaMap = Record<string, TweaksPanelFieldSchema>;

export interface InferredNumberRange {
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export interface TweakFieldDescriptor {
  key: string;
  label: string;
  description?: string;
  group?: string;
  control: 'boolean' | 'color' | 'segmented' | 'select' | 'number' | 'text';
  range?: InferredNumberRange;
  options?: TweakFieldOption[];
  unit?: string;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgba?|hsla?|oklch|oklab)\(\s*[^)]+\)$/i;

export function isCssColorString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  return HEX_COLOR_RE.test(s) || FUNC_COLOR_RE.test(s);
}

export function toHexColorInputValue(raw: string): string {
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{8}$/.test(s)) return s.slice(0, 7).toLowerCase();
  if (/^#[0-9a-fA-F]{3,4}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  const rgb = s.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i);
  if (rgb) {
    const h = (n: string) => Math.min(255, Math.max(0, Number(n))).toString(16).padStart(2, '0');
    return `#${h(rgb[1]!)}${h(rgb[2]!)}${h(rgb[3]!)}`;
  }
  return '#111318';
}

export function humanizeTweakKey(key: string): string {
  const s = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  return s ? s.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : key;
}

function ceilNiceNumber(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(n)));
  const f = n / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
}

export function roundToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(step) || step <= 0) return value;
  const s = String(step);
  const dot = s.indexOf('.');
  return Number(value.toFixed(dot === -1 ? 0 : Math.min(6, s.length - dot - 1)));
}

export function inferNumberRange(
  key: string,
  currentValue: number,
  defaultValue?: unknown,
  fieldSchema?: TweaksPanelFieldSchema,
): InferredNumberRange {
  const defNum =
    typeof defaultValue === 'number' && Number.isFinite(defaultValue) ? defaultValue : currentValue;
  const peak = Math.max(currentValue, defNum);
  const low = Math.min(currentValue, defNum);
  const bothInt = Number.isInteger(currentValue) && Number.isInteger(defNum);

  let h: InferredNumberRange;
  if (/(?:duration|delay)/i.test(key)) {
    h = {
      min: Math.min(0, low),
      max: peak <= 1500 ? 1500 : ceilNiceNumber(peak),
      step: 10,
      unit: 'ms',
    };
  } else if (/(?:speed|scale|intensity|bounce|damping)/i.test(key)) {
    h = { min: Math.min(0, low), max: peak <= 2 ? 2 : ceilNiceNumber(peak), step: 0.05 };
  } else if (/(?:radius|gap|padding)/i.test(key)) {
    h = { min: Math.min(0, low), max: peak <= 48 ? 48 : ceilNiceNumber(peak), step: 1, unit: 'px' };
  } else if (low < 0) {
    const span = Math.max(10, ceilNiceNumber(Math.max(Math.abs(low), Math.abs(peak)) * 2));
    h = { min: -span, max: span, step: bothInt ? 1 : 0.05 };
  } else if (peak === 0) {
    h = { min: 0, max: 100, step: 1 };
  } else if (!bothInt && peak <= 1) {
    h = { min: 0, max: 1, step: 0.01 };
  } else if (!bothInt) {
    const max = Math.max(2, ceilNiceNumber(peak * 2));
    h = { min: 0, max, step: max <= 10 ? 0.05 : 0.1 };
  } else {
    h = { min: 0, max: Math.max(10, ceilNiceNumber(peak * 2)), step: 1 };
  }

  const unit = fieldSchema?.unit !== undefined ? fieldSchema.unit || undefined : h.unit;
  return {
    min: typeof fieldSchema?.min === 'number' ? fieldSchema.min : h.min,
    max: typeof fieldSchema?.max === 'number' ? fieldSchema.max : h.max,
    step: typeof fieldSchema?.step === 'number' && fieldSchema.step > 0 ? fieldSchema.step : h.step,
    ...(unit ? { unit } : {}),
  };
}

export function inferTweakFieldDescriptor(
  key: string,
  value: unknown,
  defaultValue?: unknown,
  fieldSchema?: TweaksPanelFieldSchema,
): TweakFieldDescriptor {
  const label = fieldSchema?.label?.trim() || humanizeTweakKey(key);
  const explicit = fieldSchema?.control ?? fieldSchema?.kind;
  const sample = value !== undefined ? value : defaultValue;
  const options = Array.isArray(fieldSchema?.options) ? fieldSchema.options : undefined;
  const base = { key, label, description: fieldSchema?.description, group: fieldSchema?.group };

  if (options && options.length > 0) {
    const seg = options.length <= 3 && options.every((o) => String(o.label).trim().length <= 12);
    return { ...base, control: seg ? 'segmented' : 'select', options, unit: fieldSchema?.unit };
  }
  if (explicit === 'boolean' || (explicit === undefined && typeof sample === 'boolean')) {
    return { ...base, control: 'boolean' };
  }
  if (explicit === 'color' || (explicit === undefined && isCssColorString(sample))) {
    return { ...base, control: 'color' };
  }
  if (
    explicit === 'number' ||
    explicit === 'range' ||
    (explicit === undefined && typeof sample === 'number' && Number.isFinite(sample))
  ) {
    const range = inferNumberRange(
      key,
      typeof value === 'number' && Number.isFinite(value) ? value : 0,
      defaultValue,
      fieldSchema,
    );
    return { ...base, control: 'number', range, unit: range.unit };
  }
  return { ...base, control: 'text', unit: fieldSchema?.unit };
}

export function formatTweakDisplayValue(value: unknown, unit?: string): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'number') return `${value}${unit ?? ''}`;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
