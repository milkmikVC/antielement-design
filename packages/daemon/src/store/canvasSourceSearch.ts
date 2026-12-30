import { Worker } from 'node:worker_threads';
import { StoreError } from '@antielement/shared';

export interface SearchRange {
  start: number;
  end: number;
}

export interface SearchHit {
  index: number;
  start: number;
  end: number;
}

// Only this fixed program is evaluated. User patterns and the saved document are data.
// Stop at one extra match so pagination does not materialize all matches of e.g. /./g.
const REGEX_WORKER = `
  const { parentPort, workerData } = require('node:worker_threads');
  const { pattern, flags, html, ranges, offset, limit } = workerData;
  try {
    const regex = new RegExp(pattern, flags);
    const hits = [];
    for (let index = 0; index < ranges.length && hits.length < limit; index++) {
      const { start, end } = ranges[index];
      if (end <= offset) continue;
      const text = html.slice(start, end);
      regex.lastIndex = Math.max(0, offset - start);
      for (const match of text.matchAll(regex)) {
        const at = start + match.index;
        if (at < offset || at === end) continue;
        hits.push({ index, start: at, end: at + match[0].length });
        if (hits.length === limit) break;
      }
    }
    parentPort.postMessage({ hits });
  } catch {
    parentPort.postMessage({ error: 'Invalid source regular expression.' });
  }
`;

let activeWorkers = 0;

/** Literal queries stay on the inexpensive indexOf path. Run user regexes off the event loop. */
export async function searchSource(
  html: string, ranges: SearchRange[], offset: number, query: string,
  regex: boolean, caseSensitive: boolean, limit: number,
): Promise<SearchHit[]> {
  if (!regex && caseSensitive) {
    const hits: SearchHit[] = [];
    for (const [index, { start, end }] of ranges.entries()) {
      if (end <= offset) continue;
      const text = html.slice(start, end);
      let cursor = Math.max(0, offset - start);
      while (hits.length < limit) {
        const at = text.indexOf(query, cursor);
        if (at < 0) break;
        cursor = at + query.length;
        hits.push({ index, start: start + at, end: start + cursor });
      }
      if (hits.length === limit) break;
    }
    return hits;
  }
  // Case-insensitive matching also uses the worker. Lowercasing the HTML can shift Unicode offsets.
  if (activeWorkers >= 4) throw new StoreError(409, 'Source search is busy. Retry shortly.');
  const pattern = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flags = caseSensitive ? 'gmu' : 'gimu';
  const worker = new Worker(REGEX_WORKER, {
    eval: true, execArgv: [],
    workerData: { html, ranges, pattern, flags, offset, limit },
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  activeWorkers++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<SearchHit[]>((resolve, reject) => {
      timer = setTimeout(() => reject(new StoreError(400, 'Source search timed out. Narrow the expression or line range.')), 750);
      worker.once('message', ({ hits, error }) => error ? reject(new StoreError(400, error)) : resolve(hits));
      worker.once('error', () => reject(new StoreError(400, 'Source search worker failed.')));
      worker.once('exit', () => reject(new StoreError(400, 'Source search stopped.')));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
    activeWorkers--;
  }
}
