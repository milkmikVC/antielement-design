export const EDITMODE_BEGIN = '/*EDITMODE-BEGIN*/';
export const EDITMODE_END = '/*EDITMODE-END*/';

interface EditModeSpan {
  startContent: number;
  endContent: number;
  parsed: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function locateEditModeSpan(html: string): EditModeSpan | null {
  const beginIndex = html.indexOf(EDITMODE_BEGIN);
  if (beginIndex === -1) {
    return null;
  }

  if (html.indexOf(EDITMODE_BEGIN, beginIndex + EDITMODE_BEGIN.length) !== -1) {
    throw new Error('Multiple EDITMODE-BEGIN markers found in artboard HTML.');
  }

  const endIndex = html.indexOf(EDITMODE_END);
  if (endIndex === -1) {
    throw new Error('Found EDITMODE-BEGIN without matching EDITMODE-END marker.');
  }

  if (html.indexOf(EDITMODE_END, endIndex + EDITMODE_END.length) !== -1) {
    throw new Error('Multiple EDITMODE-END markers found in artboard HTML.');
  }

  const startContent = beginIndex + EDITMODE_BEGIN.length;
  if (endIndex < startContent) {
    throw new Error('EDITMODE-END appears before EDITMODE-BEGIN.');
  }

  const rawJson = html.slice(startContent, endIndex).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    throw new Error(
      `Invalid JSON inside EDITMODE block: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw new Error('EDITMODE block must contain a JSON object.');
  }

  return { startContent, endContent: endIndex, parsed };
}

/**
 * Extracts the JSON object between EDITMODE markers, or returns null when no markers exist.
 */
export function extractEditModeDefaults(html: string): Record<string, unknown> | null {
  const span = locateEditModeSpan(html);
  return span ? span.parsed : null;
}

/**
 * Merges delta edits into the EDITMODE block while preserving all surrounding HTML/JS bytes.
 */
export function patchEditModeDefaults(
  html: string,
  edits: Record<string, unknown>,
): { html: string; merged: Record<string, unknown> } {
  if (!isPlainObject(edits)) {
    throw new Error('Edits payload must be a plain object.');
  }

  const span = locateEditModeSpan(html);
  if (!span) {
    throw new Error('Cannot patch EDITMODE block: EDITMODE-BEGIN/END markers not found.');
  }

  const merged: Record<string, unknown> = {
    ...span.parsed,
    ...edits,
  };

  const formatted = JSON.stringify(merged, null, 2);
  const updatedHtml =
    html.slice(0, span.startContent) + formatted + html.slice(span.endContent);

  return { html: updatedHtml, merged };
}

/**
 * Replaces the entire EDITMODE JSON object (dropping removed keys) while preserving all surrounding HTML/JS bytes.
 */
export function replaceEditModeDefaults(
  html: string,
  values: Record<string, unknown>,
): { html: string; values: Record<string, unknown> } {
  if (!isPlainObject(values)) {
    throw new Error('EDITMODE replacement payload must be a plain object.');
  }

  const span = locateEditModeSpan(html);
  if (!span) {
    throw new Error('Cannot replace EDITMODE block: EDITMODE-BEGIN/END markers not found.');
  }

  const nextValues: Record<string, unknown> = { ...values };
  const formatted = JSON.stringify(nextValues, null, 2);
  const updatedHtml =
    html.slice(0, span.startContent) + formatted + html.slice(span.endContent);

  return { html: updatedHtml, values: nextValues };
}
