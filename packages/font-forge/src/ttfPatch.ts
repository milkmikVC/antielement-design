export interface BinaryKernPair {
  leftGid: number;
  rightGid: number;
  /** Signed kerning delta in FUnits (negative pulls glyphs closer together). */
  value: number;
}

export interface PatchTtfOptions {
  /** Strictly ASCII PostScript name (nameID 6, max 63 chars, no spaces/brackets/slashes). */
  postscriptName?: string;
  /** OpenType OS/2 usWeightClass (100..900). */
  weightClass?: number;
  /** Whether this style is italic/oblique. */
  isItalic?: boolean;
  /** Binary TrueType kern Format 0 pairs (glyph-ID indexed). */
  kernPairs?: BinaryKernPair[];
}

interface SfntTableRecord {
  tag: string;
  data: Buffer;
}

function calcTableChecksum(buf: Buffer): number {
  const paddedLen = (buf.length + 3) & ~3;
  let sum = 0;
  for (let i = 0; i < paddedLen; i += 4) {
    const b0 = buf[i] ?? 0;
    const b1 = buf[i + 1] ?? 0;
    const b2 = buf[i + 2] ?? 0;
    const b3 = buf[i + 3] ?? 0;
    sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
  }
  return sum;
}

function parseSfntTables(ttf: Buffer): { sfntVersion: number; tables: Map<string, Buffer> } {
  if (ttf.length < 12) {
    throw new Error('Invalid TTF buffer: shorter than SFNT header.');
  }
  const sfntVersion = ttf.readUInt32BE(0);
  const numTables = ttf.readUInt16BE(4);
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < numTables; i += 1) {
    const recOff = 12 + i * 16;
    if (recOff + 16 > ttf.length) {
      throw new Error('Invalid TTF buffer: truncated table directory.');
    }
    const tag = ttf.subarray(recOff, recOff + 4).toString('ascii');
    const offset = ttf.readUInt32BE(recOff + 8);
    const length = ttf.readUInt32BE(recOff + 12);
    tables.set(tag, Buffer.from(ttf.subarray(offset, offset + length)));
  }
  return { sfntVersion, tables };
}

function buildSfntBinary(sfntVersion: number, tables: Map<string, Buffer>): Buffer {
  const sorted: SfntTableRecord[] = Array.from(tables.entries())
    .map(([tag, data]) => ({ tag, data: Buffer.from(data) }))
    .sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  // Clear head.checkSumAdjustment before calculating whole-font checksum
  const headEntry = sorted.find((t) => t.tag === 'head');
  if (headEntry && headEntry.data.length >= 12) {
    headEntry.data.writeUInt32BE(0, 8);
  }

  const numTables = sorted.length;
  let maxPow2 = 1;
  let entrySelector = 0;
  while (maxPow2 * 2 <= numTables) {
    maxPow2 *= 2;
    entrySelector += 1;
  }
  const searchRange = maxPow2 * 16;
  const rangeShift = numTables * 16 - searchRange;

  const headerLen = 12 + numTables * 16;
  let totalLen = headerLen;
  const offsets: number[] = [];
  for (const t of sorted) {
    offsets.push(totalLen);
    totalLen += (t.data.length + 3) & ~3;
  }

  const out = Buffer.alloc(totalLen, 0);
  out.writeUInt32BE(sfntVersion, 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(searchRange, 6);
  out.writeUInt16BE(entrySelector, 8);
  out.writeUInt16BE(rangeShift, 10);

  let headOffset = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    const t = sorted[i]!;
    const off = offsets[i]!;
    if (t.tag === 'head') headOffset = off;
    const recOff = 12 + i * 16;
    out.write(t.tag, recOff, 4, 'ascii');
    out.writeUInt32BE(calcTableChecksum(t.data), recOff + 4);
    out.writeUInt32BE(off, recOff + 8);
    out.writeUInt32BE(t.data.length, recOff + 12);
    t.data.copy(out, off);
  }

  if (headOffset >= 0 && headOffset + 12 <= out.length) {
    const fontChecksum = calcTableChecksum(out);
    const adjustment = (0xb1b0afba - fontChecksum) >>> 0;
    out.writeUInt32BE(adjustment, headOffset + 8);
  }

  return out;
}

function encodeUtf16Be(str: string): Buffer {
  const buf = Buffer.alloc(str.length * 2);
  for (let i = 0; i < str.length; i += 1) {
    buf.writeUInt16BE(str.charCodeAt(i), i * 2);
  }
  return buf;
}

function patchNameTablePostscript(nameBuf: Buffer, postscriptName: string): Buffer {
  if (nameBuf.length < 6) return nameBuf;
  const format = nameBuf.readUInt16BE(0);
  const count = nameBuf.readUInt16BE(2);
  const stringOffset = nameBuf.readUInt16BE(4);

  interface NameRec {
    platformID: number;
    encodingID: number;
    languageID: number;
    nameID: number;
    data: Buffer;
  }

  const records: NameRec[] = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 12;
    if (off + 12 > nameBuf.length) break;
    const platformID = nameBuf.readUInt16BE(off);
    const encodingID = nameBuf.readUInt16BE(off + 2);
    const languageID = nameBuf.readUInt16BE(off + 4);
    const nameID = nameBuf.readUInt16BE(off + 6);
    const length = nameBuf.readUInt16BE(off + 8);
    const strOff = nameBuf.readUInt16BE(off + 10);
    if (nameID === 6) {
      // Replace all existing PostScript name records below
      continue;
    }
    const start = stringOffset + strOff;
    records.push({
      platformID,
      encodingID,
      languageID,
      nameID,
      data: Buffer.from(nameBuf.subarray(start, Math.min(nameBuf.length, start + length))),
    });
  }

  const cleanPs = postscriptName.replace(/[^\x21-\x7e]|[\[\](){}<>\/%]/g, '').slice(0, 62) || 'NanoCustomFont';
  records.push({
    platformID: 1,
    encodingID: 0,
    languageID: 0,
    nameID: 6,
    data: Buffer.from(cleanPs, 'ascii'),
  });
  records.push({
    platformID: 3,
    encodingID: 1,
    languageID: 0x0409,
    nameID: 6,
    data: encodeUtf16Be(cleanPs),
  });

  records.sort(
    (a, b) =>
      a.platformID - b.platformID ||
      a.encodingID - b.encodingID ||
      a.languageID - b.languageID ||
      a.nameID - b.nameID,
  );

  const newStringOffset = 6 + records.length * 12;
  const totalStringBytes = records.reduce((acc, r) => acc + r.data.length, 0);
  const out = Buffer.alloc(newStringOffset + totalStringBytes, 0);
  out.writeUInt16BE(format, 0);
  out.writeUInt16BE(records.length, 2);
  out.writeUInt16BE(newStringOffset, 4);

  let cursor = 0;
  for (let i = 0; i < records.length; i += 1) {
    const r = records[i]!;
    const off = 6 + i * 12;
    out.writeUInt16BE(r.platformID, off);
    out.writeUInt16BE(r.encodingID, off + 2);
    out.writeUInt16BE(r.languageID, off + 4);
    out.writeUInt16BE(r.nameID, off + 6);
    out.writeUInt16BE(r.data.length, off + 8);
    out.writeUInt16BE(cursor, off + 10);
    r.data.copy(out, newStringOffset + cursor);
    cursor += r.data.length;
  }

  return out;
}

function buildKernFormat0Table(rawPairs: BinaryKernPair[]): Buffer | null {
  // Deduplicate and sort strictly ascending by (leftGid << 16) | rightGid
  const byKey = new Map<number, BinaryKernPair>();
  for (const p of rawPairs) {
    if (p.leftGid <= 0 || p.rightGid <= 0 || p.value === 0) continue;
    const key = p.leftGid * 65536 + p.rightGid;
    byKey.set(key, {
      leftGid: p.leftGid,
      rightGid: p.rightGid,
      value: Math.max(-32768, Math.min(32767, Math.round(p.value))),
    });
  }
  const sorted = Array.from(byKey.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, p]) => p);

  const nPairs = sorted.length;
  if (nPairs === 0) return null;

  let maxPow2 = 1;
  let entrySelector = 0;
  while (maxPow2 * 2 <= nPairs) {
    maxPow2 *= 2;
    entrySelector += 1;
  }
  const searchRange = maxPow2 * 6;
  const rangeShift = nPairs * 6 - searchRange;
  const subtableLength = 14 + nPairs * 6;

  // Table header (4 bytes) + Format 0 subtable (14 + 6*nPairs bytes)
  const buf = Buffer.alloc(4 + subtableLength, 0);
  // Table header
  buf.writeUInt16BE(0, 0); // version = 0
  buf.writeUInt16BE(1, 2); // nTables = 1
  // Subtable header
  buf.writeUInt16BE(0, 4); // subtable version = 0
  buf.writeUInt16BE(subtableLength, 6); // length
  buf.writeUInt16BE(0x0001, 8); // coverage: horizontal, format 0
  // Format 0 header
  buf.writeUInt16BE(nPairs, 10);
  buf.writeUInt16BE(searchRange, 12);
  buf.writeUInt16BE(entrySelector, 14);
  buf.writeUInt16BE(rangeShift, 16);

  let off = 18;
  for (const p of sorted) {
    buf.writeUInt16BE(p.leftGid, off);
    buf.writeUInt16BE(p.rightGid, off + 2);
    buf.writeInt16BE(p.value, off + 4);
    off += 6;
  }

  return buf;
}

/**
 * Patches a binary TrueType (`.ttf`) buffer to embed a clean ASCII PostScript name (nameID 6),
 * accurate OS/2 & head style/weight flags, and a binary TrueType `kern` Format 0 table.
 */
export function patchTtfBinary(ttfBuffer: Buffer, options: PatchTtfOptions): Buffer {
  const { sfntVersion, tables } = parseSfntTables(ttfBuffer);

  if (options.postscriptName) {
    const nameTable = tables.get('name');
    if (nameTable) {
      tables.set('name', patchNameTablePostscript(nameTable, options.postscriptName));
    }
  }

  const isBold = (options.weightClass ?? 400) >= 700;
  const isItalic = Boolean(options.isItalic);

  const os2 = tables.get('OS/2');
  if (os2 && os2.length >= 64) {
    if (typeof options.weightClass === 'number') {
      os2.writeUInt16BE(Math.max(100, Math.min(900, Math.round(options.weightClass))), 4);
    }
    let fsSelection = os2.readUInt16BE(62);
    // Clear ITALIC (0x01), BOLD (0x20), REGULAR (0x40)
    fsSelection &= ~(0x0001 | 0x0020 | 0x0040);
    if (isItalic) fsSelection |= 0x0001;
    if (isBold) fsSelection |= 0x0020;
    if (!isItalic && !isBold) fsSelection |= 0x0040;
    os2.writeUInt16BE(fsSelection, 62);
    tables.set('OS/2', os2);
  }

  const head = tables.get('head');
  if (head && head.length >= 46) {
    let macStyle = head.readUInt16BE(44);
    macStyle &= ~(0x0001 | 0x0002);
    if (isBold) macStyle |= 0x0001;
    if (isItalic) macStyle |= 0x0002;
    head.writeUInt16BE(macStyle, 44);
    tables.set('head', head);
  }

  if (options.kernPairs && options.kernPairs.length > 0) {
    const kernBuf = buildKernFormat0Table(options.kernPairs);
    if (kernBuf) {
      tables.set('kern', kernBuf);
    }
  }

  return buildSfntBinary(sfntVersion, tables);
}
