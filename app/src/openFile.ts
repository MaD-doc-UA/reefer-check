// Opening a file in the app: a plan (.xlsx / .xlsm), an EDI bay plan update (.edi / .zip) or a marks file (.json), picked in the app or shared to it
// from another app (Android: Share > Reefer Check, see share_target in the manifest and sw.js).
import { parseWorkbook } from './parseWorkbook';
import { type AskOld, applyPlan, closePort, getState, importMarks, isOlderPortPlan, portChangeOf, setEdiPending } from './store';
import { isEdiFile, readEdiFile } from './parseEdi';
import { prepareEdiUpdate } from './ediUpdate';
import { askPortChange } from './portAsk';
import { clockWarning, fmtWhen } from './model';

const fmtTime = (iso: string) => fmtWhen(iso);

/** Marks from an older app (no port in them) made before the port close on this phone: ask whether they are of the open port. */
export const askOldMarks: AskOld = (n, cutoff, closed, open) => confirm(
  `${n} marks were made before you closed ${closed || 'the last port'} on this phone (${fmtTime(cutoff)}).

Were they made at ${open}?

OK = yes, take them. Cancel = no, ignore them (they belong to ${closed || 'the closed port'}).`);

/** The marks were sent from a phone where another port is open. */
export const otherPortNote = (otherPort: string) => otherPort
  ? ` These marks are for ${otherPort}, but the open plan here is ${getState().plan?.currentPort || '?'}: open the ${otherPort} plan to see them.` : '';

/** Opens a plan file; returns the message for the Plan tab ('' = cancelled by the user). */
export async function openPlanFile(f: File): Promise<string> {
  if (await isEdiFile(f)) return openEdiFile(f);
  const p = await parseWorkbook(f);
  const { closedPort, plan } = getState();
  if (isOlderPortPlan(p) && !confirm(`This file is for ${p.currentPort} and was made before you closed ${closedPort} on this phone. Open it anyway?`)) return '';
  const ch = portChangeOf(p);
  let closed = '';
  if (ch) {
    const a = askPortChange(ch);
    if (!a) return '';
    if (a === 'close') {
      if (!closePort(p)) return '';
      closed = ch.from;
    }
  }
  applyPlan(p);
  const st = getState();
  const carried = p.reefers.filter(r => r.carried).length;
  const clock = clockWarning(p);
  return (clock ? `${clock}\n\n` : '') + `Loaded ${p.reefers.length - carried} reefers from ${p.fileName}` +
    (p.hasArrival ? ` (+ arrival plan: ${carried} to discharge).` : '.') +
    (closed ? ` ${closed} closed and archived, ${Object.keys(st.marks).length} reefers on board kept (status, tags, notes).`
      : plan ? ` Marks kept: ${Object.keys(st.marks).length}.` : '');
}

/**
 * EDI bay plan (BAPLIE, .edi or a .zip with it) on top of the open workbook plan: checked and compared here,
 * then the EDI dialog asks: cancel / view only (PRELIM) / apply. Throws EdiError with the reason when it does not fit.
 */
export async function openEdiFile(f: File): Promise<string> {
  const u = prepareEdiUpdate(getState().plan, await readEdiFile(f));
  setEdiPending(u);
  return '';
}

/** Merges a marks file; returns the message for the Plan tab. */
export async function mergeMarksFile(f: File): Promise<string> {
  const r = importMarks(await f.text(), askOldMarks);
  const src = `${r.by || f.name}${r.port ? ` (archive of ${r.port})` : ''}`;
  const parts = [`Merged marks from ${src}: ${r.updated} containers updated`];
  if (r.same) parts.push(`${r.same} already up to date here`);
  parts.push(`${r.logAdded} log lines added`);
  let msg = parts.join(', ') + '.';
  if (r.skipped) msg += ` ${r.skipped} marks were made before the port close on this phone (by port number or time)${r.cutoff ? ` (${fmtTime(r.cutoff)})` : ''} and were ignored: they belong to a closed port.`;
  if (!r.updated && !r.same && !r.skipped) msg += ' The file has no marks.';
  msg += otherPortNote(r.otherPort);
  return msg;
}

/** Plan or marks file, told apart by the content (shared files may come without a usable name or type). */
export async function openAnyFile(f: File): Promise<string> {
  const head = new Uint8Array(await f.slice(0, 2).arrayBuffer());
  const zip = head[0] === 0x50 && head[1] === 0x4b; // "PK": .xlsx / .xlsm, or a zipped EDI
  if (await isEdiFile(f)) return openEdiFile(f);
  return zip ? openPlanFile(f) : mergeMarksFile(f);
}

const SHARED_CACHE = 'reefer-shared';

/** Files shared to the app (Android Share > Reefer Check): the service worker parked them in a cache. Taken once. */
export async function takeSharedFiles(): Promise<File[]> {
  if (!('caches' in window)) return [];
  const cache = await caches.open(SHARED_CACHE);
  const files: File[] = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (res) {
      const name = decodeURIComponent(res.headers.get('X-File-Name') || 'shared-file');
      files.push(new File([await res.blob()], name, { type: res.headers.get('Content-Type') || '' }));
    }
    await cache.delete(req);
  }
  return files;
}
