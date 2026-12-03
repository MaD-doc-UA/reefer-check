// Reads a BAPLIE bay plan (EDIFACT, .edi, or a .zip that holds one) from the terminal or the central planner.
// Every box is read in a general way (position, number, ports, set point, DG lines), so DG checks can be added later.
// Free texts (FTX AAA / AAY, GDS goods descriptions) are not kept.
import { unzipSync } from 'fflate';

export class EdiError extends Error {}

export interface EdiDg {
  cls: string;          // IMDG class, e.g. 3 or 2.1
  un: string;           // UN number
  flash?: number;       // flashpoint, deg C
  pg?: string;          // packing group
  ems?: string;         // EmS, e.g. F-E,S-D
}

export interface EdiBox {
  pos: string;          // BBRRTT, 6 digits (the EDI writes BBBRRTT)
  cont: string;         // container number without spaces
  iso: string;
  full: boolean | null; // EQD full / empty indicator (5 / 4), null = not given
  pol: string;          // 5-letter codes as in the file
  pod: string;
  fdest: string;        // final destination (LOC+83)
  tmp: number | null;   // set point, deg C (TMP); null = not a running reefer
  rng?: { lo: number; hi: number };
  weight?: number;      // kg (VGM or gross)
  han: string[];        // coded handling instructions (HAN segment), never FTX free text
  dgs: EdiDg[];
}

export interface EdiFile {
  fileName: string;
  port: string;         // LOC+5: the port this plan is for
  nextPort: string;     // LOC+61
  voyage: string;
  /** message date as written (terminal local time, no zone): "yyyy-mm-dd hh:mm" or "yyyy-mm-dd" */
  date: string;
  version: string;      // e.g. SMDG22
  boxes: EdiBox[];
}

/** File name and text of the BAPLIE inside, or null when the file is not EDIFACT. */
interface Raw { name: string; text: string }

const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

/** Text looks like an EDIFACT interchange. */
export function looksLikeEdi(text: string): boolean {
  return /^\s*(UNA.{6}\s*)?UNB[+:]/.test(text.slice(0, 200));
}

function messageType(text: string): string {
  const m = /UNH\+[^+']*\+([A-Z]+)/.exec(text);
  return m ? m[1] : '';
}

function smdgOf(text: string): string {
  const m = /UNH\+[^+']*\+BAPLIE:[^+']*?(SMDG\d+)/.exec(text);
  if (m) return m[1];
  const d = /UNH\+[^+']*\+BAPLIE:D:(\w+)/.exec(text);
  return d ? `D${d[1]}` : '';
}

const versionRank = (v: string) => { const n = /SMDG(\d+)/.exec(v); return n ? +n[1] : 0; };

/** Picks the BAPLIE from a zip (central planner zips also hold MOVINS, IFTDGN and PDFs): the newest SMDG version. */
function fromZip(bytes: Uint8Array, zipName: string): Raw {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: f => !/\.(pdf|xlsx?|xlsm|docx?|png|jpe?g)$/i.test(f.name) && f.originalSize < 30_000_000 });
  } catch {
    throw new EdiError(`${zipName}: the zip file cannot be read.`);
  }
  const found: Raw[] = [];
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) continue;
    const text = latin1(data);
    if (looksLikeEdi(text) && messageType(text) === 'BAPLIE') found.push({ name: name.split('/').pop() || name, text });
  }
  if (!found.length) throw new EdiError(`${zipName}: no BAPLIE bay plan inside the zip.`);
  found.sort((a, b) => versionRank(smdgOf(b.text)) - versionRank(smdgOf(a.text)));
  return found[0];
}

/** Reads the file (.edi / .txt / .zip) and returns the BAPLIE text. */
async function rawOf(f: File): Promise<Raw> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return fromZip(bytes, f.name);
  return { name: f.name, text: latin1(bytes) };
}

/** Splits EDIFACT text into segments of elements of components, with the UNA separators and the release character. */
export function segments(text: string): string[][][] {
  let comp = ':', elem = '+', rel = '?', term = "'";
  let body = text.replace(/^﻿/, '');
  const una = /^\s*UNA(.{6})/s.exec(body);
  if (una) {
    [comp, elem] = [una[1][0], una[1][1]];
    rel = una[1][3] === ' ' ? '' : una[1][3];
    term = una[1][5];
    body = body.slice(una.index + una[0].length);
  }
  const out: string[][][] = [];
  let seg: string[][] = [];
  let el: string[] = [];
  let cur = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (rel && c === rel && i + 1 < body.length) { cur += body[++i]; continue; }
    if (c === comp) { el.push(cur); cur = ''; continue; }
    if (c === elem) { el.push(cur); seg.push(el); el = []; cur = ''; continue; }
    if (c === term) {
      el.push(cur); seg.push(el);
      if (seg.length && seg[0][0]) out.push(seg);
      seg = []; el = []; cur = '';
      continue;
    }
    if ((c === '\r' || c === '\n') && !cur && !el.length && !seg.length) continue; // line breaks between segments
    if (c === '\r' || c === '\n') continue;
    cur += c;
  }
  if (cur || el.length || seg.length) { el.push(cur); seg.push(el); if (seg[0][0].trim()) out.push(seg); }
  for (const s of out) s[0][0] = s[0][0].trim();
  return out;
}

const g = (s: string[][], e: number, c = 0) => (s[e]?.[c] ?? '').trim();

function num(v: string): number | null {
  if (!v) return null;
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function celsius(v: string, unit: string): number | null {
  const n = num(v);
  if (n === null) return null;
  return /^FAH$/i.test(unit) ? Math.round((n - 32) * 5 / 9 * 10) / 10 : n;
}

/** DTM value -> "yyyy-mm-dd hh:mm" / "yyyy-mm-dd" (no zone: the file does not say it). */
function ediDate(v: string): string {
  const d = v.replace(/\D/g, '');
  const y2 = (yy: string) => `20${yy}`;
  if (d.length >= 12) return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)} ${d.slice(8, 10)}:${d.slice(10, 12)}`;
  if (d.length === 10) return `${y2(d.slice(0, 2))}-${d.slice(2, 4)}-${d.slice(4, 6)} ${d.slice(6, 8)}:${d.slice(8, 10)}`;
  if (d.length === 8) return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  if (d.length === 6) return `${y2(d.slice(0, 2))}-${d.slice(2, 4)}-${d.slice(4, 6)}`;
  return '';
}

/** EDI position BBBRRTT (or BBRRTT) -> BBRRTT. */
function ediPos(v: string): string {
  const d = v.replace(/\D/g, '');
  if (d.length < 5 || d.length > 7) return '';
  return d.padStart(7, '0').slice(-6);
}

export const LOADSTAR_MSG = 'This is a Loadstar BAP file. Import it in Excel (Reefer spot plan), save, then open the .xlsm here.';

/** Parses BAPLIE text. Throws EdiError with a message for the user. */
export function parseEdiText(text: string, fileName: string): EdiFile {
  if (!looksLikeEdi(text)) throw new EdiError(`${fileName} is not an EDI bay plan (BAPLIE).`);
  const type = messageType(text);
  if (type && type !== 'BAPLIE') throw new EdiError(`${fileName} is a ${type} message, not a BAPLIE bay plan.`);
  const segs = segments(text);
  const file: EdiFile = { fileName, port: '', nextPort: '', voyage: '', date: '', version: smdgOf(text), boxes: [] };
  let loadstar = false;
  let box: EdiBox | null = null;
  const boxes: EdiBox[] = [];
  let inDgs: EdiDg | null = null;

  for (const s of segs) {
    const tag = s[0][0];
    if (tag === 'LOC' && g(s, 1) === '147') {
      box = { pos: ediPos(g(s, 2)), cont: '', iso: '', full: null, pol: '', pod: '', fdest: '', tmp: null, han: [], dgs: [] };
      boxes.push(box);
      inDgs = null;
      continue;
    }
    if (tag === 'UNT' || tag === 'UNZ') { box = null; continue; }
    if (!box) {
      // header
      if (tag === 'BGM' && s.some(e => e.some(c => /LOADSTAR/i.test(c)))) loadstar = true;
      if (tag === 'TDT' && !file.voyage) file.voyage = g(s, 2);
      if (tag === 'LOC' && g(s, 1) === '5') file.port = g(s, 2).toUpperCase();
      if (tag === 'LOC' && g(s, 1) === '61') file.nextPort = g(s, 2).toUpperCase();
      if (tag === 'DTM' && g(s, 1) === '137') file.date = ediDate(g(s, 1, 1));
      continue;
    }
    switch (tag) {
      case 'LOC': {
        const q = g(s, 1), p = g(s, 2).toUpperCase();
        if (q === '9' || q === '6') box.pol = p;
        else if (q === '11' || q === '12') box.pod = p;
        else if (q === '83') box.fdest = p;
        break;
      }
      case 'EQD':
        if (g(s, 1) === 'CN' && !box.cont) {
          box.cont = g(s, 2).replace(/\s+/g, '').toUpperCase();
          box.iso = g(s, 3);
          const fe = g(s, 6) || g(s, 5);
          box.full = fe === '5' ? true : fe === '4' ? false : null;
        }
        break;
      case 'TMP':
        if (box.tmp === null) box.tmp = celsius(g(s, 2), g(s, 2, 1));
        break;
      case 'RNG': {
        const unit = g(s, 2), lo = celsius(g(s, 2, 1), unit), hi = celsius(g(s, 2, 2), unit);
        if (lo !== null && hi !== null) box.rng = { lo, hi };
        break;
      }
      case 'MEA': {
        // MEA+VGM++KGM:n, MEA+WT++KGM:n (SMDG22) or MEA+AAE+VGM+KGM:n
        const q = [g(s, 1), g(s, 2)].find(x => /^(VGM|WT|G)$/.test(x));
        const v = num(g(s, 3, 1));
        if (q && v !== null && /^(KGM)?$/.test(g(s, 3))) {
          if (q === 'VGM' || box.weight === undefined) box.weight = v;
        }
        break;
      }
      case 'HAN':
        if (g(s, 1)) box.han.push(g(s, 1));
        break;
      // FTX (AAA / AAY / HAN) is free text: not kept
      case 'DGS':
        if (g(s, 1) === 'IMD' || g(s, 2)) {
          inDgs = { cls: g(s, 2), un: g(s, 3) };
          const f = celsius(g(s, 4), g(s, 4, 1));
          if (f !== null) inDgs.flash = f;
          if (g(s, 5)) inDgs.pg = g(s, 5);
          if (g(s, 6)) inDgs.ems = g(s, 6);
          box.dgs.push(inDgs);
        }
        break;
    }
  }
  if (loadstar || /^XX/.test(file.port)) throw new EdiError(LOADSTAR_MSG);
  file.boxes = boxes.filter(b => b.cont && b.pos);
  if (!file.boxes.length) throw new EdiError(`${fileName}: no containers found in the bay plan.`);
  return file;
}

/** Reads a .edi / .zip file. Throws EdiError with a message for the user. */
export async function readEdiFile(f: File): Promise<EdiFile> {
  const raw = await rawOf(f);
  return parseEdiText(raw.text, raw.name === f.name ? f.name : `${f.name} > ${raw.name}`);
}

/** File (any name) holds a BAPLIE: EDIFACT text, or a zip with no workbook inside. Reads only the start / the zip index. */
export async function isEdiFile(f: File): Promise<boolean> {
  const head = new Uint8Array(await f.slice(0, 200).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) {
    // a zip: an Excel workbook has [Content_Types].xml and xl/; a BAPLIE zip has .edi or text files
    const bytes = new Uint8Array(await f.arrayBuffer());
    try {
      let workbook = false;
      unzipSync(bytes, { filter: e => { if (/^(xl\/|\[Content_Types\]\.xml)/.test(e.name)) workbook = true; return false; } });
      return !workbook;
    } catch {
      return false;
    }
  }
  return looksLikeEdi(latin1(head));
}

